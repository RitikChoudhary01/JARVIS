import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createLogger } from '@/lib/logger'
import { getJarvisConfig } from '@/core/config'
import { getSettings } from '@/lib/aria/settings'

const log = createLogger('core.bridge.ws')

export interface RuntimeEvent {
  event: string
  taskId?: string
  data?: Record<string, unknown>
  ts?: string
}

type EventListener = (ev: RuntimeEvent) => void

interface PendingRpc {
  resolve: (data: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const globalForWs = globalThis as unknown as {
  __jarvisWsClient?: JarvisWsClient
}

function getDiskToken(): string {
  try {
    const tokenPath = path.resolve(process.cwd(), 'device-agent', 'aria_token.txt')
    if (fs.existsSync(tokenPath)) return fs.readFileSync(tokenPath, 'utf8').trim()
  } catch {
    /* ignore */
  }
  return ''
}

export class JarvisWsClient {
  private ws: WebSocket | null = null
  private connecting: Promise<boolean> | null = null
  private pending = new Map<string, PendingRpc>()
  private listeners = new Set<EventListener>()
  private connected = false
  private lastConnectedAt: number | null = null
  private lastError: string | null = null

  isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      lastConnectedAt: this.lastConnectedAt ? new Date(this.lastConnectedAt).toISOString() : null,
      lastError: this.lastError,
      pendingRpcCount: this.pending.size,
      listenerCount: this.listeners.size,
    }
  }

  subscribe(fn: EventListener): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  async connect(): Promise<boolean> {
    if (this.isConnected()) return true
    if (this.connecting) return this.connecting

    this.connecting = (async () => {
      const cfg = getJarvisConfig()
      const settings = await getSettings().catch(() => null)
      const token = settings?.bridgeToken || getDiskToken()
      const baseWs = cfg.JARVIS_RUNTIME_WS.replace(/\/+$/, '')
      const url = token ? `${baseWs}?token=${encodeURIComponent(token)}` : baseWs

      return new Promise<boolean>((resolve) => {
        let settled = false
        const finish = (ok: boolean) => {
          if (!settled) {
            settled = true
            resolve(ok)
          }
        }
        try {
          const ws = new WebSocket(url)
          const timeout = setTimeout(() => {
            this.lastError = 'WebSocket connect timeout'
            try {
              ws.close()
            } catch {}
            finish(false)
          }, 3000)

          ws.addEventListener('open', () => {
            clearTimeout(timeout)
            this.ws = ws
            this.connected = true
            this.lastConnectedAt = Date.now()
            this.lastError = null
            log.info('Connected to jarvis-runtime WebSocket', { url: baseWs })
            finish(true)
          })

          ws.addEventListener('message', (msgEvent) => {
            try {
              const payload = JSON.parse(String(msgEvent.data)) as Record<string, unknown>
              const rpcId = typeof payload.id === 'string' ? payload.id : null
              if (rpcId && this.pending.has(rpcId)) {
                const entry = this.pending.get(rpcId)!
                this.pending.delete(rpcId)
                clearTimeout(entry.timer)
                if (payload.ok === false && payload.error) {
                  entry.reject(new Error(String(payload.error)))
                } else {
                  entry.resolve((payload.result as Record<string, unknown>) ?? payload)
                }
                return
              }
              if (typeof payload.event === 'string') {
                const ev: RuntimeEvent = {
                  event: payload.event,
                  taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
                  data: (payload.data as Record<string, unknown>) ?? payload,
                  ts: typeof payload.ts === 'string' ? payload.ts : new Date().toISOString(),
                }
                for (const fn of this.listeners) {
                  try {
                    fn(ev)
                  } catch {
                    /* isolate listener errors */
                  }
                }
              }
            } catch {
              /* ignore malformed frames */
            }
          })

          ws.addEventListener('close', () => {
            clearTimeout(timeout)
            this.connected = false
            this.ws = null
            for (const [id, p] of this.pending.entries()) {
              clearTimeout(p.timer)
              p.reject(new Error('WebSocket closed before RPC reply'))
              this.pending.delete(id)
            }
            finish(false)
          })

          ws.addEventListener('error', () => {
            clearTimeout(timeout)
            this.lastError = 'WebSocket connection error'
            this.connected = false
            finish(false)
          })
        } catch (e) {
          this.lastError = e instanceof Error ? e.message : String(e)
          finish(false)
        }
      })
    })()

    try {
      return await this.connecting
    } finally {
      this.connecting = null
    }
  }

  async rpc(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    const connected = await this.connect()
    if (!connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error(this.lastError || 'jarvis-runtime WebSocket unavailable')
    }
    const id = randomUUID()
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`WS RPC "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timer })
      try {
        this.ws!.send(JSON.stringify({ id, method, params }))
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  async cancelTask(taskId?: string): Promise<boolean> {
    if (!this.isConnected()) return false
    try {
      await this.rpc('task.cancel', taskId ? { taskId } : {}, 3000)
      return true
    } catch {
      return false
    }
  }

  async pauseTask(taskId?: string, reason = 'Paused by user'): Promise<boolean> {
    if (!this.isConnected()) return false
    try {
      await this.rpc('task.pause', { ...(taskId ? { taskId } : {}), reason }, 3000)
      return true
    } catch {
      return false
    }
  }

  async resumeTask(taskId?: string): Promise<Record<string, unknown> | null> {
    if (!this.isConnected()) return null
    try {
      return await this.rpc('task.resume', taskId ? { taskId } : {}, 4000)
    } catch {
      return null
    }
  }

  async steerTask(taskId: string, instruction: string): Promise<boolean> {
    if (!this.isConnected()) return false
    try {
      const res = await this.rpc('task.steer', { taskId, instruction }, 3000)
      return Boolean(res.applied)
    } catch {
      return false
    }
  }

  async getLivePerception(): Promise<Record<string, unknown> | null> {
    if (!this.isConnected()) return null
    try {
      return await this.rpc('perception.live', {}, 3000)
    } catch {
      return null
    }
  }
}

export function getJarvisWsClient(): JarvisWsClient {
  if (!globalForWs.__jarvisWsClient) {
    globalForWs.__jarvisWsClient = new JarvisWsClient()
  }
  return globalForWs.__jarvisWsClient
}
