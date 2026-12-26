import { db } from '@/lib/db'

/**
 * The proactive engine: Aria notices things before you do.
 * Every rule reads REAL data (todos, leads, drafts, tasks, evidence, reports)
 * and produces a Nudge with an honest severity and a jump-to action.
 * Nudges dedupe per day per rule and auto-resolve when the condition clears.
 */

const SEVERITY_RANK: Record<string, number> = { urgent: 0, attention: 1, info: 2 }

interface RuleResult {
  key: string
  kind: string
  severity: 'info' | 'attention' | 'urgent'
  title: string
  detail: string
  actionView?: string
  actionLabel?: string
  leadId?: string | null
  taskId?: string | null
}

function dayStamp(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function evaluateRules(): Promise<RuleResult[]> {
  const now = new Date()
  const out: RuleResult[] = []
  const day = dayStamp(now)

  /* 1 - overdue todos */
  const openTodos = await db.todo.findMany({
    where: { status: { not: 'done' }, dueAt: { not: null, lt: now } },
    take: 50,
    orderBy: { dueAt: 'asc' },
  })
  if (openTodos.length > 0) {
    const worst = openTodos[0]
    const daysLate = Math.floor((now.getTime() - (worst.dueAt?.getTime() ?? now.getTime())) / 86400000)
    const hasHigh = openTodos.some((t) => t.priority === 'high')
    out.push({
      key: `todos-overdue:${day}`,
      kind: 'todo',
      severity: daysLate >= 3 || hasHigh ? 'urgent' : 'attention',
      title: `${openTodos.length} todo${openTodos.length > 1 ? 's' : ''} slipped past their due date`,
      detail: `Oldest: "${worst.title}"${daysLate > 0 ? ` - ${daysLate} day${daysLeft(daysLate)} late` : ' - due today'}. Want me to replan them into this week?`,
      actionView: 'projects',
      actionLabel: 'Open planner',
    })
  }

  /* 2 - outreach drafts waiting on the user */
  const drafts = await db.outreachDraft.findMany({
    where: { status: 'awaiting_approval' },
    include: { lead: true },
    take: 50,
  })
  if (drafts.length > 0) {
    const aged = drafts.filter((d) => now.getTime() - d.createdAt.getTime() > 48 * 3600 * 1000)
    if (drafts.length >= 3 || aged.length > 0) {
      out.push({
        key: `drafts-waiting:${day}`,
        kind: 'outreach',
        severity: aged.length > 0 ? 'attention' : 'info',
        title: `${drafts.length} outreach draft${drafts.length > 1 ? 's' : ''} waiting for your OK`,
        detail: aged.length > 0
          ? `${aged.length} of them have been ready for over two days - every day of waiting is a day your pipeline stands still.`
          : `Ready to review and approve - I never send without your sign-off.`,
        actionView: 'outreach',
        actionLabel: 'Review drafts',
      })
    }
  }

  /* 3 - leads gone cold */
  const coldCutoff = new Date(now.getTime() - 7 * 86400000)
  const cold = await db.lead.findMany({
    where: { status: { in: ['Contacted', 'Replied', 'Interested'] }, updatedAt: { lt: coldCutoff } },
    take: 50,
    orderBy: { score: 'desc' },
  })
  if (cold.length > 0) {
    const top = cold[0]
    out.push({
      key: `cold-leads:${day}`,
      kind: 'crm',
      severity: cold.length >= 5 ? 'attention' : 'info',
      title: `${cold.length} lead${cold.length > 1 ? 's have' : ' has'} gone quiet for over a week`,
      detail: `Best one still worth saving: ${top.name} (score ${top.score}). A short follow-up today is usually enough to restart the conversation.`,
      actionView: 'crm',
      actionLabel: 'Open CRM',
      leadId: top.id,
    })
  }

  /* 4 - tasks paused for confirmation */
  const waiting = await db.task.findMany({
    where: { status: 'awaiting_confirmation' },
    take: 10,
    orderBy: { updatedAt: 'asc' },
  })
  for (const t of waiting) {
    out.push({
      key: `task-awaiting:${t.id}`,
      kind: 'task',
      severity: 'urgent',
      title: `Paused: "${t.title}" needs your approval`,
      detail: 'One step needs your OK before I can keep going. Everything else is ready.',
      actionView: 'tasks',
      actionLabel: 'Approve step',
      taskId: t.id,
    })
  }

  /* 5 - failed tasks in the last day */
  const failed = await db.task.findMany({
    where: { status: 'failed', updatedAt: { gte: new Date(now.getTime() - 24 * 3600 * 1000) } },
    take: 5,
  })
  if (failed.length > 0) {
    out.push({
      key: `task-failed:${day}`,
      kind: 'task',
      severity: 'attention',
      title: `${failed.length} task${failed.length > 1 ? 's' : ''} hit a wall yesterday`,
      detail: `"${failed[0].title}"${failed.length > 1 ? ` and ${failed.length - 1} more` : ''} failed - the reason is in the task card. I can retry with a different approach if you want.`,
      actionView: 'tasks',
      actionLabel: 'See what failed',
      taskId: failed[0].id,
    })
  }

  /* 6 - evidence needs verification */
  const [unverified, failedEv] = await Promise.all([
    db.evidence.count({ where: { status: 'unverified' } }),
    db.evidence.count({ where: { status: 'failed' } }),
  ])
  if (failedEv > 0 || unverified >= 5) {
    out.push({
      key: `evidence-attention:${day}`,
      kind: 'verification',
      severity: failedEv > 0 ? 'attention' : 'info',
      title: failedEv > 0
        ? `${failedEv} evidence link${failedEv > 1 ? 's' : ''} did not verify`
        : `${unverified} claims are still waiting to be verified`,
      detail: 'I check every source URL myself before calling it proof. Run a verification pass so you know what to trust.',
      actionView: 'verification',
      actionLabel: 'Verify now',
    })
  }

  /* 7 - morning briefing not built yet today */
  const hour = now.getHours()
  if (hour >= 8) {
    const startOfDay = new Date(now)
    startOfDay.setHours(0, 0, 0, 0)
    const todayReport = await db.report.findFirst({
      where: { title: { startsWith: 'Morning report' }, createdAt: { gte: startOfDay } },
      select: { id: true },
    })
    if (!todayReport) {
      out.push({
        key: `morning-missing:${day}`,
        kind: 'system',
        severity: 'info',
        title: "Today's morning briefing has not been built yet",
        detail: 'Give me one word and I will put it together from your real data - todos, pipeline, follow-ups.',
        actionView: 'work',
        actionLabel: 'Build briefing',
      })
    }
  }

  return out
}

function daysLeft(n: number): string {
  return n === 1 ? '' : 's'
}

async function getSetting(key: string): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key } })
  return row?.value ?? null
}

