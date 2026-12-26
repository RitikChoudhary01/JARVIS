import dns from 'node:dns'

dns.setDefaultResultOrder('ipv4first')

const DEFAULT_AZURE_TIMEOUT_MS = Math.max(
  5000,
  Number(process.env.AZURE_OPENAI_TIMEOUT_MS || 90000) || 90000,
)

function getAzureConfig(deploymentOverride?: string) {
  const rawEndpoint = (
    process.env.AZURE_OPENAI_ENDPOINT ||
    process.env.AZURE_OPENAI_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')
  const apiKey = (process.env.AZURE_OPENAI_API_KEY || '').trim()
  const apiVersion = (process.env.AZURE_OPENAI_API_VERSION || '2025-04-01-preview').trim()
  const routerDeployment = (
    process.env.ARIA_MODEL_FAST ||
    process.env.ARIA_MODEL_GENERAL ||
    process.env.AZURE_OPENAI_MODEL ||
    'gpt-4.1-mini'
  ).trim()
  const deployment = (deploymentOverride || routerDeployment).trim()

  if (!rawEndpoint || !apiKey) {
    throw new Error(
      'Azure OpenAI configuration missing: set AZURE_OPENAI_ENDPOINT (or AZURE_OPENAI_BASE_URL) and AZURE_OPENAI_API_KEY in .env',
    )
  }

  let baseHost = rawEndpoint
  let usesV1 = /\/openai\/v1$/i.test(rawEndpoint)
  try {
    const u = new URL(rawEndpoint)
    baseHost = `${u.protocol}//${u.host}`
    if (/\/openai\/v1\/?$/i.test(u.pathname)) usesV1 = true
  } catch {
    /* keep rawEndpoint */
  }

  const url = usesV1
    ? `${baseHost}/openai/v1/chat/completions`
    : `${baseHost}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`
  return { url, apiKey, deployment }
}

function linkAbortAndTimeout(
  callerSignal?: AbortSignal,
  timeoutMs = DEFAULT_AZURE_TIMEOUT_MS,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  if (callerSignal?.aborted) {
    onCallerAbort()
  } else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    const err = new Error(`Azure OpenAI request timed out after ${Math.round(timeoutMs / 1000)}s`)
    err.name = 'TimeoutError'
    controller.abort(err)
  }, timeoutMs)

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    },
  }
}

/** Exponential backoff with jitter for 429 rate limits and transient network/5xx errors. */
async function withRetry<T>(
  fn: () => Promise<T>,
  attempts = 4,
  baseDelayMs = 1000,
  signal?: AbortSignal,
): Promise<T> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) {
      const abortErr = new Error('AbortError')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    try {
      return await fn()
    } catch (e) {
      lastError = e
      // Don't retry aborted requests (unless it was our internal timeout)
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e
      const msg = e instanceof Error ? e.message : String(e)
      const retryable =
        /429|too many requests|rate limit|timeout|timed out|econnreset|enotfound|fetch failed/i.test(msg) ||
        /status 5\d\d/.test(msg)
      if (!retryable || i === attempts - 1) throw e
      const delay = baseDelayMs * 2 ** i + Math.random() * 500
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(t)
          const abortErr = new Error('AbortError')
          abortErr.name = 'AbortError'
          reject(abortErr)
        }
        const t = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, delay)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
  throw lastError
}

