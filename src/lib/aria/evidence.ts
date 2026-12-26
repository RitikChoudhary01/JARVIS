import { db } from '@/lib/db'

/**
 * The verification layer: every claim Aria makes is backed by Evidence rows
 * (source URLs, metrics, quotes), and every finished task gets a RunReceipt
 * that says exactly what was proven, with what confidence.
 *
 * Rules, same as the rest of Aria:
 * - URLs are extracted from REAL step outputs - never invented.
 * - Verification means actually fetching the URL and recording the HTTP result.
 * - Confidence reflects verification, not vibes.
 */

const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/g
const MAX_PER_STEP = 5
const VERIFY_TIMEOUT_MS = 8000

export interface AttachEvidenceInput {
  taskId?: string | null
  leadId?: string | null
  stepIndex?: number | null
  kind?: 'url' | 'metric' | 'quote' | 'file' | 'screenshot'
  label: string
  content: string
  url?: string | null
  confidence?: number
}

export async function attachEvidence(input: AttachEvidenceInput): Promise<void> {
  await db.evidence.create({
    data: {
      taskId: input.taskId ?? null,
      leadId: input.leadId ?? null,
      stepIndex: input.stepIndex ?? null,
      kind: input.kind ?? 'url',
      label: input.label.slice(0, 160),
      content: input.content.slice(0, 2000),
      url: input.url ?? null,
      confidence: Math.max(0, Math.min(100, input.confidence ?? 70)),
    },
  })
}

export function extractUrls(text: string): string[] {
  const found = text.match(URL_RE) ?? []
  const cleaned = found.map((u) => u.replace(/[.,;:!?]+$/, ''))
  return [...new Set(cleaned)].slice(0, MAX_PER_STEP)
}

/**
 * Auto-capture evidence from a finished step's output: every distinct URL
 * mentioned becomes a verifiable evidence row tied to the task.
 */
export async function captureStepEvidence(
  taskId: string,
  stepIndex: number,
  stepDescription: string,
  output: string
): Promise<number> {
  const urls = extractUrls(output)
  if (urls.length === 0) return 0
  const existing = await db.evidence.findMany({
    where: { taskId, url: { in: urls } },
    select: { url: true },
  })
  const have = new Set(existing.map((e) => e.url ?? ''))
  const fresh = urls.filter((u) => !have.has(u))
  for (const url of fresh) {
    await attachEvidence({
      taskId,
      stepIndex,
      kind: 'url',
      label: `Source found in step ${stepIndex + 1}: ${stepDescription.slice(0, 80)}`,
      content: url,
      url,
      confidence: 70,
    })
  }
  return fresh.length
}

/** Also register the source URL of every lead this task produced. */
async function captureLeadEvidence(taskId: string): Promise<void> {
  const leads = await db.lead.findMany({
    where: { taskId, sourceUrl: { not: null } },
    select: { id: true, name: true, sourceUrl: true },
  })
  for (const lead of leads) {
    const dupe = await db.evidence.findFirst({ where: { taskId, url: lead.sourceUrl }, select: { id: true } })
    if (!dupe) {
      await attachEvidence({
        taskId,
        leadId: lead.id,
        kind: 'url',
        label: `Lead source: ${lead.name}`,
        content: lead.sourceUrl ?? '',
        url: lead.sourceUrl,
        confidence: 70,
      })
    }
  }
}

/** Actually fetch a URL and record the honest result. */
export async function verifyEvidence(id: string): Promise<{ status: string; note: string }> {
  const item = await db.evidence.findUnique({ where: { id } })
  if (!item) return { status: 'failed', note: 'Evidence not found' }
  if (!item.url) {
    await db.evidence.update({
      where: { id },
      data: { status: 'verified', checkedAt: new Date(), checkNote: 'Internal record - no external URL to fetch' },
    })
    return { status: 'verified', note: 'Internal record' }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS)
  try {
    const res = await fetch(item.url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; AriaOS-Verifier/1.0)' },
    })
    clearTimeout(timer)
    const ok = res.status >= 200 && res.status < 400
    await db.evidence.update({
      where: { id },
      data: {
        status: ok ? 'verified' : 'failed',
        checkedAt: new Date(),
        checkNote: ok ? `HTTP ${res.status} - link is live` : `HTTP ${res.status} - link did not resolve`,
        confidence: ok ? 95 : 30,
      },
    })
    return { status: ok ? 'verified' : 'failed', note: `HTTP ${res.status}` }
  } catch (e) {
    clearTimeout(timer)
    const note = e instanceof Error && e.name === 'AbortError' ? 'Timed out after 8s' : 'Network error'
    await db.evidence.update({
      where: { id },
      data: { status: 'failed', checkedAt: new Date(), checkNote: note, confidence: 30 },
    })
    return { status: 'failed', note }
  }
}

