import { createHash } from 'node:crypto'
import { db } from '../db'
import { decryptRows } from './vault'

export type RagSourceType = 'memory' | 'blueprint' | 'conversation' | 'report' | 'doc'

export interface RagSearchResult {
  id: string
  sourceType: RagSourceType
  sourceId: string
  title: string
  content: string
  score: number
  metadata: Record<string, unknown>
}

interface CachedChunk {
  id: string
  sourceType: RagSourceType
  sourceId: string
  title: string
  content: string
  vec: Float32Array
  tokens: Set<string>
  metadata: Record<string, unknown>
  updatedAtMs: number
}

const DIM = 256
const CACHE_TTL_MS = 30_000

const globalForRag = globalThis as unknown as {
  __ariaRagCache?: { loadedAt: number; chunks: CachedChunk[] }
  __ariaRagSyncAt?: number
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our', 'out',
  'with', 'that', 'this', 'have', 'from', 'they', 'will', 'what', 'when', 'where', 'which', 'their',
  'about', 'there', 'would', 'could', 'should', 'into', 'just', 'like', 'some', 'more', 'very',
  'been', 'than', 'them', 'then', 'your', 'hai', 'hain', 'ka', 'ki', 'ke', 'ko', 'se', 'me', 'mein',
  'par', 'pe', 'kya', 'karo', 'krna', 'karna', 'tha', 'thi', 'the', 'aur', 'bhi', 'toh', 'to', 'ya',
  'ek', 'ye', 'wo', 'main', 'hum', 'tum', 'aap', 'bhai', 'bro', 'sir', 'aria', 'please',
])

/** Map common Hinglish + English domain terms to shared semantic anchors. */
const SYNONYM_ANCHORS: Record<string, string> = {
  // coding & architecture
  bug: '_defect_', error: '_defect_', crash: '_defect_', broken: '_defect_', fail: '_defect_',
  failed: '_defect_', issue: '_defect_', fix: '_defect_', debug: '_defect_', patch: '_defect_',
  db: '_database_', database: '_database_', sql: '_database_', sqlite: '_database_',
  postgres: '_database_', postgresql: '_database_', prisma: '_database_', schema: '_database_',
  supabase: '_database_', table: '_database_', migration: '_database_',
  deploy: '_deploy_', deployment: '_deploy_', docker: '_deploy_', build: '_deploy_',
  server: '_deploy_', hosting: '_deploy_', prod: '_deploy_', production: '_deploy_', ci: '_deploy_',
  auth: '_auth_', login: '_auth_', oauth: '_auth_', token: '_auth_', jwt: '_auth_', password: '_auth_',
  voice: '_voice_', mic: '_voice_', microphone: '_voice_', audio: '_voice_', speak: '_voice_',
  bolna: '_voice_', suno: '_voice_', awaaz: '_voice_', tts: '_voice_', stt: '_voice_',
  // business & gnanova OS
  payment: '_billing_', pay: '_billing_', billing: '_billing_', stripe: '_billing_',
  invoice: '_billing_', paisa: '_billing_', paise: '_billing_', rupee: '_billing_', price: '_billing_',
  agent: '_agentic_', agents: '_agentic_', workflow: '_agentic_', mcp: '_agentic_',
  automation: '_agentic_', multiagent: '_agentic_', orchestrator: '_agentic_',
  blueprint: '_plan_', roadmap: '_plan_', milestone: '_plan_', milestones: '_plan_',
  architecture: '_plan_', spec: '_plan_', plan: '_plan_', phase: '_plan_',
  crm: '_crm_', lead: '_crm_', leads: '_crm_', client: '_crm_', customer: '_crm_', outreach: '_crm_',
  test: '_test_', tests: '_test_', testing: '_test_', pytest: '_test_', unittest: '_test_', jest: '_test_',
}

