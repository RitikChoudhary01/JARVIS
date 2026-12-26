/* The research job manager: lifecycle, queue, live event bus, cancellation,
 * orphan recovery and the end-to-end pipeline (understand -> plan -> rounds of
 * search/investigate -> verify -> analyze -> report). Runs inside the app
 * process, so research continues even when the Research page is closed. */

import { db } from '@/lib/db'
import { logActivity } from '../activity'
import { CancelledError, MODE_BUDGETS, freshStats, type EngineCtx, type PlannedQuery, type RunStats, type ResearchDepth, type ResearchMode, type ResearchPlan, type Understanding } from './types'
import { understand, plan, coverage } from './planner'
import { runSearchRound } from './searcher'
import { runInvestigationRound } from './investigator'
import { runVerificationRound, type VerifyRoundResult } from './verifier'
import { runAnalysis } from './analyst'
import { buildReport } from './reporter'

/* --------------------------------- event bus -------------------------------- */

export interface EventEnvelope {
  seq: number
  type: string
  payload: Record<string, unknown>
  at: string
}

interface ResearchRuntimeState {
  listeners: Map<string, Set<(e: EventEnvelope) => void>>
  seqCounters: Map<string, number>
  queue: string[]
  runningJobs: Map<string, { controller: AbortController }>
  cancelledJobs: Set<string>
}

const g = globalThis as typeof globalThis & { __ariaResearchState?: ResearchRuntimeState }
const runtime: ResearchRuntimeState = (g.__ariaResearchState ??= {
  listeners: new Map(),
  seqCounters: new Map(),
  queue: [],
  runningJobs: new Map(),
  cancelledJobs: new Set(),
})

const { listeners, seqCounters, queue, runningJobs, cancelledJobs } = runtime

async function nextSeq(jobId: string): Promise<number> {
  if (!seqCounters.has(jobId)) {
    const latest = await db.researchEvent
      .findFirst({ where: { jobId }, orderBy: { seq: 'desc' }, select: { seq: true } })
      .catch(() => null)
    seqCounters.set(jobId, latest?.seq ?? 0)
  }
  const seq = (seqCounters.get(jobId) ?? 0) + 1
  seqCounters.set(jobId, seq)
  return seq
}

async function emitEvent(jobId: string, type: string, payload: Record<string, unknown>): Promise<void> {
  const seq = await nextSeq(jobId)
  const record = await db.researchEvent
    .create({ data: { jobId, seq, type, payload: JSON.stringify(payload) } })
    .catch(() => null)
  const envelope: EventEnvelope = {
    seq,
    type,
    payload,
    at: record?.createdAt?.toISOString() ?? new Date().toISOString(),
  }
  const set = listeners.get(jobId)
  if (set) for (const cb of set) {
    try {
      cb(envelope)
    } catch {
      /* listener problems never break the run */
    }
  }
}

export function subscribeJobEvents(jobId: string, cb: (e: EventEnvelope) => void): () => void {
  let set = listeners.get(jobId)
  if (!set) {
    set = new Set()
    listeners.set(jobId, set)
  }
  set.add(cb)
  return () => {
    set?.delete(cb)
    if (set && set.size === 0) listeners.delete(jobId)
  }
}

export function isJobLive(jobId: string): boolean {
  return runningJobs.has(jobId) || queue.includes(jobId)
}

/* --------------------------------- job queue -------------------------------- */

const MAX_CONCURRENT = 2
const TERMINAL = ['completed', 'failed', 'cancelled']

function pump(): void {
  while (runningJobs.size < MAX_CONCURRENT && queue.length > 0) {
    const id = queue.shift()
    if (!id) break
    void startJob(id)
  }
}

function schedulePump(): void {
  queueMicrotask(() => {
    pump()
  })
}

/* --------------------------------- creation --------------------------------- */

export interface CreateJobInput {
  objective: string
  mode: ResearchMode
  depth: ResearchDepth
  /** the talk this run was launched from (chat / voice) - she reports back there */
  conversationId?: string
}

