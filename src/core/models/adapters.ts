import dns from 'node:dns'
import type {
  ModelAdapter,
  ModelMessage,
  ModelRequest,
  ModelResponse,
  ModelStreamChunk,
  ProviderCredentials,
} from './types'

dns.setDefaultResultOrder('ipv4first')

function toOpenAIMessages(messages: ModelMessage[]) {
  return messages.map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content }
    return {
      role: m.role,
      content: m.content.map((p) =>
        p.type === 'image_url'
          ? { type: 'image_url', image_url: { url: p.imageUrl ?? '' } }
          : { type: 'text', text: p.text ?? '' },
      ),
    }
  })
}

function withTimeoutSignal(callerSignal?: AbortSignal, timeoutMs = 90_000): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onAbort = () => controller.abort(callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'))
  if (callerSignal?.aborted) onAbort()
  else callerSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error(`Model request timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onAbort)
    },
  }
}

class OpenAICompatibleAdapter implements ModelAdapter {
  readonly slug: string
  readonly kind: ProviderCredentials['kind']
  private readonly creds: ProviderCredentials

  constructor(creds: ProviderCredentials) {
    this.slug = creds.slug
    this.kind = creds.kind
    this.creds = creds
  }

  private endpoint(model: string): { url: string; headers: Record<string, string> } {
    const base = this.creds.baseUrl.replace(/\/+$/, '')
    if (this.kind === 'azure_foundry') {
      let baseHost = base
      let usesV1 = /\/openai\/v1$/i.test(base)
      try {
        const u = new URL(base)
        baseHost = `${u.protocol}//${u.host}`
        if (/\/openai\/v1\/?$/i.test(u.pathname)) usesV1 = true
      } catch {
        /* keep base */
      }
      const apiVersion = this.creds.apiVersion || '2025-04-01-preview'
      const url = usesV1
        ? `${baseHost}/openai/v1/chat/completions`
        : `${baseHost}/openai/deployments/${encodeURIComponent(model)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`
      return {
        url,
        headers: {
          'content-type': 'application/json',
          'api-key': this.creds.apiKey,
        },
      }
    }

    const url = /\/chat\/completions$/i.test(base)
      ? base
      : /\/v1$/i.test(base)
        ? `${base}/chat/completions`
        : `${base}/v1/chat/completions`

    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.creds.apiKey) headers.authorization = `Bearer ${this.creds.apiKey}`
    return { url, headers }
  }

  async complete(req: ModelRequest, callerSignal?: AbortSignal): Promise<ModelResponse> {
    const started = Date.now()
    const { url, headers } = this.endpoint(req.model)
    const { signal, cleanup } = withTimeoutSignal(callerSignal, req.timeoutMs ?? 90_000)
    try {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: toOpenAIMessages(req.messages),
        stream: false,
      }
      if (req.temperature !== undefined) body.temperature = req.temperature
      if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens
      if (req.jsonMode) body.response_format = { type: 'json_object' }

      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
      const raw = await res.text()
      if (!res.ok) {
        throw new Error(`${this.slug} HTTP ${res.status}: ${raw.slice(0, 240)}`)
      }
      const data = JSON.parse(raw) as {
        model?: string
        choices?: Array<{ message?: { content?: string } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      return {
        text: data.choices?.[0]?.message?.content ?? '',
        model: data.model || req.model,
        provider: this.slug,
        usage: {
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
        },
        durationMs: Date.now() - started,
      }
    } finally {
      cleanup()
    }
  }

  async *stream(req: ModelRequest, callerSignal?: AbortSignal): AsyncIterable<ModelStreamChunk> {
    const { url, headers } = this.endpoint(req.model)
    const { signal, cleanup } = withTimeoutSignal(callerSignal, req.timeoutMs ?? 90_000)
    try {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: toOpenAIMessages(req.messages),
        stream: true,
      }
      if (req.temperature !== undefined) body.temperature = req.temperature
      if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens

      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
      if (!res.ok || !res.body) {
        const errText = await res.text().catch(() => '')
        throw new Error(`${this.slug} stream HTTP ${res.status}: ${errText.slice(0, 200)}`)
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) continue
          const payload = trimmed.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          try {
            const chunk = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> }
            const delta = chunk.choices?.[0]?.delta?.content
            if (delta) yield { delta }
          } catch {
            /* skip partial JSON line */
          }
        }
      }
      yield { delta: '', done: true }
    } finally {
      cleanup()
    }
  }

  async healthCheck(model?: string): Promise<{ ok: boolean; latencyMs: number; detail?: string }> {
    const started = Date.now()
    const m = model || this.creds.models[0] || 'gpt-4.1-mini'
    try {
      await this.complete({
        model: m,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        maxTokens: 4,
        timeoutMs: 12_000,
      })
      return { ok: true, latencyMs: Date.now() - started }
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, detail: e instanceof Error ? e.message : String(e) }
    }
  }
}

