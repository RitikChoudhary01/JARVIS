/* ------------------------------------------------------------------------
   ARIA SECURE STORE - what she keeps, sealed on her side of the wire.

   Sessions and memories live in files under ./data and are NEVER sent to
   the browser raw; she demonstrates them only through her own words.
------------------------------------------------------------------------- */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Bun gives import.meta.dir; Node gives fileURLToPath(import.meta.url). Both work. */
const HERE = (import.meta as { dir?: string }).dir ?? path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(HERE, 'data')
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json')
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json')

export interface MemoryItem {
  category: string
  key: string
  value: string
}

export interface StoredSession {
  history: { role: 'user' | 'assistant'; content: string }[]
  /** older files may only carry voice + speed; everything is re-sanitised */
  settings: {
    voice: string
    speed: number
    style?: string
    language?: string
    verbosity?: string
  }
  conversationId?: string
  savedAt: number
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
}

export function loadSessions(): Record<string, StoredSession> {
  try {
    ensureDir()
    if (!fs.existsSync(SESSIONS_FILE)) return {}
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')) as Record<string, StoredSession>
    // talks older than three days quietly fade
    const cutoff = Date.now() - 3 * 24 * 3600 * 1000
    const fresh: Record<string, StoredSession> = {}
    for (const [id, s] of Object.entries(raw)) {
      if (s && typeof s.savedAt === 'number' && s.savedAt > cutoff) fresh[id] = s
    }
    return fresh
  } catch {
    return {}
  }
}

export function saveSessions(all: Record<string, StoredSession>) {
  try {
    ensureDir()
    // the newest twenty-five talks stay
    const entries = Object.entries(all)
      .sort((a, b) => (b[1].savedAt ?? 0) - (a[1].savedAt ?? 0))
      .slice(0, 25)
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(Object.fromEntries(entries), null, 2))
  } catch {
    /* her notes can wait */
  }
}

export function loadMemories(): MemoryItem[] {
  try {
    ensureDir()
    if (!fs.existsSync(MEMORY_FILE)) return []
    const raw = JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8')) as { items?: MemoryItem[] }
    return Array.isArray(raw.items) ? raw.items.slice(-60) : []
  } catch {
    return []
  }
}

export function saveMemories(items: MemoryItem[]) {
  try {
    ensureDir()
    fs.writeFileSync(MEMORY_FILE, JSON.stringify({ items: items.slice(-60) }, null, 2))
  } catch {
    /* her notes can wait */
  }
}