export async function createResearchJob(input: CreateJobInput): Promise<{ job: { id: string; status: string }; duplicate: boolean }> {
  await sweepOrphans()
  const objective = input.objective.trim().slice(0, 2000)
  const dedupeKey = `${input.mode}:${objective.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`

  // duplicate protection: identical active run, or an identical run from the last 10 minutes
  const active = await db.researchJob.findFirst({
    where: { dedupeKey, status: { in: ['queued', 'running'] } },
  })
  if (active) return { job: { id: active.id, status: active.status }, duplicate: true }
  const recent = await db.researchJob.findFirst({
    where: { dedupeKey, createdAt: { gte: new Date(Date.now() - 10 * 60_000) }, status: { not: 'failed' } },
    orderBy: { createdAt: 'desc' },
  })
  if (recent) return { job: { id: recent.id, status: recent.status }, duplicate: true }

  const job = await db.researchJob.create({
    data: {
      title: deriveTitle(objective),
      objective,
      mode: input.mode,
      depth: input.depth,
      status: 'queued',
      stage: 'understand',
      dedupeKey,
      conversationId: input.conversationId ?? null,
    },
  })
  await emitEvent(job.id, 'op', { kind: 'queue', status: 'done', label: 'Research run accepted' })
  await logActivity('task', `Research launched: ${job.title}`, objective.slice(0, 200))
  queue.push(job.id)
  schedulePump()
  return { job: { id: job.id, status: job.status }, duplicate: false }
}

function deriveTitle(objective: string): string {
  const clean = objective.replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, '')
  const firstSentence = clean.split(/[.?!]/)[0] || clean
  return (firstSentence.length > 12 ? firstSentence : clean).slice(0, 96)
}

/* --------------------------------- execution -------------------------------- */

interface PersistedPlanState {
  understanding?: Understanding
  subtopics?: string[]
  sourceCategories?: string[]
  queries?: PlannedQuery[]
  completedRound?: number
  nextQueries?: PlannedQuery[]
  lastCompletedStage?: 'understand' | 'plan' | 'investigate' | 'verify' | 'analyze' | 'report'
  verificationResult?: VerifyRoundResult | null
  analysisRaw?: Record<string, unknown>
}

function loadPlanState(raw: string | null): PersistedPlanState {
  const parsed = safeJson(raw)
  if (parsed && typeof parsed === 'object') return parsed as PersistedPlanState
  return {}
}

async function persistPlanState(jobId: string, state: PersistedPlanState): Promise<void> {
  await db.researchJob
    .update({ where: { id: jobId }, data: { plan: JSON.stringify(state) } })
    .catch(() => undefined)
}

function restoreStats(raw: string | null): RunStats {
  const base = freshStats()
  const parsed = safeJson(raw)
  if (!parsed || typeof parsed !== 'object') return base
  const prev = parsed as Record<string, unknown>
  return {
    rounds: Number(prev.rounds) || 0,
    searches: Number(prev.searches) || 0,
    pagesRead: Number(prev.pagesRead) || 0,
    pagesFailed: Number(prev.pagesFailed) || 0,
    sources: Number(prev.sources) || 0,
    findings: Number(prev.findings) || 0,
    llmCalls: Number(prev.llmCalls) || 0,
    retries: Number(prev.retries) || 0,
    promptTokens: Number(prev.promptTokens) || 0,
    completionTokens: Number(prev.completionTokens) || 0,
    startedAt: Date.now(),
  }
}

async function ensureNotCancelledInDb(jobId: string, controller: AbortController): Promise<void> {
  if (controller.signal.aborted || cancelledJobs.has(jobId)) {
    controller.abort()
    throw new CancelledError()
  }
  const row = await db.researchJob
    .findUnique({ where: { id: jobId }, select: { status: true } })
    .catch(() => null)
  if (row?.status === 'cancelled') {
    cancelledJobs.add(jobId)
    controller.abort()
    throw new CancelledError()
  }
}

