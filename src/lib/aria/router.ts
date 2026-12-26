import { azureChatCompletion, llmVision, type AzureCompletionResponse } from './azure'
import { extractJson } from './json'

/**
 * ARIA's intelligent model-routing layer.
 *
 * One routing layer over the EXISTING provider transport (Azure AI Foundry
 * chat completions via `azure.ts`). There is deliberately no second provider
 * system: roles map to deployments, deployments come from configuration at
 * call time, and everything falls back to the economical router deployment.
 *
 * Roles:
 *   fast      - intent classification, replies, reports, simple chat
 *   reasoning - planning, decomposition, analysis, debugging, code reasoning
 *   vision    - screenshot/page understanding
 *
 * Deterministic-first policy lives OUTSIDE this module: callers should not
 * reach the router at all when plain code can answer.
 */

export type RouterRole = 'fast' | 'reasoning' | 'vision'

export type TaskKind =
  | 'chat'
  | 'reply'
  | 'classify'
  | 'plan'
  | 'analyze'
  | 'report'
  | 'summarize'
  | 'debug'
  | 'deep'
  | 'vision'

/** which role a task kind wants (fast by default - the economical path) */
const KIND_ROLE: Record<TaskKind, RouterRole> = {
  chat: 'fast',
  reply: 'fast',
  classify: 'fast',
  summarize: 'fast',
  report: 'reasoning',
  plan: 'reasoning',
  analyze: 'reasoning',
  debug: 'reasoning',
  deep: 'reasoning',
  vision: 'vision',
}

/* --------------------------- deployment resolution ------------------------- */

function env(v: string | undefined): string {
  return (v || '').trim()
}

/** Resolve a role to its configured Azure deployment (defaults to gpt-4.1-mini). */
export function primaryDeployment(role: RouterRole): string {
  if (role === 'reasoning') {
    return (
      env(process.env.ARIA_MODEL_REASONING) ||
      env(process.env.ARIA_MODEL_GENERAL) ||
      env(process.env.AZURE_OPENAI_MODEL) ||
      'gpt-4.1-mini'
    )
  }
  if (role === 'vision') {
    return (
      env(process.env.ARIA_MODEL_VISION) ||
      env(process.env.ARIA_MODEL_GENERAL) ||
      env(process.env.AZURE_OPENAI_MODEL) ||
      'gpt-4.1-mini'
    )
  }
  return (
    env(process.env.ARIA_MODEL_FAST) ||
    env(process.env.ARIA_MODEL_GENERAL) ||
    env(process.env.AZURE_OPENAI_MODEL) ||
    'gpt-4.1-mini'
  )
}

export interface ModelCatalogueStatus {
  roles: {
    fast: string
    general: string
    reasoning: string
    vision: string
    voice: string
  }
  endpoints: {
    chatCompletions: boolean
    responsesApi: boolean
  }
  notes: string[]
}

export function getModelCatalogueStatus(): ModelCatalogueStatus {
  const fast = primaryDeployment('fast')
  const general = env(process.env.ARIA_MODEL_GENERAL) || fast
  const reasoning = primaryDeployment('reasoning') || fast
  const vision = primaryDeployment('vision') || fast
  const voice = env(process.env.ARIA_VOICE_MODEL) || 'edge-tts (en-IN-NeerjaNeural / hi-IN-SwaraNeural)'
  return {
    roles: { fast, general, reasoning, vision, voice },
    endpoints: {
      chatCompletions: Boolean(env(process.env.AZURE_OPENAI_ENDPOINT)),
      responsesApi: Boolean(env(process.env.AZURE_OPENAI_ENDPOINT)),
    },
    notes: [],
  }
}

/** The fallback chain for a role: primary, then the economical router. */
export function fallbackChain(role: RouterRole): string[] {
  const primary = primaryDeployment(role)
  const fast = primaryDeployment('fast')
  const chain = primary && primary !== fast ? [primary, fast] : primary ? [primary] : []
  if (role === 'reasoning' && primary && fast && primary !== fast) return [primary, fast]
  if (role === 'vision' && primary && fast && primary !== fast) return [primary, fast]
  if (!chain.length && fast) chain.push(fast)
  return chain
}

