'use client'

/* ------------------------------------------------------------------------
   ARIA LIVE - the real-time voice engine, rebuilt around Silero VAD.

   A neural voice-activity detector (Silero, ONNX in an AudioWorklet)
   guards her ears: it tells speech from fan hum, traffic and keyboard
   clatter with a probability, not a volume guess. The microphone stays
   open for the whole session; she hears you start, hears you finish,
   and can be cut off mid-word. Her voice arrives as ordered audio
   chunks over socket.io and plays the moment they land.

   Fallback: if the WASM model cannot load (old browser, blocked WASM),
   an energy-based VAD with an adaptive noise floor keeps the room
   alive - honestly marked as such in diagnostics.

   The engine is a plain class so none of the audio plumbing re-renders
   React; the hook below is a thin, stable shell around it.
------------------------------------------------------------------------- */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { io, type Socket } from 'socket.io-client'
import {
  BARGE_PROFILES,
  DEFAULT_LIVE_SETTINGS,
  PHASE_TEXT,
  VoiceState,
  type AriaAudio,
  type AriaDelta,
  type AriaTurnEnd,
  type BargeInPayload,
  type HeardNothing,
  type InterruptAck,
  type LiveLogLine,
  type LivePhase,
  type LiveTimings,
  type LiveVoiceSettings,
  type MusicCommand,
  type SessionReady,
  type ServiceError,
  type TurnStart,
  type TurnStats,
  type UserPartial,
  type UserTranscript,
  type UtteranceEndPayload,
  type VoiceCapability,
  type VoiceDiagnostics,
  type VoiceStateChange,
  type WorkQueued,
} from './protocol'

/* ------------------------------ audio helpers --------------------------- */

/** Encode Float32 mono samples at `sampleRate` as a 16-bit PCM WAV file. */
function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const padSamples = Math.round(sampleRate * 0.1) // 100ms clean silence padding prevents clipping edge syllables
  const totalSamples = samples.length + padSamples * 2
  const buffer = new ArrayBuffer(44 + totalSamples * 2)
  const view = new DataView(buffer)
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + totalSamples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, totalSamples * 2, true)

  const filtered = new Float32Array(samples.length)
  let prevX = 0
  let prevY = 0
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]
    const y = 0.985 * (prevY + x - prevX)
    prevX = x
    prevY = y
    filtered[i] = y
    const a = Math.abs(y)
    if (a > peak) peak = a
  }
  // Avoid amplifying faint background room noise (only lift genuine speech peaks)
  const gain = peak > 0.025 && peak < 0.5 ? Math.min(3.2, 0.65 / peak) : 1
  let o = 44 + padSamples * 2
  for (let i = 0; i < filtered.length; i++) {
    const s = Math.max(-1, Math.min(1, filtered[i] * gain))
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    o += 2
  }
  return buffer
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** RMS of a frame in dBFS */
function rmsDb(block: Float32Array): number {
  let sum = 0
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i]
  const rms = Math.sqrt(sum / block.length)
  return 20 * Math.log10(rms + 1e-7)
}

/* ------------------------- minimal Silero VAD types ---------------------- */

/** Only the surface of @ricky0123/vad-web the engine uses. */
interface SileroVAD {
  listening: boolean
  errored: string | null
  start: () => Promise<void>
  pause: () => Promise<void>
  destroy: () => Promise<void>
  setOptions: (update: {
    positiveSpeechThreshold?: number
    negativeSpeechThreshold?: number
    redemptionMs?: number
    preSpeechPadMs?: number
    minSpeechMs?: number
    submitUserSpeechOnPause?: boolean
  }) => void
}

/* ------------------------------ the engine ------------------------------- */

export interface EngineSnapshot {
  phase: LivePhase
  voiceState: VoiceState
  connected: boolean
  muted: boolean
  micDenied: boolean
  error: string | null
  userText: string
  partialText: string
  ariaText: string
  log: LiveLogLine[]
  stats: TurnStats | null
  timings: LiveTimings
  settings: LiveVoiceSettings
  sessionId: string | null
  diag: VoiceDiagnostics
  capability: VoiceCapability | null
  workActive: boolean
  workText: string
}

function voiceStateToPhase(state: VoiceState, muted: boolean): LivePhase {
  switch (state) {
    case VoiceState.IDLE:
      return 'idle'
    case VoiceState.CONNECTING:
      return 'connecting'
    case VoiceState.LISTENING:
      return muted ? 'muted' : 'listening'
    case VoiceState.SPEECH_DETECTED:
      return 'user'
    case VoiceState.PROCESSING:
      return 'processing'
    case VoiceState.THINKING:
      return 'thinking'
    case VoiceState.RESEARCHING:
      return 'researching'
    case VoiceState.EXECUTING_TOOL:
      return 'executing_tool'
    case VoiceState.SPEAKING:
      return 'speaking'
    case VoiceState.INTERRUPTED:
      return 'interrupted'
    case VoiceState.CANCELLING:
      return 'cancelling'
    case VoiceState.RECONNECTING:
      return 'reconnecting'
    case VoiceState.ERROR:
      return 'error'
  }
}

interface EngineCallbacks {
  onSnapshot: (patch: Partial<EngineSnapshot>) => void
  onMusic: (cmd: MusicCommand) => void
}

const PRE_ROLL_MS = 560 // pre-speech padding kept by Silero VAD
const STREAM_PREROLL_SAMPLES = 6400 // ~400ms ring buffer sent as stream head
const STREAM_CHUNK_SAMPLES = 1920 // ~120ms PCM slice per Socket.IO emit
const MIN_UTTERANCE_MS = 240 // a breath is not a sentence
const MAX_UTTERANCE_MS = 25_000 // cap runaway utterances
const WATCHDOG_MS = 10_000 // session health check cadence
const MAX_RECONNECT_ATTEMPTS = 5
const RECONNECT_BASE_DELAY_MS = 1000

const EMPTY_DIAG: VoiceDiagnostics = {
  mode: 'off',
  speechProb: -1,
  noiseFloorDb: -60,
  micDb: -60,
  sampleRate: 0,
  speechStarts: 0,
  misfires: 0,
  partials: 0,
  aec: false,
  ns: false,
  agc: false,
  sheIsSpeaking: false,
  lastEvent: 'engine created',
  lastEventAt: 0,
}

