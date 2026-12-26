/* ------------------------------------------------------------------------
   ARIA LIVE VOICE - the wire protocol between the browser and her voice
   service (mini-services/voice, socket.io on port 3001).

   One rule above all: every event that belongs to a turn carries its
   turnId, so a barge-in can safely discard anything still in flight.
------------------------------------------------------------------------- */

/** The voices the local TTS engine delivers cleanly. The server sends the live
 *  catalog in session:ready; this is the offline default and the labels. */
export const VOICES: { id: string; label: string; note: string }[] = [
  { id: 'jarvis', label: 'JARVIS — British Neural (Alan)', note: 'JARVIS default' },
  { id: 'jarvis-calm', label: 'JARVIS — Calm British', note: 'calm' },
  { id: 'prabhat', label: 'Prabhat — Indian English Male', note: 'Indian English' },
  { id: 'madhur', label: 'Madhur — Hindi Male', note: 'Hindi' },
  { id: 'neerja', label: 'Neerja — Indian English Female', note: 'female' },
  { id: 'swara', label: 'Swara — Hindi Female', note: 'Hindi female' },
]

export type BargeLevel = 'instant' | 'balanced' | 'careful'
export type SpeakStyle = 'general' | 'friendly' | 'calm' | 'cheerful' | 'empathetic'
export type VoiceLanguage = 'auto' | 'en' | 'hi'
export type Verbosity = 'brief' | 'natural' | 'detailed'

export interface LiveVoiceSettings {
  voice: string
  speed: number
  /** how she sounds: warm, calm, cheerful, ... */
  style: SpeakStyle
  /** follow the user's language, or pin English / Hindi */
  language: VoiceLanguage
  /** how long her answers are */
  verbosity: Verbosity
  /** ms of quiet before she decides you finished your thought */
  endSilenceMs: number
  /** how easily you can cut in while she is speaking */
  barge: BargeLevel
  /** Silero speech-start probability threshold (0.5..0.95). Higher =
   *  stricter: more noise rejected, soft speech needs to be clearer. */
  vadSensitivity: number
  /** preferred microphone device (empty = system default) */
  micDeviceId: string
}

export const DEFAULT_LIVE_SETTINGS: LiveVoiceSettings = {
  voice: 'jarvis',
  speed: 1,
  style: 'calm',
  language: 'auto',
  verbosity: 'natural',
  endSilenceMs: 650,
  barge: 'balanced',
  vadSensitivity: 0.5,
  micDeviceId: '',
}

/** what the voice engine told us it can actually do */
export interface VoiceCapability {
  provider: string
  /** her mouth can pronounce Devanagari (a native Hindi voice is active) */
  devanagari: boolean
  voices: { id: string; label: string; locale: string; note: string }[]
}

/** how much stricter speech detection becomes while she is speaking,
 *  so her own voice leaking into the mic never reads as barge-in */
export const BARGE_PROFILES: Record<BargeLevel, { thresholdBoost: number; sustainMs: number }> = {
  instant: { thresholdBoost: 0.05, sustainMs: 240 },
  balanced: { thresholdBoost: 0.11, sustainMs: 380 },
  careful: { thresholdBoost: 0.2, sustainMs: 520 },
}

/** end-of-turn latency (ms) reported for the reply she gave */
export interface TurnStats {
  asrMs?: number
  /** from end-of-turn to the first generated token */
  llmMs?: number
  firstTokenMs?: number
  /** from the first generated token to the first audio chunk emitted */
  ttsMs?: number
  /** from end-of-turn to the first audio chunk emitted */
  firstAudioMs?: number
  totalMs?: number
  chars?: number
  chunks?: number
}

/* ------------------------------- voice states ---------------------------- */

/**
 * All 13 voice states the system can be in.
 * Server emits 'voice:state' to push state changes to the client.
 */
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

/** Server → Client: pipeline state change */
export interface VoiceStateChange {
  state: VoiceState
  turnId?: string
  requestId?: string
}

/** Server → Client: barge-in acknowledged */
export interface InterruptAck {
  requestId: string
  state?: VoiceState
}

/** Client → Server: user speaking while Aria is speaking */
export interface BargeInPayload {
  requestId?: string
}

/* ------------------------------- wire types ------------------------------ */

export interface SessionReady {
  sessionId: string
  /** true when this session already had earlier talks (resume) */
  resumed: boolean
  state?: VoiceState
  voice?: VoiceCapability
  settings?: Partial<LiveVoiceSettings>
}

export interface TurnStart {
  turnId: string
  requestId?: string
  state?: VoiceState
}

export interface UserTranscript {
  turnId: string
  text: string
  state?: VoiceState
}

