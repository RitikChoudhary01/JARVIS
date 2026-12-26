import { db } from '@/lib/db'
import { executeTool, type ToolContext } from './tools'
import { getPermissionLevel, toolToAction } from './permissions'
import { routerChat } from './router'
import { REPORTER_SYSTEM } from './persona'
import { logActivity } from './activity'
import { captureStepEvidence, buildReceipt } from './evidence'

/* ------------------------------- task types ------------------------------- */

export type TaskType = 'research' | 'tool' | 'browser' | 'file' | 'music' | 'custom'
export type TaskLifecycleStatus = 'queued' | 'running' | 'paused' | 'cancelled' | 'done' | 'error'
export type TaskPriority = 'high' | 'normal' | 'low'

export interface Task {
  taskId: string
  type: TaskType
  status: TaskLifecycleStatus
  abortController: AbortController
  priority: TaskPriority
  createdAt: Date
  result?: unknown
  error?: string
  title?: string
  conversationId?: string
  startedAt?: Date
  endedAt?: Date
}

export interface EnqueueTaskInput {
  taskId?: string
  type?: TaskType
  priority?: TaskPriority
  title?: string
  conversationId?: string
  /** Force high priority for interactive voice/chat flows. */
  source?: 'voice' | 'chat' | 'background'
  abortController?: AbortController
  /** Optional runner; receives the task's AbortSignal. */
  run?: (signal: AbortSignal) => Promise<unknown>
  /** Optional cleanup hook called on cancellation or completion. */
  cleanup?: () => void | Promise<void>
  /** Internal flag for DB-backed tasks. */
  dbBacked?: boolean
}

export interface TaskQueueStats {
  activeCount: number
  runningCount: number
  queuedCount: number
  pausedCount: number
  maxConcurrent: number
  byType: Record<TaskType, number>
}

/* ----------------------------- global state ------------------------------ */

interface TaskHandlers {
  run?: (signal: AbortSignal) => Promise<unknown>
  cleanup?: () => void | Promise<void>
  dbBacked?: boolean
}

const globalForOrchestrator = globalThis as unknown as {
  __ariaActiveTasks?: Map<string, Task>
  __ariaTaskHandlers?: Map<string, TaskHandlers>
  __ariaRunningDbIds?: Set<string>
  __ariaMaxConcurrentTasks?: number
}

/** Global registry of managed tasks (survives HMR in dev). */
export const activeTasks: Map<string, Task> =
  globalForOrchestrator.__ariaActiveTasks ??
  (globalForOrchestrator.__ariaActiveTasks = new Map<string, Task>())

const taskHandlers: Map<string, TaskHandlers> =
  globalForOrchestrator.__ariaTaskHandlers ??
  (globalForOrchestrator.__ariaTaskHandlers = new Map<string, TaskHandlers>())

/** IDs of DB tasks currently executing in this server process. */
const running =
  globalForOrchestrator.__ariaRunningDbIds ??
  (globalForOrchestrator.__ariaRunningDbIds = new Set<string>())

/** Max concurrent background/normal tasks (default 5, configurable). */
let maxConcurrentTasks = globalForOrchestrator.__ariaMaxConcurrentTasks ?? 5

export function getMaxConcurrentTasks(): number {
  return maxConcurrentTasks
}

export function setMaxConcurrentTasks(limit: number): number {
  const normalized = Math.max(1, Math.min(50, Math.round(limit)))
  maxConcurrentTasks = normalized
  globalForOrchestrator.__ariaMaxConcurrentTasks = normalized
  scheduleDispatch()
  return normalized
}

/** how many steps of one DB task may run at once */
const PER_TASK_CONCURRENCY = 3
/** how many tool executions the whole server runs at once */
const GLOBAL_CONCURRENCY = 5
/** transient retries per step */
const MAX_ATTEMPTS = 3

const PRIORITY_WEIGHT: Record<TaskPriority, number> = {
  high: 3,
  normal: 2,
  low: 1,
}

const TERMINAL_STATUSES = new Set<TaskLifecycleStatus>(['done', 'error', 'cancelled'])

/* --------------------------- global tool semaphore ------------------------ */

let globalInFlight = 0
const globalWaiters: (() => void)[] = []

async function acquireGlobal(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Task cancelled', 'AbortError')
  }
  if (globalInFlight < GLOBAL_CONCURRENCY) {
    globalInFlight++
    return
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = globalWaiters.indexOf(onReady)
      if (idx !== -1) globalWaiters.splice(idx, 1)
      reject(new DOMException('Task cancelled', 'AbortError'))
    }
    const onReady = () => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    globalWaiters.push(onReady)
  })
  globalInFlight++
}

