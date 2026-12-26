import dns from 'node:dns'
import { extractJson } from './json'

dns.setDefaultResultOrder('ipv4first')

/**
 * Azure AI Foundry `/openai/v1/responses` adapter with stateful `previous_response_id`
 * continuation (cuts per-step computer-use token overhead and preserves reasoning state).
 * Cleanly falls back to `routerJson` if Responses API rejects a particular deployment.
 */

export interface ResponsesTurnResult<T> {
  data: T
  responseId: string | null
  model: string
  tokens: number
  usedResponsesApi: boolean
}

function getResponsesEndpoint(): { url: string; apiKey: string; model: string } | null {
  const rawEndpoint = (
    process.env.AZURE_OPENAI_ENDPOINT ||
    process.env.AZURE_OPENAI_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '')
  const apiKey = (process.env.AZURE_OPENAI_API_KEY || '').trim()
  if (!rawEndpoint || !apiKey) return null

  let baseHost = rawEndpoint
  try {
    const u = new URL(rawEndpoint)
    baseHost = `${u.protocol}//${u.host}`
  } catch {
    /* keep raw */
  }
  const model = (
    process.env.ARIA_MODEL_GENERAL ||
    process.env.AZURE_OPENAI_MODEL ||
    'gpt-4.1-mini'
  ).trim()

  return { url: `${baseHost}/openai/v1/responses`, apiKey, model }
}

function extractOutputText(json: Record<string, unknown>): string {
  if (typeof json.output_text === 'string' && json.output_text.trim()) {
    return json.output_text
  }
  const output = Array.isArray(json.output) ? json.output : []
  const chunks: string[] = []
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.text === 'string') chunks.push(rec.text)
    if (Array.isArray(rec.content)) {
      for (const c of rec.content) {
        if (c && typeof c === 'object' && typeof (c as Record<string, unknown>).text === 'string') {
          chunks.push(String((c as Record<string, unknown>).text))
        }
      }
    }
  }
  return chunks.join('\n').trim()
}

export async function responsesJsonTurn<T>(opts: {
  instructions: string
  inputText: string
  previousResponseId?: string | null
  modelOverride?: string
  temperature?: number
  signal?: AbortSignal
}): Promise<ResponsesTurnResult<T> | null> {
  const cfg = getResponsesEndpoint()
  if (!cfg) return null

  const payload: Record<string, unknown> = {
    model: opts.modelOverride || cfg.model,
    input: opts.inputText,
    instructions: opts.instructions,
    max_output_tokens: 1800,
    store: true,
  }
  if (opts.previousResponseId) {
    payload.previous_response_id = opts.previousResponseId
  }

  try {
    let res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': cfg.apiKey,
      },
      body: JSON.stringify(payload),
      signal: opts.signal ?? AbortSignal.timeout(45_000),
    })
    // If chained previous_response_id failed (e.g. model-router switched deployments), retry stateless turn cleanly
    if (!res.ok && payload.previous_response_id) {
      delete payload.previous_response_id
      res = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': cfg.apiKey,
        },
        body: JSON.stringify(payload),
        signal: opts.signal ?? AbortSignal.timeout(45_000),
      })
    }
    if (!res.ok) return null
    const json = (await res.json()) as Record<string, unknown>
    const raw = extractOutputText(json)
    const parsed = extractJson<T>(raw)
    if (parsed === null || parsed === undefined) return null
    const usage = (json.usage ?? {}) as Record<string, unknown>
    const tokens = Number(usage.total_tokens ?? 0)
    return {
      data: parsed,
      responseId: typeof json.id === 'string' ? json.id : null,
      model: typeof json.model === 'string' ? json.model : cfg.model,
      tokens,
      usedResponsesApi: true,
    }
  } catch {
    return null
  }
}
