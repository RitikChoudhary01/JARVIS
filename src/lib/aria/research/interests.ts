/* The user's standing research interests - TOPIC CONTEXT ONLY.
 * These are declared research topics, never personal memory contents, and they
 * are used solely to sharpen planning when directly relevant to a request. */

import { db } from '@/lib/db'

const KEY = 'research.interests'

const DEFAULT_INTERESTS = [
  'AI automation',
  'AI agents',
  'n8n',
  'AI startups',
  'Electric mobility',
  'Battery management systems',
  'Business opportunities',
  'Technology research',
]

export async function getResearchInterests(): Promise<string[]> {
  try {
    const row = await db.setting.findUnique({ where: { key: KEY } })
    if (!row || !row.value) return DEFAULT_INTERESTS
    const parsed: unknown = JSON.parse(row.value)
    if (Array.isArray(parsed)) {
      const list = parsed.map((v) => String(v).slice(0, 80)).filter(Boolean)
      return list.slice(0, 24)
    }
  } catch {
    /* fall back to defaults */
  }
  return DEFAULT_INTERESTS
}

export async function setResearchInterests(list: string[]): Promise<string[]> {
  const clean = list.map((v) => v.trim().slice(0, 80)).filter(Boolean).slice(0, 24)
  await db.setting.upsert({
    where: { key: KEY },
    update: { value: JSON.stringify(clean) },
    create: { key: KEY, value: JSON.stringify(clean) },
  })
  return clean
}
