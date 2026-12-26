import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getServerStats } from '@/lib/aria/sysinfo'
import { isJobLive } from '@/lib/aria/research/manager'

export const dynamic = 'force-dynamic'

/**
 * GET /api/monitor - what Aria is doing RIGHT NOW. One compact, honest
 * payload: live research runs, live tasks, the scheduler's next beat and
 * the machine's health. No personal content, ever.
 */
export async function GET() {
  try {
    const [research, tasks, automations, drafts, overdue, server] = await Promise.all([
      db.researchJob
        .findMany({
          where: { status: { in: ['queued', 'running'] } },
          orderBy: { createdAt: 'asc' },
          take: 6,
          select: { id: true, title: true, mode: true, depth: true, stage: true, status: true, createdAt: true, startedAt: true },
        })
        .catch(() => []),
      db.task
        .findMany({
          where: { status: { in: ['running', 'awaiting_confirmation'] } },
          orderBy: { createdAt: 'asc' },
          take: 6,
          select: { id: true, title: true, status: true, createdAt: true },
        })
        .catch(() => []),
      db.automation.findMany({ where: { enabled: true }, orderBy: { lastRunAt: 'asc' }, take: 8 }).catch(() => []),
      db.outreachDraft.count({ where: { status: 'awaiting_approval' } }).catch(() => 0),
      db.todo.count({ where: { status: { not: 'done' }, dueAt: { lt: new Date() } } }).catch(() => 0),
      getServerStats().catch(() => null),
    ])

    const awaitingConfirmation = await Promise.all(
      tasks
        .filter((t) => t.status === 'awaiting_confirmation')
        .map(async (t) => {
          const steps = await db.taskStep
            .count({ where: { taskId: t.id, status: 'awaiting_confirmation' } })
            .catch(() => 0)
          return { id: t.id, title: t.title, waitingOn: steps }
        }),
    )

    return NextResponse.json({
      when: new Date().toISOString(),
      research: research.map((j) => ({
        id: j.id,
        title: j.title,
        mode: j.mode,
        depth: j.depth,
        stage: j.stage,
        status: j.status,
        startedAgoMs: Date.now() - (j.startedAt ?? j.createdAt).getTime(),
        live: isJobLive(j.id),
      })),
      tasks: tasks
        .filter((t) => t.status === 'running')
        .map((t) => ({ id: t.id, title: t.title, startedAgoMs: Date.now() - t.createdAt.getTime() })),
      awaitingConfirmation,
      scheduler: {
        enabled: automations.length,
        nextName: automations[0]?.name ?? null,
      },
      attention: {
        draftsWaiting: drafts,
        overdueTodos: overdue,
      },
      server: server
        ? {
            cpuPercent: Math.round(server.cpuPercent),
            memPercent: Math.round(server.mem.percent),
            cores: server.cores,
            uptimeHours: Math.round(server.uptimeSeconds / 3600),
          }
        : null,
    })
  } catch (e) {
    console.error('[api/monitor]', e)
    return NextResponse.json({ error: 'Could not read what she is doing.' }, { status: 500 })
  }
}
