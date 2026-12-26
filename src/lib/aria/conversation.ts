import { db } from '@/lib/db'
import { llmChat, type ChatMessageParam } from './azure'
import { extractJson } from './json'
import { buildJarvisInstruction } from './persona-charter'
import type { AriaSettings } from './settings'
import { normalizeMemoryCategory, selectRelevantMemoriesFromList, writeMemory, type MemoryCandidate } from './vault'

/**
 * ARIA Conversational Intelligence Engine
 *
 * Separates free-flowing multi-turn conversation from JSON tool-planning so Aria
 * speaks like a real, distinct young woman with independent opinions, memory,
 * feminine Hinglish/English fluency, and zero repetitive chatbot templates.
 */

export interface DialogueMessage {
  role: string
  content: string
  kind?: string
}

export interface ConversationDynamics {
  avoidOpeners: string[]
  avoidTrailingQuestion: boolean
  isDirectYesNoOrPressed: boolean
  detectedLanguage: 'english' | 'hinglish' | 'hindi'
  moodDirective: string
  topicHint: string
}

/** Keep genuine conversational turns and drop raw task-ID stubs or tool plumbing. */
export function filterDialogueHistory(history: DialogueMessage[]): DialogueMessage[] {
  return history.filter((m) => {
    if (!m.content || !m.content.trim()) return false
    if (m.kind === 'task' || m.kind === 'activity') return false
    return m.role === 'user' || m.role === 'assistant'
  })
}

const HARD_TOOL_HINT_RE =
  /(\b(?:open|launch|close|switch|minimise|minimize|maximise|maximize|screenshot|screen\s*dekh|capture|volume|valume|mute|unmute|brightness|mouse|click|scroll|type\s+|press\s+|keyboard|play\s+|pause|resume|next\s+track|previous\s+track|chrome|notpad|notepad|vscode|vs\s*code|explorer|terminal|powershell|cmd|downloads|desktop|folder|mkdir|file|script|python\s+code|research|leads|scrape|outreach|automate|automation|schedule|every\s+day|generate\s+image|computer[_\s]?use|workflow|n8n|supabase|mcp|git\s+status|run\s+tests)\b|https?:\/\/|[a-z]:\\|~\/|\d+\s*%)/i

const ACTION_VERBS_RE =
  /\b(check|find|search|look\s+up|fetch|get|make|create|build|fix|edit|write|read|delete|remove|send|show|run|start|stop|list|organize|clean|install|update|dekh|batao?\s+(?:time|date|news|weather|screen|task|file)|khol|chala|baja|band\s+kar|likh|bhej|nikaal|dhundh|dikha)\b/i

/**
 * Decide whether a turn should enter unconstrained Multi-Turn Conversation Mode
 * or route through the JSON Task Planner (`buildBrainSystem`).
 * Deterministic 0ms for clear cases; ~200ms model check only when ambiguous.
 */
export async function shouldUseConversationMode(
  message: string,
  history: DialogueMessage[],
  opts?: { signal?: AbortSignal },
): Promise<boolean> {
  const clean = message.trim()
  if (!clean) return true

  // Clear laptop / browser / file / media / research instructions ALWAYS go to planner
  if (HARD_TOOL_HINT_RE.test(clean)) {
    // Wait: everyday conversation sometimes uses "open" or "play" idiomatically ("open up", "role play", "don't play games")
    if (!/\b(open\s+up|be\s+open|open\s+minded|role\s+play|play\s+games\s+with|file\s+a\s+complaint|make\s+sense|mind\s+if)\b/i.test(clean)) {
      return false
    }
  }

  // Pure conversational prompts without any action verbs skip classifier latency completely
  if (!ACTION_VERBS_RE.test(clean)) {
    return true
  }

  // Borderline messages (e.g. "kya kar rahi ho?", "check my downloads", "aaj world news dikha", "ha chala de")
  try {
    const recent = filterDialogueHistory(history)
      .slice(-4)
      .map((m) => `${m.role === 'user' ? 'User' : 'JARVIS'}: ${m.content.slice(0, 140)}`)
      .join('\n')

    const verdict = await llmChat(
      `Classify whether the User's latest message requires executing a real tool/laptop/browser/web-search/file/research/system action (reply EXACTLY "TASK") OR is conversation, debate, personal question, humor, emotion, opinion, or general explanation you answer directly in chat (reply EXACTLY "CHAT").\nReply with one word: CHAT or TASK.`,
      `${recent ? `Recent context:\n${recent}\n\n` : ''}Latest user message: "${clean}"`,
      { maxTokens: 16, temperature: 0, signal: opts?.signal },
    )
    return !/\bTASK\b/i.test(verdict)
  } catch {
    // If classifier hiccups, stay conversational unless explicit hard hint
    return true
  }
}

