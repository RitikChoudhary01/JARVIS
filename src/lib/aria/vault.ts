import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'

/**
 * Aria's sealed memory vault.
 *
 * What this guarantees:
 * - Memory values are encrypted at rest with AES-256-GCM (SQLite never holds plaintext).
 * - The list API never returns values - only labels and metadata. Revealing a value
 *   requires the vault passphrase, is audited, and is meant to be short-lived.
 * - Aria herself may read them server-side (to take care of you in conversation),
 *   but she never recites them as a list - that is the persona's law.
 *
 * The master key lives in a file next to the database (db/.aria-vault-key, mode 600),
 * not inside the database itself.
 */

const KEY_FILE = path.join(process.cwd(), 'db', '.aria-vault-key')
const SETTING_HASH = 'vault.pass.hash'
const SETTING_SALT = 'vault.pass.salt'

let masterKey: Buffer | null = null
let migratedThisProcess = false

/* ------------------------------- crypto ------------------------------- */

function getMasterKey(): Buffer {
  if (masterKey && masterKey.length === 32) return masterKey
  try {
    const hex = readFileSync(KEY_FILE, 'utf8').trim()
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      masterKey = Buffer.from(hex, 'hex')
      return masterKey
    }
  } catch {
    /* first run - fall through and create it */
  }
  const key = randomBytes(32)
  try {
    mkdirSync(path.dirname(KEY_FILE), { recursive: true })
    writeFileSync(KEY_FILE, `${key.toString('hex')}\n`, { mode: 0o600 })
    chmodSync(KEY_FILE, 0o600)
  } catch (e) {
    console.error('[vault] could not persist the master key file:', e)
  }
  masterKey = key
  return key
}

export interface Sealed {
  valueEnc: string
  iv: string
  tag: string
}