async function startJob(jobId: string): Promise<void> {
  const job = await db.researchJob.findUnique({ where: { id: jobId } })
  if (!job || TERMINAL.includes(job.status)) return
  if (cancelledJobs.has(jobId)) {
    await db.researchJob
      .update({
        where: { id: jobId },
        data: { status: 'cancelled', stage: 'cancelled', endedAt: new Date() },
      })
      .catch(() => undefined)
    return
  }
  await db.researchJob.update({
    where: { id: jobId },
    data: { status: 'running', startedAt: job.startedAt ?? new Date() },
  })
  await emitEvent(jobId, 'op', { kind: 'queue', status: 'done', label: 'Run started' })

  const controller = new AbortController()
  runningJobs.set(jobId, { controller })

  const mode = job.mode as ResearchMode
  const depth = job.depth as ResearchDepth
  const budget = MODE_BUDGETS[mode]?.[depth] ?? MODE_BUDGETS.deep.standard
  const stats = restoreStats(job.stats)
  const initialPlan = loadPlanState(job.plan)

  const ctx: EngineCtx = {
    jobId,
    mode,
    depth,
    budget,
    signal: controller.signal,
    stats,
    emit: (type, payload) => emitEvent(jobId, type, payload),
    check: () => {
      if (controller.signal.aborted || cancelledJobs.has(jobId)) throw new CancelledError()
    },
  }

  try {
    await runPipeline(ctx, controller, job.objective, mode, depth, job.conversationId, initialPlan)
  } catch (e) {
    if (e instanceof CancelledError || controller.signal.aborted || cancelledJobs.has(jobId)) {
      await db.researchJob
        .update({
          where: { id: jobId },
          data: {
            status: 'cancelled',
            stage: 'cancelled',
            endedAt: new Date(),
            stats: JSON.stringify({ ...stats, elapsedMs: Date.now() - stats.startedAt }),
            summary: 'Stopped by you — what had been found so far is kept below.',
          },
        })
        .catch(() => undefined)
      await emitEvent(jobId, 'cancelled', { note: 'Stopped by the user; partial results were kept.' })
      await logActivity('task', `Research stopped: ${job.title}`, 'Stopped by the user; partial results kept.')
    } else {
      const message = e instanceof Error ? e.message : String(e)
      await db.researchJob
        .update({
          where: { id: jobId },
          data: {
            status: 'failed',
            endedAt: new Date(),
            error: message.slice(0, 500),
            stats: JSON.stringify({ ...stats, elapsedMs: Date.now() - stats.startedAt }),
          },
        })
        .catch(() => undefined)
      await emitEvent(jobId, 'error', { message, fatal: true })
      await emitEvent(jobId, 'done', { status: 'failed' })
      await logActivity('task', `Research failed: ${job.title}`, message.slice(0, 300))
      // she says it plainly in the talk she was asked from, too
      if (job.conversationId) {
        await db.message
          .create({
            data: {
              conversationId: job.conversationId,
              role: 'assistant',
              kind: 'text',
              content: `That research ran into something it could not get past (${message.slice(0, 140)}). The sources it had already read are kept — I can try again if you want.`,
            },
          })
          .catch(() => undefined)
      }
    }
  } finally {
    runningJobs.delete(jobId)
    cancelledJobs.delete(jobId)
    seqCounters.delete(jobId)
    schedulePump()
  }
}

async function setStage(jobId: string, stage: string): Promise<void> {
  await db.researchJob.update({ where: { id: jobId }, data: { stage } }).catch(() => undefined)
}

/** push an engine announcement nudge (persists until read - exempt from the condition sweep) */
async function pushNudge(n: {
  kind: string
  severity: string
  title: string
  detail: string
  actionView?: string
  actionLabel?: string
  dedupeKey: string
}): Promise<void> {
  await db.nudge
    .create({
      data: {
        kind: n.kind,
        severity: n.severity,
        title: n.title.slice(0, 200),
        detail: n.detail.slice(0, 600),
        actionView: n.actionView ?? null,
        actionLabel: n.actionLabel ?? null,
        dedupeKey: n.dedupeKey,
      },
    })
    .catch(() => undefined)
}

async function persistStats(jobId: string, stats: RunStats): Promise<void> {
  await db.researchJob
    .update({ where: { id: jobId }, data: { stats: JSON.stringify({ ...stats, elapsedMs: Date.now() - stats.startedAt }) } })
    .catch(() => undefined)
}

