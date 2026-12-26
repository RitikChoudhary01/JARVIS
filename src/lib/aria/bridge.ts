/**
 * Bridge connecting Next.js JARVIS UI/Orchestrator to jarvis_core (:8844).
 */

export const LOCAL_AGENT_URL = (process.env.JARVIS_RUNTIME_URL || 'http://127.0.0.1:8844').replace(/\/+$/, '')

export interface BridgeResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
  status?: number
}

let _connected = false

export function isBridgeConnected(): boolean {
  return _connected
}

export async function bridgePing(): Promise<{ connected: boolean; status?: string }> {
  try {
    const r = await fetch(`${LOCAL_AGENT_URL}/ping`, { cache: 'no-store' })
    _connected = r.ok
    return { connected: r.ok, status: r.ok ? 'online' : `http_${r.status}` }
  } catch {
    _connected = false
    return { connected: false, status: 'offline' }
  }
}

export async function bridgeFetch<T = Record<string, unknown>>(
  path: string,
  methodOrInit?: string | RequestInit,
  body?: unknown,
): Promise<BridgeResult<T>> {
  try {
    const init: RequestInit =
      typeof methodOrInit === 'string'
        ? {
            method: methodOrInit,
            headers: { 'content-type': 'application/json' },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }
        : methodOrInit || {}
    const r = await fetch(`${LOCAL_AGENT_URL}${path.startsWith('/') ? path : `/${path}`}`, init)
    _connected = r.ok
    const data = (await r.json().catch(() => ({}))) as T
    if (!r.ok) {
      const errObj = data as Record<string, unknown>
      return { ok: false, data, status: r.status, error: String(errObj?.error || `HTTP ${r.status}`) }
    }
    return { ok: true, data, status: r.status }
  } catch (err) {
    _connected = false
    return { ok: false, status: 503, error: err instanceof Error ? err.message : 'JARVIS Core offline' }
  }
}

export async function engineExecute(
  action: string,
  params: Record<string, unknown> = {},
  opts: { confirm?: boolean; timeoutMs?: number } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  try {
    const r = await fetch(`${LOCAL_AGENT_URL}/engine/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action,
        params,
        confirm: Boolean(opts.confirm),
        timeout_ms: opts.timeoutMs ?? 15000,
      }),
    })
    _connected = r.ok
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
    return { status: r.status, data }
  } catch (err) {
    _connected = false
    return { status: 503, data: { ok: false, error: err instanceof Error ? err.message : 'JARVIS Core offline' } }
  }
}