/* ------------------------------ circuit breaker ---------------------------- */

interface Health {
  failures: number
  openUntil: number
  unavailable?: boolean
  reason?: string
}

/** Router state lives on globalThis: Next.js bundles modules per-route, so
 *  module scope is NOT shared between the chat route and /api/router/stats.
 *  globalThis is shared by every bundle in the same server process. */
const globalForRouter = globalThis as unknown as {
  __ariaRouterHealth?: Map<string, Health>
  __ariaRouterLog?: RouterCallRecord[]
}
const health: Map<string, Health> =
  globalForRouter.__ariaRouterHealth ?? (globalForRouter.__ariaRouterHealth = new Map())
const HEALTH_FAIL_THRESHOLD = 3
const HEALTH_COOLDOWN_MS = 60_000
const PERMANENT_COOLDOWN_MS = 24 * 60 * 60 * 1000

function isPermanentModelError(errMsg: string): boolean {
  return /\b410\b|Deprecated|DeploymentNotFound|\b404\b/i.test(errMsg)
}

function isHealthy(deployment: string): boolean {
  const h = health.get(deployment)
  return !h || Date.now() > h.openUntil
}

function markFailure(deployment: string, errMsg = ''): void {
  if (errMsg && isPermanentModelError(errMsg)) {
    health.set(deployment, {
      failures: HEALTH_FAIL_THRESHOLD,
      openUntil: Date.now() + PERMANENT_COOLDOWN_MS,
      unavailable: true,
      reason: errMsg.slice(0, 140),
    })
    return
  }
  const h = health.get(deployment) ?? { failures: 0, openUntil: 0 }
  h.failures += 1
  if (h.failures >= HEALTH_FAIL_THRESHOLD) {
    h.openUntil = Date.now() + HEALTH_COOLDOWN_MS
    h.failures = 0
  }
  health.set(deployment, h)
}

function markSuccess(deployment: string): void {
  health.set(deployment, { failures: 0, openUntil: 0, unavailable: false })
}

/* --------------------------------- tracking -------------------------------- */

export interface RouterCallRecord {
  at: string
  role: RouterRole
  taskKind: string
  tag: string
  chain: string[]
  usedDeployment: string
  routedModel: string
  fallbackUsed: boolean
  ok: boolean
  error?: string
  promptTokens: number
  completionTokens: number
  durationMs: number
}

const CALL_LOG_MAX = 500
const callLog: RouterCallRecord[] =
  globalForRouter.__ariaRouterLog ?? (globalForRouter.__ariaRouterLog = [])

export interface RouterStats {
  totals: {
    calls: number
    ok: number
    fallbacks: number
    promptTokens: number
    completionTokens: number
    avgDurationMs: number
  }
  byRole: Record<string, { calls: number; ok: number; fallbacks: number; tokens: number }>
  byDeployment: Record<string, { calls: number; ok: number; tokens: number }>
  health: Record<string, 'healthy' | 'cooling-down' | 'unavailable'>
  config: Record<RouterRole, string>
  catalogue: ModelCatalogueStatus
  recent: RouterCallRecord[]
}

export function recordRouterCall(rec: RouterCallRecord): void {
  callLog.push(rec)
  if (callLog.length > CALL_LOG_MAX) callLog.splice(0, callLog.length - CALL_LOG_MAX)
}

function record(rec: RouterCallRecord): void {
  recordRouterCall(rec)
}