/** Verify a batch of evidence rows in parallel (bounded), then refresh affected receipts. */
export async function verifyEvidenceBatch(
  filter: { ids?: string[]; scope?: 'unverified' | 'failed' | 'stale' | 'all' }
): Promise<{ checked: number; verified: number; failed: number }> {
  const where =
    filter.ids && filter.ids.length > 0
      ? { id: { in: filter.ids } }
      : filter.scope === 'all'
        ? {}
        : filter.scope === 'failed'
          ? { status: 'failed' }
          : { status: { in: ['unverified', 'stale'] } }
  const items = await db.evidence.findMany({ where, take: 50, select: { id: true, taskId: true } })
  let verified = 0
  let failed = 0
  const CONCURRENCY = 4
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const chunk = items.slice(i, i + CONCURRENCY)
    const results = await Promise.all(chunk.map((c) => verifyEvidence(c.id)))
    for (const r of results) {
      if (r.status === 'verified') verified++
      else failed++
    }
  }
  // keep receipts in sync with the fresh verification state
  const taskIds = [...new Set(items.map((i) => i.taskId).filter((t): t is string => Boolean(t)))]
  for (const taskId of taskIds) {
    await buildReceipt(taskId).catch(() => undefined)
  }
  return { checked: items.length, verified, failed }
}

/** Mark evidence older than 7 days as stale (needs re-checking). */
export async function markStaleEvidence(): Promise<number> {
  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000)
  const res = await db.evidence.updateMany({
    where: { status: 'verified', checkedAt: { lt: cutoff } },
    data: { status: 'stale' },
  })
  return res.count
}

/** Build (or rebuild) the trust receipt for a finished task. */
export async function buildReceipt(taskId: string): Promise<void> {
  const task = await db.task.findUnique({ where: { id: taskId }, include: { steps: { orderBy: { index: 'asc' } } } })
  if (!task) return
  await captureLeadEvidence(taskId)
  const evidence = await db.evidence.findMany({ where: { taskId }, select: { status: true, confidence: true } })
  const verified = evidence.filter((e) => e.status === 'verified').length
  const unverified = evidence.filter((e) => e.status === 'unverified').length
  const failed = evidence.filter((e) => e.status === 'failed').length
  const avgConfidence = evidence.length
    ? Math.round(evidence.reduce((a, e) => a + e.confidence, 0) / evidence.length)
    : 0
  const checks = task.steps.slice(0, 25).map((s) => ({
    name: s.description.slice(0, 120),
    ok: s.status === 'done',
    detail:
      s.status === 'done'
        ? 'Completed successfully'
        : s.status === 'blocked'
          ? 'Protected action - kept in your hands'
          : `Step ended as ${s.status}`,
  }))
  const durationMs = Math.max(0, task.updatedAt.getTime() - task.createdAt.getTime())
  const data = {
    taskId,
    taskTitle: task.title,
    status: task.status,
    stepsDone: task.steps.filter((s) => s.status === 'done').length,
    stepsFailed: task.steps.filter((s) => ['failed', 'blocked', 'skipped', 'rejected'].includes(s.status)).length,
    evidenceTotal: evidence.length,
    verifiedCount: verified,
    unverifiedCount: unverified,
    failedCount: failed,
    avgConfidence,
    durationMs,
    checks,
    builtAt: new Date(),
  }
  await db.runReceipt.upsert({ where: { taskId }, create: data, update: data })
}

/** Build receipts for completed tasks that predate the verification layer (idempotent). */
export async function backfillReceipts(): Promise<{ tasks: number }> {
  const tasks = await db.task.findMany({
    where: { status: 'completed' },
    select: { id: true },
    take: 100,
  })
  let done = 0
  for (const t of tasks) {
    const have = await db.runReceipt.findUnique({ where: { taskId: t.id }, select: { id: true } })
    if (have) continue
    await buildReceipt(t.id)
    done++
  }
  return { tasks: done }
}

/** Overview for the Verification panel: stats, recent receipts, evidence rows. */
export async function getEvidenceOverview() {
  const [total, verified, unverified, failed, stale, receipts, evidence] = await Promise.all([
    db.evidence.count(),
    db.evidence.count({ where: { status: 'verified' } }),
    db.evidence.count({ where: { status: 'unverified' } }),
    db.evidence.count({ where: { status: 'failed' } }),
    db.evidence.count({ where: { status: 'stale' } }),
    db.runReceipt.findMany({ orderBy: { builtAt: 'desc' }, take: 20 }),
    db.evidence.findMany({ orderBy: { createdAt: 'desc' }, take: 120 }),
  ])
  const avgRow = await db.evidence.aggregate({ _avg: { confidence: true } })
  return {
    stats: {
      total,
      verified,
      unverified,
      failed,
      stale,
      avgConfidence: Math.round(avgRow._avg.confidence ?? 0),
    },
    receipts: receipts.map((r) => ({
      ...r,
      builtAt: r.builtAt,
    })),
    evidence,
  }
}