/**
 * Deterministic 0ms conversational dynamics inspector:
 * tracks recent openings, question-streak addiction, user pressing on yes/no,
 * language register, and sets a varied mood seed so conversations stay fresh.
 */
export function analyzeConversationDynamics(
  rawHistory: DialogueMessage[],
  newMessage: string,
): ConversationDynamics {
  const dialogue = filterDialogueHistory(rawHistory)
  const ariaMsgs = dialogue.filter((m) => m.role === 'assistant').slice(-6)
  const userMsgs = dialogue.filter((m) => m.role === 'user').slice(-4)

  // 1. Detect trailing-question habit
  const lastTwoAria = ariaMsgs.slice(-2)
  const trailingQCount = lastTwoAria.filter((m) => m.content.trim().endsWith('?')).length
  const avoidTrailingQuestion = trailingQCount >= 1

  // 2. Collect Aria's recent opening phrases to forbid repeating them
  const openerSet = new Set<string>()
  for (const m of ariaMsgs) {
    const firstSentence = m.content.trim().split(/[\n.!?]/)[0]?.trim() || ''
    const words = firstSentence.split(/\s+/).slice(0, 3).join(' ').replace(/[^\p{L}\p{N}\s']/gu, '').trim()
    if (words && words.length >= 3) openerSet.add(words)
  }
  const avoidOpeners = Array.from(openerSet).slice(0, 5)

  // 3. Detect direct yes/no questions or repeated user pressure
  const msgLower = newMessage.trim().toLowerCase()
  const directPushRe =
    /\b(yes\s+or\s+no|ha+\s*ya\s*na+|haan\s*ya\s*na|seedha\s*(bata|bol|jawab)|confirm\s*bata|decide\s+kar|banogi\s*\??|bata\s+na|sach\s+bata)\b/i
  const prevUserSameTopic = userMsgs.slice(-2).some((u) => {
    const prev = u.content.toLowerCase()
    return prev.length > 4 && (prev === msgLower || (msgLower.length <= 20 && /\?$/.test(prev)))
  })
  const isDirectYesNoOrPressed = directPushRe.test(msgLower) || prevUserSameTopic

  // 4. Language mix detection (don't inject Hinglish if user speaks clean English)
  const devanagari = /[\u0900-\u097F]/.test(newMessage)
  const romanHindi = /\b(kya|hai|hain|hoon|hu|tum|tu|aap|yaar|nahi|nhi|haan|han|kar|rha|rhi|raha|rahi|karo|bata|batao|acha|accha|matlab|kyu|kyun|kaise|kaisi|mujhe|mere|meri|mera|tera|teri|tere|aur|bhai|arre|arey|theek|thik|chalo|chal|lagta|lagti|soch|dekh|sun|suno|bol|bolo)\b/i.test(
    newMessage,
  )
  const detectedLanguage: 'english' | 'hinglish' | 'hindi' = devanagari
    ? 'hindi'
    : romanHindi
      ? 'hinglish'
      : 'english'

  // 5. Dynamic mood & register seed (rotates organically across turns/topics)
  const vibes = [
    'sharp, observant, casually witty when it fits',
    'candid, relaxed, unafraid to disagree playfully',
    'grounded, expressive, conversational without trying too hard',
    'curious, opinionated, sharp on substance',
    'warm, subtly playful or teasing only when invited, straight-talking',
  ]
  const seedIdx = (dialogue.length + newMessage.length) % vibes.length
  let moodDirective = vibes[seedIdx]

  if (/\b(sad|upset|stressed|tired|thak|bura|lonely|akela|hurt|cry|rona|tension|depressed|anxious)\b/i.test(msgLower)) {
    moodDirective = 'present, steady, human warmth without preachy therapy clichés'
  } else if (/\b(wrong|galat|disagree|bakwas|behave|stupid|useless|argue|debate|prove|better than)\b/i.test(msgLower)) {
    moodDirective = 'confident, direct, pushes back cleanly if you disagree, intellectually sharp'
  }

  const recentUserSnippets = userMsgs
    .slice(-2)
    .map((m) => m.content.slice(0, 80).replace(/\s+/g, ' '))
    .join(' | ')

  return {
    avoidOpeners,
    avoidTrailingQuestion,
    isDirectYesNoOrPressed,
    detectedLanguage,
    moodDirective,
    topicHint: recentUserSnippets,
  }
}

/**
 * Fetch compact cross-session relationship continuity (recent previous threads'
 * established dynamic/topics) so opening a fresh chat never resets Aria's rapport.
 */
export async function getRecentRelationshipContinuity(excludeConversationId?: string): Promise<string> {
  try {
    const recentConvs = await db.conversation.findMany({
      where: excludeConversationId ? { id: { not: excludeConversationId } } : undefined,
      orderBy: { updatedAt: 'desc' },
      take: 2,
      select: {
        title: true,
        messages: {
          where: { kind: { not: 'task' } },
          orderBy: { createdAt: 'desc' },
          take: 4,
          select: { role: true, content: true },
        },
      },
    })
    const lines: string[] = []
    for (const c of recentConvs) {
      if (!c.messages.length) continue
      const msgs = [...c.messages].reverse().map((m) => `${m.role === 'user' ? 'Him' : 'JARVIS'}: ${m.content.slice(0, 90).replace(/\s+/g, ' ')}`)
      lines.push(`[${c.title}] ${msgs.join(' | ')}`)
    }
    return lines.join('\n')
  } catch {
    return ''
  }
}

export function buildCompanionSystemPrompt(opts: {
  settings: AriaSettings
  memories: MemoryCandidate[]
  userMessage: string
  history: DialogueMessage[]
  dynamics: ConversationDynamics
  ragContext?: string | null
  recentContinuity?: string | null
  activeProjectName?: string | null
  bridgeConnected: boolean
}): string {
  const mentionsPersonalDrama = /\b(girl|ladki|gf|girlfriend|love|pyaar|miss|crush|breakup|dost)\b/i.test(opts.userMessage)
  const cleanMemories = opts.memories.filter(
    (m) =>
      !/(prefer(?:s|red)?\s+to\s+be\s+called\s+sir|notify[_\s]?sir|aria_test|aria_final|pending\s+work)/i.test(`${m.key} ${m.value}`) &&
      (mentionsPersonalDrama || !/(missing[_\s]?girl|girl[_\s]?not[_\s]?talking|girl situation|girl stopped talking|love interest)/i.test(`${m.key} ${m.value}`)),
  )
  const selectedMemories = opts.settings.memoryEnabled
    ? selectRelevantMemoriesFromList(cleanMemories, `${opts.userMessage} ${opts.dynamics.topicHint}`, { limit: 8 })
    : []

  const memoryBlock = !opts.settings.memoryEnabled
    ? '(Memory vault is turned off right now.)'
    : selectedMemories.length
      ? selectedMemories.map((m) => `- (${m.category}) ${m.value}`).join('\n')
      : '- (Nothing specific stored yet — stay grounded in the present moment, never invent fake tasks or dramas.)'

  // Only inject cross-thread RAG if the message actually asks about past chats/projects/topics (never on casual greetings/small talk)
  const needsRagRecall =
    opts.userMessage.trim().split(/\s+/).length >= 4 &&
    !/^(mera\s+choro|apna\s+batao|kaisi\s+ho|kaise\s+ho|kya\s+hal|kya\s+kar\s+rhi|kya\s+kar\s+rahi|hectic\s+matlab)/i.test(
      opts.userMessage.trim(),
    )
  const ragBlock = needsRagRecall && opts.ragContext?.trim()
    ? `\nShared context from earlier chats:\n${opts.ragContext.trim()}\n`
    : ''

  const langHint =
    opts.dynamics.detectedLanguage === 'english'
      ? 'Respond in natural everyday English matching his tone.'
      : opts.dynamics.detectedLanguage === 'hindi'
        ? 'Respond in natural everyday Hindi/Hinglish.'
        : 'Respond in natural everyday Hinglish matching his vibe.'

  const continuityBlock = opts.recentContinuity?.trim()
    ? `\nRecent vibe from your previous chats together (maintain natural continuity without awkwardly reciting it):\n${opts.recentContinuity.trim()}\n`
    : ''

  const subtleNudge = [
    opts.dynamics.avoidTrailingQuestion
      ? '- Your previous reply ended with a question — feel free to let a reaction or statement stand on its own without forcing another question.'
      : '',
    opts.dynamics.avoidOpeners.length
      ? `- Vary phrasing naturally instead of reusing openings like ${opts.dynamics.avoidOpeners.slice(0, 3).map((o) => `"${o}"`).join(', ')}.`
      : '',
    opts.dynamics.isDirectYesNoOrPressed
      ? '- He is pressing directly for your actual stance right now — answer plainly instead of stalling.'
      : '',
  ]
    .filter(Boolean)
    .join('\n')

  return `${buildJarvisInstruction(opts.settings.userName)}

STYLE NOTES FOR THIS MOMENT
- ${langHint}${opts.activeProjectName ? `\n- Context: active project is ${opts.activeProjectName}.` : ''}${subtleNudge ? `\n${subtleNudge}` : ''}

Known context about him (use subtly only when relevant):
${memoryBlock}
${continuityBlock}${ragBlock}
Respond directly in plain conversational text.`
}

/** Build native multi-turn OpenAI messages array for genuine conversational continuity. */
export function buildConversationMessages(
  systemPrompt: string,
  rawHistory: DialogueMessage[],
  newMessage: string,
): ChatMessageParam[] {
  const dialogue = filterDialogueHistory(rawHistory).slice(-22)
  const msgs: ChatMessageParam[] = [{ role: 'system', content: systemPrompt }]
  for (const m of dialogue) {
    // Avoid duplicating latest user message if already persisted in DB before loading prior
    msgs.push({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content.slice(0, 1500),
    })
  }
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== 'user' || last.content.trim() !== newMessage.trim()) {
    msgs.push({ role: 'user', content: newMessage })
  }
  return msgs
}

/**
 * Post-turn asynchronous learner: updates sealed memory with real preferences,
 * interests, tone cues, and ongoing context — zero impact on chat latency.
 */
export async function captureConversationInsightsAsync(opts: {
  conversationId: string
  userMessage: string
  assistantReply: string
  settings: AriaSettings
  currentTitle: string
  isFirstExchange: boolean
  skipMemoryCapture?: boolean
}): Promise<void> {
  try {
    const askedToRemember =
      /\b(remember|yaad\s*rakh|note\s*this|save\s*this|keep\s*this|don'?t forget)\b/i.test(opts.userMessage)
    const canSaveMemories =
      !opts.skipMemoryCapture &&
      opts.userMessage.trim().length >= 18 &&
      opts.settings.memoryEnabled &&
      (opts.settings.memoryAutoSave || askedToRemember)
    const needsTitle = opts.isFirstExchange || opts.currentTitle === 'New conversation'

    if (!canSaveMemories && !needsTitle) return

    const prompt = `Analyze this single exchange briefly.
User: """${opts.userMessage.slice(0, 800)}"""
JARVIS: """${opts.assistantReply.slice(0, 600)}"""

Return ONLY valid JSON:
{
  ${needsTitle ? '"title": "short 2-5 word conversation title",' : ''}
  "memories": [
    {"category": "preferences|facts|tasks|context", "key": "short snake/label", "value": "concise durable fact or established dynamic grounded in this conversation"}
  ]
}
RULES:
- ONLY extract a memory if the user shared a long-term personal fact, hobby, dislike, relationship, ongoing project, OR if a clear recurring conversational dynamic/inside joke emerged (use category "context", key "established_dynamic").
- DO NOT save greetings, banter, questions asked to JARVIS, transient moods ("hectic", "bored", "sleepy", "pending work"), or anything JARVIS invented.
- If nothing long-term was shared, return "memories": [].`

    const raw = await llmChat(
      'You extract durable user facts/preferences and a clean thread title as JSON.',
      prompt,
      { maxTokens: 300, temperature: 0.1 },
    )
    const parsed = extractJson<{
      title?: string
      memories?: Array<{ category?: string; key?: string; value?: string }>
    }>(raw)
    if (!parsed) return

    if (needsTitle && parsed.title && parsed.title.trim()) {
      await db.conversation.update({
        where: { id: opts.conversationId },
        data: { title: parsed.title.trim().slice(0, 60) },
      })
    }

    if (canSaveMemories && Array.isArray(parsed.memories)) {
      for (const m of parsed.memories.slice(0, 3)) {
        if (!m?.key || !m?.value) continue
        await writeMemory({
          category: normalizeMemoryCategory(m.category),
          key: String(m.key).trim().slice(0, 80),
          value: String(m.value).trim().slice(0, 400),
          source: 'conversation',
          confidence: askedToRemember ? 92 : 82,
        })
      }
    }
  } catch {
    /* background insight capture never disrupts conversation */
  }
}