export interface ChatMessageParam {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LLMOptions {
  temperature?: number
  topP?: number
  presencePenalty?: number
  frequencyPenalty?: number
  maxTokens?: number
  /** Optional explicit multi-turn message list (overrides system/user concatenation when provided). */
  messages?: ChatMessageParam[]
  /** Deep chain-of-thought reasoning - routes to research deployment if configured. */
  thinking?: boolean
  deployment?: string
  tools?: Record<string, unknown>[]
  tool_choice?: string | Record<string, unknown>
  /** AbortSignal to cancel the in-flight Azure fetch */
  signal?: AbortSignal
}

export interface AzureCompletionResponse {
  id?: string
  model?: string
  choices?: {
    message?: { content?: string; tool_calls?: unknown[] }
    delta?: { content?: string }
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

export async function azureChatCompletion(
  payload: Record<string, unknown>,
  opts: { deployment?: string; stream?: boolean; tag?: string; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<AzureCompletionResponse | ReadableStream<Uint8Array>> {
  const { url, apiKey, deployment } = getAzureConfig(opts.deployment)
  const body = { ...payload, model: deployment, stream: Boolean(opts.stream) }

  const res = await withRetry(
    async () => {
      const linked = linkAbortAndTimeout(opts.signal, opts.timeoutMs ?? DEFAULT_AZURE_TIMEOUT_MS)
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify(body),
          signal: linked.signal,
        })
        if (!r.ok) {
          const errText = await r.text()
          throw new Error(`Azure OpenAI request failed with status ${r.status}: ${errText}`)
        }
        // Note: for non-streaming, keep timeout alive until body read; for streaming, clear connection timeout once headers arrive
        if (opts.stream) linked.cleanup()
        return { response: r, cleanup: linked.cleanup }
      } catch (err) {
        linked.cleanup()
        throw err
      }
    },
    4,
    1000,
    opts.signal,
  )

  if (opts.stream && res.response.body) {
    return res.response.body
  }

  try {
    const json = (await res.response.json()) as AzureCompletionResponse
    console.info(
      `[azure-openai] tag=${opts.tag || 'chat'} deployment=${deployment} model=${json.model || 'unknown'} tokens=${json.usage?.total_tokens ?? 'n/a'}`,
    )
    return json
  } finally {
    res.cleanup()
  }
}

/**
 * Single-shot chat completion routed through Azure AI Foundry `model-router`.
 */
export async function llmChat(system: string, user: string, opts: LLMOptions = {}): Promise<string> {
  const messages = opts.messages && opts.messages.length > 0
    ? opts.messages
    : [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: user },
      ]
  const payload: Record<string, unknown> = {
    messages,
  }
  if (opts.temperature !== undefined) payload.temperature = opts.temperature
  if (opts.topP !== undefined) payload.top_p = opts.topP
  if (opts.presencePenalty !== undefined) payload.presence_penalty = opts.presencePenalty
  if (opts.frequencyPenalty !== undefined) payload.frequency_penalty = opts.frequencyPenalty
  if (opts.maxTokens !== undefined) payload.max_completion_tokens = Math.max(opts.maxTokens, 2048)
  if (opts.tools) {
    payload.tools = opts.tools
    payload.tool_choice = opts.tool_choice ?? 'auto'
  }
  const completion = (await azureChatCompletion(payload, {
    deployment: opts.deployment,
    stream: false,
    tag: 'llmChat',
    signal: opts.signal,
  })) as AzureCompletionResponse
  return completion.choices?.[0]?.message?.content ?? ''
}

/**
 * Streaming chat completion via Azure OpenAI /openai/v1:
 * onToken fires the moment each token lands and logs the served model.
 * Pass opts.signal to abort the in-flight Azure fetch on client disconnect / stop.
 */
export async function llmChatStream(
  system: string,
  user: string,
  onToken: (token: string) => void,
  opts: LLMOptions = {},
): Promise<string> {
  const messages = opts.messages && opts.messages.length > 0
    ? opts.messages
    : [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: user },
      ]
  const payload: Record<string, unknown> = {
    messages,
  }
  if (opts.temperature !== undefined) payload.temperature = opts.temperature
  if (opts.topP !== undefined) payload.top_p = opts.topP
  if (opts.presencePenalty !== undefined) payload.presence_penalty = opts.presencePenalty
  if (opts.frequencyPenalty !== undefined) payload.frequency_penalty = opts.frequencyPenalty
  if (opts.maxTokens !== undefined) payload.max_completion_tokens = Math.max(opts.maxTokens, 2048)
  if (opts.tools) {
    payload.tools = opts.tools
    payload.tool_choice = opts.tool_choice ?? 'auto'
  }

  const body = await azureChatCompletion(payload, {
    deployment: opts.deployment,
    stream: true,
    tag: 'llmChatStream',
    signal: opts.signal,
  })