async function runPipeline(
  ctx: EngineCtx,
  controller: AbortController,
  objective: string,
  mode: ResearchMode,
  depth: ResearchDepth,
  conversationId: string | null,
  checkpoint: PersistedPlanState,
): Promise<void> {
  const { jobId, budget, stats } = ctx
  const checkStep = async () => {
    ctx.check()
    await ensureNotCancelledInDb(jobId, controller)
  }

  /* -------- stage 1: understand -------- */
  await checkStep()
  await setStage(jobId, 'understand')
  let u: Understanding
  if (checkpoint.understanding && Array.isArray(checkpoint.understanding.questions) && checkpoint.understanding.questions.length >= 3) {
    u = checkpoint.understanding
    await ctx.emit('stage', { key: 'understand', status: 'start', detail: 'Restored understanding from checkpoint', percent: 10, resumed: true })
    await ctx.emit('stage', {
      key: 'understand',
      status: 'done',
      questions: u.questions,
      entities: u.entities,
      timeframe: u.timeframe,
      language: u.language,
      percent: 15,
      resumed: true,
    })
  } else {
    await ctx.emit('stage', { key: 'understand', status: 'start', detail: 'Reading the objective', percent: 5 })
    u = await understand(ctx, objective, mode)
    checkpoint.understanding = u
    checkpoint.lastCompletedStage = 'understand'
    await persistPlanState(jobId, checkpoint)
    await ctx.emit('stage', {
      key: 'understand',
      status: 'done',
      questions: u.questions,
      entities: u.entities,
      timeframe: u.timeframe,
      language: u.language,
      percent: 15,
    })
  }

  /* -------- stage 2: plan -------- */
  await checkStep()
  await setStage(jobId, 'plan')
  let researchPlan: ResearchPlan
  if (
    checkpoint.queries?.length &&
    checkpoint.subtopics &&
    checkpoint.lastCompletedStage &&
    ['plan', 'investigate', 'verify', 'analyze', 'report'].includes(checkpoint.lastCompletedStage)
  ) {
    researchPlan = {
      subtopics: checkpoint.subtopics,
      sourceCategories: checkpoint.sourceCategories ?? ['official', 'news', 'docs'],
      queries: checkpoint.queries,
    }
    await ctx.emit('stage', { key: 'plan', status: 'start', detail: 'Restored research plan from checkpoint', percent: 20, resumed: true })
    await ctx.emit('stage', {
      key: 'plan',
      status: 'done',
      subtopics: researchPlan.subtopics,
      queries: researchPlan.queries.map((q) => q.text),
      percent: 25,
      resumed: true,
    })
  } else {
    await ctx.emit('stage', { key: 'plan', status: 'start', detail: 'Designing the investigation', percent: 18 })
    await ctx.emit('op', { kind: 'plan', status: 'start', label: `Breaking the objective into ${u.questions.length} research question${u.questions.length === 1 ? '' : 's'}` })
    researchPlan = await plan(ctx, u, mode, budget.firstRoundQueries)
    checkpoint.subtopics = researchPlan.subtopics
    checkpoint.sourceCategories = researchPlan.sourceCategories
    checkpoint.queries = researchPlan.queries
    checkpoint.lastCompletedStage = 'plan'
    await persistPlanState(jobId, checkpoint)
    for (const q of researchPlan.queries) {
      await ctx.emit('op', { kind: 'plan', status: 'done', label: `search query ready: ${q.text}`, extra: q.category })
    }
    await ctx.emit('stage', {
      key: 'plan',
      status: 'done',
      subtopics: researchPlan.subtopics,
      queries: researchPlan.queries.map((q) => q.text),
      percent: 25,
    })
  }

  /* -------- stages 3-4: rounds of search + investigate -------- */
  const skipInvestigation =
    checkpoint.lastCompletedStage === 'investigate' ||
    checkpoint.lastCompletedStage === 'verify' ||
    checkpoint.lastCompletedStage === 'analyze' ||
    checkpoint.lastCompletedStage === 'report'

  let queries = checkpoint.nextQueries?.length ? checkpoint.nextQueries : researchPlan.queries
  let round = Math.max(1, (checkpoint.completedRound ?? 0) + 1)
  let verificationResult: VerifyRoundResult | null = checkpoint.verificationResult ?? null

  while (!skipInvestigation && round <= budget.maxRounds) {
    await checkStep()
    stats.rounds = round
    const roundPctBase = 25 + Math.round(((round - 1) / Math.max(1, budget.maxRounds)) * 45)

    await setStage(jobId, 'search')
    await ctx.emit('stage', { key: 'search', status: 'start', round, detail: `Searching the web (round ${round})`, percent: roundPctBase + 4 })
    const searchResult = await runSearchRound(ctx, queries, round, mode, budget.maxSources)
    await ctx.emit('stage', {
      key: 'search',
      status: 'done',
      round,
      discovered: searchResult.created,
      failures: searchResult.failures,
      percent: roundPctBase + 12,
    })

    await checkStep()
    await setStage(jobId, 'investigate')
    await ctx.emit('stage', { key: 'investigate', status: 'start', round, detail: `Opening and reading pages (round ${round})`, percent: roundPctBase + 16 })
    let investigation: Awaited<ReturnType<typeof runInvestigationRound>>
    try {
      investigation = await runInvestigationRound(ctx, round, budget.pagesPerRound, mode, objective, budget.chunksPerPage)
    } catch (e) {
      if (e instanceof CancelledError) throw e
      await ctx.emit('error', { where: 'investigation', message: e instanceof Error ? e.message : String(e), recovered: true })
      investigation = { read: 0, failed: 0, skipped: 0, findings: 0 }
    }
    await ctx.emit('stage', { key: 'investigate', status: 'done', round, ...investigation, percent: roundPctBase + 25 })
    await persistStats(jobId, stats)
    await ctx.emit('stats', { ...stats, elapsedMs: Date.now() - stats.startedAt, round })

    // a meaningful mid-run progress note, once - only for runs launched from a talk
    if (conversationId && round === 1 && stats.sources > 0) {
      await pushNudge({
        kind: 'task',
        severity: 'info',
        title: `Research underway: ${stats.sources} sources found so far`,
        detail: `She has read ${stats.pagesRead} page${stats.pagesRead === 1 ? '' : 's'} and pulled ${stats.findings} finding${stats.findings === 1 ? '' : 's'} - still investigating "${objective.slice(0, 120)}".`,
        actionView: 'research',
        actionLabel: 'Watch the run',
        dedupeKey: `research-progress-${jobId}`,
      }).catch(() => undefined)
    }

    await checkStep()
    // dynamic depth: judge coverage and decide whether another round is justified
    let cov: Awaited<ReturnType<typeof coverage>>
    try {
      cov = await coverage(ctx, u, round, budget.maxRounds, budget.followUpQueries)
    } catch (e) {
      if (e instanceof CancelledError) throw e
      await ctx.emit('error', { where: 'coverage', message: e instanceof Error ? e.message : String(e), recovered: true })
      cov = { sufficient: true, gaps: [], newQueries: [] }
    }
    await ctx.emit('coverage', {
      round,
      sufficient: cov.sufficient,
      gaps: cov.gaps,
      newQueries: cov.newQueries.map((q) => q.text),
    })

    await checkStep()
    const elapsed = Date.now() - stats.startedAt
    const outOfTime = elapsed > budget.timeCapMs - 90_000
    const outOfSources = stats.sources >= budget.maxSources
    const doneRounds = cov.sufficient || round >= budget.maxRounds || outOfTime || outOfSources

    checkpoint.completedRound = round
    checkpoint.nextQueries = cov.newQueries
    if (doneRounds) checkpoint.lastCompletedStage = 'investigate'
    await persistPlanState(jobId, checkpoint)

    if (doneRounds) {
      if (outOfTime) await ctx.emit('op', { kind: 'note', status: 'done', label: 'Stopping at the time budget' })
      if (outOfSources) await ctx.emit('op', { kind: 'note', status: 'done', label: 'Stopping at the source cap' })
      break
    }
    queries = cov.newQueries
    round++
  }

  /* -------- stage 5: verify -------- */
  const skipVerify =
    checkpoint.lastCompletedStage === 'verify' ||
    checkpoint.lastCompletedStage === 'analyze' ||
    checkpoint.lastCompletedStage === 'report'
  if (budget.verifyClaims > 0 && !skipVerify) {
    await checkStep()
    await setStage(jobId, 'verify')
    await ctx.emit('stage', { key: 'verify', status: 'start', detail: 'Cross-checking key claims', percent: 75 })
    try {
      verificationResult = await runVerificationRound(ctx, budget.verifyClaims, mode)
      checkpoint.verificationResult = verificationResult
      checkpoint.lastCompletedStage = 'verify'
      await persistPlanState(jobId, checkpoint)
      await ctx.emit('stage', { key: 'verify', status: 'done', ...verificationResult, percent: 82 })
    } catch (e) {
      if (e instanceof CancelledError) throw e
      await ctx.emit('error', {
        where: 'verification',
        message: e instanceof Error ? e.message : String(e),
        recovered: true,
        note: 'Claims stay marked unverified - the report will say so honestly.',
      })
      await ctx.emit('stage', { key: 'verify', status: 'done', checked: 0, verified: 0, unverified: 0, conflicted: 0, skipped: true, percent: 82 })
    }
    await persistStats(jobId, stats)
  }

  /* -------- stage 6: analyze -------- */
  await checkStep()
  await setStage(jobId, 'analyze')
  let analysisRaw: Record<string, unknown> = checkpoint.analysisRaw ?? {}
  if (checkpoint.lastCompletedStage === 'analyze' || checkpoint.lastCompletedStage === 'report') {
    await ctx.emit('stage', { key: 'analyze', status: 'start', detail: 'Restored synthesis from checkpoint', percent: 86, resumed: true })
    await ctx.emit('stage', { key: 'analyze', status: 'done', percent: 92, resumed: true })
  } else {
    await ctx.emit('stage', { key: 'analyze', status: 'start', detail: 'Synthesizing the evidence', percent: 85 })
    let analysis: Awaited<ReturnType<typeof runAnalysis>>
    try {
      analysis = await runAnalysis(ctx, u, mode)
    } catch (e) {
      if (e instanceof CancelledError) throw e
      await ctx.emit('error', { where: 'analysis', message: e instanceof Error ? e.message : String(e), recovered: true })
      analysis = { outcome: { insights: 0, opportunities: 0, risks: 0, confidence: 'medium', gaps: [] }, raw: {} }
    }
    analysisRaw = analysis.raw as unknown as Record<string, unknown>
    checkpoint.analysisRaw = analysisRaw
    checkpoint.lastCompletedStage = 'analyze'
    await persistPlanState(jobId, checkpoint)
    await ctx.emit('stage', {
      key: 'analyze',
      status: 'done',
      insights: analysis.outcome.insights,
      opportunities: analysis.outcome.opportunities,
      risks: analysis.outcome.risks,
      confidence: analysis.outcome.confidence,
      percent: 92,
    })
    await persistStats(jobId, stats)
  }

  /* -------- stage 7: report -------- */
  await checkStep()
  await setStage(jobId, 'report')
  await ctx.emit('stage', { key: 'report', status: 'start', detail: 'Writing the report', percent: 94 })
  const methodology = buildMethodology({ mode, depth, stats, verification: verificationResult, rounds: stats.rounds })
  const report = await buildReport(ctx, u, mode, analysisRaw, methodology, budget.report)

  await checkStep()
  await db.researchJob.update({
    where: { id: jobId },
    data: {
      status: 'completed',
      stage: 'done',
      endedAt: new Date(),
      reportMd: report.reportMd,
      summary: report.summary,
      stats: JSON.stringify({ ...stats, elapsedMs: Date.now() - stats.startedAt }),
      error: null,
    },
  })
  // also file it into the shared Reports space
  await db.report
    .create({ data: { title: report.title, content: report.reportMd } })
    .catch(() => undefined)
  await logActivity('task', `Research completed: ${report.title}`, report.summary.slice(0, 300))
  await ctx.emit('stage', { key: 'report', status: 'done', title: report.title, percent: 100 })
  await ctx.emit('stats', { ...stats, elapsedMs: Date.now() - stats.startedAt })
  await ctx.emit('done', {
    status: 'completed',
    title: report.title,
    summary: report.summary,
    reportChars: report.reportMd.length,
    leadsSaved: report.leadsSaved,
  })

  /* -------- she announces it where it was asked from -------- */
  const readCount = await db.researchSource.count({ where: { jobId, status: 'read' } }).catch(() => 0)
  if (conversationId) {
    const leadNote =
      mode === 'leads' && report.leadsSaved
        ? ` ${report.leadsSaved.created} real businesses went into your CRM. `
        : ' '
    const spoken = `The research on "${report.title}" is done.${leadNote}I went through ${stats.searches} searches, read ${readCount} sources end to end, and pulled ${stats.findings} findings into a full report${verificationResult?.checked ? ` - ${verificationResult.verified} key claims independently verified` : ''}. The whole thing is in your Research space whenever you want to read it.`
    await db.message
      .create({ data: { conversationId, role: 'assistant', kind: 'text', content: spoken } })
      .catch(() => undefined)
    await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } }).catch(() => undefined)
  }
  await pushNudge({
    kind: 'task',
    severity: 'info',
    title: `Research report ready: ${report.title}`,
    detail: `${readCount} sources read, ${stats.findings} findings${verificationResult?.checked ? `, ${verificationResult.verified} claims verified` : ''}. ${report.summary.slice(0, 200)}`,
    actionView: 'research',
    actionLabel: 'Read the report',
    dedupeKey: `research-done-${jobId}`,
  }).catch(() => undefined)
}

