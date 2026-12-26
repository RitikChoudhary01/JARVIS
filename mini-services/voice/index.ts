/* ------------------------------------------------------------------------
   ARIA VOICE SERVICE - her real-time voice, on port 3001.

   The browser taps the microphone full-duplex; this service is her ears
   (ASR), her mind (the persona LLM, STREAMED token by token) and her
   voice (TTS, sentence by sentence, spoken the moment each sentence
   completes - not after the whole reply is written). Every event
   belongs to a turn and carries its turnId, so a barge-in can safely
   discard anything still in flight. Real work asked for mid-call is
   handed to her main self through the app's own conversation engine,
   and music verdicts go straight back to the player in the browser.
------------------------------------------------------------------------- */

import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Server, type Socket } from 'socket.io'
import { complete, completeStream, createStreamingRecognizer, speak, transcribe, warmAzure, type StreamingRecognizer } from './ai.ts'
import { buildVoiceSystem, greetingLine, sanitizeCategory, type MemoryItem } from './persona.ts'
import {
  availableVoices,
  canSpeakDevanagari,
  defaultVoice,
  describeProvider,
  initVoices,
  refreshVoiceCapability,
} from './tts.ts'
import { loadMemories, loadSessions, saveMemories, saveSessions, type StoredSession } from './store.ts'

const PORT = 3001
const MAIN_APP = 'http://127.0.0.1:3000'

/** the voices the ACTIVE engine really offers - resolved after initVoices() */
function voiceSet(): Set<string> {
  return new Set(availableVoices().map((v) => v.id))
}

function isKnownVoiceId(id: string): boolean {
  return voiceSet().has(id)
}

/** the music verbs the browser player knows how to execute */
const MUSIC_COMMANDS = new Set([
  'play_search',
  'pause',
  'resume',
  'toggle',
  'next',
  'previous',
  'stop',
  'volume_up',
  'volume_down',
  'volume_set',
  'mute',
  'unmute',
  'seek_forward',
  'seek_back',
  'status',
])

/* ------------------------------- voice states ---------------------------- */

export const VoiceState = {
  IDLE: 'IDLE',
  CONNECTING: 'CONNECTING',
  LISTENING: 'LISTENING',
  SPEECH_DETECTED: 'SPEECH_DETECTED',
  PROCESSING: 'PROCESSING',
  THINKING: 'THINKING',
  RESEARCHING: 'RESEARCHING',
  EXECUTING_TOOL: 'EXECUTING_TOOL',
  SPEAKING: 'SPEAKING',
  INTERRUPTED: 'INTERRUPTED',
  CANCELLING: 'CANCELLING',
  RECONNECTING: 'RECONNECTING',
  ERROR: 'ERROR',
} as const

export type VoiceState = (typeof VoiceState)[keyof typeof VoiceState]

/* ------------------------------- wire types ------------------------------ */

interface TurnStats {
  asrMs?: number
  llmMs?: number
  firstTokenMs?: number
  ttsMs?: number
  firstAudioMs?: number
  totalMs?: number
  chars?: number
  chunks?: number
}

interface Turn {
  id: string
  requestId: string
  abortController: AbortController
  pendingTts: string[]
  cancelled: boolean
  /** the turn has already been closed - never end it twice */
  ended: boolean
  beganAt: number
  llmDoneAt: number
  firstTokenAt: number
  seq: number
  firstAudioAt: number
  stats: TurnStats
}

interface VoiceSettings {
  voice: string
  speed: number
  style: 'general' | 'friendly' | 'calm' | 'cheerful' | 'empathetic'
  /** her language behaviour: follow the user, or pin English / Hindi */
  language: 'auto' | 'en' | 'hi'
  verbosity: 'brief' | 'natural' | 'detailed'
}

interface LiveSession {
  id: string
  socket: Socket | null
  state: VoiceState
  history: { role: 'user' | 'assistant'; content: string }[]
  settings: VoiceSettings
  conversationId?: string
  turnCount: number
  active: Turn | null
  awaitingConfirmTaskId?: string | null
  pendingAnnouncements: string[]
  watchedTasks: Set<string>
  activeDispatchCount: number
  queuedTasks: string[]
  activeTaskIds: string[]
  lastSpokenText?: string
  lastSpokenAt?: number
}

function isLikelySelfEcho(heard: string, lastSpoken: string | undefined, lastSpokenAt: number | undefined): boolean {
  if (!heard || !lastSpoken || !lastSpokenAt) return false
  if (Date.now() - lastSpokenAt > 9000) return false
  const norm = (str: string) =>
    str
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  const hWords = norm(heard)
  const sWords = new Set(norm(lastSpoken))
  if (hWords.length === 0 || hWords.length > 10 || sWords.size === 0) return false
  let hits = 0
  for (const w of hWords) if (sWords.has(w)) hits++
  return hits / hWords.length >= 0.65
}

interface SessionStartPayload {
  sessionId?: string
  settings?: Partial<VoiceSettings>
}

interface UtteranceEndPayload {
  audio_b64?: string
  durationMs?: number
  text?: string
  streamId?: string
}

interface UtteranceChunkPayload {
  streamId?: string
  seq?: number
  pcm?: Buffer | Uint8Array | ArrayBuffer
}

interface SettingsUpdatePayload {
  voice?: string
  speed?: number
  style?: VoiceSettings['style']
  language?: VoiceSettings['language']
  verbosity?: VoiceSettings['verbosity']
  endSilenceMs?: number
  barge?: string
}

/* ---------------------------- session storage ---------------------------- */

const stored = loadSessions() as Record<string, StoredSession>
const sessions = new Map<string, LiveSession>()
let memories: MemoryItem[] = loadMemories()
let userName = ''

async function refreshUserName(): Promise<void> {
  try {
    const res = await fetch(`${MAIN_APP}/api/settings`)
    const data = (await res.json()) as { settings?: { userName?: string } }
    if (data?.settings?.userName) userName = String(data.settings.userName).slice(0, 40)
  } catch {
    /* she knows them without the name too */
  }
}
void refreshUserName()
setInterval(() => void refreshUserName(), 10 * 60 * 1000).unref()

function clampSpeed(v: unknown): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return Math.min(2, Math.max(0.5, n))
}

const STYLES = new Set(['general', 'friendly', 'calm', 'cheerful', 'empathetic'])
const VERBOSITIES = new Set(['brief', 'natural', 'detailed'])

/** only values the current mouth can actually honour are accepted */
function sanitizeVoiceSettings(patch: Partial<VoiceSettings>, base: VoiceSettings): VoiceSettings {
  const next: VoiceSettings = { ...base }
  if (typeof patch.voice === 'string' && voiceSet().has(patch.voice)) next.voice = patch.voice
  if (patch.speed !== undefined) next.speed = clampSpeed(patch.speed)
  if (patch.style && STYLES.has(patch.style)) next.style = patch.style
  if (patch.language === 'auto' || patch.language === 'en' || patch.language === 'hi') next.language = patch.language
  if (patch.verbosity && VERBOSITIES.has(patch.verbosity)) next.verbosity = patch.verbosity
  return next
}