  if (body && typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let full = ''
    let loggedModel = false

    // Wire abort: if the signal fires, cancel the reader immediately
    const abortHandler = () => {
      reader.cancel().catch(() => undefined)
    }
    opts.signal?.addEventListener('abort', abortHandler, { once: true })

    try {
      for (;;) {
        if (opts.signal?.aborted) break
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
            const parsed = JSON.parse(data) as {
              model?: string
              usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number }
              choices?: { delta?: { content?: string }; message?: { content?: string } }[]
            }
            if (!loggedModel && parsed.model) {
              console.info(`[azure-openai] tag=llmChatStream model=${parsed.model} (stream)`)
              loggedModel = true
            }
            if (parsed.usage?.total_tokens !== undefined) {
              console.info(
                `[azure-openai] tag=llmChatStream model=${parsed.model || 'unknown'} tokens=${parsed.usage.total_tokens}`,
              )
            }
            const token =
              parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
            if (token) {
              full += token
              onToken(token)
            }
          } catch {
            /* a malformed line never kills the stream */
          }
        }
      }
    } catch (e) {
      // AbortError is clean cancellation - return whatever streamed so far
      if (e instanceof Error && (e.name === 'AbortError' || e.message.includes('abort'))) {
        if (full) return full
        const abortErr = new Error('AbortError')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      throw e
    } finally {
      opts.signal?.removeEventListener('abort', abortHandler)
      reader.cancel().catch(() => undefined)
    }

    if (full) return full
    if (opts.signal?.aborted) {
      const abortErr = new Error('AbortError')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    throw new Error('stream produced no content')
  }

  const text = (body as AzureCompletionResponse)?.choices?.[0]?.message?.content ?? ''
  if (!text) throw new Error('empty completion')
  onToken(text)
  return text
}

/**
 * Vision completion routed through Azure AI Foundry `model-router`.
 */
export async function llmVision(
  instruction: string,
  imageBase64: string,
  mime = 'image/png',
): Promise<string> {
  const response = (await azureChatCompletion(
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
    { stream: false, tag: 'llmVision' },
  )) as AzureCompletionResponse
  return response.choices?.[0]?.message?.content ?? ''
}

/**
 * Image generation through an Azure OpenAI image deployment.
 * Configure AZURE_OPENAI_IMAGE_DEPLOYMENT (e.g. dall-e-3 / gpt-image-1).
 * No other provider is used; if it is not configured the caller gets a clear
 * error instead of a silent fallback.
 */
export async function azureImageGeneration(
  prompt: string,
  size = '1024x1024',
): Promise<{ base64: string; deployment: string }> {
  const deployment = (process.env.AZURE_OPENAI_IMAGE_DEPLOYMENT || '').trim()
  if (!deployment) {
    throw new Error(
      'Image generation is not configured: set AZURE_OPENAI_IMAGE_DEPLOYMENT to an Azure image deployment.',
    )
  }
  const rawEndpoint = (
    process.env.AZURE_OPENAI_ENDPOINT ||
    process.env.AZURE_OPENAI_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')
  const apiKey = (process.env.AZURE_OPENAI_API_KEY || '').trim()
  const apiVersion = (process.env.AZURE_OPENAI_API_VERSION || '2025-04-01-preview').trim()
  if (!rawEndpoint || !apiKey) {
    throw new Error('Azure OpenAI endpoint/key missing for image generation.')
  }
  let baseHost = rawEndpoint
  try {
    const u = new URL(rawEndpoint)
    baseHost = `${u.protocol}//${u.host}`
  } catch {
    /* keep rawEndpoint */
  }
  const url = `${baseHost}/openai/deployments/${encodeURIComponent(deployment)}/images/generations?api-version=${encodeURIComponent(apiVersion)}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
    body: JSON.stringify({ prompt, size, n: 1 }),
    signal: AbortSignal.timeout(DEFAULT_AZURE_TIMEOUT_MS),
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Azure image generation failed with status ${res.status}: ${err.slice(0, 300)}`)
  }
  const json = (await res.json()) as { data?: { b64_json?: string }[] }
  const base64 = json.data?.[0]?.b64_json
  if (!base64) throw new Error('Azure image generation returned no image data.')
  return { base64, deployment }
}