export class AriaLiveEngine {
  private cb: EngineCallbacks
  private socket: Socket | null = null
  private stream: MediaStream | null = null
  private vad: SileroVAD | null = null

  /* --- playback --- */
  private playCtx: AudioContext | null = null
  private master: GainNode | null = null
  private playAnalyser: AnalyserNode | null = null
  private playProbe: Float32Array<ArrayBuffer> | null = null
  private queue = new Map<number, AudioBuffer>()
  private playTurn: string | null = null
  private nextSeq = 0
  private current: AudioBufferSourceNode | null = null

  /* --- VAD state (Silero authoritative) --- */
  private mutedFlag = false
  private micDeniedFlag = false
  private floorDb = -50
  private voiceActive = false
  private speechStartedWhileBusy = false
  private lastPlaybackEndedAt = 0
  private utteranceStart = 0
  private lastVoiceAt = 0
  private speechSince = 0

  /* --- real-time PCM streaming for live word-by-word captions --- */
  private preRollFrames: Float32Array[] = []
  private preRollSamples = 0
  private activeStreamId: string | null = null
  private streamSeq = 0
  private chunkQueue: Float32Array[] = []
  private chunkSamples = 0
  private hpPrevX = 0
  private hpPrevY = 0

  /* --- session state --- */
  phase: LivePhase = 'idle'
  voiceState: VoiceState = VoiceState.IDLE
  connected = false
  error: string | null = null
  userText = ''
  partialText = ''
  ariaText = ''
  workActive = false
  workText = ''
  log: LiveLogLine[] = []
  stats: TurnStats | null = null
  timings: LiveTimings = {}
  settings: LiveVoiceSettings = { ...DEFAULT_LIVE_SETTINGS }
  sessionId: string | null = null
  diag: VoiceDiagnostics = { ...EMPTY_DIAG }
  capability: VoiceCapability | null = null
  private activeTurn: string | null = null
  private activeRequestId: string | null = null
  private turnStartedAt = 0
  private turnDone = false
  private firstAudioAt = 0
  private deltaBuffer = ''
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private flashTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private micLevelSmoothed = 0
  private speakLevelSmoothed = 0
  private speakWave: number[] = new Array(48).fill(0)
  private decodingCount = 0
  private stopped = true
  private starting = false
  /** every start()/stop() bumps this; stale async flows abort on mismatch */
  private epoch = 0

  constructor(cb: EngineCallbacks) {
    this.cb = cb
  }

  /* ------------------------------ lifecycle ------------------------------ */

  async start(settings: LiveVoiceSettings): Promise<void> {
    if (this.starting) return
    this.starting = true
    const myEpoch = ++this.epoch
    this.stopped = false
    this.settings = { ...settings }
    this.error = null
    this.reconnectAttempts = 0
    /** still the live lifecycle? stale flows quietly give up */
    const alive = () => this.epoch === myEpoch && !this.stopped
    this.setVoiceState(VoiceState.CONNECTING)
    this.markEvent('session opening')

    /* ---- her voice needs a context born from the user's gesture ---- */
    try {
      this.playCtx = new AudioContext()
      await this.playCtx.resume().catch(() => undefined)
      if (!alive()) return
      this.master = this.playCtx.createGain()
      this.playAnalyser = this.playCtx.createAnalyser()
      this.playAnalyser.fftSize = 512
      this.playProbe = new Float32Array(this.playAnalyser.fftSize)
      this.master.connect(this.playAnalyser)
      this.playAnalyser.connect(this.playCtx.destination)
    } catch {
      if (alive()) this.push({ phase: 'error', error: 'audio playback unavailable' })
    }

    /* ---- the microphone: one continuous tap for the whole session ---- */
    const granted = await this.openMic()
    if (!alive()) return
    if (granted) {
      await this.startVad()
      if (!alive()) return
    }

    /* ---- single authoritative capture & transport ---- */
    this.connectSocket()

    /* ---- captions flush on a quiet rhythm ---- */
    this.flushTimer = setInterval(() => this.flushDelta(), 120)

    /* ---- session health ---- */
    this.watchdogTimer = setInterval(() => this.watchdog(), WATCHDOG_MS)

    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      navigator.mediaDevices.addEventListener?.('devicechange', this.onDeviceChange)
    }

