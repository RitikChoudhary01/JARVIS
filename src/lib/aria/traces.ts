import { db } from '@/lib/db'

/**
 * Structured execution tracing & percentile latency telemetry for JARVIS.
 * Writes both to an in-process cache for fast reads and SQLite (`ExecutionTrace`)
 * so traces survive server restarts.
 */

export type SpanKind = 'perceive' | 'plan' | 'safety' | 'act' | 'verify' | 'recover'

export interface TraceSpan {
  seq: number
  kind: SpanKind
  name: string
  status: 'ok' | 'error' | 'blocked'
  startedAt: string
  durationMs: number
  detail?: string
}

export interface ExecutionTrace {
  id: string
  taskId?: string
  pathMode?: 'fast' | 'intelligent'
  goal: string
  startedAt: string
  endedAt: string
  durationMs: number
  ttfaMs: number | null
  status: string
  success: boolean
  usedResponsesApi: boolean
  modelCalls: number
  actionsUsed: number
  screenshotsSent: number
  recoveredErrors: number
  blockedInjections: number
  summary: string
  spans: TraceSpan[]
}

const TRACE_MAX = 100
const globalForTraces = globalThis as unknown as {
  __ariaExecutionTraces?: ExecutionTrace[]
}

const traces: ExecutionTrace[] =
  globalForTraces.__ariaExecutionTraces ?? (globalForTraces.__ariaExecutionTraces = [])

export function recordExecutionTrace(trace: ExecutionTrace): void {
  traces.unshift(trace)
  if (traces.length > TRACE_MAX) traces.length = TRACE_MAX

  void db.executionTrace
    .create({
      data: {
        id: trace.id,
        taskId: trace.taskId ?? null,
        pathMode: trace.pathMode ?? 'intelligent',
        goal: trace.goal.slice(0, 500),
        status: trace.status,
        durationMs: Math.max(0, Math.round(trace.durationMs)),
        ttfaMs: trace.ttfaMs !== null ? Math.max(0, Math.round(trace.ttfaMs)) : null,
        modelCalls: trace.modelCalls,
        actionsUsed: trace.actionsUsed,
        screenshotsSent: trace.screenshotsSent,
        recoveredErrors: trace.recoveredErrors,
        blockedInjections: trace.blockedInjections,
        spansJson: JSON.stringify(trace.spans),
      },
    })
    .catch(() => undefined)
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

export function getExecutionDiagnostics() {
  const totalRuns = traces.length
  const succeeded = traces.filter((t) => t.success).length
  const runsWithRecovery = traces.filter((t) => t.recoveredErrors > 0).length
  const recoveredSucceeded = traces.filter((t) => t.recoveredErrors > 0 && t.success).length

  const runDurations = traces.map((t) => t.durationMs).sort((a, b) => a - b)
  const actionDurations = traces
    .flatMap((t) => t.spans.filter((s) => s.kind === 'act').map((s) => s.durationMs))
    .sort((a, b) => a - b)

  const sumModelCalls = traces.reduce((acc, t) => acc + t.modelCalls, 0)
  const sumScreens = traces.reduce((acc, t) => acc + t.screenshotsSent, 0)
  const blockedInjections = traces.reduce((acc, t) => acc + t.blockedInjections, 0)

  return {
    summary: {
      totalRuns,
      completionRate: totalRuns ? Math.round((succeeded / totalRuns) * 100) : 0,
      recoveryRate: runsWithRecovery ? Math.round((recoveredSucceeded / runsWithRecovery) * 100) : 100,
      p50DurationMs: percentile(runDurations, 50),
      p95DurationMs: percentile(runDurations, 95),
      p50ActionMs: percentile(actionDurations, 50),
      p95ActionMs: percentile(actionDurations, 95),
      avgModelCalls: totalRuns ? Math.round((sumModelCalls / totalRuns) * 10) / 10 : 0,
      avgScreenshots: totalRuns ? Math.round((sumScreens / totalRuns) * 10) / 10 : 0,
      blockedInjections,
    },
    traces: traces.slice(0, 20),
  }
}

export async function getPersistedExecutionDiagnostics(limit = 30) {
  const rows = await db.executionTrace.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
  })
  const parsed: ExecutionTrace[] = rows.map((r) => {
    let spans: TraceSpan[] = []
    try {
      spans = JSON.parse(r.spansJson) as TraceSpan[]
    } catch {
      spans = []
    }
    return {
      id: r.id,
      taskId: r.taskId ?? undefined,
      pathMode: r.pathMode === 'fast' ? 'fast' : 'intelligent',
      goal: r.goal,
      startedAt: r.createdAt.toISOString(),
      endedAt: r.createdAt.toISOString(),
      durationMs: r.durationMs,
      ttfaMs: r.ttfaMs,
      status: r.status,
      success: r.status === 'completed' || r.status === 'done',
      usedResponsesApi: false,
      modelCalls: r.modelCalls,
      actionsUsed: r.actionsUsed,
      screenshotsSent: r.screenshotsSent,
      recoveredErrors: r.recoveredErrors,
      blockedInjections: r.blockedInjections,
      summary: `${r.pathMode.toUpperCase()} (${r.status}) in ${r.durationMs}ms`,
      spans,
    }
  })

  if (parsed.length === 0) return getExecutionDiagnostics()

  const totalRuns = parsed.length
  const succeeded = parsed.filter((t) => t.success).length
  const runsWithRecovery = parsed.filter((t) => t.recoveredErrors > 0).length
  const recoveredSucceeded = parsed.filter((t) => t.recoveredErrors > 0 && t.success).length
  const runDurations = parsed.map((t) => t.durationMs).sort((a, b) => a - b)
  const actionDurations = parsed
    .flatMap((t) => t.spans.filter((s) => s.kind === 'act').map((s) => s.durationMs))
    .sort((a, b) => a - b)

  return {
    summary: {
      totalRuns,
      completionRate: Math.round((succeeded / totalRuns) * 100),
      recoveryRate: runsWithRecovery ? Math.round((recoveredSucceeded / runsWithRecovery) * 100) : 100,
      p50DurationMs: percentile(runDurations, 50),
      p95DurationMs: percentile(runDurations, 95),
      p50ActionMs: percentile(actionDurations, 50),
      p95ActionMs: percentile(actionDurations, 95),
      avgModelCalls: Math.round((parsed.reduce((a, t) => a + t.modelCalls, 0) / totalRuns) * 10) / 10,
      avgScreenshots: Math.round((parsed.reduce((a, t) => a + t.screenshotsSent, 0) / totalRuns) * 10) / 10,
      blockedInjections: parsed.reduce((a, t) => a + t.blockedInjections, 0),
    },
    traces: parsed,
  }
}