function fnv1a(str: string, seed = 2166136261): number {
  let h = seed >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function tokenizeSemantic(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
  const out: string[] = []
  for (const tok of raw) {
    out.push(tok)
    const anchor = SYNONYM_ANCHORS[tok]
    if (anchor) out.push(anchor)
  }
  return out
}

/** Fast deterministic 256-dim L2-normalized hybrid vector (words + bigrams + char n-grams + anchors). */
export function embedText(text: string): Float32Array {
  const vec = new Float32Array(DIM)
  const clean = text.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!clean) return vec

  const tokens = tokenizeSemantic(clean)
  const addFeature = (feat: string, weight: number) => {
    const h = fnv1a(feat)
    const idx = h % DIM
    const sign = (h >>> 31) === 1 ? 1 : -1
    vec[idx] += sign * weight
  }

  // Word unigrams + synonym anchors
  for (const tok of tokens) {
    addFeature(`w:${tok}`, tok.startsWith('_') ? 2.4 : 2.0)
  }

  // Word bigrams
  for (let i = 0; i < tokens.length - 1 && i < 160; i++) {
    if (!tokens[i].startsWith('_') && !tokens[i + 1].startsWith('_')) {
      addFeature(`b:${tokens[i]}_${tokens[i + 1]}`, 1.5)
    }
  }

  // Character 3-grams & 4-grams (captures Hinglish spellings + stems, bounded for speed)
  const sample = clean.slice(0, 900)
  for (let i = 0; i <= sample.length - 3; i++) {
    const g3 = sample.slice(i, i + 3)
    if (!g3.includes(' ')) addFeature(`c3:${g3}`, 0.6)
    if (i <= sample.length - 4) {
      const g4 = sample.slice(i, i + 4)
      if (!g4.includes(' ')) addFeature(`c4:${g4}`, 0.7)
    }
  }

  // L2 normalize
  let normSq = 0
  for (let i = 0; i < DIM; i++) normSq += vec[i] * vec[i]
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq)
    for (let i = 0; i < DIM; i++) vec[i] *= inv
  }
  return vec
}

function serializeVector(vec: Float32Array): string {
  const arr = new Array<number>(vec.length)
  for (let i = 0; i < vec.length; i++) arr[i] = Math.round(vec[i] * 10000) / 10000
  return JSON.stringify(arr)
}

function parseVector(json: string): Float32Array {
  const vec = new Float32Array(DIM)
  try {
    const arr = JSON.parse(json) as number[]
    if (Array.isArray(arr)) {
      const n = Math.min(DIM, arr.length)
      for (let i = 0; i < n; i++) vec[i] = Number(arr[i]) || 0
    }
  } catch {
    /* ignore malformed vector */
  }
  return vec
}

function cosineSim(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < DIM; i++) sum += a[i] * b[i]
  return sum
}

