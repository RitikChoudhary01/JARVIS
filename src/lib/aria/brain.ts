import { llmChat } from './azure'
import {
  analyzeConversationDynamics,
  buildCompanionSystemPrompt,
  buildConversationMessages,
  captureConversationInsightsAsync,
  getRecentRelationshipContinuity,
  shouldUseConversationMode,
} from './conversation'
import { routerChat } from './router'
import { extractJson } from './json'
import { bridgeFetch } from './bridge'
import { buildBrainSystem, buildBrainUser, type DesktopContextSummary, type ProjectContextSummary } from './persona'
import { normalizeMemoryCategory, selectRelevantMemoriesFromList, type MemoryCandidate } from './vault'
import { compileSkillPlan, matchSkill, type MatchableSkill } from './skill-compiler'
import { markSkillUsed } from './skills'
import { getPromptRagContext } from './rag'
import { getMcpPromptCatalog } from './mcp'
import type { AriaSettings } from './settings'

export interface MemoryHint {
  category: string
  key: string
  value: string
}

export interface PlanStep {
  step: string
  description: string
  tool: string
  params: Record<string, unknown>
  dependsOn: number[]
}

export interface BrainResult {
  intent: 'chat' | 'task'
  reply: string
  title?: string
  memories: MemoryHint[]
  plan: PlanStep[]
  /** set when a taught way of working drove the plan (deterministic replay) */
  skillId?: string
}

interface HistoryMessage {
  role: string
  content: string
  kind?: string
}

/**
 * Aria's brain: one LLM call that classifies intent, replies naturally,
 * extracts new durable memories, and (for tasks) builds an execution plan.
 */