function buildMethodology(i: {
  mode: ResearchMode
  depth: ResearchDepth
  stats: RunStats
  verification: VerifyRoundResult | null
  rounds: number
}): string {
  const v = i.verification
  return [
    `Autonomous research run in ${i.mode} mode (${i.depth} depth), ${i.rounds} investigation round${i.rounds === 1 ? '' : 's'}.`,
    `${i.stats.searches} web searches executed; ${i.stats.sources} sources registered, ${i.stats.pagesRead} pages opened and read${i.stats.pagesFailed ? `, ${i.stats.pagesFailed} pages unreadable` : ''}.`,
    `${i.stats.findings} findings extracted; ${i.stats.llmCalls} model calls (${i.stats.retries} retries on transient failures).`,
    v
      ? `Cross-verification: ${v.checked} key claims checked against independent sources — ${v.verified} verified, ${v.unverified} not independently confirmed, ${v.conflicted} conflicting.`
      : 'Key claims were not separately cross-verified in this run.',
    `Elapsed ${(Math.round((Date.now() - i.stats.startedAt) / 60000 * 10) / 10).toString()} minutes. Generated ${new Date().toISOString().slice(0, 10)}.`,
  ].join(' ')
}

/* --------------------------------- control --------------------------------- */

export async function cancelResearchJob(jobId: string): Promise<{ ok: boolean; note: string }> {
  await sweepOrphans()
  const job = await db.researchJob.findUnique({ where: { id: jobId } })
  if (!job) return { ok: false, note: 'Run not found' }
  if (TERMINAL.includes(job.status)) return { ok: false, note: `This run already ended (${job.status})` }

  cancelledJobs.add(jobId)

  const qIndex = queue.indexOf(jobId)
  if (qIndex >= 0) {
    queue.splice(qIndex, 1)
    await db.researchJob.update({
      where: { id: jobId },
      data: { status: 'cancelled', stage: 'cancelled', endedAt: new Date(), summary: 'Stopped before starting.' },
    })
    await emitEvent(jobId, 'cancelled', { note: 'Stopped while still queued.' })
    return { ok: true, note: 'Stopped before it started.' }
  }

  const entry = runningJobs.get(jobId)
  if (entry) {
    entry.controller.abort()
    return { ok: true, note: 'Stopping - it will wind down where it is.' }
  }

  await db.researchJob
    .update({
      where: { id: jobId },
      data: { status: 'cancelled', stage: 'cancelled', endedAt: new Date(), summary: 'Stopped by you.' },
    })
    .catch(() => undefined)
  await emitEvent(jobId, 'cancelled', { note: 'Stopped by the user.' })
  return { ok: true, note: 'Stopped.' }
}