async function setSetting(key: string, value: string): Promise<void> {
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } })
}

const SCAN_INTERVAL_MS = 45_000

/** Run the rules, dedupe, and auto-resolve nudges whose condition cleared. */
export async function scanNudges(force = false): Promise<void> {
  const last = await getSetting('nudges.lastScan')
  if (!force && last && Date.now() - Number(last) < SCAN_INTERVAL_MS) return
  await setSetting('nudges.lastScan', String(Date.now()))

  const rules = await evaluateRules()
  const activeKeys = new Set(rules.map((r) => r.key))

  // resolve every unresolved nudge whose condition no longer holds
  // (day-stamped keys rotate naturally; conditions that cleared get cleaned up).
  // Engine-pushed research nudges ("research-*") are announcements, not
  // conditions - they stay until the person reads or dismisses them.
  if (activeKeys.size > 0) {
    await db.nudge.updateMany({
      where: {
        resolvedAt: null,
        NOT: { dedupeKey: { in: [...activeKeys] } },
        OR: [{ kind: { not: 'task' } }, { dedupeKey: { not: { startsWith: 'research-' } } }],
      },
      data: { resolvedAt: new Date() },
    })
  } else {
    await db.nudge.updateMany({
      where: {
        resolvedAt: null,
        OR: [{ kind: { not: 'task' } }, { dedupeKey: { not: { startsWith: 'research-' } } }],
      },
      data: { resolvedAt: new Date() },
    })
  }

  // upsert fresh nudges (dedupeKey unique, skip existing)
  const existing = await db.nudge.findMany({ where: { dedupeKey: { in: [...activeKeys] } }, select: { dedupeKey: true } })
  const have = new Set(existing.map((n) => n.dedupeKey))
  for (const r of rules) {
    if (have.has(r.key)) continue
    try {
      await db.nudge.create({
        data: {
          kind: r.kind,
          severity: r.severity,
          title: r.title.slice(0, 200),
          detail: r.detail.slice(0, 600),
          actionView: r.actionView ?? null,
          actionLabel: r.actionLabel ?? null,
          leadId: r.leadId ?? null,
          taskId: r.taskId ?? null,
          dedupeKey: r.key,
        },
      })
    } catch {
      /* unique race - another request created it first, fine */
    }
  }
}

export async function listNudges(): Promise<{
  nudges: {
    id: string
    kind: string
    severity: string
    title: string
    detail: string | null
    actionView: string | null
    actionLabel: string | null
    leadId: string | null
    taskId: string | null
    createdAt: string
    read: boolean
  }[]
  unread: number
}> {
  const rows = await db.nudge.findMany({
    where: { resolvedAt: null },
    orderBy: { createdAt: 'desc' },
    take: 40,
  })
  const sorted = rows.sort(
    (a, b) =>
      (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || b.createdAt.getTime() - a.createdAt.getTime()
  )
  return {
    nudges: sorted.map((n) => ({
      id: n.id,
      kind: n.kind,
      severity: n.severity,
      title: n.title,
      detail: n.detail,
      actionView: n.actionView,
      actionLabel: n.actionLabel,
      leadId: n.leadId,
      taskId: n.taskId,
      createdAt: n.createdAt.toISOString(),
      read: n.readAt !== null,
    })),
    unread: rows.filter((n) => n.readAt === null).length,
  }
}

export async function actOnNudge(
  id: string,
  action: 'read' | 'resolve'
): Promise<{ ok: boolean; error?: string }> {
  try {
    if (action === 'read') {
      await db.nudge.update({ where: { id }, data: { readAt: new Date() } })
    } else {
      await db.nudge.update({ where: { id }, data: { resolvedAt: new Date(), readAt: new Date() } })
    }
    return { ok: true }
  } catch {
    return { ok: false, error: 'Nudge not found' }
  }
}