function releaseGlobal(): void {
  globalInFlight = Math.max(0, globalInFlight - 1)
  const next = globalWaiters.shift()
  if (next) next()
}

/* ------------------------------ path locking ----------------------------- */

/** one writer per filesystem path at a time - concurrent tasks never
 *  trample each other's files */
const pathLocks = new Map<string, Promise<void>>()

async function withPathLock<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const keys = paths.filter(Boolean).map((p) => `lock:${p}`)
  const previous = keys.length ? Promise.all(keys.map((k) => pathLocks.get(k) ?? Promise.resolve())) : Promise.resolve()
  let release: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  for (const k of keys) pathLocks.set(k, (pathLocks.get(k) ?? Promise.resolve()).then(() => gate))
  try {
    await previous.catch(() => undefined)
    return await fn()
  } finally {
    release!()
    for (const k of keys) {
      const current = pathLocks.get(k)
      if (current) {
        void current.then(() => {
          if (pathLocks.get(k) === current) setTimeout(() => pathLocks.delete(k), 100)
        })
      }
    }
  }
}

/* ------------------------------ small helpers ---------------------------- */

export function isRunning(taskId: string): boolean {
  return running.has(taskId) || activeTasks.get(taskId)?.status === 'running'
}

function isAbortError(err: unknown): boolean {
  if (!err) return false
  if (err instanceof DOMException && err.name === 'AbortError') return true
  if (err instanceof Error && (err.name === 'AbortError' || /aborted|cancelled/i.test(err.message))) return true
  return false
}