/** Resume an interrupted or cancelled run: every source, finding, plan
 *  checkpoint and event already on file is kept (checkpointed state lives in
 *  the DB, not memory) - the pipeline resumes from its saved stage/round. */
export async function resumeResearchJob(jobId: string): Promise<{ ok: boolean; note: string; jobId?: string }> {
  await sweepOrphans()
  const job = await db.researchJob.findUnique({ where: { id: jobId } })
  if (!job) return { ok: false, note: 'Run not found' }
  if (isJobLive(jobId)) return { ok: true, note: 'This run is already executing.', jobId }
  if (job.status !== 'failed' && job.status !== 'cancelled') {
    return { ok: false, note: `Only interrupted or cancelled runs can be resumed - this one is ${job.status}.` }
  }
  cancelledJobs.delete(jobId)
  const keptSources = await db.researchSource.count({ where: { jobId } })
  const keptFindings = await db.researchFinding.count({ where: { jobId } })
  const checkpoint = loadPlanState(job.plan)
  const resumeStage = checkpoint.lastCompletedStage ?? (job.stage && job.stage !== 'cancelled' ? job.stage : 'understand')
  await db.researchJob.update({
    where: { id: jobId },
    data: {
      status: 'queued',
      stage: resumeStage,
      error: null,
      endedAt: null,
      summary: `Resumed from ${resumeStage} - keeping ${keptSources} sources and ${keptFindings} findings already on file.`,
    },
  })
  await emitEvent(jobId, 'op', {
    kind: 'queue',
    status: 'done',
    label: `Resumed from ${resumeStage} with ${keptSources} sources and ${keptFindings} findings already on file`,
  })
  queue.push(jobId)
  schedulePump()
  return {
    ok: true,
    note: `Picking it back up from ${resumeStage} - ${keptSources} sources and ${keptFindings} findings from the prior run are kept.`,
    jobId,
  }
}