    this.starting = false
    if (this.micDeniedFlag) {
      // the room is alive: JARVIS speaks, they can type - only the mic is missing
      this.push({ error: 'Allow the microphone, or type below — JARVIS can still speak.' })
    }
  }

  /** ask the browser for the microphone with every cleaning it offers */
  private async openMic(): Promise<boolean> {
    const audio: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    }
    if (this.settings.micDeviceId) {
      try {
        audio.deviceId = { exact: this.settings.micDeviceId }
      } catch {
        /* older browsers take the plain string form */
        audio.deviceId = this.settings.micDeviceId
      }
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio })
    } catch {
      // one retry without the device pin (the device may have vanished)
      if (this.settings.micDeviceId) {
        this.settings.micDeviceId = ''
        try {
          this.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
          })
        } catch {
          this.stream = null
        }
      } else {
        this.stream = null
      }
    }
    if (!this.stream) {
      this.micDeniedFlag = true
      this.markEvent('microphone unavailable')
      // the room stays open - she can still speak and they can type
      this.push({ error: 'microphone unavailable - allow it in the browser, or type to her below' })
      return false
    }
    // what did the browser actually grant? (constraints may be silently ignored)
    const track = this.stream.getAudioTracks()[0]
    const st = track?.getSettings?.() ?? {}
    this.diag = {
      ...this.diag,
      aec: st.echoCancellation !== false,
      ns: st.noiseSuppression !== false,
      agc: st.autoGainControl !== false,
      sampleRate: st.sampleRate ?? 0,
    }
    track?.addEventListener('ended', () => {
      if (!this.stopped) {
        this.markEvent('microphone device lost')
        void this.recoverMic()
      }
    })
    this.micDeniedFlag = false
    this.markEvent('microphone open')
    return true
  }

  /** the microphone died mid-session (device pulled, sleep): get it back */
  private async recoverMic(): Promise<void> {
    if (this.stopped) return
    this.closeMic()
    const ok = await this.openMic()
    if (!ok) {
      this.markEvent('microphone recovery failed')
      this.push({ error: 'the microphone went away - plug it back in and reopen the call' })
      return
    }
    await this.startVad()
    this.markEvent('microphone recovered')
  }

  private closeMic() {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
  }

  /* ------------------------------ the VAD ------------------------------ */

  private thresholdFor(sheIsBusy: boolean): { pos: number; neg: number; minSpeech: number; redemptionMs: number } {
    const base = Math.min(0.95, Math.max(0.35, this.settings.vadSensitivity))
    const profile = BARGE_PROFILES[this.settings.barge]
    const pos = sheIsBusy ? Math.min(0.97, base + profile.thresholdBoost) : base
    return {
      pos,
      neg: Math.max(0.18, pos - 0.15),
      minSpeech: sheIsBusy ? profile.sustainMs : 180,
      // higher redemptionMs (= more redemptionFrames) reduces false cutoffs on pauses
      redemptionMs: Math.max(380, this.settings.endSilenceMs + 80),
    }
  }

  private async startVad(): Promise<void> {
    if (!this.stream) return
    this.teardownVad()

    /* ---- first choice: Silero v5, falling back to legacy if needed ---- */
    try {
      const mod = await import('@ricky0123/vad-web')
      const t = this.thresholdFor(this.sheIsBusy())
      const stream = this.stream
      const vadOpts = {
        baseAssetPath: '/vad/',
        onnxWASMBasePath: '/vad/ort/',
        startOnLoad: false,
        submitUserSpeechOnPause: true,
        positiveSpeechThreshold: t.pos,
        negativeSpeechThreshold: t.neg,
        preSpeechPadMs: PRE_ROLL_MS,
        redemptionMs: t.redemptionMs,
        minSpeechMs: t.minSpeech,
        // one continuous microphone session: pausing mutes the tracks,
        // it never tears the mic down - resume re-enables the same stream
        getStream: async () => {
          if (!stream || stream.getAudioTracks().length === 0) throw new Error('microphone unavailable')
          return stream
        },
        pauseStream: async (s: MediaStream) => {
          s.getAudioTracks().forEach((track) => {
            track.enabled = false
          })
        },
        resumeStream: async (s: MediaStream) => {
          s.getAudioTracks().forEach((track) => {
            track.enabled = true
          })
          return s
        },
        onFrameProcessed: (probs: { isSpeech: number | boolean; notSpeech: number; speech?: number }, frame: Float32Array) =>
          this.onVadFrame(probs, frame),
        onSpeechStart: () => void this.onSpeechStart(),
        onSpeechEnd: (audio: Float32Array) => void this.onSpeechEnd(audio),
        onVADMisfire: () => void this.onVadMisfire(),
      }
      let vad: unknown
      try {
        vad = await mod.MicVAD.new({ ...vadOpts, model: 'v5' })
      } catch {
        vad = await mod.MicVAD.new({ ...vadOpts, model: 'legacy' })
      }
      this.vad = vad as unknown as SileroVAD
      this.diag = {
        ...this.diag,
        mode: 'silero',
        sampleRate: 16000,
        speechProb: -1,
      }
      await this.vad.start()
      this.markEvent('silero VAD listening')
      this.push({ diag: { ...this.diag } })
      return
    } catch (e) {
      const msg = e instanceof Error ? e.message.slice(0, 80) : 'unknown'
      this.diag = { ...this.diag, mode: 'off' }
      this.markEvent(`silero VAD unavailable (${msg})`)
      this.setVoiceState(VoiceState.ERROR)
      this.push({ diag: { ...this.diag }, error: `Voice activity detector failed to initialize (${msg}).` })
    }
  }

  private teardownVad() {
    if (this.vad) {
      try {
        void this.vad.destroy()
      } catch {
        /* already gone */
      }
      this.vad = null
    }
    this.resetVadState()
  }

  private sheIsBusy(): boolean {
    return (
      this.voiceState === VoiceState.SPEAKING ||
      this.voiceState === VoiceState.THINKING ||
      this.voiceState === VoiceState.PROCESSING ||
      this.phase === 'thinking' ||
      this.phase === 'speaking' ||
      this.phase === 'processing' ||
      Boolean(this.current) ||
      this.queue.size > 0 ||
      Date.now() < this.lastPlaybackEndedAt + 700
    )
  }

  /** tighten the gate while her own voice is in the air or right after playback stops */
  private applyBargeThreshold() {
    if (!this.vad) return
    const busy = this.sheIsBusy()
    const t = this.thresholdFor(busy)
    this.vad.setOptions({
      positiveSpeechThreshold: busy ? Math.min(0.95, t.pos + 0.08) : t.pos,
      negativeSpeechThreshold: t.neg,
      minSpeechMs: busy ? Math.max(420, t.minSpeech) : t.minSpeech,
      redemptionMs: t.redemptionMs,
    })
  }

  /* ---------------------- Silero callbacks (16 kHz) ---------------------- */

  private onVadFrame(probs: { isSpeech: number | boolean; notSpeech: number; speech?: number }, frame: Float32Array) {
    if (this.stopped || this.mutedFlag) return
    const p = typeof probs.speech === 'number' ? probs.speech : Number(probs.isSpeech)
    if (Number.isFinite(p)) this.diag.speechProb = p
    const isSpeechFrame =
      typeof probs.isSpeech === 'boolean' ? probs.isSpeech : p >= this.thresholdFor(this.sheIsBusy()).neg
    // level + noise floor metering from the 16 kHz frames
    const db = rmsDb(frame)
    this.diag.micDb = db
    this.micLevelSmoothed = this.micLevelSmoothed * 0.82 + Math.min(1, Math.pow(10, db / 20) * 14) * 0.18
    // the noise floor follows the quiet parts only, never the speech itself
    if (!isSpeechFrame) {
      this.floorDb = this.floorDb * 0.98 + db * 0.02
      this.diag.noiseFloorDb = this.floorDb
    }
    if (this.voiceActive && this.activeStreamId) {
      this.enqueueStreamFrame(frame)
    } else {
      this.pushPreRollFrame(frame)
    }
    if (this.voiceActive && performance.now() - this.utteranceStart > MAX_UTTERANCE_MS) {
      this.forceEndUtterance()
    }
    if (isSpeechFrame) this.lastVoiceAt = performance.now()
  }

  private pushPreRollFrame(frame: Float32Array) {
    this.preRollFrames.push(frame.slice())
    this.preRollSamples += frame.length
    while (this.preRollFrames.length > 1 && this.preRollSamples - this.preRollFrames[0].length > STREAM_PREROLL_SAMPLES) {
      const dropped = this.preRollFrames.shift()
      if (dropped) this.preRollSamples -= dropped.length
    }
  }

  private enqueueStreamFrame(frame: Float32Array) {
    this.chunkQueue.push(frame.slice())
    this.chunkSamples += frame.length
    if (this.chunkSamples >= STREAM_CHUNK_SAMPLES) {
      this.flushStreamChunks()
    }
  }

  private flushStreamChunks() {
    if (!this.activeStreamId || !this.socket || !this.connected || this.chunkSamples === 0) {
      this.chunkQueue.length = 0
      this.chunkSamples = 0
      return
    }
    const pcm = new Int16Array(this.chunkSamples)
    let off = 0
    for (const seg of this.chunkQueue) {
      for (let i = 0; i < seg.length; i++) {
        const x = seg[i]
        const y = 0.985 * (this.hpPrevY + x - this.hpPrevX)
        this.hpPrevX = x
        this.hpPrevY = y
        const clamped = Math.max(-1, Math.min(1, y))
        pcm[off++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
      }
    }
    this.chunkQueue.length = 0
    this.chunkSamples = 0
    this.socket.emit('utterance:chunk', {
      streamId: this.activeStreamId,
      seq: this.streamSeq++,
      pcm: pcm.buffer,
    })
  }

  private cancelUtteranceStream() {
    const id = this.activeStreamId
    this.activeStreamId = null
    this.chunkQueue.length = 0
    this.chunkSamples = 0
    if (id && this.socket && this.connected) {
      this.socket.emit('utterance:cancel', { streamId: id })
    }
  }

  private onSpeechStart() {
    if (this.stopped || this.mutedFlag) return
    const now = performance.now()
    const wasBusy = this.sheIsBusy()
    this.voiceActive = true
    this.speechStartedWhileBusy = wasBusy
    this.speechSince = now
    this.utteranceStart = now
    this.diag.speechStarts++
    this.markEvent('speech start')
    if (wasBusy) {
      // Only barge-in when speaking/playing, not during quiet post-playback echo tail
      if (this.current || this.queue.size > 0 || this.voiceState === VoiceState.SPEAKING) {
        this.interrupt('barge-in')
      }
    } else {
      this.setVoiceState(VoiceState.SPEECH_DETECTED)
      this.setPhase('user')
    }
    this.userText = ''
    this.partialText = ''
    this.push({ userText: '', partialText: '' })

    if (this.socket && this.connected) {
      this.cancelUtteranceStream()
      const streamId = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      this.activeStreamId = streamId
      this.streamSeq = 0
      this.hpPrevX = 0
      this.hpPrevY = 0
      this.socket.emit('utterance:start', { streamId, language: this.settings.language })
      for (const f of this.preRollFrames) {
        this.chunkQueue.push(f)
        this.chunkSamples += f.length
      }
      this.preRollFrames.length = 0
      this.preRollSamples = 0
      this.flushStreamChunks()
    }
  }

  private onSpeechEnd(audio: Float32Array) {
    if (this.stopped || this.mutedFlag) return
    const now = performance.now()
    const durationMs = (audio.length / 16000) * 1000
    const wasBusySpeech = this.speechStartedWhileBusy
    this.voiceActive = false
    this.speechStartedWhileBusy = false
    this.markEvent(`speech end (${Math.round(durationMs)}ms)`)
    if (durationMs < MIN_UTTERANCE_MS || (wasBusySpeech && durationMs < 650)) {
      this.cancelUtteranceStream()
      this.setVoiceState(VoiceState.LISTENING)
      return
    }
    this.sendUtterance(audio, durationMs, this.lastVoiceAt ? now - this.lastVoiceAt : 0)
  }

  private onVadMisfire() {
    this.diag.misfires++
    this.markEvent('misfire (too short)')
    this.cancelUtteranceStream()
    if (this.phase === 'user' || this.voiceState === VoiceState.SPEECH_DETECTED) {
      this.setVoiceState(VoiceState.LISTENING)
    }
  }

  /* -------------------------- utterance plumbing -------------------------- */

  private resetVadState() {
    this.voiceActive = false
    this.cancelUtteranceStream()
    this.preRollFrames.length = 0
    this.preRollSamples = 0
  }

  /** Silero's 25 s guard: pause() submits the segment, start() resumes */
  private forceEndUtterance() {
    if (this.vad && this.voiceActive) {
      try {
        void this.vad.pause().then(() => {
          try {
            void this.vad?.start()
          } catch {
            /* stay paused; watchdog will recover */
          }
        })
      } catch {
        /* ignore */
      }
    }
  }

  private sendUtterance(audio: Float32Array, durationMs: number, endOfTurnMs: number) {
    if (!this.socket || !this.connected) {
      this.cancelUtteranceStream()
      this.setVoiceState(VoiceState.LISTENING)
      return
    }
    this.flushStreamChunks()
    const streamId = this.activeStreamId ?? undefined
    this.activeStreamId = null

    const wavBytes = new Uint8Array(encodeWav(audio, 16000))
    const payload: UtteranceEndPayload = {
      audio_b64: bytesToBase64(wavBytes),
      durationMs: Math.round(durationMs),
      ...(streamId ? { streamId } : {}),
    }

    this.turnStartedAt = performance.now()

    this.timings = { ...this.timings, endOfTurnMs: Math.round(Math.max(0, endOfTurnMs)) }
    this.socket.emit('utterance:end', payload)
    this.ariaText = ''
    this.userText = ''
    this.push({ ariaText: '', userText: '', timings: { ...this.timings } })
    this.setVoiceState(VoiceState.PROCESSING)
  }

  /* ------------------------------ her voice ------------------------------ */

  private beginTurn(turnId: string, requestId?: string) {
    this.activeTurn = turnId
    this.activeRequestId = requestId ?? null
    this.turnStartedAt = performance.now()
    this.firstAudioAt = 0
    this.turnDone = false
    this.decodingCount = 0
    this.ariaText = ''
    this.deltaBuffer = ''
    this.queue.clear()
    this.nextSeq = 0
    this.playTurn = turnId
    this.setVoiceState(VoiceState.PROCESSING)
    this.applyBargeThreshold()
  }

  private async enqueueAudio(p: AriaAudio) {
    const ctx = this.playCtx
    if (!ctx || !this.master || this.playTurn !== p.turnId) return
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    this.decodingCount++
    try {
      const bytes = base64ToBytes(p.b64)
      const buffer = await ctx.decodeAudioData(bytes.buffer.slice(0) as ArrayBuffer)
      if (this.playTurn !== p.turnId) return // stale while decoding
      this.queue.set(p.seq, buffer)
      this.pump()
    } catch {
      /* a bad chunk is dropped, never fatal */
    } finally {
      this.decodingCount = Math.max(0, this.decodingCount - 1)
      if (
        this.turnDone &&
        this.decodingCount === 0 &&
        !this.current &&
        this.queue.size === 0 &&
        this.playTurn === p.turnId &&
        (this.phase === 'thinking' || this.phase === 'processing' || this.phase === 'speaking')
      ) {
        this.setVoiceState(VoiceState.LISTENING)
        this.applyBargeThreshold()
      }
    }
  }

  private pump() {
    const ctx = this.playCtx
    if (!ctx || !this.master || this.current) return
    while (this.queue.has(this.nextSeq)) {
      const buffer = this.queue.get(this.nextSeq)!
      this.queue.delete(this.nextSeq)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(this.master)
      const seq = this.nextSeq
      source.onended = () => {
        if (this.current === source) this.current = null
        this.lastPlaybackEndedAt = Date.now()
        if (seq + 1 === this.nextSeq) this.pump()
        // her last word landed and nothing more is coming - the floor is theirs
        if (
          this.turnDone &&
          !this.current &&
          this.queue.size === 0 &&
          (this.phase === 'speaking' || this.voiceState === VoiceState.SPEAKING)
        ) {
          this.setVoiceState(VoiceState.LISTENING)
          this.applyBargeThreshold()
        }
      }
      if (this.firstAudioAt === 0) {
        this.firstAudioAt = performance.now()
        const first = Math.round(this.firstAudioAt - this.turnStartedAt)
        this.timings = { ...this.timings, firstAudioMs: first }
        this.push({ timings: { ...this.timings } })
      }
      this.current = source
      this.nextSeq++
      this.setVoiceState(VoiceState.SPEAKING)
      this.diag.sheIsSpeaking = true
      this.applyBargeThreshold()
      source.start()
      this.pump()
      return
    }
  }

  /** measure her voice's liveliness for the orb */
  levels(): { mic: number; speak: number; wave: number[] } {
    if (this.playAnalyser && this.playProbe) {
      this.playAnalyser.getFloatTimeDomainData(this.playProbe)
      const rms = Math.sqrt(this.playProbe.reduce((s, v) => s + v * v, 0) / this.playProbe.length)
      this.speakLevelSmoothed = this.speakLevelSmoothed * 0.7 + Math.min(1, rms * 6) * 0.3
      this.speakWave.push(Math.min(1, rms * 5))
      if (this.speakWave.length > 48) this.speakWave.shift()
    } else {
      this.speakLevelSmoothed *= 0.9
      this.speakWave.push(0)
      if (this.speakWave.length > 48) this.speakWave.shift()
    }
    this.diag.sheIsSpeaking = this.phase === 'speaking' || this.voiceState === VoiceState.SPEAKING
    return { mic: this.micLevelSmoothed, speak: this.speakLevelSmoothed, wave: this.speakWave }
  }

  /* ------------------------------ interrupts ----------------------------- */

  private interrupt(_why: 'barge-in' | 'tap') {
    const t0 = performance.now()
    const reqId = this.activeRequestId ?? undefined
    // 1. Stop audio playback immediately
    this.stopSpeaking()
    const took = Math.round(performance.now() - t0)
    this.timings = { ...this.timings, interruptMs: took }
    this.push({ timings: { ...this.timings } })
    // 2. Emit 'barge-in' to server
    if (this.socket && this.connected) {
      const payload: BargeInPayload = reqId ? { requestId: reqId } : {}
      this.socket.emit('barge-in', payload)
    }
    this.markEvent('interrupted by user')
    // 3. Set state to INTERRUPTED until 'interrupt-ack' arrives
    this.setVoiceState(VoiceState.INTERRUPTED)
    if (this.flashTimer) clearTimeout(this.flashTimer)
    // safety fallback if offline or ack drops
    this.flashTimer = setTimeout(() => {
      this.flashTimer = null
      if (this.voiceState === VoiceState.INTERRUPTED) {
        this.setVoiceState(VoiceState.LISTENING)
        this.applyBargeThreshold()
      }
    }, 1500)
  }

  private stopSpeaking() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        /* ignore */
      }
    }
    if (this.current) {
      const node = this.current
      this.current = null
      node.onended = null
      try {
        node.stop(0)
        node.disconnect()
      } catch {
        /* already gone */
      }
    }
    this.queue.clear()
    this.playTurn = null
    this.turnDone = false
    this.lastPlaybackEndedAt = Date.now()
    this.diag.sheIsSpeaking = false
    if (this.activeTurn) {
      // the turn is over client-side; anything still in flight is stale
      this.activeTurn = null
      this.activeRequestId = null
    }
  }

  /* ------------------------------- plumbing ------------------------------ */

  private setVoiceState(voiceState: VoiceState) {
    const nextPhase = voiceStateToPhase(voiceState, this.mutedFlag)
    const stateChanged = this.voiceState !== voiceState
    const phaseChanged = this.phase !== nextPhase
    if (!stateChanged && !phaseChanged) return
    this.voiceState = voiceState
    this.phase = nextPhase
    this.push({ voiceState, phase: nextPhase })
  }

  private setPhase(phase: LivePhase) {
    if (this.phase === phase) return
    this.phase = phase
    this.push({ phase })
  }

  private markEvent(name: string) {
    this.diag = { ...this.diag, lastEvent: name, lastEventAt: Date.now() }
    this.push({ diag: { ...this.diag } })
  }

  private flushDelta(final = false) {
    if (this.deltaBuffer) {
      this.ariaText += this.deltaBuffer
      this.deltaBuffer = ''
      this.push({ ariaText: this.ariaText })
    }
    if (final && this.ariaText) this.appendLog('aria', this.ariaText)
  }

  private appendLog(who: 'you' | 'aria', text: string) {
    this.log = [...this.log.slice(-14), { who, text }]
    this.push({ log: this.log })
  }

  private push(patch: Partial<EngineSnapshot>) {
    this.cb.onSnapshot(patch)
  }

  /* ------------------------------- watchdog ------------------------------ */

  private watchdog() {
    if (this.stopped) return
    // 1. the mic stream must still be alive
    const track = this.stream?.getAudioTracks()[0]
    if (!track || track.readyState === 'ended') {
      this.markEvent('watchdog: mic gone')
      void this.recoverMic()
      return
    }
    // 2. an AudioContext the browser suspended (tab backgrounding) comes back
    if (this.playCtx?.state === 'suspended') void this.playCtx.resume().catch(() => undefined)
    // 3. a thinking/processing phase that died on the wire resolves back to listening
    if (
      (this.phase === 'thinking' || this.phase === 'processing') &&
      this.turnStartedAt &&
      performance.now() - this.turnStartedAt > 15_000
    ) {
      this.markEvent('watchdog: turn timed out, recovering floor')
      this.setVoiceState(VoiceState.LISTENING)
    }
  }

  private onDeviceChange = () => {
    if (this.stopped) return
    this.markEvent('audio devices changed')
    // if our chosen device vanished, fall back to the default one
    if (!this.settings.micDeviceId) return
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) => {
        const still = devices.some((d) => d.deviceId === this.settings.micDeviceId && d.kind === 'audioinput')
        if (!still) void this.recoverMic()
      })
      .catch(() => undefined)
  }

  /* ------------------------------ the socket ----------------------------- */

  private scheduleReconnect() {
    if (this.stopped || this.connected) return
    this.setVoiceState(VoiceState.RECONNECTING)
    this.markEvent('reconnecting to voice service')
    this.push({ connected: false, error: 'reconnecting...' })
    try {
      this.socket?.connect()
    } catch {
      /* ignore */
    }
  }

  private connectSocket() {
    if (this.socket) return
    // On direct local dev (port 3000), connect straight to the voice service on port 3001;
    // behind the gateway (e.g. Caddy on port 81), XTransformPort picks the lane.
    const voiceUrl =
      typeof window !== 'undefined' && window.location.port === '3000'
        ? `${window.location.protocol}//${window.location.hostname}:3001`
        : '/?XTransformPort=3001'
    const socket = io(voiceUrl, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 30,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 3000,
      timeout: 15_000,
    })
    this.socket = socket
    // debugging probe: the live socket, inspectable from anywhere
    if (typeof window !== 'undefined') {
      ; (window as unknown as { __ariaSocket?: unknown }).__ariaSocket = socket
    }

    socket.on('connect', () => {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer)
        this.reconnectTimer = null
      }
      this.reconnectAttempts = 0
      this.connected = true
      this.error = null
      socket.emit('session:start', {
        sessionId: this.sessionId ?? undefined,
        settings: {
          voice: this.settings.voice,
          speed: this.settings.speed,
          style: this.settings.style,
          language: this.settings.language,
          verbosity: this.settings.verbosity,
        },
      })
      this.markEvent('line connected')
      this.push({ connected: true, error: null })
      this.setVoiceState(VoiceState.LISTENING)
    })

    socket.on('disconnect', (reason) => {
      this.connected = false
      if (!this.stopped) {
        this.markEvent(`line dropped (${reason})`)
        this.setVoiceState(VoiceState.RECONNECTING)
        this.push({ connected: false, error: 'reconnecting...' })
      }
    })

    socket.on('connect_error', () => {
      if (!this.stopped && !this.connected) {
        this.setVoiceState(VoiceState.RECONNECTING)
        this.push({ connected: false, error: 'connecting...' })
      }
    })

    socket.on('session:ready', (p: SessionReady) => {
      this.sessionId = p.sessionId
      if (p.voice) {
        this.capability = p.voice
        this.push({ capability: p.voice })
      }
      // the server owns what her mouth can actually say
      if (p.voice?.voices?.length) {
        const ids = p.voice.voices.map((v) => v.id)
        if (!ids.includes(this.settings.voice)) {
          this.settings = { ...this.settings, voice: ids[0] }
          this.push({ settings: { ...this.settings } })
        }
      }
      if (p.resumed) {
        this.appendLog('aria', 'Picking up where we left off.')
      }
      this.markEvent(`session ready${p.voice ? ` - ${p.voice.provider}` : ''}`)
      this.push({ sessionId: p.sessionId })
    })

    socket.on('voice:state', (p: VoiceStateChange) => {
      if (!p?.state) return
      // Don't override client-side INTERRUPTED until interrupt-ack arrives
      if (this.voiceState === VoiceState.INTERRUPTED && p.state !== VoiceState.INTERRUPTED && p.state !== VoiceState.LISTENING) {
        return
      }
      this.setVoiceState(p.state)
      this.applyBargeThreshold()
    })

    socket.on('interrupt-ack', (_p: InterruptAck) => {
      if (this.flashTimer) {
        clearTimeout(this.flashTimer)
        this.flashTimer = null
      }
      this.setVoiceState(VoiceState.LISTENING)
      this.applyBargeThreshold()
      if (!this.mutedFlag && !this.stopped) {
        try {
          void this.vad?.start()
        } catch {
          /* already running */
        }
      }
      this.markEvent('interrupt-ack received')
    })

    socket.on('turn:start', (p: TurnStart) => {
      this.beginTurn(p.turnId, p.requestId)
    })

    socket.on('user:transcript', (p: UserTranscript) => {
      this.userText = p.text
      this.partialText = ''
      this.appendLog('you', p.text)
      this.push({ userText: p.text, partialText: '' })
    })

    socket.on('user:partial', (p: UserPartial) => {
      if (!p?.text) return
      this.userText = ''
      this.partialText = p.text
      this.diag.partials++
      this.push({ userText: '', partialText: p.text })
    })

    socket.on('aria:delta', (p: AriaDelta) => {
      if (this.activeTurn && p.turnId !== this.activeTurn) return
      this.ariaText += p.delta
      this.push({ ariaText: this.ariaText })
    })

    socket.on('aria:audio', (p: AriaAudio) => {
      if (this.activeTurn && p.turnId !== this.activeTurn) return
      void this.enqueueAudio(p)
    })

    socket.on('aria:turn:end', (p: AriaTurnEnd) => {
      if (this.activeTurn && p.turnId !== this.activeTurn) return
      this.stats = p.stats
      this.turnDone = true
      this.flushDelta(true)
      if (p.interrupted) return
      // Keep consistent JARVIS neural voice — only fall back cleanly to LISTENING if no audio bytes arrived
      if ((this.phase === 'thinking' || this.phase === 'processing') && this.decodingCount === 0 && !this.current && this.queue.size === 0) {
        this.setVoiceState(VoiceState.LISTENING)
      } else if (this.phase === 'speaking' && this.decodingCount === 0 && !this.current && this.queue.size === 0) {
        // last word landed while final chunk was still decoding
        this.setVoiceState(VoiceState.LISTENING)
      }
      this.applyBargeThreshold()
      this.push({ stats: p.stats })
    })

    socket.on('heard:nothing', (_p: HeardNothing) => {
      this.partialText = ''
      this.push({ partialText: '' })
      if (this.phase === 'thinking' || this.phase === 'processing') {
        this.setVoiceState(VoiceState.LISTENING)
      }
    })

    socket.on('work:queued', (p: WorkQueued) => {
      this.workActive = true
      this.workText = p?.text || 'working on your laptop…'
      this.push({ workActive: true, workText: this.workText })
    })

    socket.on('work:progress', (p: { text?: string; active?: boolean }) => {
      this.workActive = p?.active !== false
      if (p?.text) this.workText = p.text
      this.push({ workActive: this.workActive, workText: this.workText })
    })

    socket.on('work:done', () => {
      this.workActive = false
      this.workText = ''
      this.push({ workActive: false, workText: '' })
    })

    socket.on('music:command', (p: MusicCommand) => {
      /* the player in the app executes her verdict */
      this.cb.onMusic(p)
    })

    socket.on('service:error', (p: ServiceError) => {
      this.push({ error: p.message })
      if (this.phase === 'thinking' || this.phase === 'processing' || this.phase === 'speaking') {
        this.setVoiceState(VoiceState.LISTENING)
      }
    })
  }

  /* ------------------------------ stop / controls ------------------------ */

  stop() {
    this.stopped = true
    this.epoch++ // any in-flight start() flow is now stale
    if (this.starting) this.starting = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.reconnectAttempts = 0
    if (this.socket) {
      this.socket.emit('session:end', {})
      this.socket.disconnect()
      this.socket = null
    }
    if (this.flushTimer) clearInterval(this.flushTimer)
    this.flushTimer = null
    if (this.flashTimer) clearTimeout(this.flashTimer)
    this.flashTimer = null
    if (this.watchdogTimer) clearInterval(this.watchdogTimer)
    this.watchdogTimer = null
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      navigator.mediaDevices.removeEventListener?.('devicechange', this.onDeviceChange)
    }
    this.stopSpeaking()
    this.teardownVad()
    this.closeMic()
    void this.playCtx?.close().catch(() => undefined)
    this.playCtx = null
    this.master = null
    this.playAnalyser = null
    this.connected = false
    this.activeTurn = null
    this.activeRequestId = null
    this.diag = { ...EMPTY_DIAG }
    this.setVoiceState(VoiceState.IDLE)
    this.push({
      connected: false,
      sessionId: this.sessionId,
      ariaText: '',
      userText: '',
      partialText: '',
      stats: null,
      diag: { ...this.diag },
    })
  }

  toggleMute() {
    this.mutedFlag = !this.mutedFlag
    if (this.mutedFlag) {
      this.resetVadState()
      try {
        // discarding, not submitting: a mute is a raised hand, not a sentence
        this.vad?.setOptions({ submitUserSpeechOnPause: false })
        void this.vad?.pause()
      } catch {
        /* ignore */
      }
      if (this.phase !== 'error' && this.phase !== 'reconnecting') this.setPhase('muted')
      this.markEvent('mic muted')
    } else {
      try {
        this.vad?.setOptions({ submitUserSpeechOnPause: true })
        void this.vad?.start()
      } catch {
        /* ignore */
      }
      if (this.phase === 'muted') this.setVoiceState(VoiceState.LISTENING)
      this.markEvent('mic live')
    }
    this.push({ muted: this.mutedFlag })
  }

  /** typing is the same conversation, just with hands */
  sendText(text: string) {
    const clean = text.trim()
    if (!clean || !this.socket || !this.connected) return
    this.ariaText = ''
    this.userText = clean
    this.appendLog('you', clean)
    this.push({ userText: clean, ariaText: '' })
    this.socket.emit('text:message', { text: clean })
    this.setVoiceState(VoiceState.PROCESSING)
  }

  /** tapping her stops her voice mid-word, or reconnects if connection dropped */
  tapOrb() {
    if (this.phase === 'error' || this.phase === 'reconnecting' || !this.connected) {
      this.reconnect()
      return
    }
    if (
      this.phase === 'speaking' ||
      this.phase === 'thinking' ||
      this.phase === 'processing' ||
      this.voiceState === VoiceState.SPEAKING ||
      this.voiceState === VoiceState.THINKING ||
      this.voiceState === VoiceState.PROCESSING
    ) {
      this.interrupt('tap')
    }
  }

  reconnect() {
    this.reconnectAttempts = 0
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.error = null
    this.setVoiceState(VoiceState.CONNECTING)
    this.markEvent('manual reconnect triggered')
    if (this.socket) {
      try {
        this.socket.disconnect()
      } catch {
        /* ignore */
      }
      this.socket = null
    }
    this.connectSocket()
  }

  updateSettings(patch: Partial<LiveVoiceSettings>) {
    const vadSensitive = patch.vadSensitivity !== undefined
    const deviceChanged = patch.micDeviceId !== undefined && patch.micDeviceId !== this.settings.micDeviceId
    this.settings = { ...this.settings, ...patch }
    if (this.socket && this.connected) {
      const wire: Record<string, unknown> = {}
      if (patch.voice !== undefined) wire.voice = patch.voice
      if (patch.speed !== undefined) wire.speed = patch.speed
      if (patch.style !== undefined) wire.style = patch.style
      if (patch.language !== undefined) wire.language = patch.language
      if (patch.verbosity !== undefined) wire.verbosity = patch.verbosity
      if (patch.endSilenceMs !== undefined) wire.endSilenceMs = patch.endSilenceMs
      if (patch.barge !== undefined) wire.barge = patch.barge
      if (Object.keys(wire).length > 0) this.socket.emit('settings:update', wire)
    }
    if (this.vad && (vadSensitive || patch.endSilenceMs !== undefined || patch.barge !== undefined)) {
      this.applyBargeThreshold()
    }
    if (deviceChanged && !this.stopped) {
      void this.recoverMic()
    }
    this.push({ settings: { ...this.settings } })
  }
}