function hashContent(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

export function chunkText(text: string, maxChars = 650, overlap = 90): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]

  const blocks = clean.split(/\n{2,}|(?=^#{1,4}\s)|(?=^\s*M[0-9]+\b)/m).map((b) => b.trim()).filter(Boolean)
  const chunks: string[] = []
  let current = ''

  const pushCurrent = () => {
    const trimmed = current.trim()
    if (trimmed) chunks.push(trimmed)
  }

  for (const block of blocks) {
    if (block.length > maxChars) {
      if (current) {
        pushCurrent()
        current = ''
      }
      let start = 0
      while (start < block.length) {
        const slice = block.slice(start, start + maxChars).trim()
        if (slice) chunks.push(slice)
        if (start + maxChars >= block.length) break
        start += Math.max(120, maxChars - overlap)
      }
      continue
    }
    if ((current.length + block.length + 2) <= maxChars) {
      current = current ? `${current}\n\n${block}` : block
    } else {
      pushCurrent()
      const tail = current.slice(-overlap).trim()
      current = tail && (tail.length + block.length + 2 <= maxChars) ? `${tail}\n\n${block}` : block
    }
  }
  pushCurrent()
  return chunks.slice(0, 80)
}

export function invalidateRagCache(): void {
  globalForRag.__ariaRagCache = undefined
}

async function replaceSourceChunks(
  sourceType: RagSourceType,
  sourceId: string,
  items: { title: string; content: string; metadata?: Record<string, unknown> }[],
): Promise<number> {
  const existing = await db.ragChunk.findMany({
    where: { sourceType, sourceId },
    select: { id: true, contentHash: true },
  })
  const nextHashes = items.map((i) => hashContent(`${i.title}\n${i.content}`))
  if (
    existing.length === items.length &&
    existing.every((row, idx) => row.contentHash === nextHashes[idx])
  ) {
    return 0
  }

  await db.ragChunk.deleteMany({ where: { sourceType, sourceId } })
  if (items.length === 0) {
    invalidateRagCache()
    return 0
  }

  await db.ragChunk.createMany({
    data: items.map((item, idx) => {
      const vec = embedText(`${item.title}\n${item.content}`)
      return {
        sourceType,
        sourceId,
        title: item.title.slice(0, 140),
        content: item.content.slice(0, 2000),
        contentHash: nextHashes[idx],
        vectorJson: serializeVector(vec),
        metadata: item.metadata ? JSON.stringify(item.metadata) : null,
      }
    }),
  })
  invalidateRagCache()
  return items.length
}

/** Index a Project's blueprint, milestones, goal, and stack into RagChunk rows. */
export async function indexProjectIntoRag(projectId: string): Promise<number> {
  const project = await db.project.findUnique({ where: { id: projectId } })
  if (!project) return 0

  const headerParts = [
    `Project: ${project.name}`,
    project.stack ? `Stack: ${project.stack}` : '',
    project.description ? `Goal: ${project.description}` : '',
    project.milestonesJson ? `Milestones JSON:\n${project.milestonesJson}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const items: { title: string; content: string; metadata: Record<string, unknown> }[] = []
  if (headerParts.trim()) {
    items.push({
      title: `${project.name} — Overview & Milestones`,
      content: headerParts.slice(0, 1800),
      metadata: { projectId: project.id, projectName: project.name, part: 'overview' },
    })
  }
  if (project.blueprintText) {
    const chunks = chunkText(project.blueprintText, 650, 90)
    chunks.forEach((chunk, idx) => {
      items.push({
        title: `${project.name} Blueprint [${idx + 1}/${chunks.length}]`,
        content: chunk,
        metadata: { projectId: project.id, projectName: project.name, chunkIndex: idx },
      })
    })
  }
  return replaceSourceChunks('blueprint', project.id, items)
}

/** Index decrypted vault memories so semantic recall works cleanly across notes. */
export async function syncMemoryIntoRag(): Promise<number> {
  const rows = await db.memory.findMany({
    where: { source: { not: { startsWith: 'stale:' } } },
    orderBy: { updatedAt: 'desc' },
    take: 250,
  })
  const decrypted = decryptRows(rows).filter((m) => !m.stale && m.value.trim())

  const items = decrypted.map((m) => ({
    id: m.id,
    title: `[${m.category}] ${m.key}`,
    content: `${m.key}: ${m.value}`,
    hash: hashContent(`${m.category}:${m.key}:${m.value}`),
    metadata: JSON.stringify({ category: m.category, key: m.key }),
  }))

  const existing = await db.ragChunk.findMany({
    where: { sourceType: 'memory' },
    select: { id: true, sourceId: true, contentHash: true },
  })
  const existingMap = new Map(existing.map((e) => [e.sourceId, e]))
  const activeIds = new Set(items.map((i) => i.id))

  let changed = 0
  const staleIds = existing.filter((e) => !activeIds.has(e.sourceId)).map((e) => e.id)
  if (staleIds.length > 0) {
    await db.ragChunk.deleteMany({ where: { id: { in: staleIds } } })
    changed += staleIds.length
  }

  for (const item of items) {
    const prev = existingMap.get(item.id)
    if (prev && prev.contentHash === item.hash) continue
    if (prev) {
      await db.ragChunk.delete({ where: { id: prev.id } })
    }
    const vec = embedText(`${item.title}\n${item.content}`)
    await db.ragChunk.create({
      data: {
        sourceType: 'memory',
        sourceId: item.id,
        title: item.title.slice(0, 140),
        content: item.content.slice(0, 1000),
        contentHash: item.hash,
        vectorJson: serializeVector(vec),
        metadata: item.metadata,
      },
    })
    changed++
  }

  if (changed > 0) invalidateRagCache()
  return changed
}

/** Index a finished report or research job into RagChunk. */
export async function syncReportsIntoRag(take = 20): Promise<number> {
  let count = 0
  const reports = await db.report.findMany({ orderBy: { createdAt: 'desc' }, take })
  for (const r of reports) {
    const chunks = chunkText(r.content, 650, 80).slice(0, 10)
    count += await replaceSourceChunks(
      'report',
      r.id,
      chunks.map((c, idx) => ({
        title: `${r.title} (${idx + 1}/${chunks.length})`,
        content: c,
        metadata: { reportId: r.id, kind: 'report' },
      })),
    )
  }

  const jobs = await db.researchJob.findMany({
    where: { status: 'completed', summary: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: 15,
  })
  for (const j of jobs) {
    const text = [j.objective, j.summary ?? '', (j.reportMd ?? '').slice(0, 2200)].filter(Boolean).join('\n\n')
    const chunks = chunkText(text, 650, 80).slice(0, 8)
    count += await replaceSourceChunks(
      'report',
      `research:${j.id}`,
      chunks.map((c, idx) => ({
        title: `Research: ${j.title} (${idx + 1}/${chunks.length})`,
        content: c,
        metadata: { researchJobId: j.id, mode: j.mode },
      })),
    )
  }
  return count
}

/** Index recent meaningful conversations (grouped in pairs) for cross-session recall. */
export async function syncConversationsIntoRag(takeConvs = 20): Promise<number> {
  const convs = await db.conversation.findMany({
    orderBy: { updatedAt: 'desc' },
    take: takeConvs,
    include: { messages: { orderBy: { createdAt: 'asc' }, take: 30 } },
  })

  let count = 0
  for (const conv of convs) {
    const textMsgs = conv.messages.filter((m) => m.kind === 'text' && m.content.trim().length >= 8)
    if (textMsgs.length === 0) continue

    const snippets: { title: string; content: string; metadata: Record<string, unknown> }[] = []
    let buf = ''
    for (const m of textMsgs) {
      const line = `${m.role === 'user' ? 'User' : 'Aria'}: ${m.content.trim().slice(0, 320)}`
      if (buf.length + line.length + 1 > 650 && buf) {
        snippets.push({
          title: `Chat: ${conv.title}`,
          content: buf,
          metadata: { conversationId: conv.id, title: conv.title },
        })
        buf = line
      } else {
        buf = buf ? `${buf}\n${line}` : line
      }
    }
    if (buf) {
      snippets.push({
        title: `Chat: ${conv.title}`,
        content: buf,
        metadata: { conversationId: conv.id, title: conv.title },
      })
    }
    count += await replaceSourceChunks('conversation', conv.id, snippets.slice(-10))
  }
  return count
}

/** Sync all RAG sources (blueprints, vault memories, reports, past conversations). */
export async function syncAllRagSources(opts: { includeMemories?: boolean } = {}): Promise<{
  indexedChunks: number
  totalChunks: number
  durationMs: number
}> {
  const start = Date.now()
  let indexedChunks = 0
  const projects = await db.project.findMany({ select: { id: true } })
  for (const p of projects) {
    indexedChunks += await indexProjectIntoRag(p.id)
  }
  if (opts.includeMemories !== false) {
    indexedChunks += await syncMemoryIntoRag()
  }
  indexedChunks += await syncReportsIntoRag(20)
  indexedChunks += await syncConversationsIntoRag(20)
  globalForRag.__ariaRagSyncAt = Date.now()
  const totalChunks = await db.ragChunk.count()
  return { indexedChunks, totalChunks, durationMs: Date.now() - start }
}

/** Ensure warm index is in memory; auto-sync lightly if DB cache is stale (> 2 min). */
async function ensureWarmCache(): Promise<CachedChunk[]> {
  const now = Date.now()
  const cached = globalForRag.__ariaRagCache
  if (cached && now - cached.loadedAt < CACHE_TTL_MS) {
    return cached.chunks
  }

  const lastSync = globalForRag.__ariaRagSyncAt ?? 0
  if (now - lastSync > 120_000) {
    // Non-blocking background refresh after first cold load
    globalForRag.__ariaRagSyncAt = now
    const count = await db.ragChunk.count().catch(() => 0)
    if (count === 0) {
      await syncAllRagSources().catch(() => undefined)
    } else {
      void syncAllRagSources().catch(() => undefined)
    }
  }

  const rows = await db.ragChunk.findMany({
    orderBy: { updatedAt: 'desc' },
    take: 1200,
  })
  const chunks: CachedChunk[] = rows.map((r) => {
    let metadata: Record<string, unknown> = {}
    if (r.metadata) {
      try {
        metadata = JSON.parse(r.metadata) as Record<string, unknown>
      } catch {
        metadata = {}
      }
    }
    return {
      id: r.id,
      sourceType: r.sourceType as RagSourceType,
      sourceId: r.sourceId,
      title: r.title,
      content: r.content,
      vec: parseVector(r.vectorJson),
      tokens: new Set(tokenizeSemantic(`${r.title} ${r.content}`)),
      metadata,
      updatedAtMs: r.updatedAt.getTime(),
    }
  })
  globalForRag.__ariaRagCache = { loadedAt: now, chunks }
  return chunks
}

/** Hybrid vector + lexical + recency RAG retrieval in <5ms from warm cache. */
export async function searchRag(
  query: string,
  opts: {
    topK?: number
    minScore?: number
    sourceTypes?: RagSourceType[]
    includeMemories?: boolean
    excludeConversationId?: string
    activeProjectId?: string
  } = {},
): Promise<{ results: RagSearchResult[]; durationMs: number; totalIndexed: number }> {
  const start = Date.now()
  const cleanQuery = query.trim()
  const chunks = await ensureWarmCache()
  if (!cleanQuery || chunks.length === 0) {
    return { results: [], durationMs: Date.now() - start, totalIndexed: chunks.length }
  }

  const qVec = embedText(cleanQuery)
  const qTokens = tokenizeSemantic(cleanQuery)
  const allowedTypes = opts.sourceTypes ? new Set(opts.sourceTypes) : null
  const now = Date.now()
  const topK = Math.max(1, Math.min(opts.topK ?? 5, 15))
  const minScore = opts.minScore ?? 0.16

  const scored: RagSearchResult[] = []
  for (const c of chunks) {
    if (allowedTypes && !allowedTypes.has(c.sourceType)) continue
    if (opts.includeMemories === false && c.sourceType === 'memory') continue
    if (opts.excludeConversationId && c.sourceType === 'conversation' && c.sourceId === opts.excludeConversationId) {
      continue
    }

    const sem = cosineSim(qVec, c.vec)
    let lexHits = 0
    for (const qt of qTokens) {
      if (c.tokens.has(qt)) lexHits += 1
    }
    const lex = qTokens.length > 0 ? lexHits / Math.sqrt(qTokens.length) : 0
    const ageDays = Math.max(0, (now - c.updatedAtMs) / (24 * 60 * 60 * 1000))
    const recency = Math.exp(-ageDays / 30)
    const projectBoost =
      opts.activeProjectId && c.sourceType === 'blueprint' && c.sourceId === opts.activeProjectId ? 0.08 : 0

    const score = sem * 0.65 + Math.min(1, lex) * 0.25 + recency * 0.1 + projectBoost
    if (score < minScore) continue

    scored.push({
      id: c.id,
      sourceType: c.sourceType,
      sourceId: c.sourceId,
      title: c.title,
      content: c.content,
      score: Math.round(score * 1000) / 1000,
      metadata: c.metadata,
    })
  }

  scored.sort((a, b) => b.score - a.score)
  return {
    results: scored.slice(0, topK),
    durationMs: Date.now() - start,
    totalIndexed: chunks.length,
  }
}

/** Compact prompt-ready recall block (strictly size-capped so LLM TTFT stays ultra-fast). */
export async function getPromptRagContext(
  query: string,
  opts: {
    includeMemories?: boolean
    excludeConversationId?: string
    activeProjectId?: string
    maxChars?: number
  } = {},
): Promise<string | null> {
  // Skip trivial 1-word greetings to keep fast-path instantaneous
  if (query.trim().length < 8) return null

  const { results } = await searchRag(query, {
    topK: 4,
    minScore: 0.24,
    sourceTypes: ['blueprint', 'report', 'conversation'], // vault memories already have dedicated selective injection
    includeMemories: false,
    excludeConversationId: opts.excludeConversationId,
    activeProjectId: opts.activeProjectId,
  })
  if (results.length === 0) return null

  const maxChars = opts.maxChars ?? 900
  let total = 0
  const lines: string[] = []
  for (const r of results) {
    const snippet = r.content.replace(/\s+/g, ' ').trim().slice(0, 260)
    const line = `- [${r.sourceType}:${r.title}] ${snippet}`
    if (total + line.length > maxChars) break
    lines.push(line)
    total += line.length
  }
  return lines.length > 0 ? lines.join('\n') : null
}

export async function getRagStats(): Promise<{
  total: number
  byType: Record<string, number>
}> {
  const rows = await db.ragChunk.groupBy({
    by: ['sourceType'],
    _count: { _all: true },
  })
  const byType: Record<string, number> = {}
  let total = 0
  for (const r of rows) {
    byType[r.sourceType] = r._count._all
    total += r._count._all
  }
  return { total, byType }
}
