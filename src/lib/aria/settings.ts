import { db } from '@/lib/db'
import fs from 'fs'
import path from 'path'

export interface AriaSettings {
  userName: string
  voiceEnabled: boolean
  autoSpeak: boolean
  voice: string
  speechRate: number
  bridgeUrl: string
  bridgeToken: string
  /** master switch: when off she stops retrieving memories into conversations
   *  and stops saving new ones. Records stay sealed and preserved. */
  memoryEnabled: boolean
  /** when off she asks before writing anything new down */
  memoryAutoSave: boolean
  /** proactive background heartbeat checks */
  heartbeatEnabled: boolean
  heartbeatIntervalMin: number
}

export const SETTING_KEYS = [
  'userName',
  'voiceEnabled',
  'autoSpeak',
  'voice',
  'speechRate',
  'bridgeUrl',
  'bridgeToken',
  'memoryEnabled',
  'memoryAutoSave',
  'heartbeatEnabled',
  'heartbeatIntervalMin',
] as const

const DEFAULTS: Record<string, string> = {
  userName: '',
  voiceEnabled: 'true',
  autoSpeak: 'true',
  voice: 'jarvis', // crisp British male JARVIS voice (en-GB-RyanNeural)
  speechRate: '1',
  bridgeUrl: '',
  bridgeToken: '',
  memoryEnabled: 'true',
  memoryAutoSave: 'true',
  heartbeatEnabled: 'true',
  heartbeatIntervalMin: '15',
}

/** Voice options surfaced in the UI. */
export const VOICES: { id: string; label: string }[] = [
  { id: 'jarvis', label: 'JARVIS — Ryan (Crisp British Male)' },
  { id: 'jarvis-calm', label: 'JARVIS — Thomas (Calm British Male)' },
  { id: 'prabhat', label: 'Prabhat — Indian English Male' },
  { id: 'madhur', label: 'Madhur — Hindi Male' },
  { id: 'neerja', label: 'Neerja — Indian English Female' },
  { id: 'swara', label: 'Swara — Hindi Female' },
]

async function ensureBridgeToken() {
  const row = await db.setting.findUnique({ where: { key: 'bridgeToken' } })
  if (row && row.value) return
  // adopt the device agent's own token when it exists - the app and the agent
  // stay in sync by default instead of inventing a token the agent rejects
  try {
    const tokenPath = path.resolve(process.cwd(), 'device-agent', 'aria_token.txt')
    const disk = fs.existsSync(tokenPath) ? fs.readFileSync(tokenPath, 'utf8').trim() : ''
    if (disk) {
      await db.setting.upsert({
        where: { key: 'bridgeToken' },
        update: { value: disk },
        create: { key: 'bridgeToken', value: disk },
      })
      return
    }
  } catch {}
  let token = ''
  try {
    token = Array.from(crypto.getRandomValues(new Uint8Array(18)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    token = String(Date.now()) + Math.random().toString(16).slice(2)
  }
  await db.setting.upsert({
    where: { key: 'bridgeToken' },
    update: { value: token },
    create: { key: 'bridgeToken', value: token },
  })
}

export async function getSettings(): Promise<AriaSettings> {
  await ensureBridgeToken()
  const rows = await db.setting.findMany()
  const map: Record<string, string> = { ...DEFAULTS }
  for (const r of rows) if (r.value !== '') map[r.key] = r.value
  return {
    userName: map.userName ?? '',
    voiceEnabled: map.voiceEnabled !== 'false',
    autoSpeak: map.autoSpeak !== 'false',
    voice: map.voice && map.voice !== 'tongtong' && map.voice !== 'aarav' ? map.voice : 'jarvis',
    speechRate: parseFloat(map.speechRate || '1') || 1,
    bridgeUrl: map.bridgeUrl ?? '',
    bridgeToken: map.bridgeToken ?? '',
    memoryEnabled: map.memoryEnabled !== 'false',
    memoryAutoSave: map.memoryAutoSave !== 'false',
    heartbeatEnabled: map.heartbeatEnabled !== 'false',
    heartbeatIntervalMin: Math.max(1, Math.min(120, Number(map.heartbeatIntervalMin) || 15)),
  }
}

export async function setSettings(patch: Record<string, string>) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(SETTING_KEYS as readonly string[]).includes(key)) continue
    await db.setting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    })
  }
}