function defaultSettings(patch?: Partial<VoiceSettings>, persisted?: VoiceSettings): VoiceSettings {
  const base: VoiceSettings = {
    voice: defaultVoice(),
    speed: 1,
    style: 'friendly',
    language: 'auto',
    verbosity: 'natural',
  }
  const fromDisk = persisted ? sanitizeVoiceSettings(persisted, base) : base
  return sanitizeVoiceSettings(patch ?? {}, fromDisk)
}

/** what the browser needs to know about her mouth, truthfully */
function readyPayload(s: LiveSession, resumed: boolean) {
  return {
    sessionId: s.id,
    resumed,
    settings: s.settings,
    voice: {
      provider: describeProvider(),
      devanagari: canSpeakDevanagari(),
      voices: availableVoices(),
    },
  }
}

function persistSession(s: LiveSession) {
  stored[s.id] = {
    history: s.history.slice(-30),
    settings: { ...s.settings },
    conversationId: s.conversationId,
    savedAt: Date.now(),
  }
  saveSessions(stored)
}

function addMemory(m: MemoryItem) {
  const value = String(m.value || '').trim()
  if (!value) return
  const item: MemoryItem = {
    category: sanitizeCategory(m.category),
    key: String(m.key || 'note').slice(0, 60),
    value: value.slice(0, 220),
  }
  const idx = memories.findIndex((x) => x.key === item.key)
  if (idx >= 0) memories[idx] = item
  else memories.push(item)
  memories = memories.slice(-60)
  saveMemories(memories)
}

/* ------------------------------ turn helpers ----------------------------- */

/** Track active AbortController per requestId so barge-in can cancel in-flight Azure requests */
const activeControllers = new Map<string, AbortController>()

function emitState(
  s: LiveSession,
  state: VoiceState,
  extra?: { turnId?: string; requestId?: string },
) {
  s.state = state
  s.socket?.emit('voice:state', { state, ...extra })
}

function beginTurn(s: LiveSession): Turn {
  const requestId = randomUUID()
  const abortController = new AbortController()
  activeControllers.set(requestId, abortController)
  const turn: Turn = {
    id: `${s.id}:${++s.turnCount}`,
    requestId,
    abortController,
    pendingTts: [],
    cancelled: false,
    ended: false,
    beganAt: Date.now(),
    llmDoneAt: 0,
    firstTokenAt: 0,
    seq: 0,
    firstAudioAt: 0,
    stats: {},
  }
  s.active = turn
  s.socket?.emit('turn:start', { turnId: turn.id, requestId: turn.requestId, state: s.state })
  return turn
}

function endTurn(s: LiveSession, turn: Turn, interrupted = false) {
  // a cancelled turn may still unwind inside runReply a few ms later; the
  // first ending wins, so an interrupted turn can never re-report itself as
  // completed and overwrite what the client already shows.
  if (turn.ended) return
  turn.ended = true
  activeControllers.delete(turn.requestId)
  turn.pendingTts.length = 0
  if (turn.firstAudioAt) turn.stats.firstAudioMs = turn.firstAudioAt - turn.beganAt
  turn.stats.totalMs = Date.now() - turn.beganAt
  s.socket?.emit(
    'aria:turn:end',
    interrupted
      ? { turnId: turn.id, requestId: turn.requestId, stats: turn.stats, interrupted: true, state: VoiceState.INTERRUPTED }
      : { turnId: turn.id, requestId: turn.requestId, stats: turn.stats, state: VoiceState.LISTENING },
  )
  if (s.active === turn) s.active = null
  if (!interrupted) {
    emitState(s, VoiceState.LISTENING, { turnId: turn.id, requestId: turn.requestId })
    if (s.pendingAnnouncements.length > 0 && s.socket?.connected) {
      const nextMsg = s.pendingAnnouncements.shift()
      if (nextMsg) {
        queueMicrotask(() => {
          if (!s.active && s.socket?.connected) {
            void speakFixed(s, nextMsg)
          }
        })
      }
    }
  }
}

/** the floor was taken - anything still in flight for the old turn is discarded */
function cancelActive(s: LiveSession) {
  const t = s.active
  if (!t) return
  t.cancelled = true
  t.pendingTts.length = 0
  t.abortController.abort()
  activeControllers.delete(t.requestId)
  endTurn(s, t, true)
}

/** handle explicit barge-in: abort Azure fetch, clear TTS queue, ack + INTERRUPTED, then LISTENING */
function handleBargeIn(s: LiveSession, requestedId?: string) {
  const t = s.active
  const reqId = requestedId || t?.requestId || ''

  if (reqId && activeControllers.has(reqId)) {
    activeControllers.get(reqId)?.abort()
    activeControllers.delete(reqId)
  }

  if (t) {
    t.cancelled = true
    t.pendingTts.length = 0
    t.abortController.abort()
    activeControllers.delete(t.requestId)
  }

  emitState(s, VoiceState.INTERRUPTED, { turnId: t?.id, requestId: reqId })
  s.socket?.emit('interrupt-ack', { requestId: reqId, state: VoiceState.INTERRUPTED })

  if (t) {
    endTurn(s, t, true)
  }

  emitState(s, VoiceState.LISTENING)
}

/* --------------------------- reply construction -------------------------- */

interface ParsedReply {
  intent: 'chat' | 'task' | 'music'
  reply: string
  memories: MemoryItem[]
  music?: { command: string; query?: string; volume?: number }
}

function parseReply(raw: string): ParsedReply {
  let text = (raw || '').trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a !== -1 && b > a) {
    try {
      const o = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>
      const reply = typeof o.reply === 'string' ? o.reply.trim() : ''
      if (reply) {
        const intent = o.intent === 'task' ? 'task' : o.intent === 'music' ? 'music' : 'chat'
        const mems: MemoryItem[] = Array.isArray(o.memories)
          ? (o.memories as Record<string, unknown>[])
              .filter((m) => m && typeof m.value === 'string' && (m.value as string).trim())
              .slice(0, 2)
              .map((m) => ({
                category: sanitizeCategory(m.category),
                key: typeof m.key === 'string' ? m.key.slice(0, 60) : 'note',
                value: String(m.value).slice(0, 220),
              }))
          : []
        let music: ParsedReply['music']
        if (intent === 'music' && o.music && typeof o.music === 'object') {
          const m = o.music as Record<string, unknown>
          const command = String(m.command || '')
          if (MUSIC_COMMANDS.has(command)) {
            music = {
              command,
              query: typeof m.query === 'string' ? m.query.slice(0, 120) : undefined,
              volume: typeof m.volume === 'number' ? Math.max(0, Math.min(100, Math.round(m.volume))) : undefined,
            }
          }
        }
        return { intent, reply, memories: mems, music }
      }
    } catch {
      /* she answered in plain words */
    }
  }
  return { intent: 'chat', reply: text, memories: [] }
}

