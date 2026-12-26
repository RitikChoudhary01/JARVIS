import { randomUUID } from 'node:crypto'
import { db } from '@/lib/db'
import { createLogger } from '@/lib/logger'
import { getJarvisWsClient } from '@/core/bridge/ws-client'
import { getJarvisConfig } from '@/core/config'
import { routeCompletion, routeStream } from '@/core/models/router'
import {
  detectAndLearnFromTalk,
  recallLessonsForContext,
  recordExecutionMistake,
} from '@/core/learning/self-improve'
import { buildJarvisInstruction } from '@/lib/aria/persona-charter'
import { getSettings } from '@/lib/aria/settings'
import { recordExecutionTrace } from '@/lib/aria/traces'
import { readMemories, selectRelevantMemoriesFromList } from '@/lib/aria/vault'
import { executeFastPath, matchFastPath } from './fast-path'

const log = createLogger('core.orchestrator.chat')

const pendingPowerConfirm = new Map<string, { action: 'lock' | 'sleep' | 'restart' | 'shutdown'; expiresAt: number }>()
const pendingSkydiveConfirm = new Map<string, { taskId: string; expiresAt: number }>()
const POWER_YES_RE = /^(?:yes|haan|ha|confirm|ok|okay|kar\s*do|do\s*it|proceed)(?:\s+(?:lock|sleep|restart|shutdown))?[.!]*$/i
const POWER_NO_RE = /^(?:no|nahi|mat\s*karo|cancel|abort|stop|rehne\s*do)[.!]*$/i
const SKY_YES_RE =
  /^(?:haa+n*|han+ji?|yes+|yeah|yea|yep|okie?|oky+|okay|sure|go\s*ahead|approve|theek\s*hai|thik\s*h?ai?|bilkul|chalo|acha|accha|kar\s*do|continue|proceed|done)[.!]*$/i
const SKY_NO_RE =
  /^(?:nahi+n*|nhi+|na+|no+|nope|cancel|stop|mat\s*k[ar]*ro|ruk\s*jao|reject|band\s*k[ar]*do|band\s*k[ar]*ro|rehne\s*de|abort)[.!]*$/i

function summarizeSkydiveResult(res: Record<string, unknown>, ok: boolean): string {
  const summary = String(res.summary || res.final_summary || '').trim()
  if (summary) return summary
  if (Array.isArray(res.completed_actions) && res.completed_actions.length > 0) {
    return res.completed_actions
      .map((a) => (a && typeof a === 'object' ? String((a as { description?: string }).description || (a as { tool?: string }).tool || '') : ''))
      .filter(Boolean)
      .join('; ')
  }
  return ok ? 'Task completed.' : 'Task could not complete.'
}