export function encryptValue(plain: string): Sealed {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', getMasterKey(), iv)
  const valueEnc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('base64')
  return { valueEnc, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') }
}

export function decryptValue(sealed: { valueEnc: string | null; iv: string | null; tag: string | null }): string {
  if (!sealed.valueEnc || !sealed.iv || !sealed.tag) return ''
  try {
    const decipher = createDecipheriv('aes-256-gcm', getMasterKey(), Buffer.from(sealed.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(sealed.valueEnc, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

/* ----------------------------- migration ----------------------------- */

/** One-time: seal any plaintext rows left over from before the vault existed. */
export async function ensureVaultMigrated(): Promise<void> {
  if (migratedThisProcess) return
  try {
    const rows = await db.memory.findMany({ where: { value: { not: '' } } })
    for (const row of rows) {
      const sealed = row.valueEnc
        ? { valueEnc: row.valueEnc, iv: row.iv ?? '', tag: row.tag ?? '' }
        : encryptValue(row.value)
      await db.memory.update({
        where: { id: row.id },
        data: { valueEnc: sealed.valueEnc, iv: sealed.iv, tag: sealed.tag, value: '' },
      })
    }
    migratedThisProcess = rows.length === 0 || true
  } catch (e) {
    console.error('[vault] migration skipped:', e)
  }
}

/* ------------------------------- reads -------------------------------- */

export const MEMORY_CATEGORIES = ['facts', 'preferences', 'tasks', 'context'] as const
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number]
export const STALE_MEMORY_DAYS = 30

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our', 'out',
  'with', 'that', 'this', 'have', 'from', 'they', 'will', 'what', 'when', 'where', 'which', 'their',
  'about', 'there', 'would', 'could', 'should', 'into', 'just', 'like', 'some', 'more', 'very',
  'been', 'than', 'them', 'then', 'your', 'mine', 'with', 'how', 'why', 'who', 'did', 'does', 'doing',
])

export function normalizeMemoryCategory(cat: unknown): MemoryCategory {
  const c = String(cat || '').trim().toLowerCase()
  if (c === 'preference' || c === 'preferences' || c === 'like' || c === 'likes') return 'preferences'
  if (c === 'task' || c === 'tasks' || c === 'goal' || c === 'goals' || c === 'project' || c === 'projects' || c === 'todo') return 'tasks'
  if (c === 'context' || c === 'identity' || c === 'relationship' || c === 'person' || c === 'people') return 'context'
  return 'facts'
}

function isRowStale(
  row: {
    category?: string
    source?: string
    accessCount?: number
    lastAccessedAt?: Date | null
    updatedAt?: Date
    createdAt?: Date
  },
  nowMs = Date.now(),
): boolean {
  if (row.source?.startsWith('stale:')) return true
  const cat = normalizeMemoryCategory(row.category)
  if (cat !== 'facts') return false
  const cutoffMs = nowMs - STALE_MEMORY_DAYS * 24 * 60 * 60 * 1000
  const lastTouch = row.lastAccessedAt?.getTime() ?? row.updatedAt?.getTime() ?? row.createdAt?.getTime() ?? nowMs
  return (row.accessCount ?? 0) === 0 && lastTouch < cutoffMs
}

type MemoryRow = Awaited<ReturnType<typeof db.memory.findMany>>[number]

export interface DecryptedMemory {
  id: string
  category: string
  key: string
  value: string
  confidence: number
  source: string
  updatedAt: Date
  accessCount: number
  lastAccessedAt: Date | null
  stale: boolean
}

/** Rows in, decrypted values out - server-side only, never for API responses. */
export function decryptRows(rows: MemoryRow[]): DecryptedMemory[] {
  const nowMs = Date.now()
  return rows.map((row) => ({
    id: row.id,
    category: row.category,
    key: row.key,
    value: row.value ? row.value : decryptValue(row),
    confidence: row.confidence,
    source: row.source,
    updatedAt: row.updatedAt,
    accessCount: row.accessCount,
    lastAccessedAt: row.lastAccessedAt,
    stale: isRowStale(row, nowMs),
  }))
}

let lastExpirySweepAt = 0
const EXPIRY_SWEEP_INTERVAL_MS = 15 * 60_000

/**
 * Auto-expiry: facts older than 30 days with no access are marked as stale
 * so they are excluded from normal prompt injection without losing auditability.
 */
export async function markStaleMemories(maxAgeDays = STALE_MEMORY_DAYS): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000)
  try {
    const candidates = await db.memory.findMany({
      where: {
        category: { in: ['facts', 'fact'] },
        source: { not: { startsWith: 'stale:' } },
        updatedAt: { lt: cutoff },
        OR: [
          { accessCount: 0, lastAccessedAt: null },
          { lastAccessedAt: { lt: cutoff } },
        ],
      },
      select: { id: true, source: true, confidence: true },
    })
    if (candidates.length === 0) return 0
    for (const row of candidates) {
      await db.memory.update({
        where: { id: row.id },
        data: {
          source: row.source.startsWith('stale:') ? row.source : `stale:${row.source}`,
          confidence: Math.min(row.confidence, 15),
        },
      })
    }
    await logVaultAudit('expired', null, `marked ${candidates.length} stale fact(s) older than ${maxAgeDays}d without access`)
    return candidates.length
  } catch (e) {
    console.error('[vault] stale memory sweep failed:', e)
    return 0
  }
}

async function maybeSweepStaleMemories(): Promise<void> {
  const now = Date.now()
  if (now - lastExpirySweepAt < EXPIRY_SWEEP_INTERVAL_MS) return
  lastExpirySweepAt = now
  await markStaleMemories()
}

/** Record access on memories actually injected into a prompt so active facts stay fresh. */
export async function touchMemories(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  try {
    await db.memory.updateMany({
      where: { id: { in: ids } },
      data: {
        accessCount: { increment: 1 },
        lastAccessedAt: new Date(),
      },
    })
  } catch {
    /* non-critical telemetry */
  }
}

/* ------------------------ selective memory scoring ------------------------ */

export interface MemoryCandidate {
  id?: string
  category: string
  key: string
  value: string
  confidence?: number
  updatedAt?: Date
  lastAccessedAt?: Date | null
  accessCount?: number
  stale?: boolean
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
}

function categoryIntentBoost(queryLower: string, category: string): number {
  const canon = normalizeMemoryCategory(category)
  if (canon === 'tasks' && /\b(task|todo|project|goal|plan|deadline|build|ship|finish|working on)\b/.test(queryLower)) {
    return 0.8
  }
  if (canon === 'preferences' && /\b(prefer|like|love|hate|favorite|style|tone|want|rather|format)\b/.test(queryLower)) {
    return 0.8
  }
  if (canon === 'context' && /\b(who|name|live|family|friend|team|company|role|location|where|my)\b/.test(queryLower)) {
    return 0.7
  }
  if (canon === 'context') return 0.25 // core identity/context has a modest baseline prior
  return 0
}

export function scoreMemoryRelevance(
  memory: MemoryCandidate,
  query: string,
  nowMs = Date.now(),
  indexFallback = 0,
): number {
  if (memory.stale) return -100
  const qLower = query.toLowerCase()
  const qTokens = tokenize(query)
  const keyTokens = new Set(tokenize(memory.key))
  const valTokens = new Set(tokenize(memory.value))

  let keywordScore = 0
  if (qTokens.length > 0) {
    let hits = 0
    for (const tok of qTokens) {
      if (keyTokens.has(tok)) {
        hits += 1.6
      } else if (valTokens.has(tok)) {
        hits += 1.0
      } else if (tok.length >= 4) {
        // partial stem/prefix match
        const prefix = tok.slice(0, 4)
        for (const mt of keyTokens) {
          if (mt.startsWith(prefix)) {
            hits += 0.8
            break
          }
        }
        for (const mt of valTokens) {
          if (mt.startsWith(prefix)) {
            hits += 0.5
            break
          }
        }
      }
    }
    keywordScore = hits / Math.sqrt(qTokens.length)
  }

  // Recency bias: exponential decay (14-day half-life) or index prior when timestamps aren't provided
  let recencyScore = 0
  const refDate = memory.lastAccessedAt ?? memory.updatedAt
  if (refDate instanceof Date && !Number.isNaN(refDate.getTime())) {
    const ageDays = Math.max(0, (nowMs - refDate.getTime()) / (24 * 60 * 60 * 1000))
    recencyScore = Math.exp(-ageDays / 14)
  } else {
    recencyScore = 1 / (1 + indexFallback * 0.15)
  }

  const catBoost = categoryIntentBoost(qLower, memory.category)
  const confidenceBoost = ((memory.confidence ?? 80) / 100) * 0.25
  const accessBoost = Math.min(0.3, ((memory.accessCount ?? 0) * 0.05))

  return keywordScore * 3.0 + recencyScore * 1.4 + catBoost + confidenceBoost + accessBoost
}

/**
 * Select only the top N (default 8, bounded 5..10) most relevant + recent
 * non-stale memories from an in-memory candidate list.
 */
export function selectRelevantMemoriesFromList<T extends MemoryCandidate>(
  memories: T[],
  query: string,
  opts: { limit?: number; includeStale?: boolean } = {},
): T[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 8, 10))
  const nowMs = Date.now()
  const active = opts.includeStale ? memories : memories.filter((m) => !m.stale)
  if (active.length <= limit) return active

  return active
    .map((m, idx) => ({ m, score: scoreMemoryRelevance(m, query, nowMs, idx) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.m)
}

/**
 * Selective memory injection from the vault:
 * scores memories by keyword relevance + recency bias, excludes stale facts,
 * injects only the top 5-10, and records access counts.
 */
export async function selectRelevantMemories(
  query: string,
  opts: { limit?: number; includeStale?: boolean; categories?: string[] } = {},
): Promise<DecryptedMemory[]> {
  await ensureVaultMigrated()
  await maybeSweepStaleMemories()

  const where: Prisma.MemoryWhereInput = {}
  if (!opts.includeStale) {
    where.source = { not: { startsWith: 'stale:' } }
  }
  if (opts.categories?.length) {
    where.category = { in: opts.categories }
  }

  const rows = await db.memory.findMany({
    where,
    orderBy: { updatedAt: 'desc' },
    take: 150,
  })
  const decrypted = decryptRows(rows)
  const selected = selectRelevantMemoriesFromList(decrypted, query, {
    limit: opts.limit ?? 8,
    includeStale: opts.includeStale,
  })
  void touchMemories(selected.map((m) => m.id))
  return selected
}

/** Decrypted memories for Aria's own use (brain, briefing, outreach). */
export async function readMemories(
  opts: { where?: Prisma.MemoryWhereInput; take?: number; orderBy?: 'recent'; query?: string; includeStale?: boolean } = {},
): Promise<DecryptedMemory[]> {
  if (opts.query !== undefined) {
    return selectRelevantMemories(opts.query, {
      limit: opts.take ?? 8,
      includeStale: opts.includeStale,
    })
  }
  await ensureVaultMigrated()
  await maybeSweepStaleMemories()
  const where: Prisma.MemoryWhereInput = opts.includeStale
    ? { ...(opts.where ?? {}) }
    : { ...(opts.where ?? {}), source: { not: { startsWith: 'stale:' } } }
  const rows = await db.memory.findMany({
    where,
    ...(opts.take ? { take: opts.take } : {}),
    orderBy: opts.orderBy === 'recent' ? { updatedAt: 'desc' } : { category: 'asc' },
  })
  const decrypted = decryptRows(rows)
  return opts.includeStale ? decrypted : decrypted.filter((m) => !m.stale)
}

/** Metadata only - this is the ONLY shape safe to send to the client. */
export function sealMeta(row: {
  id: string
  category: string
  key: string
  confidence: number
  source: string
  updatedAt: Date
  accessCount: number
  lastAccessedAt: Date | null
}) {
  return {
    id: row.id,
    category: row.category,
    key: row.key,
    confidence: row.confidence,
    source: row.source,
    updatedAt: row.updatedAt,
    accessCount: row.accessCount,
    lastAccessedAt: row.lastAccessedAt,
  }
}

/* ------------------------------- writes ------------------------------- */

/** Write a memory the way it must always be written: sealed. */
export async function writeMemory(input: {
  category: string
  key: string
  value: string
  source?: string
  confidence?: number
}) {
  const key = input.key.slice(0, 80)
  const sealed = encryptValue(input.value.slice(0, 400))
  const source = (input.source ?? 'conversation').replace(/^stale:/, '')
  return db.memory.upsert({
    where: { category_key: { category: input.category, key } },
    update: {
      ...sealed,
      value: '',
      source,
      updatedAt: new Date(),
      ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
    },
    create: {
      category: input.category,
      key,
      ...sealed,
      value: '',
      source,
      confidence: input.confidence ?? 85,
    },
  })
}

/* ---------------------------- the ledger ------------------------------ */

export async function logVaultAudit(action: string, key?: string | null, detail?: string): Promise<void> {
  try {
    await db.memoryAudit.create({ data: { action, key: key ?? null, detail: detail ?? null } })
  } catch (e) {
    console.error('[vault] audit failed:', e)
  }
}

/* --------------------------- the passphrase --------------------------- */

function hashPassphrase(passphrase: string, saltHex: string): string {
  return scryptSync(passphrase, Buffer.from(saltHex, 'hex'), 32, { N: 16384, r: 8, p: 1 }).toString('hex')
}

export async function vaultHasPassphrase(): Promise<boolean> {
  const rows = await db.setting.findMany({ where: { key: { in: [SETTING_HASH, SETTING_SALT] } } })
  return rows.some((r) => r.key === SETTING_HASH) && rows.some((r) => r.key === SETTING_SALT)
}

export async function setVaultPassphrase(passphrase: string): Promise<void> {
  const salt = randomBytes(16).toString('hex')
  const hash = hashPassphrase(passphrase, salt)
  await db.setting.upsert({
    where: { key: SETTING_SALT },
    update: { value: salt },
    create: { key: SETTING_SALT, value: salt },
  })
  await db.setting.upsert({
    where: { key: SETTING_HASH },
    update: { value: hash },
    create: { key: SETTING_HASH, value: hash },
  })
}

export async function verifyVaultPassphrase(passphrase: string): Promise<boolean> {
  const [hashRow, saltRow] = await Promise.all([
    db.setting.findUnique({ where: { key: SETTING_HASH } }),
    db.setting.findUnique({ where: { key: SETTING_SALT } }),
  ])
  if (!hashRow || !saltRow) return false
  const expected = Buffer.from(hashRow.value, 'hex')
  const actual = Buffer.from(hashPassphrase(passphrase, saltRow.value), 'hex')
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

/* --------------------- gentle brute-force damping --------------------- */

const MAX_FAILS = 8
const WINDOW_MS = 5 * 60 * 1000
let fails = 0
let windowStart = 0
let lockedUntil = 0

export function vaultIsCoolingDown(): boolean {
  return Date.now() < lockedUntil
}

export function noteVaultFailure(): void {
  const now = Date.now()
  if (now - windowStart > WINDOW_MS) {
    fails = 0
    windowStart = now
  }
  fails += 1
  if (fails >= MAX_FAILS) {
    lockedUntil = now + WINDOW_MS
    fails = 0
  }
}

export function noteVaultSuccess(): void {
  fails = 0
}