/* --------------------------------- recovery --------------------------------- */

async function sweepOrphans(): Promise<void> {
  const live = new Set<string>([...runningJobs.keys(), ...queue])
  const now = Date.now()
  const stuck = await db.researchJob.findMany({
    where: { status: { in: ['running', 'queued'] } },
    select: { id: true, createdAt: true, startedAt: true },
  })
  for (const s of stuck) {
    if (live.has(s.id)) continue
    // If the job was created or started within the last 4 minutes, it may belong to a fresh worker/thread.
    // Automatically re-attach it to the queue instead of prematurely failing it!
    const age = now - (s.startedAt?.getTime() ?? s.createdAt.getTime())
    if (age < 4 * 60_000) {
      if (!queue.includes(s.id)) {
        queue.push(s.id)
        schedulePump()
      }
      continue
    }
    // Only mark truly abandoned jobs as failed
    await db.researchJob
      .update({
        where: { id: s.id },
        data: {
          status: 'failed',
          endedAt: new Date(),
          error: 'Interrupted - the engine restarted before this run could finish. Start it again if you still need it.',
        },
      })
      .catch(() => undefined)
  }
}

/* --------------------------------- serializers --------------------------------- */

export async function listResearchJobsForApi(limit = 60) {
  await sweepOrphans()
  const jobs = await db.researchJob.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { _count: { select: { sources: true, findings: true, notes: true } } },
  })
  return jobs.map((j) => ({
    id: j.id,
    title: j.title,
    objective: j.objective,
    mode: j.mode,
    depth: j.depth,
    status: j.status,
    stage: j.stage,
    summary: j.summary,
    error: j.error,
    createdAt: j.createdAt.toISOString(),
    startedAt: j.startedAt?.toISOString() ?? null,
    endedAt: j.endedAt?.toISOString() ?? null,
    sources: j._count.sources,
    findings: j._count.findings,
    hasReport: Boolean(j.reportMd),
    stats: safeStats(j.stats),
  }))
}

