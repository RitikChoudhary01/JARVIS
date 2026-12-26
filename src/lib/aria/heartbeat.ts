import { db } from '../db'
import { getSettings } from './settings'
import { scanNudges } from './nudges'
import { bridgeFetch } from './bridge'
import { getActiveProject, inspectRepo } from './project-copilot'
import { notifyTelegram, startTelegramPolling } from './telegram'

const globalForHb = globalThis as unknown as {
  __ariaLastHeartbeatAt?: number
  __ariaHeartbeatRunning?: boolean
}

export interface HeartbeatReport {
  ran: boolean
  reason?: string
  durationMs: number
  newNudges: number
  urgentSentToTelegram: number
  checks: {
    nudges?: boolean
    laptop?: { online: boolean; cpu?: number; ram?: number; battery?: number }
    project?: { name: string; nextMilestone?: string | null; dirtyFiles?: number }
  }
  checkedAt: string
}

function dayStamp(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function hourStamp(d = new Date()): string {
  return `${dayStamp(d)}:${String(d.getHours()).padStart(2, '0')}`
}

async function createDedupeNudge(data: {
  key: string
  kind: string
  severity: 'info' | 'attention' | 'urgent'
  title: string
  detail: string
  actionView?: string
  actionLabel?: string
}): Promise<boolean> {
  const existing = await db.nudge.findUnique({ where: { dedupeKey: data.key } })
  if (existing) return false
  try {
    await db.nudge.create({
      data: {
        dedupeKey: data.key,
        kind: data.kind,
        severity: data.severity,
        title: data.title.slice(0, 200),
        detail: data.detail.slice(0, 600),
        actionView: data.actionView ?? null,
        actionLabel: data.actionLabel ?? null,
      },
    })
    return true
  } catch {
    return false
  }
}

/**
 * Quiet, deduplicated JARVIS heartbeat:
 * - runs built-in task/todo/CRM nudge rules
 * - inspects Windows laptop bridge vitals (low battery, high RAM)
 * - inspects active project milestone/repo health
 * - escalates brand-new urgent nudges to Telegram if connected
 */
export async function runHeartbeat(opts: { force?: boolean } = {}): Promise<HeartbeatReport> {
  const startedAt = Date.now()
  const settings = await getSettings()
  if (!settings.heartbeatEnabled && !opts.force) {
    return {
      ran: false,
      reason: 'disabled',
      durationMs: Date.now() - startedAt,
      newNudges: 0,
      urgentSentToTelegram: 0,
      checks: {},
      checkedAt: new Date().toISOString(),
    }
  }

  // Ensure Telegram polling resumes if enabled across Next.js server restarts
  const tgEnabled = await db.setting.findUnique({ where: { key: 'telegram.enabled' } })
  if (tgEnabled?.value === 'true') {
    startTelegramPolling()
  }

  const intervalMs = Math.max(60_000, settings.heartbeatIntervalMin * 60_000)
  const last = globalForHb.__ariaLastHeartbeatAt ?? 0
  if (!opts.force && Date.now() - last < intervalMs) {
    return {
      ran: false,
      reason: 'cooldown',
      durationMs: Date.now() - startedAt,
      newNudges: 0,
      urgentSentToTelegram: 0,
      checks: {},
      checkedAt: new Date().toISOString(),
    }
  }
  if (globalForHb.__ariaHeartbeatRunning) {
    return {
      ran: false,
      reason: 'in_flight',
      durationMs: Date.now() - startedAt,
      newNudges: 0,
      urgentSentToTelegram: 0,
      checks: {},
      checkedAt: new Date().toISOString(),
    }
  }

  globalForHb.__ariaHeartbeatRunning = true
  globalForHb.__ariaLastHeartbeatAt = Date.now()
  const checks: HeartbeatReport['checks'] = {}
  const beforeIds = new Set(
    (await db.nudge.findMany({ where: { resolvedAt: null }, select: { id: true } })).map((n) => n.id),
  )

  try {
    // 1. Existing productivity + task + evidence rules
    await scanNudges()
    checks.nudges = true

    // 2. Windows laptop health check via Bridge
    const sys = await bridgeFetch('/health')
    if (sys.ok && sys.data) {
      const d = sys.data as Record<string, any>
      const cpu = Number(d.cpu_percent ?? 0)
      const ram = Number(d.memory?.percent ?? d.ram_percent ?? 0)
      const bat =
        d.battery?.percent !== undefined
          ? Number(d.battery.percent)
          : d.battery_percent !== null && d.battery_percent !== undefined
            ? Number(d.battery_percent)
            : undefined
      const plugged = Boolean(d.battery?.plugged ?? d.power_plugged ?? true)
      checks.laptop = { online: true, cpu, ram, battery: bat }

      if (bat !== undefined && bat <= 15 && !plugged) {
        await createDedupeNudge({
          key: `hb-battery-low:${hourStamp()}`,
          kind: 'system',
          severity: 'urgent',
          title: `Laptop battery is at ${Math.round(bat)}% and unplugged`,
          detail: 'Plug in your charger before a build or voice call drops mid-way.',
          actionView: 'you',
          actionLabel: 'Check device',
        })
      }
      if (ram >= 94) {
        await createDedupeNudge({
          key: `hb-ram-high:${hourStamp()}`,
          kind: 'system',
          severity: 'attention',
          title: `Laptop RAM is at ${ram.toFixed(0)}%`,
          detail: 'Memory is near ceiling - want me to list heavy processes and trim background clutter?',
          actionView: 'work',
          actionLabel: 'Inspect',
        })
      }
    } else {
      checks.laptop = { online: false }
    }

    // 3. Active project co-pilot check (soft daily reminder if a milestone is in_progress or repo has uncommitted work)
    const activeProj = await getActiveProject().catch(() => null)
    if (activeProj) {
      let dirtyFiles = 0
      if (activeProj.repoPath) {
        const info = await inspectRepo(activeProj.repoPath).catch(() => null)
        if (info?.gitStatus) {
          dirtyFiles = info.gitStatus.split('\n').filter(Boolean).length
        }
      }
      const nextM = activeProj.milestones.find((m) => m.status !== 'done')
      checks.project = {
        name: activeProj.name,
        nextMilestone: nextM ? `${nextM.id}: ${nextM.title}` : null,
        dirtyFiles,
      }
      if (nextM && nextM.status === 'in_progress') {
        await createDedupeNudge({
          key: `hb-proj-${activeProj.id}-${nextM.id}:${dayStamp()}`,
          kind: 'task',
          severity: 'info',
          title: `${activeProj.name} · ${nextM.id} is still in progress`,
          detail: `"${nextM.title}"${dirtyFiles ? ` (${dirtyFiles} modified file(s) in repo)` : ''}. Want me to continue building or run checks?`,
          actionView: 'work',
          actionLabel: 'Open project',
        })
      }
    }

    // 4. Escalate brand-new urgent nudges to Telegram if connected
    const currentOpen = await db.nudge.findMany({
      where: { resolvedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 25,
    })
    const createdNudges = currentOpen.filter((n) => !beforeIds.has(n.id))
    let urgentSentToTelegram = 0
    for (const n of createdNudges.filter((x) => x.severity === 'urgent')) {
      const ok = await notifyTelegram(`Aria Alert: ${n.title}\n${n.detail ?? ''}`.trim())
      if (ok) urgentSentToTelegram++
    }

    const durationMs = Date.now() - startedAt
    await db.jobRun
      .create({
        data: {
          jobKey: 'proactive_heartbeat',
          name: 'Proactive JARVIS Heartbeat',
          status: 'completed',
          summary: `Checked nudges/laptop/project; ${createdNudges.length} new nudge(s).`,
          durationMs,
          finishedAt: new Date(),
        },
      })
      .catch(() => undefined)

    return {
      ran: true,
      durationMs,
      newNudges: createdNudges.length,
      urgentSentToTelegram,
      checks,
      checkedAt: new Date().toISOString(),
    }
  } finally {
    globalForHb.__ariaHeartbeatRunning = false
  }
}