export function routerStats(): RouterStats {
  const totals = { calls: 0, ok: 0, fallbacks: 0, promptTokens: 0, completionTokens: 0, avgDurationMs: 0 }
  const byRole: RouterStats['byRole'] = {}
  const byDeployment: RouterStats['byDeployment'] = {}
  for (const r of callLog) {
    totals.calls++
    if (r.ok) totals.ok++
    if (r.fallbackUsed) totals.fallbacks++
    totals.promptTokens += r.promptTokens
    totals.completionTokens += r.completionTokens
    totals.avgDurationMs += r.durationMs
    for (const [bucket, key] of [[byRole, r.role], [byDeployment, r.usedDeployment]] as const) {
      bucket[key] ??= { calls: 0, ok: 0, fallbacks: 0, tokens: 0 }
      bucket[key].calls++
      if (r.ok) bucket[key].ok++
      if ('fallbacks' in bucket[key] && r.fallbackUsed) bucket[key].fallbacks++
      bucket[key].tokens += r.promptTokens + r.completionTokens
    }
  }
  if (totals.calls) totals.avgDurationMs = Math.round(totals.avgDurationMs / totals.calls)
  const healthState: Record<string, 'healthy' | 'cooling-down' | 'unavailable'> = {}
  for (const [dep, h] of health) {
    healthState[dep] = Date.now() < h.openUntil ? (h.unavailable ? 'unavailable' : 'cooling-down') : 'healthy'
  }
  return {
    totals,
    byRole,
    byDeployment,
    health: healthState,
    config: {
      fast: primaryDeployment('fast'),
      reasoning: primaryDeployment('reasoning') || '(falls back to fast)',
      vision: primaryDeployment('vision') || '(falls back to fast)',
    },
    catalogue: getModelCatalogueStatus(),
    recent: callLog.slice(-25).reverse(),
  }
}

/* --------------------------------- execution -------------------------------- */

interface RouteOptions {
  /** force a role regardless of taskKind */
  role?: RouterRole
  taskKind?: TaskKind
  tag?: string
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
  /** test hook: force a (possibly invalid) primary to exercise fallback */
  primaryOverride?: string
}

interface RouteResult {
  text: string
  usedDeployment: string
  routedModel: string
  chain: string[]
  fallbackUsed: boolean
  promptTokens: number
  completionTokens: number
  durationMs: number
}

function resolveRole(taskKind: TaskKind | undefined, forced?: RouterRole): RouterRole {
  if (forced) return forced
  if (taskKind && KIND_ROLE[taskKind]) return KIND_ROLE[taskKind]
  return 'fast'
}

async function runChain(
  role: RouterRole,
  opts: RouteOptions & { payload: Record<string, unknown> },
): Promise<RouteResult> {
  const roleResolved = resolveRole(opts.taskKind, opts.role)
  let chain = fallbackChain(roleResolved)
  if (opts.primaryOverride) chain = [opts.primaryOverride, ...chain]
  if (chain.length === 0) chain = ['gpt-4.1-mini']
  const started = Date.now()
  let lastError = ''
  let fallbackUsed = false
  let primaryFailed = false

  for (let i = 0; i < chain.length; i++) {
    const deployment = chain[i]
    if (!isHealthy(deployment)) {
      lastError = `${deployment} is cooling down after repeated failures`
      fallbackUsed = true
      continue
    }
    try {
      const res = (await azureChatCompletion(
        { ...opts.payload, max_completion_tokens: Math.max(opts.maxTokens ?? 0, 2048) },
        { deployment, stream: false, tag: opts.tag || 'router', signal: opts.signal, timeoutMs: 90_000 },
      )) as AzureCompletionResponse
      markSuccess(deployment)
      const text = res.choices?.[0]?.message?.content ?? ''
      if (primaryFailed) fallbackUsed = true // recovered later in the chain
      const rec: RouterCallRecord = {
        at: new Date().toISOString(),
        role: roleResolved,
        taskKind: opts.taskKind || 'unspecified',
        tag: opts.tag || 'router',
        chain,
        usedDeployment: deployment,
        routedModel: res.model || deployment,
        fallbackUsed,
        ok: Boolean(text),
        error: text ? undefined : 'empty completion',
        promptTokens: res.usage?.prompt_tokens ?? 0,
        completionTokens: res.usage?.completion_tokens ?? 0,
        durationMs: Date.now() - started,
      }
      record(rec)
      return {
        text,
        usedDeployment: deployment,
        routedModel: res.model || deployment,
        chain,
        fallbackUsed,
        promptTokens: rec.promptTokens,
        completionTokens: rec.completionTokens,
        durationMs: rec.durationMs,
      }
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
      markFailure(deployment, lastError)
      primaryFailed = true // the chain will move on; a later success is a fallback
      record({
        at: new Date().toISOString(),
        role: roleResolved,
        taskKind: opts.taskKind || 'unspecified',
        tag: opts.tag || 'router',
        chain,
        usedDeployment: deployment,
        routedModel: '',
        fallbackUsed: false, // the failed attempt itself is not a fallback
        ok: false,
        error: lastError.slice(0, 200),
        promptTokens: 0,
        completionTokens: 0,
        durationMs: Date.now() - started,
      })
    }
  }
  throw new Error(`Model router: every deployment failed (${chain.join(' -> ')}). Last error: ${lastError}`)
}

