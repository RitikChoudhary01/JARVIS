import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getServerStats } from '@/lib/aria/sysinfo'
import { getSettings } from '@/lib/aria/settings'
import { getTaskQueueStats } from '@/lib/aria/orchestrator'

export const dynamic = 'force-dynamic'

const DEVICE_HEALTH_CACHE_TTL_MS = 5000

interface DeviceHealthPayload {
  ok?: boolean
  agent?: string
  version?: string
  hostname?: string
  os?: string
  uptime_seconds?: number
  cpu_percent?: number
  memory?: { total_bytes?: number; used_bytes?: number; percent?: number }
  disk?: { total_bytes?: number; used_bytes?: number; percent?: number }
  battery?: { percent?: number; plugged?: boolean; secs_left?: number | null } | null
  caps?: Record<string, boolean>
}

const globalForStatsRoute = globalThis as unknown as {
  __ariaDeviceHealthCache?: { data: DeviceHealthPayload | null; connected: boolean; expiresAt: number }
}

async function fetchDeviceAgentHealth(): Promise<{ connected: boolean; health: DeviceHealthPayload | null }> {
  const now = Date.now()
  const cached = globalForStatsRoute.__ariaDeviceHealthCache
  if (cached && now < cached.expiresAt) {
    return { connected: cached.connected, health: cached.data }
  }

  let connected = false
  let data: DeviceHealthPayload | null = null

  try {
    const settings = await getSettings().catch(() => null)
    const rawUrl = settings?.bridgeUrl || process.env.DEVICE_AGENT_URL || 'http://127.0.0.1:8844'
    const base = rawUrl.replace(/\/+$/, '')
    const token = settings?.bridgeToken || process.env.ARIA_TOKEN || ''

    const res = await fetch(`${base}/health`, {
      method: 'GET',
      headers: token ? { 'X-Aria-Token': token } : {},
      signal: AbortSignal.timeout(1500),
      cache: 'no-store',
    })

    if (res.ok) {
      const json = (await res.json().catch(() => null)) as DeviceHealthPayload | null
      if (json && json.ok !== false) {
        connected = true
        data = json
      }
    }
  } catch {
    /* device-agent offline or unreachable; fall back to local sysinfo */
  }

  globalForStatsRoute.__ariaDeviceHealthCache = {
    data,
    connected,
    expiresAt: Date.now() + DEVICE_HEALTH_CACHE_TTL_MS,
  }

  return { connected, health: data }
}

export async function GET() {
  try {
    const [stats, device, dbActiveCount] = await Promise.all([
      getServerStats(),
      fetchDeviceAgentHealth(),
      db.task
        .count({ where: { status: { in: ['running', 'awaiting_confirmation', 'pausing'] } } })
        .catch(() => 0),
    ])

    const queueStats = getTaskQueueStats()
    const totalActive = Math.max(queueStats.activeCount, dbActiveCount)

    const cpu = device.health?.cpu_percent ?? stats.cpuPercent
    const memory = device.health?.memory
      ? {
          total: device.health.memory.total_bytes ?? stats.mem.total,
          used: device.health.memory.used_bytes ?? stats.mem.used,
          percent: device.health.memory.percent ?? stats.mem.percent,
        }
      : stats.mem
    const battery = device.health?.battery !== undefined ? device.health.battery : stats.battery
    const disk = device.health?.disk
      ? {
          total: device.health.disk.total_bytes ?? stats.disk?.total ?? 0,
          used: device.health.disk.used_bytes ?? stats.disk?.used ?? 0,
          percent: device.health.disk.percent ?? stats.disk?.percent ?? 0,
        }
      : stats.disk

    return NextResponse.json({
      cpu,
      memory,
      battery,
      disk,
      activeTasks: {
        count: totalActive,
        running: queueStats.runningCount,
        queued: queueStats.queuedCount,
        paused: queueStats.pausedCount,
        maxConcurrent: queueStats.maxConcurrent,
        byType: queueStats.byType,
      },
      model: process.env.AZURE_OPENAI_MODEL || process.env.ARIA_MODEL_FAST || 'gpt-4.1-mini',
      deviceAgent: {
        connected: device.connected,
        ...(device.health ?? {}),
      },
      stats,
    })
  } catch (e) {
    console.error('[api/system/stats]', e)
    return NextResponse.json({ error: 'Failed to read system stats' }, { status: 500 })
  }
}