/** plain words for her mouth - no markdown ever gets spoken */
function sanitizeForSpeech(t: string): string {
  return t
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/#{1,6}\s*/g, '')
    .replace(/`+/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/[_~>|]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Incremental extractor for the "reply" field of her JSON envelope, so her
 * voice can start on the first completed sentence while she is still
 * writing the rest. Returns sentences the moment they are safe to speak.
 */
class ReplyStream {
  private buf = ''
  private inReply = false
  private escaped = false
  private closed = false
  private capture = ''
  private mode: 'detect' | 'json' | 'plain' = 'detect'
  private emitted = 0
  private textEmitted = 0

  takeTextDelta(): string {
    if (this.capture.length <= this.textEmitted) return ''
    const delta = this.capture.slice(this.textEmitted)
    this.textEmitted = this.capture.length
    return delta
  }

  push(token: string): string[] {
    if (this.closed) return []
    this.buf += token

    if (this.mode === 'detect') {
      const stripped = this.buf.replace(/^\s*(```[a-z]*\s*)?/i, '')
      if (stripped.startsWith('{')) {
        this.mode = 'json'
        this.buf = stripped
      } else if (stripped.length > 48) {
        this.mode = 'plain'
        this.capture = stripped
        this.buf = ''
        this.emitted = 0
        return this.takeSentences(false)
      } else {
        return []
      }
    }

    if (this.mode === 'plain') {
      this.capture += this.buf
      this.buf = ''
      return this.takeSentences(false)
    }

    if (!this.inReply) {
      const key = this.buf.indexOf('"reply"')
      if (key === -1) {
        if (this.buf.length > 40) this.buf = this.buf.slice(-40)
        return []
      }
      let i = this.buf.indexOf(':', key + 7)
      if (i === -1) return []
      i++ // step past the colon
      while (i < this.buf.length && /\s/.test(this.buf[i])) i++
      if (i >= this.buf.length) return []
      if (this.buf[i] !== '"') return []
      this.buf = this.buf.slice(i + 1)
      this.inReply = true
      this.capture = ''
      this.escaped = false
    }
    for (let i = 0; i < this.buf.length; i++) {
      const ch = this.buf[i]
      if (this.escaped) {
        this.capture += ch === 'n' ? '\n' : ch === 't' ? ' ' : ch
        this.escaped = false
        continue
      }
      if (ch === '\\') {
        this.escaped = true
        continue
      }
      if (ch === '"') {
        this.closed = true
        this.buf = this.buf.slice(i + 1)
        this.inReply = false
        break
      }
      this.capture += ch
    }
    if (!this.closed) this.buf = ''
    return this.takeSentences(this.closed)
  }

  flushTail(): string {
    if (this.mode === 'detect') {
      // the envelope never came: everything buffered was plain words
      const text = this.buf.replace(/^\s*(```[a-z]*\s*)?/i, '').trim()
      this.buf = ''
      return text
    }
    const tail = this.capture.slice(this.emitted)
    this.emitted = this.capture.length
    return tail.trim()
  }

  private takeSentences(final: boolean): string[] {
    const out: string[] = []
    let rest = this.capture.slice(this.emitted)
    for (;;) {
      const m = rest.match(/^[\s\S]*?[.!?\u2026\u0964\u0965](?:\s|$)/)
      if (m) {
        const sentence = m[0].trim()
        const minLen = this.emitted === 0 && out.length === 0 ? 3 : 10
        if (sentence.length < minLen && !final) break
        rest = rest.slice(m[0].length)
        if (sentence) out.push(sentence)
        continue
      }
      // Flush the opening clause early so TTS begins speaking within milliseconds
      if (!final && this.emitted === 0 && out.length === 0 && rest.length >= 24) {
        const clause = rest.match(/^[\s\S]{14,}?[,;:\u2014\u2013]\s+/)
        if (clause) {
          const piece = clause[0].trim()
          rest = rest.slice(clause[0].length)
          if (piece) out.push(piece)
          continue
        }
      }
      break
    }
    this.emitted = this.capture.length - rest.length
    return out
  }
}

/** she speaks in breaths, not one gasp - Hindi's danda included */
function splitSentences(text: string): string[] {
  const cleaned = text.trim()
  if (!cleaned) return []
  const parts = cleaned
    .split(/(?<=[.!?…।॥])\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
  const merged: string[] = []
  for (const p of parts) {
    if (merged.length && (p.length < 14 || merged[merged.length - 1].length < 14)) {
      merged[merged.length - 1] += ' ' + p
    } else {
      merged.push(p)
    }
  }
  // her voice engine takes at most 1024 characters at a time
  return merged.flatMap((chunk) => {
    if (chunk.length <= 1000) return [chunk]
    const pieces: string[] = []
    let rest = chunk
    while (rest.length > 1000) {
      let cut = rest.lastIndexOf(' ', 1000)
      if (cut < 400) cut = 1000
      pieces.push(rest.slice(0, cut))
      rest = rest.slice(cut).trim()
    }
    if (rest) pieces.push(rest)
    return pieces
  })
}

/* ------------------------------ her replies ------------------------------ */

/** she says exactly this - a greeting or fixed phrase - as one turn */
async function speakFixed(s: LiveSession, text: string) {
  const turn = beginTurn(s)
  turn.llmDoneAt = Date.now()
  const spoken = sanitizeForSpeech(text)
  s.socket?.emit('aria:delta', { turnId: turn.id, delta: `${spoken} ` })
  try {
    const voice = await speak(
      spoken,
      s.settings.voice,
      s.settings.speed,
      s.settings.style,
      s.settings.language,
    )
    if (!turn.cancelled && voice.audio.length > 0) {
      turn.firstAudioAt = Date.now()
      turn.stats.ttsMs = turn.firstAudioAt - turn.llmDoneAt
      turn.stats.chars = spoken.length
      turn.stats.chunks = 1
      emitState(s, VoiceState.SPEAKING, { turnId: turn.id, requestId: turn.requestId })
      s.socket?.emit('aria:audio', {
        turnId: turn.id,
        seq: turn.seq++,
        mime: voice.mime,
        b64: voice.audio.toString('base64'),
      })
    }
  } catch {
    /* a failed greeting is quiet - the room still works */
  }
  if (!turn.cancelled) endTurn(s, turn)
}

/** Fetch live WGC + Vision observation from JARVIS Core (:8844) when the user asks about the screen. */
async function fetchLiveScreenObservation(question: string): Promise<string> {
  const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'
  try {
    const res = await fetch(`${CORE_URL}/vision/see`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(7500),
    })
    if (res.ok) {
      const d = (await res.json()) as {
        ok?: boolean
        privacy_protected?: boolean
        window?: string
        application?: string
        summary?: string
        active_app?: string
        visible_targets?: string[]
        dialogs?: string[]
      }
      if (d.privacy_protected) {
        return d.summary || 'Privacy protection paused screen viewing because a password/vault app is active.'
      }
      if (d.ok && (d.summary || d.window)) {
        const parts: string[] = []
        if (d.window || d.application || d.active_app) {
          parts.push(`Active window: ${d.window || ''} (${d.application || d.active_app || ''})`.trim())
        }
        if (d.summary) parts.push(`Visual summary: ${d.summary}`)
        if (Array.isArray(d.visible_targets) && d.visible_targets.length > 0) {
          parts.push(`Visible UI elements: ${d.visible_targets.slice(0, 6).join(', ')}`)
        }
        if (Array.isArray(d.dialogs) && d.dialogs.length > 0) {
          parts.push(`Dialogs/alerts: ${d.dialogs.join('; ')}`)
        }
        return parts.join(' | ')
      }
    }
  } catch {
    /* fallback below */
  }

  try {
    const r = await fetch(`${CORE_URL}/perception/live`, { signal: AbortSignal.timeout(2500) })
    if (r.ok) {
      const p = (await r.json()) as {
        active_window?: string
        active_application?: string
        privacy_protected?: boolean
        semantic?: { source?: string; sample_labels?: string[]; elements?: number }
      }
      if (p.privacy_protected) return 'Screen observation skipped for privacy-protected window.'
      const labels = (p.semantic?.sample_labels ?? []).slice(0, 6).join(', ')
      return `Active window: ${p.active_window || 'unknown'} (${p.active_application || 'unknown'}). Semantic perception (${p.semantic?.source || 'wgc'}) sees ${p.semantic?.elements ?? 0} elements${labels ? `: ${labels}` : ''}.`
    }
  } catch {
    /* core unreachable */
  }
  return ''
}

/**
 * The full turn: her mind streams, and her voice speaks each sentence the
 * moment it is complete - the first word of her reply typically leaves
 * before the last word is written.
 */
async function runReply(s: LiveSession, turn: Turn, userText: string) {
  const cleanUser = userText.trim().replace(/[.!?।\u0965]+$/g, '').trim()
  const isStopControlCmd =
    /\b(?:stop|cancel|abort|halt|ruk|ruko|band\s*k[ar]*ro|chhod[oe]?|rehne\s*d[eo])\b.*\b(?:laptop|control|flow|task|automation|agent|skydive|kaam|sab)\b/i.test(cleanUser) ||
    ((s.watchedTasks.size > 0 || s.activeDispatchCount > 0) &&
      (/^(?:stop|wait|cancel|ruk|ruko|band\s*k[ar]*ro|chhod[oe]?|rehne\s*d[eo]|nahi|mat\s*k[ar]*ro)\b/i.test(cleanUser) ||
        /\b(?:instead|ki\s+jagah|abort\s+task)\b/i.test(cleanUser)))

  // Non-blocking mid-task interruption / emergency stop during live voice
  if (isStopControlCmd) {
    s.awaitingConfirmTaskId = null
    s.watchedTasks.clear()
    s.queuedTasks = []
    s.activeTaskIds = []
    s.activeDispatchCount = 0
    s.socket?.emit('work:done', { text: 'Stopped' })
    void fetch(`${MAIN_APP}/api/device/stop-all`, {
      method: 'POST',
      signal: AbortSignal.timeout(2500),
    }).catch(() => {})
    s.socket?.emit('work:queued', { text: 'Laptop control stopped' })
    const stopLine = 'Stopped all laptop control, sir.'
    s.history.push({ role: 'user', content: userText })
    s.history.push({ role: 'assistant', content: stopLine })
    persistSession(s)
    turn.llmDoneAt = Date.now()
    const voice = await speak(stopLine, s.settings.voice, s.settings.speed, s.settings.style, s.settings.language).catch(() => null)
    s.socket?.emit('aria:delta', { turnId: turn.id, delta: `${stopLine} ` })
    if (!turn.cancelled && voice && voice.audio.length > 0) {
      turn.firstAudioAt = Date.now()
      emitState(s, VoiceState.SPEAKING, { turnId: turn.id, requestId: turn.requestId })
      s.socket?.emit('aria:audio', { turnId: turn.id, seq: turn.seq++, mime: voice.mime, b64: voice.audio.toString('base64') })
    }
    if (!turn.cancelled) endTurn(s, turn)
    return
  }

  // Fast voice approval path when a background task is awaiting confirmation
  if (s.awaitingConfirmTaskId) {
    const isYes = /^(?:haa+n*|han+|yes+|yeah|yea|yep|okie?|oky+|sure|k[ar]*r?\s*do|go\s*ahead|approve|theek\s*hai|thik\s*h?ai?|bilkul|chalo|acha|accha)\b/i.test(userText.trim())
    const isNo = /^(?:nahi+|nhi+|na+|no+|nope|cancel|stop|mat\s*k[ar]*ro|ruk\s*jao|reject|band\s*k[ar]*ro|rehne\s*de)\b/i.test(userText.trim())
    if (isYes || isNo) {
      const confirmId = s.awaitingConfirmTaskId
      s.awaitingConfirmTaskId = null
      s.history.push({ role: 'user', content: userText })
      try {
        await fetch(`${MAIN_APP}/api/tasks/${encodeURIComponent(confirmId)}/confirm`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approve: isYes }),
        })
      } catch {
        /* ignore */
      }
      const line = isYes ? 'Theek hai, aage badh raha hoon.' : 'Theek hai, rok diya.'
      s.history.push({ role: 'assistant', content: line })
      persistSession(s)
      turn.llmDoneAt = Date.now()
      const voice = await speak(line, s.settings.voice, s.settings.speed, s.settings.style, s.settings.language).catch(() => null)
      if (!turn.cancelled && voice && voice.audio.length > 0) {
        s.socket?.emit('aria:delta', { turnId: turn.id, delta: `${line} ` })
        turn.firstAudioAt = Date.now()
        emitState(s, VoiceState.SPEAKING, { turnId: turn.id, requestId: turn.requestId })
        s.socket?.emit('aria:audio', { turnId: turn.id, seq: turn.seq++, mime: voice.mime, b64: voice.audio.toString('base64') })
      }
      if (!turn.cancelled) endTurn(s, turn)
      return
    }
  }

  let screenContext = ''
  const asksAboutScreen =
    /\b(?:seen?\s+(?:my|the)\s+screen|see\s+(?:my|the)\s+screen|can\s+you\s+see|what(?:'s|'re|\s+is|\s+are)\s+(?:on\s+(?:my|the)\s+screen|visible|showing|open\s+right\s+now)|look(?:ing)?\s+at\s+(?:my|the)\s+screen|read\s+(?:my|the)\s+screen|describe\s+(?:my|the)\s+screen|check\s+(?:my|the)\s+screen|screen\s+(?:dekh|pe\s+kya|par\s+kya|kya\s+hai|dikh))\b/i.test(userText) &&
    !/\b(?:open|launch|click|type|write|close|scroll|drag|play|kholo|likho|band\s*k[ar]*o)\b/i.test(userText)
  if (asksAboutScreen) {
    emitState(s, VoiceState.THINKING, { turnId: turn.id, requestId: turn.requestId })
    screenContext = await fetchLiveScreenObservation(userText)
    if (turn.cancelled) return
  }

  const priorHistory = s.history.slice(-22)
  s.history.push({ role: 'user', content: userText })
  const messages: { role: 'assistant' | 'user'; content: string }[] = [
    {
      role: 'assistant',
      content: buildVoiceSystem({
        userName,
        memories: memories.slice(-14),
        devanagari: s.settings.language === 'hi',
        verbosity: s.settings.verbosity,
        style: s.settings.style,
        history: priorHistory,
        userText,
        screenContext,
      }),
    },
    ...s.history.slice(-22),
  ]

  /* ---- phase 1: her mind, streamed ---- */
  const extractor = new ReplyStream()
  let raw = ''
  let ttsChain: Promise<void> = Promise.resolve()
  let spokeAny = false

  const speakSentence = (chunk: string, emitText = true) => {
    if (turn.cancelled || !chunk) return
    if (!/[\p{L}\p{N}]/u.test(chunk)) return // skip punctuation-only chunks that 400 TTS
    s.lastSpokenText = `${s.lastSpokenText || ''} ${chunk}`.trim().slice(-600)
    s.lastSpokenAt = Date.now()
    turn.pendingTts.push(chunk)
    if (emitText) {
      s.socket?.emit('aria:delta', { turnId: turn.id, delta: `${chunk} ` })
    }
    // Start TTS synthesis IMMEDIATELY in parallel while keeping emission strictly ordered
    const ttsPromise = speak(
      chunk,
      s.settings.voice,
      s.settings.speed,
      s.settings.style,
      s.settings.language,
    ).catch((e) => {
      console.error('[voice] tts failed:', e instanceof Error ? e.message : e)
      return null
    })

    ttsChain = ttsChain.then(async () => {
      try {
        turn.pendingTts.shift()
        if (turn.cancelled) return
        const voice = await ttsPromise
        if (turn.cancelled) return
        if (voice && voice.audio.length > 0) {
          if (!turn.firstAudioAt) {
            turn.firstAudioAt = Date.now()
            turn.stats.ttsMs = turn.firstAudioAt - (turn.llmDoneAt || turn.firstAudioAt)
            emitState(s, VoiceState.SPEAKING, { turnId: turn.id, requestId: turn.requestId })
          }
          turn.stats.chars = (turn.stats.chars ?? 0) + chunk.length
          s.socket?.emit('aria:audio', {
            turnId: turn.id,
            seq: turn.seq++,
            mime: voice.mime,
            b64: voice.audio.toString('base64'),
          })
        }
      } catch (e) {
        console.error('[voice] ttsChain item error:', e instanceof Error ? e.message : e)
      }
    })
  }

  try {
    raw = await completeStream(
      messages,
      (token) => {
        if (turn.cancelled) return
        if (!turn.firstTokenAt) {
          turn.firstTokenAt = Date.now()
          turn.stats.firstTokenMs = turn.firstTokenAt - turn.beganAt
          emitState(s, VoiceState.THINKING, { turnId: turn.id, requestId: turn.requestId })
        }
        const sentences = extractor.push(token)
        const liveDelta = extractor.takeTextDelta()
        if (liveDelta) {
          s.socket?.emit('aria:delta', { turnId: turn.id, delta: liveDelta })
        }
        for (const sentence of sentences) {
          const spoken = sanitizeForSpeech(sentence)
          if (spoken) {
            spokeAny = true
            speakSentence(spoken, false)
          }
        }
      },
      turn.abortController.signal,
    )
  } catch {
    if (!turn.cancelled) {
      emitState(s, VoiceState.ERROR, { turnId: turn.id, requestId: turn.requestId })
      s.socket?.emit('service:error', { message: 'she lost her words for a moment' })
      endTurn(s, turn)
    }
    return
  }
  if (turn.cancelled) return
  if (!turn.firstTokenAt) {
    emitState(s, VoiceState.THINKING, { turnId: turn.id, requestId: turn.requestId })
  }
  turn.llmDoneAt = Date.now()
  turn.stats.llmMs = turn.llmDoneAt - turn.beganAt
  if (turn.cancelled) return

  // whatever the extractor held back gets said now
  const tail = extractor.flushTail()
  const finalDelta = extractor.takeTextDelta()
  if (finalDelta) {
    s.socket?.emit('aria:delta', { turnId: turn.id, delta: finalDelta })
  }
  if (tail) {
    const spoken = sanitizeForSpeech(tail)
    if (spoken) {
      spokeAny = true
      speakSentence(spoken, !finalDelta && !spokeAny)
    }
  }

  const parsed = parseReply(raw)
  const reply = parsed.reply || 'Hmm — say that once more?'
  // if the envelope streamed fine, the reply was already spoken; only speak
  // now when streaming never managed to open the envelope (plain answers)
  if (!spokeAny) {
    const spoken = sanitizeForSpeech(reply)
    for (const chunk of splitSentences(spoken)) speakSentence(chunk)
  }

  s.history.push({ role: 'assistant', content: reply })
  if (s.history.length > 30) s.history = s.history.slice(-30)

  for (const m of parsed.memories) addMemory(m)
  persistSession(s)

  if (parsed.intent === 'music' && parsed.music) {
    s.socket?.emit('music:command', {
      command: parsed.music.command,
      query: parsed.music.query,
      volume: parsed.music.volume,
    })
  }

  if (parsed.intent === 'task') {
    s.socket?.emit('work:queued', { text: userText })
    void queueWork(s, userText)
  }

  // wait for every breath she has queued, then give the floor back
  try {
    await ttsChain
  } catch {
    /* the chain never rejects - a failed breath is skipped */
  }
  if (turn.cancelled) return // a barge-in already closed this turn
  turn.stats.chunks = turn.seq
  endTurn(s, turn)
  console.log(
    `[voice] turn done: asr=${turn.stats.asrMs ?? 0}ms firstTok=${turn.stats.firstTokenMs ?? 0}ms firstAudio=${turn.stats.firstAudioMs ?? 0}ms total=${turn.stats.totalMs ?? 0}ms chunks=${turn.stats.chunks}`,
  )
}

/** Announce a background task update/completion naturally on the live call. */
async function announceOnCall(s: LiveSession, text: string) {
  const clean = sanitizeForSpeech(text)
  if (!clean || !s.socket?.connected) return
  s.history.push({ role: 'assistant', content: clean })
  if (s.history.length > 30) s.history = s.history.slice(-30)
  persistSession(s)
  if (s.active) {
    s.pendingAnnouncements.push(clean)
    return
  }
  await speakFixed(s, clean)
}

async function summarizeTaskForVoice(goal: string, rawOutcome: string, failed: boolean): Promise<string> {
  const clean = sanitizeForSpeech(rawOutcome).replace(/\s+/g, ' ').trim()
  if (clean && clean.length <= 165) {
    return failed ? `Ek issue aaya: ${clean}` : clean
  }
  try {
    const prompt = `Summarize this finished task outcome in 1-2 short natural spoken Hinglish/English sentences (max 35 words) for a voice call. No markdown, no bullet points, no "Sir".\nTask: ${goal.slice(0, 120)}\nStatus: ${failed ? 'failed' : 'completed'}\nOutcome: ${clean.slice(0, 900)}`
    const spoken = await complete(
      [
        { role: 'assistant', content: 'You are JARVIS, summarizing a completed laptop/project task concisely in natural spoken Hinglish/English.' },
        { role: 'user', content: prompt },
      ],
      AbortSignal.timeout(8000),
    )
    const result = sanitizeForSpeech(spoken)
    if (result) return result
  } catch {
    /* fallback below */
  }
  return clean.slice(0, 160) || (failed ? 'Kaam complete nahi ho paya.' : 'Kaam ho gaya hai.')
}

async function watchTaskForVoice(s: LiveSession, taskId: string, goal: string) {
  if (s.watchedTasks.has(taskId)) return
  s.watchedTasks.add(taskId)
  if (!s.activeTaskIds.includes(taskId)) s.activeTaskIds.push(taskId)
  let promptedConfirm = false
  let lastProgressMsg = ''
  const deadline = Date.now() + 8 * 60_000

  try {
    while (Date.now() < deadline && s.socket?.connected) {
      await new Promise((r) => setTimeout(r, 700))
      if (!s.socket?.connected) break
      const res = await fetch(`${MAIN_APP}/api/tasks/${encodeURIComponent(taskId)}`, {
        signal: AbortSignal.timeout(4000),
      }).catch(() => null)
      if (!res || !res.ok) continue

      const task = (await res.json().catch(() => null)) as {
        status?: string
        summary?: string | null
        error?: string | null
        approvalReason?: string
        steps?: { status?: string; description?: string; output?: string | null }[]
      } | null
      if (!task) continue

      const lastStep = task.steps?.length ? task.steps[task.steps.length - 1] : null
      if (lastStep?.description && lastStep.description !== lastProgressMsg) {
        lastProgressMsg = lastStep.description
        s.socket?.emit('work:progress', { taskId, text: lastProgressMsg, active: true })
      }

      if ((task.status === 'awaiting_confirmation' || task.status === 'awaiting_approval') && !promptedConfirm) {
        promptedConfirm = true
        s.awaitingConfirmTaskId = taskId
        const step = task.steps?.find((st) => st.status === 'awaiting_confirmation')
        const desc = (step?.description || task.approvalReason || 'yeh action run karna').slice(0, 90)
        s.socket?.emit('work:progress', { taskId, text: `Needs confirmation: ${desc}`, active: true })
        await announceOnCall(s, `Ek confirmation chahiye — ${desc}. Haan bolo toh kar doon?`)
        continue
      }

      if (task.status === 'running' && promptedConfirm) {
        promptedConfirm = false
        if (s.awaitingConfirmTaskId === taskId) s.awaitingConfirmTaskId = null
      }

      if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
        if (s.awaitingConfirmTaskId === taskId) s.awaitingConfirmTaskId = null
        if (task.status === 'cancelled') {
          s.socket?.emit('work:done', { taskId, status: 'cancelled' })
          break
        }
        const lastOut =
          task.summary ||
          task.error ||
          [...(task.steps ?? [])].reverse().find((st) => st.output)?.output ||
          ''
        const spokenSummary = await summarizeTaskForVoice(goal, lastOut, task.status === 'failed')
        await announceOnCall(s, spokenSummary)
        break
      }
    }
  } catch (err) {
    console.warn('[voice] watchTaskForVoice error:', err instanceof Error ? err.message : err)
  } finally {
    s.watchedTasks.delete(taskId)
    s.activeTaskIds = s.activeTaskIds.filter((id) => id !== taskId)
    if (s.awaitingConfirmTaskId === taskId) s.awaitingConfirmTaskId = null
    if (s.queuedTasks.length > 0 && s.watchedTasks.size === 0 && s.activeDispatchCount === 0 && s.socket?.connected) {
      const nextGoal = s.queuedTasks.shift()!
      s.socket?.emit('work:queued', { text: nextGoal })
      void queueWork(s, nextGoal)
    } else if (s.watchedTasks.size === 0 && s.activeDispatchCount === 0) {
      s.socket?.emit('work:done', { taskId, status: 'idle' })
    }
  }
}

function isWatchableTaskStatus(status?: string): boolean {
  return !status || ['running', 'queued', 'pending', 'awaiting_approval', 'awaiting_confirmation'].includes(status)
}

function isNonDesktopParallelTask(text: string): boolean {
  const low = text.toLowerCase()
  const nonGui = /\b(volume|awaaz|sound|mute|unmute|brightness|battery|cpu|ram|system\s+status|research|compare|search|summarize|media|pause|next\s+track|previous\s+track)\b/i.test(low)
  const touchesDesktop = /\b(open|launch|click|type|notepad|calculator|paint|vscode|antigravity|close\s+window|scroll|drag|kholo|likho)\b/i.test(low)
  return nonGui && !touchesDesktop
}

/** Real work asked mid-call executes in isolated lanes (parallel headless/research, chained desktop). */
async function queueWork(s: LiveSession, text: string) {
  const clean = text.trim()
  if (!clean) return

  // If a desktop task is currently running and this new request is another foreground GUI job,
  // either steer (when "instead") or chain in queuedTasks; headless/research runs concurrently!
  const currentTaskId = s.activeTaskIds[s.activeTaskIds.length - 1]
  if ((s.watchedTasks.size > 0 || s.activeDispatchCount > 0) && currentTaskId && !isNonDesktopParallelTask(clean)) {
    if (/\b(?:instead|ki\s+jagah|abhi\s+yeh|change\s+to)\b/i.test(clean)) {
      await fetch(`${MAIN_APP}/api/jarvis/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'steer', taskId: currentTaskId, instruction: clean }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {})
      s.socket?.emit('work:progress', { taskId: currentTaskId, text: `Adjusted: ${clean}`, active: true })
      return
    }
    s.queuedTasks.push(clean)
    s.socket?.emit('work:progress', { taskId: currentTaskId, text: `Queued next: ${clean}`, active: true })
    return
  }

  s.activeDispatchCount += 1
  s.socket?.emit('work:progress', { text: clean, active: true })
  let handedToWatcher = false
  try {
    const res = await fetch(`${MAIN_APP}/api/jarvis/dispatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: clean, preferPath: 'auto' }),
      signal: AbortSignal.timeout(95_000),
    })
    const data = (await res.json()) as {
      ok?: boolean
      path?: string
      taskId?: string
      status?: string
      summary?: string
      data?: { answerText?: string }
      requiresApproval?: boolean
      approvalReason?: string
      error?: string
    }
    if (data?.requiresApproval) {
      if (data.taskId) {
        s.awaitingConfirmTaskId = data.taskId
        if (!s.activeTaskIds.includes(data.taskId)) s.activeTaskIds.push(data.taskId)
      }
      await announceOnCall(s, `Confirmation chahiye: ${data.approvalReason || 'yeh action run karoon?'}`)
      return
    }
    // Background Skydive laptop-control task: watch real state and announce completion/next approval
    if (data?.taskId && isWatchableTaskStatus(data.status)) {
      handedToWatcher = true
      void watchTaskForVoice(s, data.taskId, clean)
      return
    }
    const rawOut = String(data?.data?.answerText || data?.summary || data?.error || '').trim()
    // Fast-path commands were already acknowledged in the voice turn; only speak failures or multi-step/research answers
    if (rawOut && (data?.path !== 'fast' || data?.ok === false)) {
      const spoken = await summarizeTaskForVoice(clean, rawOut, data?.ok === false)
      await announceOnCall(s, spoken)
    }
  } catch {
    /* task can be retried cleanly */
  } finally {
    s.activeDispatchCount = Math.max(0, s.activeDispatchCount - 1)
    if (!handedToWatcher && s.watchedTasks.size === 0 && s.activeDispatchCount === 0) {
      if (s.queuedTasks.length > 0 && s.socket?.connected) {
        const nextGoal = s.queuedTasks.shift()!
        s.socket?.emit('work:queued', { text: nextGoal })
        void queueWork(s, nextGoal)
      } else {
        s.socket?.emit('work:done', { status: 'idle' })
      }
    }
  }
}

/* ------------------------------- the socket ------------------------------ */

const httpServer = createServer((req, res) => {
  req.on('error', () => {})
  res.on('error', () => {})
  /* a plain HTTP mouth, for the main app's non-live speech (chat messages) */
  if (req.method === 'POST' && req.url === '/speak') {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 200_000) req.destroy()
    })
    req.on('end', () => {
      void (async () => {
        try {
          const body = JSON.parse(raw || '{}') as {
            text?: string
            voice?: string
            speed?: number
            style?: VoiceSettings['style']
            language?: VoiceSettings['language']
          }
          const text = String(body.text || '').trim()
          if (!text) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'text is required' }))
            return
          }
          const requested = typeof body.voice === 'string' && isKnownVoiceId(body.voice) ? body.voice : defaultVoice()
          const spoken = await speak(
            text,
            requested,
            clampSpeed(body.speed),
            body.style,
            body.language,
          )
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({ audio: spoken.audio.toString('base64'), mime: spoken.mime, voice: spoken.voice }),
          )
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({ error: e instanceof Error ? e.message.slice(0, 160) : 'voice failed' }),
          )
        }
      })()
    })
    return
  }

  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
    res.end(
      JSON.stringify({
        status: 'ok',
        service: 'jarvis-voice',
        port: PORT,
        voice: describeProvider(),
        devanagari: canSpeakDevanagari(),
        voices: availableVoices().map((v) => v.id),
      }),
    )
    return
  }
})
const io = new Server(httpServer, {
  cors: { origin: true },
  maxHttpBufferSize: 8 * 1024 * 1024,
  pingInterval: 25_000,
  pingTimeout: 20_000,
})

io.on('connection', (socket) => {
  let session: LiveSession | null = null
  let activeStream: { id: string; recognizer: StreamingRecognizer; lastPartial: string } | null = null
  const closeActiveStream = () => {
    if (activeStream) {
      activeStream.recognizer.cancel()
      activeStream = null
    }
  }

  socket.on('error', (err) => {
    console.warn('[jarvis-voice] socket error:', err instanceof Error ? err.message : err)
  })

  socket.on('session:start', async (p: SessionStartPayload) => {
    try {
      // her mouth may have changed since the last call (bridge up/down) - ask
      // the machine now, so the catalog the caller sees is never a guess
      await refreshVoiceCapability()
      const resumeId = typeof p?.sessionId === 'string' ? p.sessionId.slice(0, 64) : ''
      const existing = resumeId ? sessions.get(resumeId) : undefined
      if (existing) {
        existing.socket = socket
        session = existing
        existing.settings = sanitizeVoiceSettings(p?.settings ?? {}, existing.settings)
        socket.emit('session:ready', readyPayload(existing, true))
        emitState(existing, VoiceState.LISTENING)
        return
      }

      const persisted = resumeId ? stored[resumeId] : undefined
      const id = persisted ? resumeId : randomUUID()
      const s: LiveSession = {
        id,
        socket,
        state: VoiceState.LISTENING,
        history: persisted ? persisted.history.slice(-16) : [],
        settings: defaultSettings(p?.settings, persisted?.settings as VoiceSettings | undefined),
        conversationId: persisted?.conversationId,
        turnCount: 0,
        active: null,
        awaitingConfirmTaskId: null,
        pendingAnnouncements: [],
        watchedTasks: new Set<string>(),
        activeDispatchCount: 0,
        queuedTasks: [],
        activeTaskIds: [],
      }
      sessions.set(id, s)
      session = s
      socket.emit('session:ready', readyPayload(s, Boolean(persisted)))
      emitState(s, VoiceState.LISTENING)
      if (!persisted) {
        // first time in this room - she says hello, briefly
        void refreshUserName()
          .then(() => speakFixed(s, greetingLine()))
          .catch(() => {})
      }
    } catch (err) {
      console.error('[jarvis-voice] session:start error:', err)
    }
  })

  /** streaming live speech session start: opens Azure Speech WS immediately for word-by-word captions */
  socket.on('utterance:start', (p: { streamId?: string; language?: string }) => {
    const s = session
    if (!s) return
    closeActiveStream()
    const streamId = typeof p?.streamId === 'string' && p.streamId ? p.streamId.slice(0, 64) : randomUUID()
    const lang = typeof p?.language === 'string' ? p.language : s.settings.language || 'auto'
    const entry: { id: string; recognizer: StreamingRecognizer; lastPartial: string } = {
      id: streamId,
      lastPartial: '',
      recognizer: createStreamingRecognizer({
        language: lang,
        onPartial: (text) => {
          if (activeStream !== entry || !text) return
          if (s.active && !s.active.cancelled) return
          if (isLikelySelfEcho(text, s.lastSpokenText, s.lastSpokenAt)) return
          if (text === entry.lastPartial) return
          entry.lastPartial = text
          socket.emit('user:partial', { turnId: streamId, text })
        },
      }),
    }
    activeStream = entry
  })

  /** live 16kHz mono PCM chunk forwarded straight into the open recognizer stream */
  socket.on('utterance:chunk', (p: UtteranceChunkPayload) => {
    const s = session
    if (!s || !activeStream) return
    if (p?.streamId && p.streamId !== activeStream.id) return
    const raw = p?.pcm
    if (!raw) return
    let buf: Buffer | null = null
    if (Buffer.isBuffer(raw)) {
      buf = raw
    } else if (raw instanceof Uint8Array) {
      buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    } else if (raw instanceof ArrayBuffer) {
      buf = Buffer.from(raw)
    }
    if (buf && buf.length > 0) {
      activeStream.recognizer.pushPcm(buf)
    }
  })

  socket.on('utterance:cancel', (p?: { streamId?: string }) => {
    if (!p?.streamId || activeStream?.id === p.streamId) {
      closeActiveStream()
    }
  })

  /** interim recognition while they are still talking - never a turn */
  socket.on('utterance:partial', async (p: UtteranceEndPayload) => {
    const s = session
    if (!s || s.active) return // she is mid-reply; partials wait their turn
    if (typeof p?.text === 'string' && p.text.trim()) {
      socket.emit('user:partial', { text: p.text.trim() })
      return
    }
    const audio = String(p?.audio_b64 || '')
    if (!audio) return
    try {
      const text = await transcribe(audio, s.settings.language || 'auto')
      if (text && !s.active) socket.emit('user:partial', { text })
    } catch {
      /* interim words are a courtesy, never a promise */
    }
  })

  socket.on('utterance:end', async (p: UtteranceEndPayload) => {
    const s = session
    if (!s) return
    const streamEntry =
      activeStream && (!p?.streamId || activeStream.id === p.streamId) ? activeStream : null
    if (streamEntry) {
      activeStream = null
    } else {
      closeActiveStream()
    }

    cancelActive(s) // a new turn always takes the floor
    const turn = beginTurn(s)
    try {
      const audio = String(p?.audio_b64 || '')
      const asr0 = Date.now()
      const hint = typeof p?.text === 'string' ? p.text.trim() : ''
      let text = hint

      if (!text && streamEntry) {
        try {
          const streamRes = await streamEntry.recognizer.finish(2200)
          if (streamRes?.text) {
            text = streamRes.text
            console.info(
              `[voice-stt] stream(${streamRes.locale} conf=${streamRes.confidence.toFixed(2)}) ${Date.now() - asr0}ms: "${text}"`,
            )
          }
        } catch {
          /* fall through to REST transcription below */
        }
      } else {
        streamEntry?.recognizer.cancel()
      }

      // If streaming produced no high-confidence result (or short clip/legacy client), run REST fallback
      if (!text && audio && (p?.durationMs ?? 1000) >= 350) {
        try {
          text = await transcribe(audio, s.settings.language || 'auto')
        } catch (err) {
          console.error('[voice] transcribe error:', err)
        }
      }
      if (text && !hint && isLikelySelfEcho(text, s.lastSpokenText, s.lastSpokenAt)) {
        console.info(`[voice] dropped acoustic self-echo: "${text}"`)
        text = ''
      }
      turn.stats.asrMs = Date.now() - asr0
      console.log(`[voice] user speech: "${text || '(no words detected)'}" (${turn.stats.asrMs}ms)`)
      if (turn.cancelled) return
      if (!text) {
        emitState(s, VoiceState.LISTENING, { turnId: turn.id, requestId: turn.requestId })
        socket.emit('heard:nothing', { turnId: turn.id })
        endTurn(s, turn)
        return
      }
      socket.emit('user:transcript', { turnId: turn.id, text })
      if (text.length >= 16) {
        void fetch(`${MAIN_APP}/api/builder/lessons`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'learn_from_talk',
            userMessage: text,
            history: s.history.slice(-4),
          }),
          signal: AbortSignal.timeout(1800),
        }).catch(() => {})
      }
      emitState(s, VoiceState.PROCESSING, { turnId: turn.id, requestId: turn.requestId })
      await runReply(s, turn, text)
    } catch (err) {
      console.error('[jarvis-voice] utterance:end error:', err)
      if (!turn.cancelled && !turn.ended) {
        emitState(s, VoiceState.ERROR, { turnId: turn.id, requestId: turn.requestId })
        endTurn(s, turn)
      }
    }
  })

  socket.on('text:message', async (p: { text?: string }) => {
    const s = session
    if (!s) return
    const text = String(p?.text || '').slice(0, 2000).trim()
    if (!text) return
    if (text.length >= 16) {
      void fetch(`${MAIN_APP}/api/builder/lessons`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'learn_from_talk',
          userMessage: text,
          history: s.history.slice(-4),
        }),
        signal: AbortSignal.timeout(1800),
      }).catch(() => {})
    }
    cancelActive(s)
    const turn = beginTurn(s)
    try {
      emitState(s, VoiceState.PROCESSING, { turnId: turn.id, requestId: turn.requestId })
      await runReply(s, turn, text)
    } catch (err) {
      console.error('[jarvis-voice] text:message error:', err)
      if (!turn.cancelled && !turn.ended) {
        emitState(s, VoiceState.ERROR, { turnId: turn.id, requestId: turn.requestId })
        endTurn(s, turn)
      }
    }
  })

  socket.on('barge-in', (p?: { requestId?: string }) => {
    const s = session
    if (s) handleBargeIn(s, p?.requestId)
  })

  socket.on('user:interrupt', () => {
    const s = session
    if (s) handleBargeIn(s)
  })

  socket.on('settings:update', (p: SettingsUpdatePayload) => {
    const s = session
    if (!s) return
    s.settings = sanitizeVoiceSettings(p ?? {}, s.settings)
    persistSession(s)
    // endSilenceMs, barge and vadSensitivity live client-side; hers are the ones that speak
  })

  socket.on('session:end', () => {
    closeActiveStream()
    const s = session
    if (!s) return
    cancelActive(s)
    persistSession(s)
    sessions.delete(s.id)
    session = null
  })

  socket.on('disconnect', () => {
    closeActiveStream()
    const s = session
    if (!s) return
    cancelActive(s)
    s.socket = null
    persistSession(s)
    // she stays findable for half an hour in case the line drops and comes back
    setTimeout(() => {
      if (s.socket === null && sessions.get(s.id) === s) sessions.delete(s.id)
    }, 30 * 60 * 1000)
    session = null
  })
})

process.on('unhandledRejection', (reason) => {
  console.error('[jarvis-voice] unhandledRejection:', reason instanceof Error ? reason.stack || reason.message : reason)
})
process.on('uncaughtException', (err) => {
  console.error('[jarvis-voice] uncaughtException:', err instanceof Error ? err.stack || err.message : err)
})
httpServer.on('error', (err) => {
  console.error('[jarvis-voice] httpServer error:', err instanceof Error ? err.message : err)
})

void initVoices()
  .then(() => {
    httpServer.listen(PORT, () => {
      console.log(`[jarvis-voice] listening on :${PORT}`)
      console.log(`[jarvis-voice] voice: ${describeProvider()}`)
      console.log(`[jarvis-voice] voices: ${availableVoices().map((v) => v.id).join(', ')}`)
      // Pre-warm Azure TLS pool silently in background (do not force-load Piper until needed)
      void warmAzure()
    })
  })
  .catch((err) => {
    console.error('[jarvis-voice] startup error:', err)
  })
