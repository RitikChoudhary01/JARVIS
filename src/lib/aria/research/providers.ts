/* The engine's I/O layer: every external call goes through here and gets
 * timeouts, retries, rate limiting, caching and cost accounting. */

import { azureChatCompletion, type AzureCompletionResponse } from '../azure'
import { fetchWithFallback } from '../search'
import { readOneUrlRaw } from '../reader'
import { extractJson } from '../json'
import { CancelledError, type EngineCtx } from './types'
import { sniffDate } from './sources'

/* ------------------------------- timing utils ------------------------------ */

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  return Promise.race([
    p.finally(() => {
      if (timer) clearTimeout(timer)
    }),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms / 1000)}s`)), ms)
    }),
  ])
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new CancelledError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })

/* --------------------------------- limiter --------------------------------- */

/** simple concurrency + min-interval gate for one class of external calls */
export class Gate {
  private active = 0
  private lastCall = 0

  constructor(
    private readonly minGapMs: number,
    private readonly maxConcurrent: number,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.maxConcurrent) await sleep(150)
    this.active++
    try {
      const wait = Date.now() - this.lastCall
      if (wait < this.minGapMs) await sleep(this.minGapMs - wait)
      this.lastCall = Date.now()
      return await fn()
    } finally {
      this.active--
    }
  }
}

const searchGate = new Gate(140, 4)
const llmGate = new Gate(180, 4)
const readGate = new Gate(60, 6)

/* --------------------------- rate-limit breaker --------------------------- */

/* One shared quota serves the whole app - the research engine, her chat brain,
 * the scheduler. When ANY call comes back rate-limited (429), every engine LLM
 * call stands down until the cooldown passes, instead of piling on and burning
 * the run. This is what keeps long investigations alive under pressure. */
let llmCooldownUntil = 0
let llmCooldownCount = 0

/** escalate a cooldown: longer every consecutive time the quota pushes back */
function tripCooldown(): number {
  llmCooldownCount = Math.min(llmCooldownCount + 1, 5)
  const seconds = [15, 30, 60, 110, 170][llmCooldownCount - 1] ?? 170
  const until = Date.now() + seconds * 1000
  llmCooldownUntil = Math.max(llmCooldownUntil, until)
  return seconds
}

function clearCooldown(): void {
  llmCooldownCount = 0
}

async function respectCooldown(signal?: AbortSignal): Promise<void> {
  const wait = llmCooldownUntil - Date.now()
  if (wait > 0) await sleep(wait + 250 + Math.random() * 750, signal)
}

/* --------------------------------- caching ---------------------------------- */

interface CacheEntry {
  value: unknown
  expires: number
}

const cache = new Map<string, CacheEntry>()

function cacheGet<T>(key: string): T | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (hit.expires < Date.now()) {
    cache.delete(key)
    return undefined
  }
  return hit.value as T
}

function cacheSet(key: string, value: unknown, ttlMs: number): void {
  if (cache.size > 900) {
    const now = Date.now()
    for (const [k, v] of cache) if (v.expires < now) cache.delete(k)
  }
  cache.set(key, { value, expires: Date.now() + ttlMs })
}

export function cacheStats(): { size: number } {
  return { size: cache.size }
}

/* ---------------------------------- LLM -------------------------------------- */

export interface LlmOpts {
  system: string
  user: string
  deep?: boolean
  maxTokens?: number
  timeoutMs?: number
  tag?: string
  stream?: boolean
  onToken?: (token: string, accumulated: string) => void | Promise<void>
}

interface RawCompletion {
  choices?: { message?: { content?: string } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/** Resolve Azure deployment for deep research (defaults to configured AZURE_OPENAI_MODEL / gpt-4.1-mini). */
export function resolveResearchDeployment(deep?: boolean): string | undefined {
  if (!deep) return undefined
  return (process.env.ARIA_MODEL_REASONING || process.env.ARIA_MODEL_GENERAL || process.env.AZURE_OPENAI_MODEL || 'gpt-4.1-mini').trim()
}

/** rate-limit / transient errors deserve patient, escalating backoff */
function isRateLimitError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message.toLowerCase() : String(e).toLowerCase()
  return msg.includes('429') || msg.includes('too many requests') || msg.includes('rate limit') || msg.includes('overloaded')
}

function isAbortErr(e: unknown): boolean {
  return (
    e instanceof CancelledError ||
    (e instanceof Error && (e.name === 'AbortError' || /aborted|cancelled/i.test(e.message)))
  )
}

export async function engineLLM(ctx: EngineCtx, opts: LlmOpts): Promise<string> {
  let lastErr: unknown = null
  // 8 attempts: the shared quota gets squeezed by parallel investigations, her
  // chat brain and the scheduler - a run must wait out the pressure, not die on it
  const maxAttempts = 8
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    ctx.check()
    await respectCooldown(ctx.signal)
    try {
      const timeoutMs = opts.timeoutMs ?? 120_000
      const { text, usage } = await llmGate.run(() => withTimeout(runChat(ctx, opts, timeoutMs), timeoutMs))
      ctx.check()
      ctx.stats.llmCalls++
      ctx.stats.promptTokens += Number(usage?.prompt_tokens ?? Math.ceil((opts.system.length + opts.user.length) / 4))
      ctx.stats.completionTokens += Number(usage?.completion_tokens ?? Math.ceil(text.length / 4))
      clearCooldown()
      return text
    } catch (e) {
      if (isAbortErr(e) || ctx.signal.aborted) throw new CancelledError()
      lastErr = e
      ctx.stats.retries++
      if (attempt >= maxAttempts) break
      let waitMs: number
      if (isRateLimitError(e)) {
        // trip the global breaker so every parallel call stands down too
        const cooldownS = tripCooldown()
        waitMs = cooldownS * 1000
      } else {
        waitMs = 2000 * attempt + Math.random() * 1000
      }
      await ctx.emit('retry', {
        where: opts.tag || 'llm',
        reason: e instanceof Error ? e.message : String(e),
        attempt,
        waitingMs: Math.round(waitMs),
      })
      await sleep(waitMs, ctx.signal)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

async function runChat(
  ctx: EngineCtx,
  opts: LlmOpts,
  timeoutMs: number,
): Promise<{ text: string; usage: RawCompletion['usage'] }> {
  const payload: Record<string, unknown> = {
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.user },
    ],
  }
  // Always use max_completion_tokens for Azure OpenAI v1 compatibility
  if (opts.maxTokens) payload.max_completion_tokens = Math.max(opts.maxTokens, 2048)

  const deployment = resolveResearchDeployment(opts.deep)
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
  const wantStream = Boolean(opts.stream || opts.onToken)

  if (wantStream) {
    try {
      const res = await azureChatCompletion(payload, {
        deployment,
        stream: true,
        tag: opts.tag || 'research',
        signal,
      })
      if (res && typeof (res as ReadableStream<Uint8Array>).getReader === 'function') {
        const streamed = await consumeResearchStream(res as ReadableStream<Uint8Array>, ctx, opts.onToken)
        if (streamed.text) return streamed
      } else {
        const completion = res as AzureCompletionResponse
        const text = completion.choices?.[0]?.message?.content ?? ''
        if (text) {
          if (opts.onToken) await opts.onToken(text, text)
          return { text, usage: completion.usage }
        }
      }
    } catch (e) {
      if (isAbortErr(e) || ctx.signal.aborted) throw new CancelledError()
      // fall through to non-streaming shot if streaming failed before content
    }
  }

  const completion = (await azureChatCompletion(payload, {
    deployment,
    stream: false,
    tag: opts.tag || 'research',
    signal,
  })) as RawCompletion
  const text = completion.choices?.[0]?.message?.content ?? ''
  if (text && opts.onToken) await opts.onToken(text, text)
  return { text, usage: completion.usage }
}

async function consumeResearchStream(
  body: ReadableStream<Uint8Array>,
  ctx: EngineCtx,
  onToken?: (token: string, accumulated: string) => void | Promise<void>,
): Promise<{ text: string; usage: RawCompletion['usage'] }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let usage: RawCompletion['usage']

  const onAbort = () => {
    reader.cancel().catch(() => undefined)
  }
  ctx.signal.addEventListener('abort', onAbort, { once: true })

  try {
    for (;;) {
      ctx.check()
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try {
          const parsed = JSON.parse(data) as AzureCompletionResponse
          if (parsed.usage) usage = parsed.usage
          const token =
            parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
          if (token) {
            full += token
            if (onToken) await onToken(token, full)
          }
        } catch {
          /* ignore malformed SSE frames */
        }
      }
    }
  } finally {
    ctx.signal.removeEventListener('abort', onAbort)
    reader.cancel().catch(() => undefined)
  }
  return { text: full, usage }
}

/** LLM call that must return JSON - one repair retry, then null. */
export async function engineLLMJson<T>(ctx: EngineCtx, opts: LlmOpts): Promise<T | null> {
  const text = await engineLLM(ctx, opts)
  const parsed = extractJson<T>(text)
  if (parsed !== null) return parsed
  const repair = await engineLLM(ctx, {
    system: 'You repair malformed JSON. Return ONLY the corrected JSON object, nothing else.',
    user: `This was supposed to be JSON but could not be parsed. Fix it and return ONLY the JSON:\n\n${text.slice(0, 8000)}`,
    tag: `${opts.tag ?? 'llm'}:json-repair`,
  })
  return extractJson<T>(repair)
}

/* --------------------------------- search ------------------------------------ */

export interface RawResult {
  title: string
  url: string
  snippet: string
  date: string | null
}

export interface SearchOutcome {
  ok: boolean
  engine: string
  results: RawResult[]
  error?: string
}

export async function engineSearch(ctx: EngineCtx, query: string, max = 8): Promise<SearchOutcome> {
  ctx.check()
  const key = `search:${query.toLowerCase().trim()}|${max}`
  const cached = cacheGet<SearchOutcome>(key)
  if (cached) return cached
  ctx.stats.searches++
  const outcome = await searchGate.run(async (): Promise<SearchOutcome> => {
    ctx.check()
    const fb = await fetchWithFallback(query, max)
    return {
      ok: fb.ok,
      engine: fb.engine,
      results: fb.results.map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        date: sniffDate({}, r.url, r.snippet),
      })),
      error: fb.error,
    }
  })
  if (outcome.ok) cacheSet(key, outcome, 30 * 60_000)
  return outcome
}

/* ---------------------------------- read -------------------------------------- */

export interface PageOutcome {
  ok: boolean
  url: string
  title: string
  text: string
  error?: string
}

export async function engineRead(ctx: EngineCtx, url: string): Promise<PageOutcome> {
  ctx.check()
  const key = `page:${url}`
  const cached = cacheGet<PageOutcome>(key)
  if (cached) return cached
  const result = await readGate.run(() => {
    ctx.check()
    return readOneUrlRaw(url, 260_000, ctx.signal)
  })
  const outcome: PageOutcome = result.ok
    ? { ok: true, url: result.url, title: result.title || '(untitled page)', text: result.text }
    : { ok: false, url, title: '', text: '', error: result.error || 'unreadable' }
  if (outcome.ok && outcome.text.length > 400) {
    ctx.stats.pagesRead++
    cacheSet(key, outcome, 2 * 60 * 60_000)
  }
  return outcome
}