/* -------------------------------- the hook -------------------------------- */

export function useAriaLive() {
  const engineRef = useRef<AriaLiveEngine | null>(null)
  const musicRef = useRef<((cmd: MusicCommand) => void) | null>(null)
  const [phase, setPhase] = useState<LivePhase>('idle')
  const [voiceState, setVoiceState] = useState<VoiceState>(VoiceState.IDLE)
  const [connected, setConnected] = useState(false)
  const [muted, setMuted] = useState(false)
  const [micDenied, setMicDenied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [userText, setUserText] = useState('')
  const [partialText, setPartialText] = useState('')
  const [ariaText, setAriaText] = useState('')
  const [log, setLog] = useState<LiveLogLine[]>([])
  const [stats, setStats] = useState<TurnStats | null>(null)
  const [timings, setTimings] = useState<LiveTimings>({})
  const [settings, setSettings] = useState<LiveVoiceSettings>({ ...DEFAULT_LIVE_SETTINGS })
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [diag, setDiag] = useState<VoiceDiagnostics>({ ...EMPTY_DIAG })
  const [capability, setCapability] = useState<VoiceCapability | null>(null)
  const [workActive, setWorkActive] = useState(false)
  const [workText, setWorkText] = useState('')

  // the engine is born once, on mount - never during render
  useEffect(() => {
    if (engineRef.current === null) {
      engineRef.current = new AriaLiveEngine({
        onSnapshot: (patch) => {
          if (patch.phase !== undefined) setPhase(patch.phase)
          if (patch.voiceState !== undefined) setVoiceState(patch.voiceState)
          if (patch.connected !== undefined) setConnected(patch.connected)
          if (patch.muted !== undefined) setMuted(patch.muted)
          if (patch.micDenied !== undefined) setMicDenied(patch.micDenied)
          if (patch.error !== undefined) setError(patch.error)
          if (patch.userText !== undefined) setUserText(patch.userText)
          if (patch.partialText !== undefined) setPartialText(patch.partialText)
          if (patch.ariaText !== undefined) setAriaText(patch.ariaText)
          if (patch.log !== undefined) setLog(patch.log)
          if (patch.stats !== undefined) setStats(patch.stats)
          if (patch.timings !== undefined) setTimings(patch.timings)
          if (patch.settings !== undefined) setSettings(patch.settings)
          if (patch.sessionId !== undefined) setSessionId(patch.sessionId)
          if (patch.diag !== undefined) setDiag(patch.diag)
          if (patch.capability !== undefined) setCapability(patch.capability)
          if (patch.workActive !== undefined) setWorkActive(patch.workActive)
          if (patch.workText !== undefined) setWorkText(patch.workText)
        },
        onMusic: (cmd) => {
          musicRef.current?.(cmd)
        },
      })
    }
    return () => {
      engineRef.current?.stop()
    }
  }, [])

  const start = useCallback(async () => {
    // her user's saved preferences shape her defaults
    let initial = { ...DEFAULT_LIVE_SETTINGS }
    try {
      const res = await fetch('/api/settings').catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      if (data?.settings) {
        if (data.settings.voice) initial.voice = String(data.settings.voice)
        const rate = Number(data.settings.speechRate)
        if (rate >= 0.5 && rate <= 2) initial.speed = rate
      }
    } catch {
      /* her own defaults are fine */
    }
    setSettings({ ...initial })
    await engineRef.current?.start(initial)
  }, [])

  const stop = useCallback(() => {
    engineRef.current?.stop()
    setPhase('idle')
    setVoiceState(VoiceState.IDLE)
    setConnected(false)
    setMuted(false)
    setUserText('')
    setPartialText('')
    setAriaText('')
    setStats(null)
    setLog([])
    setWorkActive(false)
    setWorkText('')
  }, [])

  const toggleMute = useCallback(() => engineRef.current?.toggleMute(), [])
  const sendText = useCallback((text: string) => engineRef.current?.sendText(text), [])
  const tapOrb = useCallback(() => engineRef.current?.tapOrb(), [])
  const onMusic = useCallback((fn: (cmd: MusicCommand) => void) => {
    musicRef.current = fn
  }, [])
  const updateSettings = useCallback(
    (patch: Partial<LiveVoiceSettings>) => engineRef.current?.updateSettings(patch),
    [],
  )
  const levels = useCallback(() => engineRef.current?.levels() ?? { mic: 0, speak: 0, wave: [] as number[] }, [])
  const reconnect = useCallback(() => engineRef.current?.reconnect(), [])

  return useMemo(
    () => ({
      phase,
      phaseText: PHASE_TEXT[phase],
      voiceState,
      connected,
      muted,
      micDenied,
      error,
      userText,
      partialText,
      ariaText,
      log,
      stats,
      timings,
      settings,
      sessionId,
      diag,
      capability,
      workActive,
      workText,
      start,
      stop,
      toggleMute,
      sendText,
      tapOrb,
      reconnect,
      onMusic,
      updateSettings,
      levels,
    }),
    [
      phase, voiceState, connected, muted, micDenied, error, userText, partialText, ariaText, log, stats,
      timings, settings, sessionId, diag, capability, workActive, workText, start, stop, toggleMute, sendText, tapOrb, reconnect,
      onMusic, updateSettings, levels,
    ],
  )
}