/** interim recognition while you are still speaking (streaming captions) */
export interface UserPartial {
  turnId?: string
  text: string
}

export interface AriaDelta {
  turnId: string
  delta: string
  state?: VoiceState
}

export interface AriaAudio {
  turnId: string
  seq: number
  mime: string
  /** base64 WAV */
  b64: string
  state?: VoiceState
}

export interface AriaTurnEnd {
  turnId: string
  requestId?: string
  stats: TurnStats
  interrupted?: boolean
  state?: VoiceState
}

export interface HeardNothing {
  turnId: string
  state?: VoiceState
}

export interface WorkQueued {
  text: string
}

export interface ServiceError {
  message: string
  state?: VoiceState
}

/** her verdict on a music command, executed by the in-app player */
export interface MusicCommand {
  command:
    | 'play_search'
    | 'pause'
    | 'resume'
    | 'toggle'
    | 'next'
    | 'previous'
    | 'stop'
    | 'volume_up'
    | 'volume_down'
    | 'volume_set'
    | 'mute'
    | 'unmute'
    | 'seek_forward'
    | 'seek_back'
    | 'status'
  /** for play_search: what to search and play; for volume_set: 0..100 */
  query?: string
  volume?: number
  note?: string
}

/** client -> server payloads */
export interface UtteranceEndPayload {
  audio_b64: string
  durationMs: number
  text?: string
  streamId?: string
}

export interface UtteranceStartPayload {
  streamId: string
  language?: VoiceLanguage
}

export interface UtteranceChunkPayload {
  streamId: string
  seq: number
  pcm: ArrayBuffer
}

export interface UtteranceCancelPayload {
  streamId: string
}

export interface UtterancePartialPayload {
  audio_b64: string
  durationMs: number
  text?: string
}

export interface SettingsUpdatePayload {
  voice?: string
  speed?: number
  style?: SpeakStyle
  language?: VoiceLanguage
  verbosity?: Verbosity
  endSilenceMs?: number
  barge?: string
}

/* --------------------------- typed socket helpers ------------------------- */

/** The phases her user sees while a live session is open. */
export type LivePhase =
  | 'idle'
  | 'connecting'
  | 'listening' // she is quiet and hearing you
  | 'user' // you are speaking (still collecting)
  | 'thinking' // she is forming her words
  | 'speaking' // her voice is playing
  | 'interrupted' // you cut in - a brief beat, then listening
  | 'muted' // microphone off (connection still alive)
  | 'reconnecting' // the line dropped; she is finding her way back
  | 'error' // microphone or connection trouble
  | 'speech_detected'
  | 'processing'
  | 'researching'
  | 'executing_tool'
  | 'cancelling'

export const PHASE_TEXT: Record<LivePhase, string> = {
  idle: 'idle',
  connecting: 'connecting',
  listening: 'listening',
  user: 'hearing you',
  thinking: 'thinking',
  speaking: 'speaking',
  interrupted: 'yes - go ahead',
  muted: 'mic off',
  reconnecting: 'reconnecting',
  error: 'connection trouble',
  speech_detected: 'hearing you',
  processing: 'processing',
  researching: 'researching',
  executing_tool: 'working on it',
  cancelling: 'cancelling',
}

export interface LiveTimings {
  /** end-of-turn emit -> first audio sample actually playing (client measured) */
  firstAudioMs?: number
  /** you cut in -> her voice fully silenced (client measured) */
  interruptMs?: number
  /** how long she waited before deciding you were done (client measured) */
  endOfTurnMs?: number
}

export interface LiveLogLine {
  who: 'you' | 'aria'
  text: string
  interrupted?: boolean
}

/* ------------------------------ diagnostics ------------------------------ */

/** which engine is actually guarding JARVIS ears right now */
export type VadMode = 'silero' | 'off'

/** a live look at her hearing, for the diagnostics panel */
export interface VoiceDiagnostics {
  mode: VadMode
  /** Silero speech probability of the last frame (0..1), -1 when unknown */
  speechProb: number
  /** rolling noise floor in dBFS */
  noiseFloorDb: number
  /** current mic level in dBFS */
  micDb: number
  /** sample rate the VAD context runs at */
  sampleRate: number
  /** how often speech start fired since the session opened */
  speechStarts: number
  /** how often a start was retracted (too short / misfire) */
  misfires: number
  /** partial transcripts requested this utterance */
  partials: number
  /** audio constraints the browser actually granted */
  aec: boolean
  ns: boolean
  agc: boolean
  /** her own playback active right now */
  sheIsSpeaking: boolean
  lastEvent: string
  lastEventAt: number
}
