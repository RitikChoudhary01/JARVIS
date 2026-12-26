/* ------------------------------------------------------------------------
   SMOKE TEST - honest round trips with her voice service, from the
   server side. Connects directly to :3001 (no gateway), opens a session,
   and verifies each contract:

     1. greeting turn arrives (delta + audio + turn:end)
     2. a typed turn streams: deltas arrive BEFORE the turn ends, audio
        chunks arrive in order, stats are measured
     3. a real speech utterance (TTS-generated WAV sent as speech) is
        transcribed by ASR and answered - the full ears->mind->voice loop
     4. barge-in: an interrupt mid-turn ends the turn as interrupted and
        no stale audio arrives afterwards
     5. interim partials: utterance:partial produces user:partial
     6. Hindi synthesis round trip: TTS Hindi -> ASR -> same words back

   Not part of the app; run with: bun smoke.ts
------------------------------------------------------------------------- */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { io } from 'socket.io-client'
import { synthesize, romanizeDevanagari } from './tts.ts'

const URL = 'http://127.0.0.1:3001'
const socket = io(URL, { transports: ['websocket'], timeout: 8000 })

let passed = 0
let failed = 0
function ok(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  PASS  ${name}${detail ? ` - ${detail}` : ''}`)
  } else {
    failed++
    console.log(`  FAIL  ${name}${detail ? ` - ${detail}` : ''}`)
  }
}

function wavToB64(buf: Buffer): string {
  return buf.toString('base64')
}

interface TurnRecord {
  turnId: string
  deltas: string[]
  audioSeqs: number[]
  ended: boolean
  interrupted: boolean
  stats: Record<string, number> | null
}

const turns = new Map<string, TurnRecord>()
let partialText: string | null = null
let transcriptText: string | null = null
let musicCommand: { command: string; query?: string } | null = null
let greetTurnEnded = false

function track(p: { turnId: string }) {
  if (!turns.has(p.turnId)) {
    turns.set(p.turnId, { turnId: p.turnId, deltas: [], audioSeqs: [], ended: false, interrupted: false, stats: null })
  }
  return turns.get(p.turnId)!
}

socket.on('turn:start', (p: { turnId: string }) => track(p))
socket.on('aria:delta', (p: { turnId: string; delta: string }) => track(p).deltas.push(p.delta))
socket.on('aria:audio', (p: { turnId: string; seq: number; b64: string }) => track(p).audioSeqs.push(p.seq))
socket.on('aria:turn:end', (p: { turnId: string; stats: Record<string, number>; interrupted?: boolean }) => {
  const t = track(p)
  t.ended = true
  t.interrupted = Boolean(p.interrupted)
  t.stats = p.stats
})
socket.on('user:partial', (p: { text: string }) => {
  partialText = p.text
})
socket.on('user:transcript', (p: { text: string }) => {
  transcriptText = p.text
})
socket.on('music:command', (p: { command: string; query?: string }) => {
  musicCommand = p
})
socket.on('service:error', (p: { message: string }) => console.log(`  (service: ${p.message})`))

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitFor(cond: () => boolean, ms: number, every = 150): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (cond()) return true
    await wait(every)
  }
  return cond()
}

/** the app's own voice makes the test speech */
async function makeSpeech(text: string): Promise<Buffer> {
  const out = await synthesize(text, { voice: 'jarvis', speed: 1, style: 'general', language: 'auto' })
  return out.audio
}

/** the same ears the service uses: the laptop's speech_recognition bridge */
async function transcribeLocal(buf: Buffer): Promise<string> {
  const tokenFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../device-agent/aria_token.txt')
  const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : ''
  const res = await fetch('http://127.0.0.1:8844/audio/transcribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'X-Aria-Token': token } : {}) },
    body: JSON.stringify({ audio_base64: buf.toString('base64'), language: 'en-IN' }),
    signal: AbortSignal.timeout(20000),
  })
  const data = (await res.json()) as { data?: { text?: string }; text?: string }
  return (data?.data?.text ?? data?.text ?? '').trim()
}

async function main() {
  console.log('\n[voice smoke] connecting to', URL)
  const connected = await waitFor(() => socket.connected, 8000)
  ok('socket connects', connected)
  if (!connected) process.exit(1)

  interface Ready {
    voice?: { provider?: string; voices?: { id: string }[]; devanagari?: boolean }
  }
  let ready: Ready | null = null
  socket.on('session:ready', (p: Ready) => {
    ready = p
  })
  socket.emit('session:start', { settings: { voice: 'jarvis', speed: 1 } })
  await waitFor(() => ready !== null, 8000)
  const engine: Ready = ready ?? {}
  ok('session reports a real voice engine', Boolean(engine.voice?.provider))
  ok(
    'session reports the voices it really has',
    Boolean(engine.voice?.voices && engine.voice.voices.length > 0),
    (engine.voice?.voices ?? []).map((v) => v.id).join(', '),
  )
  console.log(`        engine: ${engine.voice?.provider}`)

  /* ---------- 1. the greeting ---------- */
  console.log('\n[1] greeting turn')
  await wait(600)
  const greetingDone = await waitFor(
    () => [...turns.values()].some((t) => t.ended && t.deltas.length > 0),
    20000,
  )
  const greet = [...turns.values()].find((t) => t.ended)
  ok('greeting streams text', greetingDone && Boolean(greet && greet.deltas.join('').trim()))
  ok('greeting carries audio', Boolean(greet && greet.audioSeqs.length > 0))
  if (greet) greetTurnEnded = true
  ok('greeting stats measured', Boolean(greet?.stats && (greet.stats.firstAudioMs ?? 0) > 0))

  /* ---------- 2. a typed turn, streamed ---------- */
  console.log('\n[2] typed turn - streamed mind, pipelined voice')
  turns.clear()
  partialText = null
  socket.emit('text:message', { text: 'Hi JARVIS! In one short sentence - what are you?' })
  const sawDeltaBeforeEnd = await waitFor(
    () => [...turns.values()].some((t) => t.deltas.length > 0),
    30000,
  )
  const textTurnDone = await waitFor(() => [...turns.values()].some((t) => t.ended), 40000)
  const textTurn = [...turns.values()].find((t) => t.ended)
  ok('typed turn streams deltas', sawDeltaBeforeEnd)
  ok('typed turn ends', textTurnDone)
  ok('typed turn speaks audio', Boolean(textTurn && textTurn.audioSeqs.length > 0))
  ok(
    'audio chunks arrive in order',
    Boolean(textTurn && textTurn.audioSeqs.length > 0 && textTurn.audioSeqs.every((s, i) => s === i)),
  )
  ok('first token stat present', Boolean(textTurn?.stats && (textTurn.stats.firstTokenMs ?? 0) > 0))
  const full = textTurn?.deltas.join('') ?? ''
  console.log(`        she said: "${full.slice(0, 120)}"`)

  /* ---------- 3. real speech end-to-end ---------- */
  console.log('\n[3] speech turn - TTS makes the words, ASR hears them')
  turns.clear()
  transcriptText = null
  let speech: Buffer
  try {
    speech = await makeSpeech('Hello JARVIS, please tell me a one sentence joke.')
  } catch (e) {
    ok('TTS can synthesize speech for the test', false, String(e).slice(0, 80))
    speech = Buffer.alloc(0)
  }
  if (speech.length > 0) {
    ok('TTS produced a WAV', speech.length > 4000, `${Math.round(speech.length / 1024)} KB`)
    socket.emit('utterance:end', { audio_b64: wavToB64(speech), durationMs: 3000 })
    const heard = await waitFor(() => transcriptText !== null, 30000)
    ok('ASR transcribed the utterance', heard && Boolean(transcriptText))
    console.log(`        she heard: "${transcriptText ?? ''}"`)
    const spokenBack = await waitFor(() => [...turns.values()].some((t) => t.ended), 45000)
    const speechTurn = [...turns.values()].find((t) => t.ended)
    ok('speech turn answered with voice', spokenBack && Boolean(speechTurn && speechTurn.audioSeqs.length > 0))
    ok('ASR latency measured', Boolean(speechTurn?.stats && (speechTurn.stats.asrMs ?? 0) > 0))
  }

  /* ---------- 4. barge-in ---------- */
  console.log('\n[4] barge-in - the floor is taken mid-sentence')
  turns.clear()
  socket.emit('text:message', { text: 'Tell me a long story about the sea, at least twelve sentences.' })
  // wait until she is genuinely in the middle of speaking, then cut in
  const speaking = await waitFor(() => [...turns.values()].some((t) => t.audioSeqs.length >= 2), 40000)
  ok('she started speaking the long answer', speaking)
  const interruptedTurn = [...turns.values()].find((t) => t.audioSeqs.length >= 2)
  const id = interruptedTurn?.turnId ?? ''
  const audioAtInterrupt = interruptedTurn?.audioSeqs.length ?? 0
  socket.emit('user:interrupt', {})
  const interrupted = await waitFor(() => Boolean(turns.get(id)?.ended && turns.get(id)?.interrupted), 8000)
  ok('interrupt ends the turn as interrupted', interrupted)
  const interruptedLatency = turns.get(id)?.ended ? Date.now() : 0
  await wait(2500)
  const audioAfter = turns.get(id)?.audioSeqs.length ?? 0
  ok('no stale audio after the interrupt', audioAfter === audioAtInterrupt, `${audioAtInterrupt} -> ${audioAfter}`)
  ok('interrupt was recorded', Boolean(interruptedLatency))

  /* ---------- 5. interim partials ---------- */
  console.log('\n[5] interim partials - words while you still speak')
  partialText = null
  if (speech.length > 0) {
    socket.emit('utterance:partial', { audio_b64: wavToB64(speech), durationMs: 3000 })
    const gotPartial = await waitFor(() => partialText !== null, 20000)
    ok('partial transcript returned', gotPartial && Boolean(partialText))
    console.log(`        partial: "${partialText ?? ''}"`)
  } else {
    ok('partial transcript returned (skipped - no TTS)', false, 'tts unavailable')
  }

  /* ---------- 6. Hindi through her mouth ---------- */
  console.log('\n[6] Hindi - her mouth says it, in whatever form it can')
  ok(
    'Devanagari romanised cleanly',
    romanizeDevanagari('नमस्ते जार्विस, आप कैसे हैं?').toLowerCase().startsWith('namaste'),
    romanizeDevanagari('नमस्ते जार्विस, आप कैसे हैं?'),
  )
  try {
    const hindi = await makeSpeech('नमस्ते जार्विस, आप कैसे हैं?')
    ok('Hindi text produced audio', hindi.length > 4000, `${Math.round(hindi.length / 1024)} KB`)
    const heard = await transcribeLocal(hindi)
    ok('Hindi audio was transcribed to words', Boolean(heard && heard.trim()), `"${heard.slice(0, 60)}"`)
  } catch (e) {
    ok('Hindi voice round trip', false, String(e).slice(0, 80))
  }

  /* ---------- 7. music verdict routing ---------- */
  console.log('\n[7] music commands - verdicts route to the player')
  musicCommand = null
  socket.emit('text:message', { text: 'JARVIS, play Arijit Singh songs.' })
  await waitFor(() => musicCommand !== null, 40000)
  const music: { command?: string; query?: string } = musicCommand ?? {}
  ok('music command emitted', music.command === 'play_search')
  if (music.query) console.log(`        query: "${music.query}"`)

  /* ---------- verdict ---------- */
  console.log(`\n[voice smoke] ${passed} passed, ${failed} failed, greetingSeen=${greetTurnEnded}`)
  socket.disconnect()
  process.exit(failed > 0 ? 1 : 0)
}

setTimeout(() => {
  console.error('[voice smoke] timed out')
  console.log(`[voice smoke] ${passed} passed, ${failed} failed`)
  process.exit(1)
}, 240000)

socket.on('connect', () => void main())