function withTimeout<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Task cancelled', 'AbortError'))
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Step timed out after ${ms / 1000}s`))
    }, ms)

    const onAbort = () => {
      cleanup()
      reject(new DOMException('Task cancelled', 'AbortError'))
    }

    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    p.then(
      (val) => {
        cleanup()
        resolve(val)
      },
      (err) => {
        cleanup()
        reject(err)
      },
    )
  })
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Task cancelled', 'AbortError'))
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Task cancelled', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + ' …' : s
}

function isTransient(output: string): boolean {
  return /timeout|timed out|rate limit|too many requests|429|502|503|504|temporarily|ECONNRESET|ECONNREFUSED|fetch failed/i.test(
    output,
  )
}

function stepPaths(tool: string, params: Record<string, unknown>): string[] {
  const p = String(params?.path || params?.file || params?.dir || '')
  if (!p) return []
  return [`${tool}:${p}`]
}

function inferTaskTypeFromTools(tools: (string | null)[]): TaskType {
  for (const t of tools) {
    if (!t) continue
    if (t === 'research' || t === 'web_search' || t === 'web_read') return 'research'
    if (t.startsWith('file_') || t.startsWith('create_')) return 'file'
    if (t.startsWith('laptop_media')) return 'music'
    if (t.includes('browser')) return 'browser'
  }
  return tools.some(Boolean) ? 'tool' : 'custom'
}

function mapDbPriority(priority: number): TaskPriority {
  if (priority >= 7) return 'high'
  if (priority <= -1) return 'low'
  return 'normal'
}

function pruneTerminalTasks(): void {
  if (activeTasks.size <= 200) return
  const terminal = Array.from(activeTasks.values())
    .filter((t) => TERMINAL_STATUSES.has(t.status))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  const toRemove = Math.max(0, activeTasks.size - 150)
  for (const t of terminal.slice(0, toRemove)) {
    activeTasks.delete(t.taskId)
    taskHandlers.delete(t.taskId)
  }
}

async function runCleanup(taskId: string): Promise<void> {
  const handlers = taskHandlers.get(taskId)
  if (!handlers) return
  taskHandlers.delete(taskId)
  if (handlers.cleanup) {
    try {
      await handlers.cleanup()
    } catch {
      /* cleanup must never crash orchestrator */
    }
  }
}

/* ------------------------- priority queue & dispatch ---------------------- */

function launchTask(task: Task): void {
  if (task.status !== 'queued') return
  task.status = 'running'
  task.startedAt = task.startedAt ?? new Date()

  const handlers = taskHandlers.get(task.taskId)
  if (!handlers?.run) {
    // Externally-driven task (e.g. voice turn or SSE stream tracked for cancellation)
    return
  }

  const runner = handlers.run
  void Promise.resolve()
    .then(() => runner(task.abortController.signal))
    .then(async (result) => {
      if (task.status === 'cancelled' || task.abortController.signal.aborted) {
        task.status = 'cancelled'
        task.endedAt = task.endedAt ?? new Date()
      } else if (task.status === 'running') {
        task.status = 'done'
        task.result = result
        task.endedAt = new Date()
      }
      await runCleanup(task.taskId)
    })
    .catch(async (err) => {
      if (task.status === 'cancelled' || task.abortController.signal.aborted || isAbortError(err)) {
        task.status = 'cancelled'
      } else {
        task.status = 'error'
        task.error = err instanceof Error ? err.message : String(err)
      }
      task.endedAt = task.endedAt ?? new Date()
      await runCleanup(task.taskId)
    })
    .finally(() => {
      pruneTerminalTasks()
      scheduleDispatch()
    })
}

function scheduleDispatch(): void {
  const queued = Array.from(activeTasks.values())
    .filter((t) => t.status === 'queued')
    .sort((a, b) => {
      const diff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority]
      if (diff !== 0) return diff
      return a.createdAt.getTime() - b.createdAt.getTime()
    })

  if (queued.length === 0) return

  // Voice & chat (high priority) are never blocked by background tasks.
  for (const task of queued) {
    if (task.priority === 'high') {
      launchTask(task)
    }
  }

  // Respect maxConcurrentTasks for normal/low background tasks.
  let runningCount = 0
  for (const t of activeTasks.values()) {
    if (t.status === 'running') runningCount++
  }

  for (const task of queued) {
    if (task.priority === 'high') continue
    if (runningCount >= maxConcurrentTasks) break
    launchTask(task)
    runningCount++
  }
}

/* -------------------------- public lifecycle API -------------------------- */

/**
 * Enqueue a task in the global orchestrator registry.
 * Voice and chat tasks always receive `priority: 'high'` and never block behind background work.
 * Background research tasks default to `priority: 'low'`.
 */
export function enqueueTask(input: EnqueueTaskInput): string {
  const taskId = input.taskId || crypto.randomUUID()
  const type: TaskType = input.type ?? 'custom'

  let priority: TaskPriority = input.priority ?? (type === 'research' ? 'low' : 'normal')
  if (input.source === 'voice' || input.source === 'chat') {
    priority = 'high'
  }

  const existing = activeTasks.get(taskId)
  if (existing && !TERMINAL_STATUSES.has(existing.status)) {
    return taskId
  }

  const abortController = input.abortController ?? new AbortController()
  const task: Task = {
    taskId,
    type,
    status: 'queued',
    abortController,
    priority,
    createdAt: new Date(),
    title: input.title,
    conversationId: input.conversationId,
  }

  activeTasks.set(taskId, task)
  taskHandlers.set(taskId, { run: input.run, cleanup: input.cleanup, dbBacked: input.dbBacked ?? false })

  if (abortController.signal.aborted) {
    task.status = 'cancelled'
    task.endedAt = new Date()
    void runCleanup(taskId)
    return taskId
  }

  scheduleDispatch()
  return taskId
}

/** Mark an externally-managed task (enqueued without `run`) as done and free its slot. */
export function completeTask(taskId: string, result?: unknown): void {
  const task = activeTasks.get(taskId)
  if (!task || TERMINAL_STATUSES.has(task.status)) return
  task.status = 'done'
  task.result = result
  task.endedAt = new Date()
  void runCleanup(taskId)
  pruneTerminalTasks()
  scheduleDispatch()
}

/** Mark an externally-managed task (enqueued without `run`) as errored and free its slot. */
export function failTask(taskId: string, error: unknown): void {
  const task = activeTasks.get(taskId)
  if (!task || TERMINAL_STATUSES.has(task.status)) return
  task.status = isAbortError(error) ? 'cancelled' : 'error'
  if (task.status === 'error') {
    task.error = error instanceof Error ? error.message : String(error)
  }
  task.endedAt = new Date()
  void runCleanup(taskId)
  pruneTerminalTasks()
  scheduleDispatch()
}

export function getTaskStatus(taskId: string): Task | undefined {
  return activeTasks.get(taskId)
}

export function getAllTasks(): Task[] {
  return Array.from(activeTasks.values())
}

export function getActiveTasks(): Task[] {
  return Array.from(activeTasks.values()).filter(
    (t) => t.status === 'queued' || t.status === 'running' || t.status === 'paused',
  )
}

export function getTaskQueueStats(): TaskQueueStats {
  const byType: Record<TaskType, number> = {
    research: 0,
    tool: 0,
    browser: 0,
    file: 0,
    music: 0,
    custom: 0,
  }
  let runningCount = 0
  let queuedCount = 0
  let pausedCount = 0

  for (const t of activeTasks.values()) {
    if (t.status === 'running') {
      runningCount++
      byType[t.type] = (byType[t.type] ?? 0) + 1
    } else if (t.status === 'queued') {
      queuedCount++
      byType[t.type] = (byType[t.type] ?? 0) + 1
    } else if (t.status === 'paused') {
      pausedCount++
      byType[t.type] = (byType[t.type] ?? 0) + 1
    }
  }

  return {
    activeCount: runningCount + queuedCount + pausedCount,
    runningCount,
    queuedCount,
    pausedCount,
    maxConcurrent: maxConcurrentTasks,
    byType,
  }
}

/** Cancel all active tasks matching an optional filter (e.g. by conversationId or type). */
export async function cancelAll(filter?: { type?: TaskType; conversationId?: string }): Promise<number> {
  const targets = getActiveTasks().filter((t) => {
    if (filter?.type && t.type !== filter.type) return false
    if (filter?.conversationId && t.conversationId !== filter.conversationId) return false
    return true
  })
  await Promise.allSettled(targets.map((t) => cancelTask(t.taskId)))
  return targets.length
}

/* ------------------------------ task control ----------------------------- */

/** request a pause: in-flight steps finish, nothing new starts */
export async function pauseTask(taskId: string): Promise<{ ok: boolean; error?: string }> {
  const managed = activeTasks.get(taskId)
  const handler = taskHandlers.get(taskId)
  const shouldCheckDb = !managed || handler?.dbBacked !== false
  const dbTask = shouldCheckDb
    ? await db.task
        .findUnique({ where: { id: taskId }, select: { id: true, title: true, status: true } })
        .catch(() => null)
    : null

  if (!managed && !dbTask) return { ok: false, error: 'Task not found' }

  if (dbTask && !['running', 'queued'].includes(dbTask.status)) {
    return { ok: false, error: `Cannot pause a task that is ${dbTask.status}` }
  }

  if (managed) {
    if (!['queued', 'running'].includes(managed.status)) {
      return { ok: false, error: `Cannot pause a task that is ${managed.status}` }
    }
    managed.status = 'paused'
  }

  if (dbTask) {
    await db.task.update({
      where: { id: taskId },
      data: running.has(taskId) ? { status: 'pausing' } : { status: 'paused', pausedAt: new Date() },
    })
    logActivity('task', `Paused: ${dbTask.title}`, 'Paused by user', taskId).catch(() => undefined)
  }

  scheduleDispatch()
  return { ok: true }
}

/** resume a paused task */
export async function resumeTask(taskId: string): Promise<{ ok: boolean; error?: string }> {
  const managed = activeTasks.get(taskId)
  const dbTask = await db.task
    .findUnique({ where: { id: taskId }, select: { id: true, status: true } })
    .catch(() => null)

  if (!managed && !dbTask) return { ok: false, error: 'Task not found' }

  if (dbTask) {
    if (dbTask.status !== 'paused') return { ok: false, error: `Cannot resume a task that is ${dbTask.status}` }
    await db.task.update({ where: { id: taskId }, data: { status: 'running', pausedAt: null } })
    startTask(taskId)
    return { ok: true }
  }

  if (managed) {
    if (managed.status !== 'paused') return { ok: false, error: `Cannot resume a task that is ${managed.status}` }
    managed.status = 'queued'
    scheduleDispatch()
  }
  return { ok: true }
}

/** cancel: propagate to AbortController, clean up resources, and mark skipped steps */
export async function cancelTask(taskId: string): Promise<{ ok: boolean; error?: string }> {
  const managed = activeTasks.get(taskId)
  const handler = taskHandlers.get(taskId)
  const shouldCheckDb = !managed || handler?.dbBacked !== false
  const dbTask = shouldCheckDb
    ? await db.task
        .findUnique({
          where: { id: taskId },
          select: { id: true, title: true, status: true, conversationId: true },
        })
        .catch(() => null)
    : null

  if (!managed && !dbTask) {
    return { ok: false, error: 'Task not found' }
  }

  if (managed && !TERMINAL_STATUSES.has(managed.status)) {
    managed.status = 'cancelled'
    managed.endedAt = new Date()
    if (!managed.abortController.signal.aborted) {
      managed.abortController.abort(new DOMException('Task cancelled', 'AbortError'))
    }
    await runCleanup(taskId)
  }

  if (dbTask) {
    if (['completed', 'failed', 'cancelled'].includes(dbTask.status)) {
      scheduleDispatch()
      return managed ? { ok: true } : { ok: false, error: `Task already ${dbTask.status}` }
    }
    await db.task.update({
      where: { id: taskId },
      data: running.has(taskId) ? { status: 'cancelling' } : { status: 'cancelled', endedAt: new Date() },
    })
    if (!running.has(taskId)) {
      await db.taskStep.updateMany({
        where: { taskId, status: { in: ['pending', 'approved', 'awaiting_confirmation'] } },
        data: { status: 'skipped', output: 'Cancelled by you.' },
      })
      const summary = 'Cancelled - nothing was halfway-left running.'
      await db.task.update({ where: { id: taskId }, data: { summary } })
      if (dbTask.conversationId) {
        await db.message.create({
          data: { conversationId: dbTask.conversationId, role: 'assistant', kind: 'text', content: summary },
        })
      }
    }
    logActivity('task', `Cancelled: ${dbTask.title}`, 'Cancelled by user', taskId).catch(() => undefined)
  }

  pruneTerminalTasks()
  scheduleDispatch()
  return { ok: true }
}

/** change a task's priority (higher runs first) */
export async function setTaskPriority(taskId: string, priority: number) {
  const clamped = Math.max(0, Math.min(10, Math.round(priority)))
  const managed = activeTasks.get(taskId)
  if (managed) {
    managed.priority = mapDbPriority(clamped)
    scheduleDispatch()
  }
  await db.task.update({ where: { id: taskId }, data: { priority: clamped } }).catch(() => undefined)
  return { ok: true, priority: clamped }
}

/* --------------------------- the DAG scheduler --------------------------- */

interface StepNode {
  id: string
  index: number
  description: string
  tool: string | null
  params: Record<string, unknown>
  status: string
  dependsOn: number[]
}

function parseDependsOn(raw: unknown, maxIndex: number): number[] {
  if (!Array.isArray(raw)) return []
  const out: number[] = []
  for (const n of raw) {
    const i = Number(n)
    if (Number.isInteger(i) && i >= 0 && i < maxIndex && !out.includes(i)) out.push(i)
  }
  return out
}

function buildGraph(
  steps: {
    id: string
    index: number
    description: string
    tool: string | null
    params: unknown
    status: string
    dependsOn: string | null
  }[],
): {
  nodes: StepNode[]
  sequential: boolean
} {
  const nodes: StepNode[] = steps.map((s) => ({
    id: s.id,
    index: s.index,
    description: s.description,
    tool: s.tool,
    params: (s.params ?? {}) as Record<string, unknown>,
    status: s.status,
    dependsOn: parseDependsOn(s.dependsOn ? JSON.parse(s.dependsOn) : null, steps.length),
  }))
  const safe = new Set<number>()
  const visiting = new Set<number>()
  const visit = (i: number) => {
    if (safe.has(i)) return true
    if (visiting.has(i)) return false
    visiting.add(i)
    for (const dep of nodes[i].dependsOn) {
      if (!visit(dep)) return false
    }
    visiting.delete(i)
    safe.add(i)
    return true
  }
  let sequential = false
  for (let i = 0; i < nodes.length; i++) {
    if (!visit(i)) {
      sequential = true
      break
    }
  }
  if (sequential) {
    for (let i = 0; i < nodes.length; i++) nodes[i].dependsOn = i > 0 ? [i - 1] : []
  }
  return { nodes, sequential }
}

/**
 * Fire-and-forget DB task launcher. Registers the task in `activeTasks` with an
 * AbortController, enforces max concurrency and priority scheduling, and runs the DAG.
 */
export function startTask(
  taskId: string,
  opts?: { type?: TaskType; priority?: TaskPriority; source?: 'voice' | 'chat' | 'background' },
) {
  if (running.has(taskId)) return
  const existing = activeTasks.get(taskId)
  if (existing && !TERMINAL_STATUSES.has(existing.status)) return

  enqueueTask({
    taskId,
    type: opts?.type ?? 'tool',
    priority: opts?.priority,
    source: opts?.source,
    dbBacked: true,
    run: async (signal) => {
      if (running.has(taskId)) return
      running.add(taskId)
      try {
        await runTask(taskId, signal)
      } catch (err) {
        if (signal.aborted || isAbortError(err)) {
          await db.task
            .update({ where: { id: taskId }, data: { status: 'cancelled', endedAt: new Date() } })
            .catch(() => undefined)
        } else {
          await db.task
            .update({
              where: { id: taskId },
              data: { status: 'failed', error: String(err).slice(0, 500), endedAt: new Date() },
            })
            .catch(() => undefined)
          throw err
        }
      } finally {
        running.delete(taskId)
      }
    },
  })
}

async function runTask(taskId: string, signal?: AbortSignal) {
  const task = await db.task.findUnique({
    where: { id: taskId },
    include: { steps: { orderBy: { index: 'asc' } } },
  })
  if (!task || ['completed', 'failed', 'cancelled'].includes(task.status)) return
  if (task.status === 'paused') return
  if (signal?.aborted) {
    await db.task.update({ where: { id: taskId }, data: { status: 'cancelled', endedAt: new Date() } })
    return
  }

  // Refine managed task metadata from the loaded DB task
  const managed = activeTasks.get(taskId)
  if (managed) {
    managed.title = task.title
    managed.conversationId = task.conversationId ?? undefined
    const inferredType = inferTaskTypeFromTools(task.steps.map((s) => s.tool))
    if (managed.type === 'tool' || managed.type === 'custom') managed.type = inferredType
    if (task.priority >= 7) managed.priority = 'high'
    else if (inferredType === 'research' && task.priority === 0) managed.priority = 'low'
  }

  await db.task.update({
    where: { id: taskId },
    data: { status: 'running', startedAt: task.startedAt ?? new Date(), queuedAt: task.queuedAt ?? new Date() },
  })

  const { nodes } = buildGraph(task.steps)
  const ctx: ToolContext = { outputs: [], screenshot: null, taskId, conversationId: task.conversationId ?? undefined }

  // Populate prior outputs from already-loaded task.steps (avoid redundant findMany)
  const outputsByIndex: (string | null)[] = new Array(nodes.length).fill(null)
  for (const s of task.steps) {
    if (s.status === 'done' && s.output && s.index >= 0 && s.index < outputsByIndex.length) {
      outputsByIndex[s.index] = s.output
    }
  }
  ctx.outputs = outputsByIndex.filter((o): o is string => Boolean(o))

  const done = new Set<number>(
    nodes.filter((n) => ['done', 'skipped', 'blocked', 'rejected'].includes(n.status)).map((n) => n.index),
  )
  const failed = new Set<number>(nodes.filter((n) => n.status === 'failed').map((n) => n.index))
  const inFlight = new Map<number, Promise<void>>()
  let pausedForApproval = false
  let cancelledOrPaused = false

  const depsSatisfied = (n: StepNode): boolean =>
    n.dependsOn.every((d) => done.has(d) || failed.has(d) || ['skipped', 'blocked', 'rejected'].includes(nodes[d]?.status ?? ''))

  const runStep = async (node: StepNode): Promise<void> => {
    if (signal?.aborted) return

    // Re-read status from DB only when needed for external approvals
    const fresh = await db.taskStep.findUnique({
      where: { id: node.id },
      select: { status: true, output: true },
    })
    if (!fresh || !['pending', 'approved'].includes(fresh.status)) {
      if (fresh?.status === 'done' && fresh.output) outputsByIndex[node.index] = fresh.output
      node.status = fresh?.status ?? node.status
      done.add(node.index)
      return
    }

    const action = toolToAction(node.tool ?? '')
    const { level } = await getPermissionLevel(action)
    await db.taskStep.update({ where: { id: node.id }, data: { level } })

    if (level === 3) {
      node.status = 'blocked'
      await db.taskStep.update({
        where: { id: node.id },
        data: {
          status: 'blocked',
          output: 'Protected action (Level 3) - Aria will never run this. It stays in your hands.',
          finishedAt: new Date(),
        },
      })
      done.add(node.index)
      return
    }

    if (level === 2 && fresh.status !== 'approved') {
      node.status = 'awaiting_confirmation'
      await db.taskStep.update({ where: { id: node.id }, data: { status: 'awaiting_confirmation' } })
      if (task.conversationId) {
        await db.message.create({
          data: {
            conversationId: task.conversationId,
            role: 'assistant',
            kind: 'text',
            content: `Quick pause - one thing needs your OK before I keep going: **${node.description}**. Approve or decline it in the task card above.`,
          },
        })
      }
      return
    }

    let attempt = 0
    let result: { ok: boolean; output: string } = { ok: false, output: 'never ran' }
    for (;;) {
      if (signal?.aborted) {
        node.status = 'skipped'
        await db.taskStep.update({
          where: { id: node.id },
          data: { status: 'skipped', output: 'Cancelled by you.', finishedAt: new Date() },
        })
        return
      }
      await db.taskStep.update({
        where: { id: node.id },
        data: { status: 'running', startedAt: new Date(), attempt: attempt + 1 },
      })
      try {
        await acquireGlobal(signal)
        try {
          result = await withTimeout(
            withPathLock(stepPaths(node.tool ?? '', node.params), () =>
              executeTool(node.tool ?? '', node.params, ctx),
            ),
            90_000,
            signal,
          )
        } finally {
          releaseGlobal()
        }
      } catch (e) {
        if (signal?.aborted || isAbortError(e)) {
          node.status = 'skipped'
          await db.taskStep.update({
            where: { id: node.id },
            data: { status: 'skipped', output: 'Cancelled by you.', finishedAt: new Date() },
          })
          return
        }
        result = { ok: false, output: `Step failed: ${e instanceof Error ? e.message : String(e)}` }
      }
      attempt++
      if (!result.ok && attempt < MAX_ATTEMPTS && isTransient(result.output) && !signal?.aborted) {
        try {
          await sleepAbortable(1200 * attempt, signal)
          continue
        } catch {
          node.status = 'skipped'
          await db.taskStep.update({
            where: { id: node.id },
            data: { status: 'skipped', output: 'Cancelled by you.', finishedAt: new Date() },
          })
          return
        }
      }
      break
    }

    const finalStepStatus = result.ok ? 'done' : 'failed'
    node.status = finalStepStatus
    await db.taskStep.update({
      where: { id: node.id },
      data: {
        status: finalStepStatus,
        output: result.output.slice(0, 4000),
        finishedAt: new Date(),
      },
    })
    if (result.ok) {
      outputsByIndex[node.index] = result.output
      ctx.outputs = outputsByIndex.filter((o): o is string => Boolean(o))
      try {
        await captureStepEvidence(taskId, node.index, node.description, result.output)
      } catch {
        /* evidence capture must never break a task */
      }
      done.add(node.index)
    } else {
      failed.add(node.index)
    }
  }

  /* ---- the scheduler loop: keep up to N steps in flight ---- */
  for (;;) {
    const t = await db.task.findUnique({ where: { id: taskId }, select: { status: true } })
    const status = signal?.aborted ? 'cancelling' : (t?.status ?? 'failed')

    if (status === 'pausing') {
      await Promise.allSettled([...inFlight.values()])
      await db.task.update({ where: { id: taskId }, data: { status: 'paused', pausedAt: new Date() } })
      cancelledOrPaused = true
      break
    }
    if (status === 'cancelling' || status === 'cancelled') {
      await Promise.allSettled([...inFlight.values()])
      await db.taskStep.updateMany({
        where: { taskId, status: { in: ['pending', 'approved', 'awaiting_confirmation'] } },
        data: { status: 'skipped', output: 'Cancelled by you.' },
      })
      const summary = 'Cancelled - anything already in flight finished quietly.'
      await db.task.update({ where: { id: taskId }, data: { status: 'cancelled', summary, endedAt: new Date() } })
      if (task.conversationId) {
        await db.message.create({
          data: { conversationId: task.conversationId, role: 'assistant', kind: 'text', content: summary },
        })
      }
      cancelledOrPaused = true
      break
    }

    const ready = nodes.filter(
      (n) =>
        !done.has(n.index) &&
        !failed.has(n.index) &&
        !inFlight.has(n.index) &&
        n.status !== 'running' &&
        n.status !== 'awaiting_confirmation' &&
        depsSatisfied(n),
    )

    for (const node of ready.slice(0, PER_TASK_CONCURRENCY - inFlight.size)) {
      node.status = 'running'
      const flight = runStep(node)
        .catch(() => undefined)
        .then(() => {
          inFlight.delete(node.index)
        })
      inFlight.set(node.index, flight)
    }

    if (inFlight.size === 0) {
      const pending = nodes.filter((n) => !done.has(n.index) && !failed.has(n.index))
      if (pending.length === 0) break
      const blockedOnFailures = pending.every((n) => n.dependsOn.some((d) => failed.has(d)))
      const awaitingConfirm = pending.some((n) => n.status === 'awaiting_confirmation')
      if (awaitingConfirm) {
        await db.task.update({ where: { id: taskId }, data: { status: 'awaiting_confirmation' } })
        pausedForApproval = true
        break
      }
      const pendingIds = pending.map((n) => n.id)
      if (blockedOnFailures) {
        await db.taskStep.updateMany({
          where: { id: { in: pendingIds } },
          data: { status: 'skipped', output: 'Skipped - an earlier step it depended on failed.' },
        })
        break
      }
      await db.taskStep.updateMany({
        where: { id: { in: pendingIds } },
        data: { status: 'failed', output: 'Scheduler could not run this step (dependency state invalid).' },
      })
      for (const n of pending) failed.add(n.index)
      break
    }

    await Promise.race([
      Promise.allSettled([...inFlight.values()]),
      sleepAbortable(600, signal).catch(() => undefined),
    ])
  }

  if (signal?.aborted) {
    // Cancellation raced with normal completion: the loop may have exited
    // through the all-steps-done path before observing 'cancelling'. Seal it
    // here so the task can never be left stuck in 'cancelling'.
    await db.taskStep.updateMany({
      where: { taskId, status: { in: ['pending', 'approved', 'awaiting_confirmation'] } },
      data: { status: 'skipped', output: 'Cancelled by you.' },
    })
    await db.task.update({
      where: { id: taskId },
      data: {
        status: 'cancelled',
        summary: 'Cancelled - anything already in flight finished quietly.',
        endedAt: new Date(),
      },
    })
    cancelledOrPaused = true
  }
  if (!pausedForApproval && !cancelledOrPaused) {
    await finalizeTask(taskId)
  }
}

/** Verification + final reporting: an honest LLM summary grounded in the real step outputs,
 *  sealed with a RunReceipt that states exactly what was proven. */
export async function finalizeTask(taskId: string) {
  const task = await db.task.findUnique({
    where: { id: taskId },
    include: { steps: { orderBy: { index: 'asc' } } },
  })
  if (!task) return
  const done = task.steps.filter((s) => s.status === 'done').length
  const failed = task.steps.filter((s) => ['failed', 'blocked', 'skipped', 'rejected'].includes(s.status)).length
  const status = done === 0 ? 'failed' : 'completed'

  let summary = ''
  try {
    const lines = task.steps
      .map((s) => `${s.index + 1}. [${s.status}] ${s.description} - ${truncate(s.output ?? '', 700)}`)
      .join('\n')
    const reporterUser = `TASK: ${task.title}\nGOAL: ${task.goal}\n\nEXECUTION REPORT (status + output of every step):\n${lines}`
    summary = await routerChat(REPORTER_SYSTEM, reporterUser, { taskKind: 'summarize', maxTokens: 900, tag: 'reporter' })
    if (!summary.trim()) {
      await new Promise((r) => setTimeout(r, 1500))
      summary = await routerChat(REPORTER_SYSTEM, reporterUser, { taskKind: 'summarize', maxTokens: 900, tag: 'reporter' })
    }
  } catch {
    await new Promise((r) => setTimeout(r, 1500))
    try {
      summary = await routerChat(
        REPORTER_SYSTEM,
        `TASK: ${task.title}\nGOAL: ${task.goal}\n\nEXECUTION REPORT: ${done} steps done, ${failed} with problems. (Step outputs were lost to a hiccup - report honestly from these numbers only.)`,
        { taskKind: 'summarize', maxTokens: 400, tag: 'reporter' },
      )
    } catch {
      summary = ''
    }
  }
  if (!summary.trim()) {
    summary =
      done > 0
        ? `Done${failed ? `, though ${failed} thing${failed > 1 ? 's' : ''} gave me trouble on the way` : ''}. Ask me anything about it and I'll walk you through.`
        : "I couldn't pull this one off - something got in the way. Want me to take another run at it?"
  }

  await db.task.update({ where: { id: taskId }, data: { status, summary, endedAt: new Date() } })
  try {
    await buildReceipt(taskId)
  } catch {
    /* receipt building must never break task completion */
  }
  if (task.conversationId) {
    await db.message.create({
      data: { conversationId: task.conversationId, role: 'assistant', kind: 'text', content: summary },
    })
  }
  await logActivity(
    'task',
    status === 'completed' ? `Task completed: ${task.title}` : `Task failed: ${task.title}`,
    summary.slice(0, 300),
    taskId,
  )
}