export async function getResearchJobForApi(jobId: string, sinceSeq = 0) {
  await sweepOrphans()
  const job = await db.researchJob.findUnique({
    where: { id: jobId },
    include: {
      sources: { orderBy: [{ status: 'desc' }, { reliabilityScore: 'desc' }] },
      findings: { orderBy: { createdAt: 'asc' } },
      notes: { orderBy: { createdAt: 'asc' } },
    },
  })
  if (!job) return null
  const events = await db.researchEvent.findMany({
    where: sinceSeq > 0 ? { jobId, seq: { gt: sinceSeq } } : { jobId },
    orderBy: { seq: 'asc' },
    take: sinceSeq > 0 ? 400 : 600,
  })
  const live = isJobLive(jobId) && !TERMINAL.includes(job.status)
  return {
    job: {
      id: job.id,
      title: job.title,
      objective: job.objective,
      mode: job.mode,
      depth: job.depth,
      status: job.status,
      stage: job.stage,
      plan: safeJson(job.plan),
      summary: job.summary,
      reportMd: job.reportMd,
      error: job.error,
      createdAt: job.createdAt.toISOString(),
      startedAt: job.startedAt?.toISOString() ?? null,
      endedAt: job.endedAt?.toISOString() ?? null,
      stats: safeStats(job.stats),
      live,
    },
    sources: job.sources.map(serializeSource),
    findings: job.findings.map(serializeFinding),
    notes: job.notes.map((n) => ({ id: n.id, role: n.role, content: n.content, createdAt: n.createdAt.toISOString() })),
    events: events.map((e) => ({ seq: e.seq, type: e.type, payload: (safeJson(e.payload) as Record<string, unknown> | null) ?? {}, at: e.createdAt.toISOString() })),
  }
}

export interface ApiSource {
  id: string
  title: string
  url: string
  domain: string
  category: string
  publishedDate: string | null
  accessedAt: string
  reliability: string
  reliabilityScore: number
  relevance: number
  status: string
  summary: string | null
  saved: boolean
  origin: string
  round: number
}

function serializeSource(s: {
  id: string
  title: string
  url: string
  domain: string
  category: string
  publishedDate: string | null
  accessedAt: Date
  reliability: string
  reliabilityScore: number
  relevance: number
  status: string
  summary: string | null
  saved: boolean
  origin: string
  round: number
}): ApiSource {
  return {
    id: s.id,
    title: s.title,
    url: s.url,
    domain: s.domain,
    category: s.category,
    publishedDate: s.publishedDate,
    accessedAt: s.accessedAt.toISOString(),
    reliability: s.reliability,
    reliabilityScore: s.reliabilityScore,
    relevance: s.relevance,
    status: s.status,
    summary: s.summary,
    saved: s.saved,
    origin: s.origin,
    round: s.round,
  }
}

function serializeFinding(f: {
  id: string
  sourceId: string | null
  kind: string
  content: string
  quote: string | null
  dateAttributed: string | null
  confidence: number
  verification: string
  note: string | null
  round: number
  createdAt: Date
}) {
  return {
    id: f.id,
    sourceId: f.sourceId,
    kind: f.kind,
    content: f.content,
    quote: f.quote,
    dateAttributed: f.dateAttributed,
    confidence: f.confidence,
    verification: f.verification,
    note: f.note,
    round: f.round,
    createdAt: f.createdAt.toISOString(),
  }
}

function safeJson(v: string | null): unknown {
  if (!v) return null
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}

function safeStats(v: string | null): Record<string, number> {
  const parsed = safeJson(v)
  if (parsed && typeof parsed === 'object') return parsed as Record<string, number>
  return {}
}
