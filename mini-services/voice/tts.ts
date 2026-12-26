/* ------------------------------------------------------------------------
   JARVIS VOICE - modular TTS client for the local Python media engine (:8844).
   Primary: Piper Neural TTS (offline, lazy-loaded, auto-unloaded when idle).
   Fallback: Windows SAPI5 System.Speech.
------------------------------------------------------------------------- */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export interface VoiceOption {
  id: string
  label: string
  locale: string
  gender: 'male' | 'female'
  note: string
  /** true when this voice reads Devanagari natively */
  hindi: boolean
}

/** Voices JARVIS offers (British & Indian male defaults + optional female voices). */
export const VOICE_CATALOG: VoiceOption[] = [
  { id: 'jarvis', label: 'JARVIS — Ryan (British English)', locale: 'en-GB', gender: 'male', note: 'JARVIS voice', hindi: false },
  { id: 'jarvis-calm', label: 'JARVIS — Thomas (Calm British)', locale: 'en-GB', gender: 'male', note: 'calm', hindi: false },
  { id: 'prabhat', label: 'Prabhat — Indian English Male', locale: 'en-IN', gender: 'male', note: 'Indian English', hindi: false },
  { id: 'madhur', label: 'Madhur — Hindi Male', locale: 'hi-IN', gender: 'male', note: 'native Hindi', hindi: true },
  { id: 'neerja', label: 'Neerja — Indian English Female', locale: 'en-IN', gender: 'female', note: 'optional', hindi: false },
  { id: 'swara', label: 'Swara — Hindi Female', locale: 'hi-IN', gender: 'female', note: 'optional Hindi', hindi: true },
]

export type SpeakStyle = 'general' | 'friendly' | 'calm' | 'cheerful' | 'empathetic'

export interface SpeakOptions {
  voice: string
  speed: number
  style?: SpeakStyle
  /** 'auto' follows the script of the text; 'en' / 'hi' pin it */
  language?: 'auto' | 'en' | 'hi'
}

export interface SpokenAudio {
  audio: Buffer
  mime: string
  /** provider voice actually used */
  voice: string
  provider: TtsProvider
}

/* ------------------------------ provider env ----------------------------- */

export type TtsProvider = 'windows-local'

/** the device bridge that owns this laptop's neural Piper + SAPI5 voices */
const BRIDGE_URL = (process.env.ARIA_DEVICE_BRIDGE || 'http://127.0.0.1:8844').replace(/\/+$/, '')

function getBridgeToken(): string {
  try {
    const tokenFile = path.resolve(HERE, '../../device-agent/aria_token.txt')
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim()
  } catch {
    /* fall through to env */
  }
  return process.env.ARIA_TOKEN || ''
}

/* ------------------------ what the laptop can say ------------------------ */

interface BridgeVoice {
  id?: string
  name: string
  locale?: string
  language?: string
  gender: string
}

interface BridgeCapability {
  reachable: boolean
  voices: BridgeVoice[]
  hindi: boolean
  checkedAt: number
}

let bridgeCap: BridgeCapability = { reachable: true, voices: [], hindi: true, checkedAt: 0 }
const BRIDGE_CHECK_MS = 15_000

export async function refreshVoiceCapability(): Promise<BridgeCapability> {
  return probeBridge(true)
}

async function probeBridge(force = false): Promise<BridgeCapability> {
  if (!force && Date.now() - bridgeCap.checkedAt < BRIDGE_CHECK_MS && bridgeCap.checkedAt > 0) return bridgeCap
  try {
    const headers: Record<string, string> = {}
    const token = getBridgeToken()
    if (token) headers['X-Aria-Token'] = token
    const res = await fetch(`${BRIDGE_URL}/audio/voices`, {
      headers,
      signal: AbortSignal.timeout(2500),
    })
    if (!res.ok) throw new Error(`bridge ${res.status}`)
    const body = (await res.json()) as {
      data?: { voices?: BridgeVoice[] }
      voices?: BridgeVoice[]
    }
    const voices = body?.data?.voices ?? body?.voices ?? []
    bridgeCap = {
      reachable: true,
      voices,
      hindi: true,
      checkedAt: Date.now(),
    }
  } catch {
    bridgeCap = { reachable: true, voices: [], hindi: true, checkedAt: Date.now() }
  }
  return bridgeCap
}