/** Approve or decline the paused Level-2 step(s) of a task. */
export async function resolveConfirmation(taskId: string, approve: boolean) {
  const task = await db.task.findUnique({
    where: { id: taskId },
    select: { id: true, title: true, status: true, conversationId: true },
  })
  if (!task) return { ok: false, error: 'Task not found' }
  if (task.status !== 'awaiting_confirmation') {
    return { ok: false, error: 'Nothing is waiting for approval on this task' }
  }

  if (approve) {
    await db.taskStep.updateMany({
      where: { taskId, status: 'awaiting_confirmation' },
      data: { status: 'approved' },
    })
    await db.task.update({ where: { id: taskId }, data: { status: 'running' } })
    await logActivity('permission', `Approved: ${task.title}`, 'Level-2 step approved by user', taskId)
    startTask(taskId)
    return { ok: true, approved: true }
  }

  await db.taskStep.updateMany({
    where: { taskId, status: 'awaiting_confirmation' },
    data: { status: 'rejected', output: 'Declined by you.' },
  })
  await db.taskStep.updateMany({
    where: { taskId, status: 'pending' },
    data: { status: 'skipped', output: 'Skipped because the approval was declined.' },
  })
  const summary =
    'No worries - I skipped the part that needed your OK. If you change your mind, just tell me and I will try again.'
  await db.task.update({ where: { id: taskId }, data: { status: 'cancelled', summary, endedAt: new Date() } })
  if (task.conversationId) {
    await db.message.create({
      data: { conversationId: task.conversationId, role: 'assistant', kind: 'text', content: summary },
    })
  }
  await logActivity('permission', `Declined: ${task.title}`, 'Level-2 step declined by user', taskId)
  return { ok: true, approved: false }
}