class AnthropicAdapter implements ModelAdapter {
  readonly slug: string
  readonly kind = 'anthropic' as const
  private readonly creds: ProviderCredentials

  constructor(creds: ProviderCredentials) {
    this.slug = creds.slug
    this.creds = creds
  }

  async complete(req: ModelRequest, callerSignal?: AbortSignal): Promise<ModelResponse> {
    const started = Date.now()
    const base = (this.creds.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')
    const system = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join('\n')))
      .join('\n\n')
    const msgs = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join('\n'),
      }))

    const { signal, cleanup } = withTimeoutSignal(callerSignal, req.timeoutMs ?? 90_000)
    try {
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.creds.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: req.model,
          max_tokens: req.maxTokens ?? 2048,
          ...(system ? { system } : {}),
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          messages: msgs,
        }),
        signal,
      })
      const raw = await res.text()
      if (!res.ok) throw new Error(`${this.slug} HTTP ${res.status}: ${raw.slice(0, 240)}`)
      const data = JSON.parse(raw) as {
        model?: string
        content?: Array<{ type: string; text?: string }>
        usage?: { input_tokens?: number; output_tokens?: number }
      }
      const text = (data.content ?? []).map((b) => b.text ?? '').join('')
      return {
        text,
        model: data.model || req.model,
        provider: this.slug,
        usage: {
          inputTokens: data.usage?.input_tokens ?? 0,
          outputTokens: data.usage?.output_tokens ?? 0,
        },
        durationMs: Date.now() - started,
      }
    } finally {
      cleanup()
    }
  }

  async *stream(req: ModelRequest, callerSignal?: AbortSignal): AsyncIterable<ModelStreamChunk> {
    const res = await this.complete(req, callerSignal)
    if (res.text) yield { delta: res.text }
    yield { delta: '', done: true }
  }

  async healthCheck(model?: string): Promise<{ ok: boolean; latencyMs: number; detail?: string }> {
    const started = Date.now()
    try {
      await this.complete({
        model: model || this.creds.models[0] || 'claude-3-5-haiku-latest',
        messages: [{ role: 'user', content: 'OK' }],
        maxTokens: 4,
        timeoutMs: 12_000,
      })
      return { ok: true, latencyMs: Date.now() - started }
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, detail: e instanceof Error ? e.message : String(e) }
    }
  }
}

class GeminiAdapter implements ModelAdapter {
  readonly slug: string
  readonly kind = 'gemini' as const
  private readonly creds: ProviderCredentials

  constructor(creds: ProviderCredentials) {
    this.slug = creds.slug
    this.creds = creds
  }

  async complete(req: ModelRequest, callerSignal?: AbortSignal): Promise<ModelResponse> {
    const started = Date.now()
    const base = (this.creds.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '')
    const systemText = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join('\n')))
      .join('\n\n')
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join('\n') }],
      }))

    const { signal, cleanup } = withTimeoutSignal(callerSignal, req.timeoutMs ?? 90_000)
    try {
      const url = `${base}/v1beta/models/${encodeURIComponent(req.model)}:generateContent?key=${encodeURIComponent(this.creds.apiKey)}`
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
          contents,
          generationConfig: {
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {}),
          },
        }),
        signal,
      })
      const raw = await res.text()
      if (!res.ok) throw new Error(`${this.slug} HTTP ${res.status}: ${raw.slice(0, 240)}`)
      const data = JSON.parse(raw) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
      }
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
      return {
        text,
        model: req.model,
        provider: this.slug,
        usage: {
          inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
        },
        durationMs: Date.now() - started,
      }
    } finally {
      cleanup()
    }
  }

  async *stream(req: ModelRequest, callerSignal?: AbortSignal): AsyncIterable<ModelStreamChunk> {
    const res = await this.complete(req, callerSignal)
    if (res.text) yield { delta: res.text }
    yield { delta: '', done: true }
  }

  async healthCheck(model?: string): Promise<{ ok: boolean; latencyMs: number; detail?: string }> {
    const started = Date.now()
    try {
      await this.complete({
        model: model || this.creds.models[0] || 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'OK' }],
        maxTokens: 4,
        timeoutMs: 12_000,
      })
      return { ok: true, latencyMs: Date.now() - started }
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, detail: e instanceof Error ? e.message : String(e) }
    }
  }
}

export function createModelAdapter(creds: ProviderCredentials): ModelAdapter {
  switch (creds.kind) {
    case 'anthropic':
      return new AnthropicAdapter(creds)
    case 'gemini':
      return new GeminiAdapter(creds)
    case 'azure_foundry':
    case 'openai':
    case 'openai_compatible':
    default:
      return new OpenAICompatibleAdapter(creds)
  }
}
