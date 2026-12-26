/* Taught ways of working: task procedures the user explained to Aria.
 * Plain working knowledge - deliberately separate from sealed personal memory. */

import { db } from '@/lib/db'

export interface TaughtSkill {
  id: string
  name: string
  description: string
  steps: string[]
  enabled: boolean
  useCount: number
  lastUsedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

function parseSteps(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.map((s) => String(s).trim()).filter(Boolean).slice(0, 24)
    }
  } catch {
    /* fall through to line mode */
  }
  return raw
    .split(/\r?\n|→|->/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 24)
}

function serialize(row: {
  id: string
  name: string
  description: string
  steps: string
  enabled: boolean
  useCount: number
  lastUsedAt: Date | null
  createdAt: Date
  updatedAt: Date
}): TaughtSkill {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    steps: parseSteps(row.steps),
    enabled: row.enabled,
    useCount: row.useCount,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** the enabled skills, in the shape the brain prompt wants */
export async function loadEnabledSkills(): Promise<{ id: string; name: string; description: string; steps: string[] }[]> {
  try {
    const rows = await db.skill.findMany({
      where: { enabled: true },
      orderBy: { updatedAt: 'asc' },
      take: 30,
      select: { id: true, name: true, description: true, steps: true },
    })
    return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, steps: parseSteps(r.steps) }))
  } catch {
    return []
  }
}

export async function listSkills(): Promise<TaughtSkill[]> {
  const rows = await db.skill.findMany({
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      name: true,
      description: true,
      steps: true,
      enabled: true,
      useCount: true,
      lastUsedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  })
  return rows.map(serialize)
}

export interface SaveSkillInput {
  name: string
  description: string
  steps: string[]
}

export async function saveSkill(input: SaveSkillInput): Promise<TaughtSkill> {
  const name = input.name.trim().slice(0, 80)
  const description = input.description.trim().slice(0, 400)
  const steps = input.steps.map((s) => s.trim()).filter(Boolean).slice(0, 24)
  if (!name) throw new Error('Give this way of working a name')
  if (steps.length === 0) throw new Error('Explain at least one step')
  const row = await db.skill.upsert({
    where: { name },
    update: {
      description: description || 'the way they want this kind of work done',
      steps: JSON.stringify(steps),
      enabled: true,
      updatedAt: new Date(),
    },
    create: {
      name,
      description: description || 'the way they want this kind of work done',
      steps: JSON.stringify(steps),
      enabled: true,
    },
  })
  return serialize(row)
}

export async function markSkillUsed(id: string): Promise<void> {
  await db.skill
    .update({ where: { id }, data: { useCount: { increment: 1 }, lastUsedAt: new Date() } })
    .catch(() => undefined)
}