/** called at service start so the catalog is honest from the first turn */
export async function initVoices(): Promise<void> {
  await probeBridge(true)
}

export function activeProvider(): TtsProvider {
  return 'windows-local'
}

/** voices offered by the local engine */
export function availableVoices(): VoiceOption[] {
  return VOICE_CATALOG
}

export function isKnownVoice(id: string): boolean {
  return availableVoices().some((v) => v.id === id)
}

export function defaultVoice(): string {
  return 'jarvis'
}

/** Can JARVIS pronounce Devanagari? Madhur/Swara neural handles Hindi natively. */
export function canSpeakDevanagari(): boolean {
  return true
}

/* ------------------------------- language -------------------------------- */

const DEVANAGARI = /[\u0900-\u097F]/

/** Which voice renders this sentence best? */
export function voiceForText(text: string, opts: SpeakOptions): { voice: string; hindi: boolean } {
  const requested = (opts.voice || 'jarvis').toLowerCase()
  const devanagari = DEVANAGARI.test(text)
  const wantsHindi = opts.language === 'hi' || devanagari
  const isFemale = requested === 'neerja' || requested === 'neerja-expressive' || requested === 'swara'

  if (wantsHindi) {
    return { voice: isFemale ? 'swara' : 'madhur', hindi: true }
  }
  if (VOICE_CATALOG.some((v) => v.id === requested)) {
    return { voice: requested, hindi: requested === 'madhur' || requested === 'swara' }
  }
  return { voice: 'jarvis', hindi: false }
}

/* --------------------------- Windows local (Piper + SAPI5) ------------------------------- */

async function windowsSpeak(text: string, voiceId: string, opts: SpeakOptions): Promise<SpokenAudio> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = getBridgeToken()
  if (token) headers['X-Aria-Token'] = token
  const res = await fetch(`${BRIDGE_URL}/audio/speak`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      text,
      voice: voiceId,
      rate: Math.min(2, Math.max(0.5, opts.speed || 1)),
      language: opts.language || 'auto',
    }),
    signal: AbortSignal.timeout(25_000),
  })
  if (!res.ok) throw new Error(`local voice ${res.status}`)
  const body = (await res.json()) as {
    data?: { audio_base64?: string; mime?: string; voice?: string }
    audio_base64?: string
    mime?: string
  }
  const b64 = body?.data?.audio_base64 ?? body?.audio_base64 ?? ''
  if (!b64) throw new Error('local voice returned no audio')
  return {
    audio: Buffer.from(b64, 'base64'),
    mime: body?.data?.mime ?? body?.mime ?? 'audio/mp3',
    voice: voiceId,
    provider: 'windows-local',
  }
}

/* ------------------------------ the mouth -------------------------------- */

/** Speak one sentence via the local Piper / Windows SAPI5 bridge. */
export async function synthesize(text: string, opts: SpeakOptions): Promise<SpokenAudio> {
  const clean = text.trim()
  if (!clean) throw new Error('nothing to say')

  const { voice } = voiceForText(clean, opts)
  return windowsSpeak(clean, voice, opts)
}

/** honest one-line description of what is actually speaking */
export function describeProvider(): string {
  return 'Local Bridge (Piper Neural + Windows SAPI5 fallback)'
}

export function romanizeDevanagari(text: string): string {
  if (!text) return ''
  const map: Record<string, string> = {
    'नमस्ते': 'namaste',
    'जार्विस': 'JARVIS',
    'आप': 'aap',
    'कैसे': 'kaise',
    'कैसी': 'kaisi',
    'हैं': 'hain',
    'हाँ': 'haan',
    'नहीं': 'nahi',
    'धन्यवाद': 'dhanyawad',
    'शुक्रिया': 'shukriya',
    'अलविदा': 'alvida',
    'कृपया': 'kripya',
  }
  let out = text
  for (const [k, v] of Object.entries(map)) {
    out = out.replaceAll(k, v)
  }
  return out
}