export async function think(opts: {
  message: string
  history: HistoryMessage[]
  memories: MemoryCandidate[]
  settings: AriaSettings
  bridgeConnected: boolean
  isFirst: boolean
  skills?: { id?: string; name: string; description: string; steps: string[] }[]
  memoryLimit?: number
  activeProject?: (ProjectContextSummary & { id?: string }) | null
  conversationId?: string
  currentTitle?: string
}): Promise<BrainResult> {
  /**
   * Taught-workflow replay, before any model call.
   *
   * If they already explained how this kind of work should be done, and those
   * steps compile into real actions, we run exactly that - same way, every
   * time, with no model latency and no drift. Only when nothing matches (or
   * their steps can't be mapped to anything real) do we fall through to the
   * normal thinking path below, which is also where new ways get learned.
   */
  const replay = trySkillReplay(opts.message, opts.skills)
  if (replay) return replay

  // Selective memory injection: score by keyword relevance + recency bias and inject only top 5-10
  const recentUserContext = opts.history
    .filter((h) => h.role === 'user')
    .slice(-2)
    .map((h) => h.content)
    .join(' ')
  const memoryQuery = `${opts.message} ${recentUserContext}`.trim()
  const limit = Math.max(5, Math.min(opts.memoryLimit ?? 8, 10))
  const selectedMemories = selectRelevantMemoriesFromList(opts.memories, memoryQuery, { limit })
  const [ragContext, mcpCatalog, desktopContext, recentContinuity, useConvMode] = await Promise.all([
    getPromptRagContext(opts.message, {
      excludeConversationId: opts.conversationId,
      activeProjectId: opts.activeProject?.id,
    }).catch(() => null),
    getMcpPromptCatalog().catch(() => ''),
    opts.bridgeConnected
      ? Promise.race([
          bridgeFetch('/perception/live').then((r): DesktopContextSummary | null => {
            if (!r.ok || !r.data || typeof r.data !== 'object') return null
            const d = r.data as Record<string, unknown>
            return {
              activeApplication: String(d.active_application || ''),
              activeWindow: String(d.active_window || ''),
              screenState: String(d.screen_state || 'active'),
            }
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
        ]).catch(() => null)
      : Promise.resolve(null),
    opts.settings.memoryEnabled ? getRecentRelationshipContinuity(opts.conversationId) : Promise.resolve(''),
    shouldUseConversationMode(opts.message, opts.history),
  ])

  if (useConvMode) {
    const dynamics = analyzeConversationDynamics(opts.history, opts.message)
    const companionSystem = buildCompanionSystemPrompt({
      settings: opts.settings,
      memories: opts.memories,
      userMessage: opts.message,
      history: opts.history,
      dynamics,
      ragContext,
      recentContinuity,
      activeProjectName: opts.activeProject?.name,
      bridgeConnected: opts.bridgeConnected,
    })
    const convMessages = buildConversationMessages(companionSystem, opts.history, opts.message)
    const chatTemp = Math.min(2, Math.max(0, Number(process.env.ARIA_CHAT_TEMPERATURE || 0.72) || 0.72))
    const reply = (
      await llmChat('', '', {
        messages: convMessages,
        temperature: chatTemp,
        topP: 0.9,
        presencePenalty: 0.35,
        frequencyPenalty: 0.3,
        maxTokens: 1600,
      })
    ).trim()

    if (opts.conversationId && reply) {
      void captureConversationInsightsAsync({
        conversationId: opts.conversationId,
        userMessage: opts.message,
        assistantReply: reply,
        settings: opts.settings,
        currentTitle: opts.currentTitle || 'New conversation',
        isFirstExchange: opts.isFirst,
      })
    }

    return {
      intent: 'chat',
      reply: reply || "Haan, bol — kya hua?",
      memories: [],
      plan: [],
    }
  }

  const system = buildBrainSystem({
    settings: opts.settings,
    memories: selectedMemories.map((m) => ({ category: m.category, key: m.key, value: m.value })),
    bridgeConnected: opts.bridgeConnected,
    skills: opts.skills,
    mcpCatalog,
  })
  const user = buildBrainUser({
    message: opts.message,
    history: opts.history,
    isFirst: opts.isFirst,
    activeProject: opts.activeProject,
    ragContext,
    desktopContext,
  })

  let raw = await routerChat(system, user, { taskKind: 'plan', maxTokens: 4000, tag: 'brain' })
  let parsed = extractJson<{
    intent?: string
    reply?: string
    title?: string
    memories?: { category?: string; key?: string; value?: string }[]
    plan?: { step?: string; description?: string; tool?: string; params?: Record<string, unknown>; depends_on?: unknown }[]
  }>(raw)

  if (!parsed || !parsed.intent) {
    raw = await routerChat(system, user + '\n\nIMPORTANT: respond ONLY with the JSON object, nothing else.', {
      taskKind: 'plan',
      maxTokens: 3000,
      tag: 'brain',
    })
    parsed = extractJson<typeof parsed>(raw)
  }

  if (!parsed || !parsed.intent) {
    // graceful fallback: treat the raw text as a plain chat reply
    return {
      intent: 'chat',
      reply: (raw || '').trim().slice(0, 2000) || "Hmm, my thoughts tangled up there for a second. Say that again for me?",
      memories: [],
      plan: [],
    }
  }

  const intent: 'chat' | 'task' = parsed.intent === 'task' ? 'task' : 'chat'

  const plan: PlanStep[] = (Array.isArray(parsed.plan) ? parsed.plan : [])
    .filter((s): s is NonNullable<typeof s> => Boolean(s && s.tool))
    .slice(0, 12)
    .map((s, i, arr) => ({
      step: String(s.step || s.description || 'Step').slice(0, 120),
      description: String(s.description || s.step || '').slice(0, 500),
      tool: String(s.tool).trim(),
      params: s.params && typeof s.params === 'object' ? s.params : {},
      // 1-based step numbers from the planner become 0-based indexes;
      // a step can never depend on itself
      dependsOn: (Array.isArray(s.depends_on) ? s.depends_on : [])
        .map((n) => Number(n) - 1)
        .filter((d) => Number.isInteger(d) && d >= 0 && d < arr.length && d !== i)
        .filter((d, idx, a) => a.indexOf(d) === idx),
    }))

  const memories: MemoryHint[] = (Array.isArray(parsed.memories) ? parsed.memories : [])
    .filter((m): m is NonNullable<typeof m> => Boolean(m && m.key && m.value))
    .slice(0, 4)
    .map((m) => ({
      category: normalizeMemoryCategory(m.category),
      key: String(m.key).trim().slice(0, 80),
      value: String(m.value).trim().slice(0, 400),
    }))

  const reply =
    String(parsed.reply || '').trim().slice(0, 6000) ||
    (intent === 'task' ? 'On it - give me a moment.' : 'Go on, I am listening.')

  return {
    intent,
    reply,
    title: parsed.title ? String(parsed.title).slice(0, 60) : undefined,
    memories,
    plan,
  }
}

/**
 * Replay a taught way of working as a real plan - no model call.
 * Returns null when nothing matches or the taught steps can't be done for real,
 * so the caller can fall back to normal understanding (and possibly teaching).
 */
export function trySkillReplay(
  message: string,
  skills?: { id?: string; name: string; description: string; steps: string[] }[],
): BrainResult | null {
  const usable: MatchableSkill[] = (skills ?? [])
    .filter((s) => s.steps.length > 0)
    .map((s, i) => ({
      id: s.id ?? `skill-${i}`,
      name: s.name,
      description: s.description,
      steps: s.steps,
    }))
  if (usable.length === 0) return null

  const match = matchSkill(message, usable)
  if (!match) return null

  const compiled = compileSkillPlan(match.skill.steps)
  if (compiled.steps.length === 0) return null

  // fire-and-forget usage tracking - never blocks the reply
  if (match.skill.id && !match.skill.id.startsWith('skill-')) {
    void markSkillUsed(match.skill.id).catch(() => undefined)
  }

  const plan: PlanStep[] = compiled.steps.map((s) => ({
    step: s.step,
    description: s.description,
    tool: s.tool,
    params: s.params,
    dependsOn: s.dependsOn,
  }))

  const honestNote =
    compiled.unmapped.length > 0
      ? ` I know how you like this done - doing it your way now. One bit of your way I can't do yet: "${compiled.unmapped[0]}" - I'll do the closest real thing and tell you honestly what's left.`
      : ''

  return {
    intent: 'task',
    reply: `On it - doing this exactly how you taught me.${honestNote}`,
    memories: [],
    plan,
    skillId: match.skill.id,
  }
}
