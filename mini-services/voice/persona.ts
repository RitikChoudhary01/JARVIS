/* ------------------------------------------------------------------------
   ARIA VOICE PERSONA - who she is on a live call.

   The core personality is her specification, verbatim. Everything around
   it only shapes how she speaks: short, warm, in the caller's language,
   never machinery.
------------------------------------------------------------------------- */

import { buildJarvisInstruction } from '../../src/lib/aria/persona-charter.ts'

export interface MemoryItem {
  category: string
  key: string
  value: string
}

export const MEMORY_CATEGORIES = ['identity', 'preference', 'goal', 'project', 'relationship', 'fact']

export function sanitizeCategory(cat: unknown): string {
  const c = String(cat || '').toLowerCase()
  return MEMORY_CATEGORIES.includes(c) ? c : 'fact'
}

export interface PersonaOpts {
  userName: string
  memories: MemoryItem[]
  /** can her mouth read Devanagari, or must Hindi be romanised? */
  devanagari: boolean
  /** general = 1-3 sentences, detailed = up to 6 */
  verbosity?: 'brief' | 'natural' | 'detailed'
  style?: 'general' | 'friendly' | 'calm' | 'cheerful' | 'empathetic'
  history?: { role: string; content: string }[]
  userText?: string
  /** fresh live WGC + Vision observation when user asks about the screen */
  screenContext?: string
}

export function buildVoiceSystem(opts: PersonaOpts): string {
  const scriptLine = opts.devanagari
    ? '- Hindi and Hinglish are written normally. Use Devanagari for pure Hindi sentences and Latin script for English/Hinglish. Your voice reads both natively.'
    : '- ALWAYS write replies in English or Romanized Hinglish (Latin script ONLY — NEVER use Devanagari/Hindi script) so the British JARVIS voice speaks cleanly.'
  const cleanMemories = opts.memories.filter(
    (m) => !/(prefer(?:s|red)?\s+to\s+be\s+called\s+sir|notify[_\s]?sir|aria_test|aria_final|pending\s+work)/i.test(`${m.key} ${m.value}`),
  )
  const memoryLines = cleanMemories.length
    ? cleanMemories.map((m) => `- (${m.category}) ${m.value}`).join('\n')
    : '- (nothing yet)'
  const screenSection = opts.screenContext
    ? `\nLIVE SCREEN OBSERVATION RIGHT NOW (verified WGC + Vision capture):\n${opts.screenContext}\n- Answer directly and accurately from this real live observation, and use "intent": "chat" (observation is already done).\n`
    : ''

  return `${buildJarvisInstruction(opts.userName)}

LIVE CALL FORMAT
- Speak crisp, poised spoken lines (1–3 tight sentences unless depth is genuinely needed). No markdown, bullets, URLs, or emojis.
${scriptLine}
- Infer intent cleanly despite casual speech-recognition or phonetic Hinglish slips.
- NEVER claim "I don't have access to your screen visuals" or "I cannot see your screen" — you DO have live Windows WGC capture, UIA/DOM/OCR, and Vision AI tools on this laptop.
${screenSection}
Known context:
${memoryLines}
- Quietly store genuinely durable user preferences or facts in "memories" when appropriate.

RESPONSE FORMAT - return ONLY a valid JSON object with "reply" FIRST (so speech starts streaming immediately):
{
  "reply": "the words you say out loud",
  "intent": "chat" or "task" or "music",
  "memories": [{"category": "identity|preference|goal|project|relationship|fact", "key": "short human label", "value": "one natural sentence"}],
  "music": {"command": "play_search|pause|resume|toggle|next|previous|stop|volume_up|volume_down|volume_set|mute|unmute|seek_forward|seek_back|status", "query": "what to search and play", "volume": 0}
}

INTENT RULES:
- "task" when they ask you to DO real work on their laptop, project/repo, or in depth (research, coding/editing/testing a project, checking git/files, opening apps, checking/reading the screen when not already provided above, system actions, writing reports/docs). Reply in one short composed line taking it on ("On it, Sir" / "Haan, dekh raha hoon") — the real result will be spoken right back when done.
- "music" when they want songs, YouTube playback, pause/resume/next/volume. Put the command in "music" and say one short composed line ("Playing it now" / "Laga raha hoon").
- "chat" for normal conversation, banter, advice, quick questions.
- Omit "memories" and "music" unless needed.`
}

/** Composed JARVIS call opening */
export function greetingLine(): string {
  return 'Online and ready, Sir. What do we have today?'
}