const ACTION_INTENT_RE =
  /(?:\b(?:open|launch|start|kholo|khol|close|band|minimize|maximize|switch|focus|click|type|write\s+(?:a\s+)?prompt|press|scroll|seen?\s+(?:my\s+|the\s+)?(?:screen|laptop)|can\s+you\s+see(?:\s+my)?\s+screen|look\s+at\s+(?:my\s+)?screen|what(?:'s|s|\s+is)\s+on\s+(?:my\s+)?screen|screen\s+(?:dekh|pe\s+kya|par\s+kya)|dekho|dikh\s+raha|screenshot|screen\s*dekho|capture|browser|chrome|search|seach|google|perplex[a-z]*|chat\s*gpt|chatgpt|claude|gemini|yout[ua]?be|song|music|video|gaana|bajao|chala[oy]?|research|investigate|compare|find\s+\d+|scrape|leads|outreach|automate|schedule|create\s+(?:a\s+)?(?:file|folder|doc|docx|pdf|xlsx|pptx|report)|write\s+(?:a\s+)?(?:file|script|code)|run\s+(?:python|script|tests|command)|terminal|powershell|git\s+status|downloads|desktop|vol[a-z]*|awaaz|sound|audio|speaker|bright[a-z]*|dim|wifi|bluetooth|battery|settings|system\s+status|mute|unmute|play|pause|next\s+track|shutdown|shut\s*down|restart|reboot|lock\s+screen|notepad|calc[a-z]*)\b|https?:\/\/|[a-z]:\\)/i

const CASUAL_CHAT_RE =
  /^(?:hi+|hello+|hey+|yo|good\s+(?:morning|afternoon|evening|night)|how\s+are\s+you|who\s+are\s+you|what(?:'s| is)\s+your\s+name|thanks?|thank\s+you|ok(?:ay)?|nice|cool|awesome|great|bye+|namaste|kya\s+haal(?:\s+hai)?)[!.?\s]*$/i

const CONVERSATIONAL_EXCLUSION_RE =
  /\b(open\s+up|open\s+minded|role\s+play|play\s+games|explain|what\s+is|who\s+is|how\s+does|why\s+did|define|kya\s+hota\s+hai|kaise\s+kaam\s+karta)\b/i

const PURE_TEACHING_RE =
  /^(?:remember|next\s+time|from\s+now\s+on|always|never|rule\s*:|correction\s*:|note\s+that|yaad\s+rakh(?:na)?|agli\s+baar)\b/i

function isPureTeachingMessage(message: string): boolean {
  const clean = message.trim()
  if (!PURE_TEACHING_RE.test(clean)) return false
  return !/\b(?:right\s+now|try\s+again|do\s+it\s+again|run\s+again|abhi\s+kar|phir\s+se\s+kar)\b/i.test(clean)
}

export function shouldRouteToLangGraph(message: string): boolean {
  const clean = message.trim()
  if (!clean) return false
  if (CONVERSATIONAL_EXCLUSION_RE.test(clean) && !/https?:\/\/|\b(perplexity|chrome|notepad|desktop|laptop|youtube)\b/i.test(clean)) {
    return false
  }
  return ACTION_INTENT_RE.test(clean)
}

async function shouldExecuteOnDesktop(message: string): Promise<boolean> {
  const clean = message.trim()
  if (!clean) return false
  if (CASUAL_CHAT_RE.test(clean)) return false
  if (shouldRouteToLangGraph(clean)) return true
  if (CONVERSATIONAL_EXCLUSION_RE.test(clean)) return false
  // For ambiguous phrases, Hinglish commands, or typos (e.g. "full vovlume"), ask fast AI classifier instead of failing regex conditions
  if (clean.length <= 160) {
    try {
      const cls = await routeCompletion({
        taskKind: 'classify',
        temperature: 0,
        maxTokens: 6,
        messages: [
          {
            role: 'system',
            content:
              "Classify the user's message. Reply ONLY 'ACTION' if it asks JARVIS to control their laptop/PC (audio, volume, brightness, WiFi/Bluetooth, battery, power, settings), open/operate any app/Chrome/YouTube/media, search/research live, inspect screen, or work with files — even if misspelled or in Hinglish. Reply ONLY 'CHAT' for pure conversation, jokes, or general Q&A.",
          },
          { role: 'user', content: clean },
        ],
      })
      return /\bACTION\b/i.test(cls.text || '')
    } catch {
      return false
    }
  }
  return false
}

export interface StreamEmit {
  (event: Record<string, unknown>): void
}

export async function runJarvisChatTurn(opts: {
  conversationId: string
  message: string
  history: Array<{ role: string; content: string }>
  signal: AbortSignal
  emit: StreamEmit
  onToken: (delta: string) => void
}): Promise<{
  replyText: string
  pathMode: 'fast' | 'intelligent' | 'stream'
  model?: string
  provider?: string
  taskId?: string
}> {
  const t0 = Date.now()

  // 0a. Resolve any pending Skydive approval (confirmation / CAPTCHA / login) for this conversation
  const pendingSky = pendingSkydiveConfirm.get(opts.conversationId)
  if (pendingSky) {
    if (Date.now() > pendingSky.expiresAt) {
      pendingSkydiveConfirm.delete(opts.conversationId)
    } else {
      const clean = opts.message.trim()
      const yes = SKY_YES_RE.test(clean)
      const no = SKY_NO_RE.test(clean)
      if (yes || no) {
        pendingSkydiveConfirm.delete(opts.conversationId)
        opts.emit({ type: 'activity', taskId: pendingSky.taskId, node: yes ? 'confirm.approved' : 'confirm.rejected' })
        try {
          const coreUrl = getJarvisConfig().JARVIS_RUNTIME_URL.replace(/\/+$/, '')
          const r = await fetch(`${coreUrl}/tasks/${encodeURIComponent(pendingSky.taskId)}/confirm`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ approve: yes }),
            signal: opts.signal,
          })
          const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
          if (!r.ok) throw new Error(String(data.error || `HTTP ${r.status}`))
          const finalOk = Boolean(data.ok)
          const finalSummary = summarizeSkydiveResult(data, finalOk)
          const replyText = yes
            ? finalSummary
            : 'Theek hai, Sir — woh action cancel kar diya.'
          opts.onToken(replyText)
          recordExecutionTrace({
            id: randomUUID(),
            taskId: pendingSky.taskId,
            pathMode: 'intelligent',
            goal: clean,
            startedAt: new Date(t0).toISOString(),
            endedAt: new Date().toISOString(),
            durationMs: Date.now() - t0,
            ttfaMs: Date.now() - t0,
            status: String(data.status || (finalOk ? 'completed' : 'failed')),
            success: finalOk || !yes,
            usedResponsesApi: false,
            modelCalls: 0,
            actionsUsed: Array.isArray(data.completed_actions) ? data.completed_actions.length : 0,
            screenshotsSent: 0,
            recoveredErrors: 0,
            blockedInjections: 0,
            summary: replyText.slice(0, 300),
            spans: [],
          })
          return { replyText, pathMode: 'intelligent', taskId: pendingSky.taskId }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          const replyText = `Confirmation apply nahi hua: ${msg}`
          opts.onToken(replyText)
          return { replyText, pathMode: 'intelligent', taskId: pendingSky.taskId }
        }
      }
    }
  }

  // 0. Resolve any pending conversation-scoped power confirmation (e.g. "haan" / "confirm shutdown")
  const pendingPower = pendingPowerConfirm.get(opts.conversationId)
  if (pendingPower) {
    if (Date.now() > pendingPower.expiresAt) {
      pendingPowerConfirm.delete(opts.conversationId)
    } else if (POWER_NO_RE.test(opts.message.trim())) {
      pendingPowerConfirm.delete(opts.conversationId)
      const replyText = `Theek hai, Sir — laptop **${pendingPower.action}** cancel kar diya.`
      opts.onToken(replyText)
      return { replyText, pathMode: 'fast' }
    } else if (POWER_YES_RE.test(opts.message.trim())) {
      pendingPowerConfirm.delete(opts.conversationId)
      const { result: execRes } = await executeFastPath(
        { capabilityId: 'os.power', input: { action: pendingPower.action }, reason: `Confirmed ${pendingPower.action}` },
        opts.message,
        true,
      )
      const replyText = execRes.ok
        ? execRes.summary
        : `Could not execute ${pendingPower.action}: ${execRes.error || execRes.summary}`
      opts.onToken(replyText)
      return { replyText, pathMode: 'fast' }
    }
  }

  const learnedLesson = await detectAndLearnFromTalk({
    userMessage: opts.message,
    recentHistory: opts.history,
  })
  const skipToolsForTeaching = Boolean(learnedLesson && isPureTeachingMessage(opts.message))

  // 1. FAST PATH (<30ms, Zero LLM)
  const fastMatch = skipToolsForTeaching ? null : matchFastPath(opts.message)
  if (fastMatch) {
    const preConfirmed =
      fastMatch.capabilityId === 'os.power' &&
      (fastMatch.input.action === 'abort' || /\bconfirm\b/i.test(opts.message))
    const { result: fastRes } = await executeFastPath(fastMatch, opts.message, preConfirmed)
    if (fastMatch.capabilityId === 'os.power' && fastRes.status === 'awaiting_approval') {
      const action = String(fastMatch.input.action || 'shutdown') as 'lock' | 'sleep' | 'restart' | 'shutdown'
      pendingPowerConfirm.set(opts.conversationId, { action, expiresAt: Date.now() + 120_000 })
      const replyText = `Confirmation chahiye, Sir: kya main aapka laptop **${action}** kar doon? (Unsaved work close ho sakta hai.)\n\nExecute karne ke liye **"haan"** ya **"confirm ${action}"** likhein.`
      opts.onToken(replyText)
      return { replyText, pathMode: 'fast' }
    }
    if (!fastRes.ok && fastRes.status !== 'awaiting_approval') {
      void recordExecutionMistake({
        domain: fastMatch.capabilityId.split('.')[0] || 'desktop',
        goal: opts.message,
        error: fastRes.error || fastRes.summary || 'Fast path action failed',
      })
    }
    const citations = Array.isArray(fastRes.data?.citations)
      ? (fastRes.data?.citations as Array<{ title?: string; url: string }>)
      : []
    const craftedPrompt = typeof fastRes.data?.craftedPrompt === 'string' ? fastRes.data.craftedPrompt : ''
    const answerText = typeof fastRes.data?.answerText === 'string' ? fastRes.data.answerText : ''
    const promptNote = craftedPrompt ? `**Prompt sent:** "${craftedPrompt}"\n\n` : ''
    const replyText = answerText
      ? `${promptNote}${answerText}${citations.length ? `\n\n**Sources:**\n${citations.map((c, idx) => `${idx + 1}. [${c.title || c.url}](${c.url})`).join('\n')}` : ''}`
      : fastRes.ok
        ? formatFastPathSummary(fastMatch.capabilityId, fastRes.data, fastRes.summary)
        : `Could not complete: ${fastRes.error || fastRes.summary}`

    opts.onToken(replyText)
    return { replyText, pathMode: 'fast' }
  }

  // 2. INTELLIGENT EXECUTION PATH (Python LangGraph + Auto-Improving Agents over WebSocket)
  if (!skipToolsForTeaching && (await shouldExecuteOnDesktop(opts.message))) {
    const ws = getJarvisWsClient()
    if (await ws.connect()) {
      const taskId = `lg-${randomUUID().slice(0, 8)}`
      const unsub = ws.subscribe((ev) => {
        const evTaskId =
          ev.taskId || (typeof ev.data?.taskId === 'string' ? ev.data.taskId : '')
        if (ev.event === 'langgraph.node' && evTaskId === taskId) {
          opts.emit({
            type: 'activity',
            taskId,
            node: String(ev.data?.node || ev.data?.stage || ''),
            detail: ev.data,
          })
        } else if (
          ev.event === 'user.takeover' ||
          ev.event === 'task.paused' ||
          ev.event === 'task.resumed' ||
          ev.event === 'task.steered' ||
          ev.event === 'task.completed' ||
          ev.event === 'task.failed' ||
          ev.event === 'task.cancelled' ||
          ev.event === 'coordinator.plan' ||
          ev.event === 'task.stage'
        ) {
          if (!evTaskId || evTaskId === taskId) {
            opts.emit({ type: 'activity', taskId, node: ev.event, detail: ev.data })
          }
        }
      })

      try {
        opts.emit({ type: 'delta', text: 'On it, Sir. ' })
        const onAbort = () => {
          const coreUrl = getJarvisConfig().JARVIS_RUNTIME_URL.replace(/\/+$/, '')
          void fetch(`${coreUrl}/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' }).catch(() => undefined)
        }
        opts.signal?.addEventListener('abort', onAbort, { once: true })
        let res: Record<string, unknown>
        try {
          res = await ws.rpc('langgraph.run', { goal: opts.message, taskId }, 180_000)
        } finally {
          opts.signal?.removeEventListener('abort', onAbort)
        }
        const ok = Boolean(res.ok)
        const requiresApproval = Boolean(res.requiresApproval)
        const summary = summarizeSkydiveResult(res, ok)
        if (requiresApproval) {
          pendingSkydiveConfirm.set(opts.conversationId, { taskId, expiresAt: Date.now() + 6 * 60_000 })
        }
        const finalReply = requiresApproval
          ? `Approval needed, Sir: ${String(res.approvalReason || summary)}\n\nAage badhne ke liye **"haan"** likhein, cancel ke liye **"nahi"**.`
          : summary

        recordExecutionTrace({
          id: randomUUID(),
          taskId,
          pathMode: 'intelligent',
          goal: opts.message,
          startedAt: new Date(t0).toISOString(),
          endedAt: new Date().toISOString(),
          durationMs: Date.now() - t0,
          ttfaMs: Date.now() - t0,
          status: String(res.status || (ok ? 'completed' : 'failed')),
          success: ok,
          usedResponsesApi: false,
          modelCalls: 1,
          actionsUsed: Array.isArray(res.completedActions)
            ? res.completedActions.length
            : Array.isArray(res.completed_actions)
              ? res.completed_actions.length
              : Array.isArray(res.results)
                ? res.results.length
                : 0,
          screenshotsSent: 0,
          recoveredErrors: 0,
          blockedInjections: 0,
          summary: finalReply.slice(0, 300),
          spans: Array.isArray(res.spans) ? (res.spans as never[]) : [],
        })

        const rest = finalReply.startsWith('On it, Sir.') ? finalReply.slice('On it, Sir.'.length).trimStart() : `\n\n${finalReply}`
        opts.onToken(rest)
        return { replyText: `On it, Sir. ${rest}`.trim(), pathMode: 'intelligent', taskId }
      } catch (e) {
        log.warn('LangGraph WS execution failed, falling back to streamed model response', {
          error: e instanceof Error ? e.message : String(e),
        })
      } finally {
        unsub()
      }
    }
  }

  // 3. DIRECT STREAMING CONVERSATION PATH (Zero JSON envelope, Zero pre-classifier roundtrip)
  const [settings, lessons] = await Promise.all([
    getSettings(),
    recallLessonsForContext(opts.message, 4),
  ])
  const memories = settings.memoryEnabled ? await readMemories({ orderBy: 'recent', take: 20 }) : []
  const relevant = selectRelevantMemoriesFromList(memories, opts.message, { limit: 6 })
  const memoryBlock = relevant.length
    ? `\nKnown context (weave subtly only if relevant):\n${relevant.map((m) => `- (${m.category}) ${m.value}`).join('\n')}`
    : ''
  const lessonBlock = lessons.length
    ? `\nLearned rules from past mistakes & user feedback (apply whenever relevant):\n${lessons.map((l) => `- [${l.domain}] ${l.betterRule}`).join('\n')}`
    : ''
  const learnedConfirm = learnedLesson
    ? `\nSELF-IMPROVEMENT SAVED: You just recorded this new user rule -> [${learnedLesson.domain}] "${learnedLesson.betterRule}". Confirm concisely in your reply that you saved it for future tasks.`
    : ''

  const systemPrompt = `${buildJarvisInstruction(settings.userName)}${memoryBlock}${lessonBlock}${learnedConfirm}\n\nSTRICT HONESTY GUARD: No desktop/browser tool ran on this conversational turn. NEVER claim you opened an app, searched Chrome, clicked, or performed an action when you did not run a tool.`
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    ...opts.history.slice(-14).map((m) => ({
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      content: m.content.slice(0, 1500),
    })),
    { role: 'user' as const, content: opts.message },
  ]

  let full = ''
  let usedModel: string | undefined
  let usedProvider: string | undefined
  for await (const chunk of routeStream({
    taskKind: 'chat',
    messages,
    signal: opts.signal,
  })) {
    if (chunk.model) usedModel = chunk.model
    if (chunk.provider) usedProvider = chunk.provider
    if (chunk.delta) {
      full += chunk.delta
      opts.onToken(chunk.delta)
    }
  }

  // Lightweight background conversation title on first exchange
  if (opts.history.length === 0) {
    void db.conversation
      .update({
        where: { id: opts.conversationId },
        data: { title: opts.message.slice(0, 48) },
      })
      .catch(() => undefined)
  }

  return {
    replyText: full.trim(),
    pathMode: 'stream',
    model: usedModel,
    provider: usedProvider,
  }
}

function formatFastPathSummary(
  capId: string,
  data: Record<string, unknown> | undefined,
  fallback: string,
): string {
  if (capId === 'perception.live' && data) {
    if (data.privacy_protected) {
      return `Active app: **${data.active_application || 'Protected'}** — screen is private, so I am not reading it.`
    }
    const sem = (data.semantic && typeof data.semantic === 'object' ? data.semantic : null) as {
      source?: string
      elements?: number
      sample_labels?: string[]
    } | null
    const labels = (sem?.sample_labels || []).filter(Boolean).slice(0, 6)
    const total = sem?.elements || 0
    const vision = labels.length
      ? `\n\nI can see (${sem?.source || 'live'}): ${labels.map((l) => `\`${l}\``).join(', ')}${total > labels.length ? ` +${total - labels.length} more` : ''}`
      : ''
    return `Active app: **${data.active_application || 'Unknown'}** — \`${data.active_window || ''}\`${vision}`
  }
  if (capId === 'system.health' && data?.server) {
    const srv = data.server as { cpu?: { usagePercent?: number }; memory?: { usedMb?: number; totalMb?: number; percent?: number } }
    const ws = data.wsBridge as { connected?: boolean } | undefined
    return `System Health: **${srv.cpu?.usagePercent ?? 0}% CPU** · **${srv.memory?.usedMb ?? 0}/${srv.memory?.totalMb ?? 0} MB RAM (${srv.memory?.percent ?? 0}%)** · Runtime WebSocket: **${ws?.connected ? 'connected' : 'offline'}**`
  }
  if (capId === 'files.read' && typeof data?.content === 'string') {
    return `\`\`\`\n${data.content.slice(0, 4000)}\n\`\`\``
  }
  return fallback
}