/** Chat completion through the router. Throws only if every candidate failed. */
export async function routerChat(
  system: string,
  user: string,
  opts: RouteOptions = {},
): Promise<string> {
  const payload: Record<string, unknown> = {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  }
  if (opts.temperature !== undefined) payload.temperature = opts.temperature
  const res = await runChain(opts.role ?? resolveRole(opts.taskKind, opts.role), { ...opts, payload })
  return res.text
}

/** Chat completion that returns the full routing metadata (for the test route). */
export async function routerChatDetailed(
  system: string,
  user: string,
  opts: RouteOptions = {},
): Promise<RouteResult & { text: string }> {
  const payload: Record<string, unknown> = {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  }
  if (opts.temperature !== undefined) payload.temperature = opts.temperature
  return runChain(opts.role ?? resolveRole(opts.taskKind, opts.role), { ...opts, payload })
}

/** Structured JSON completion: parse + one honest retry if the shape is wrong. */
export async function routerJson<T>(
  system: string,
  user: string,
  opts: RouteOptions = {},
): Promise<T> {
  const raw = await routerChat(system, user, opts)
  const parsed = extractJson<T>(raw)
  if (parsed !== null && parsed !== undefined) return parsed
  const retry = await routerChat(
    system,
    `${user}\n\nIMPORTANT: respond ONLY with a valid JSON object, nothing else.`,
    opts,
  )
  const reparsed = extractJson<T>(retry)
  if (reparsed === null || reparsed === undefined) {
    throw new Error('Model router: the response was not parseable JSON after a retry.')
  }
  return reparsed
}

/** Vision completion through the router's vision role (with fallback). */
export async function routerVision(
  instruction: string,
  imageBase64: string,
  mime = 'image/png',
): Promise<string> {
  const primary = primaryDeployment('vision')
  try {
    // llmVision already routes through the default (fast) deployment, which
    // the Azure model-router sends to a vision-capable model.
    if (!primary) return await llmVision(instruction, imageBase64, mime)
    // an explicit vision deployment is configured - use it, fall back to fast
    const res = (await azureChatCompletion(
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: instruction },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${imageBase64}` } },
            ],
          },
        ],
      },
      { deployment: primary, stream: false, tag: 'routerVision' },
    )) as AzureCompletionResponse
    markSuccess(primary)
    record({
      at: new Date().toISOString(), role: 'vision', taskKind: 'vision', tag: 'routerVision',
      chain: [primary], usedDeployment: primary, routedModel: res.model || primary,
      fallbackUsed: false, ok: true,
      promptTokens: res.usage?.prompt_tokens ?? 0, completionTokens: res.usage?.completion_tokens ?? 0,
      durationMs: 0,
    })
    return res.choices?.[0]?.message?.content ?? ''
  } catch (e) {
    markFailure(primary || '')
    record({
      at: new Date().toISOString(), role: 'vision', taskKind: 'vision', tag: 'routerVision',
      chain: primary ? [primary] : [], usedDeployment: primary || '(default)', routedModel: '',
      fallbackUsed: Boolean(primary), ok: false,
      error: e instanceof Error ? e.message.slice(0, 200) : 'vision failed',
      promptTokens: 0, completionTokens: 0, durationMs: 0,
    })
    // graceful fallback: the default deployment handles vision too
    return llmVision(instruction, imageBase64, mime)
  }
}
