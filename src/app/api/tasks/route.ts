import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getTaskQueueStats } from '@/lib/aria/orchestrator'

export const dynamic = 'force-dynamic'

const LIVE_STATUSES = new Set(['running', 'awaiting_confirmation', 'pausing', 'cancelling'])

/**
 * GET /api/tasks - paginated task list with efficient single-query step include
 * and aggregated global status counts (no N+1 queries).
 * Query params: ?page=1&limit=20&status=all|active|paused|queued|completed|failed|...
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams
    const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, Number.parseInt(sp.get('limit') || '20', 10) || 20))
    const statusParam = (sp.get('status') || '').trim()

    const where =
      statusParam && statusParam !== 'all'
        ? statusParam === 'active'
          ? { status: { in: ['running', 'awaiting_confirmation', 'pausing', 'cancelling'] } }
          : { status: statusParam }
        : undefined

    const [tasks, filteredTotal, groupedCounts] = await Promise.all([
      db.task.findMany({
        where,
        orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          title: true,
          goal: true,
          status: true,
          summary: true,
          error: true,
          priority: true,
          conversationId: true,
          createdAt: true,
          startedAt: true,
          endedAt: true,
          pausedAt: true,
          steps: {
            orderBy: { index: 'asc' },
            select: {
              id: true,
              index: true,
              description: true,
              tool: true,
              status: true,
              output: true,
              level: true,
              dependsOn: true,
              attempt: true,
              startedAt: true,
              finishedAt: true,
            },
          },
        },
      }),
      where ? db.task.count({ where }) : Promise.resolve(-1),
      db.task.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ])

    const statusCounts: Record<string, number> = {}
    let totalAll = 0
    for (const row of groupedCounts) {
      statusCounts[row.status] = row._count._all
      totalAll += row._count._all
    }

    const total = filteredTotal >= 0 ? filteredTotal : totalAll
    const totalPages = Math.max(1, Math.ceil(total / limit))

    const mapped = tasks.map((t) => {
      const stepTotal = t.steps.length
      let done = 0
      let failed = 0
      let running = 0
      for (const s of t.steps) {
        if (s.status === 'done') done++
        else if (s.status === 'failed') failed++
        else if (s.status === 'running') running++
      }
      const live = LIVE_STATUSES.has(t.status)
      return {
        id: t.id,
        title: t.title,
        goal: t.goal,
        status: t.status,
        summary: t.summary,
        error: t.error,
        priority: t.priority,
        conversationId: t.conversationId,
        createdAt: t.createdAt,
        startedAt: t.startedAt,
        endedAt: t.endedAt,
        pausedAt: t.pausedAt,
        live,
        progress: stepTotal > 0 ? Math.round(((done + failed) / stepTotal) * 100) : 0,
        stepCounts: { total: stepTotal, done, failed, running },
        steps: t.steps,
      }
    })

    const activeCount =
      (statusCounts.running ?? 0) +
      (statusCounts.awaiting_confirmation ?? 0) +
      (statusCounts.pausing ?? 0) +
      (statusCounts.cancelling ?? 0)

    return NextResponse.json({
      tasks: mapped,
      counts: {
        active: activeCount,
        paused: statusCounts.paused ?? 0,
        queued: statusCounts.queued ?? 0,
        completed: statusCounts.completed ?? 0,
        failed: statusCounts.failed ?? 0,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasMore: page < totalPages,
      },
      queue: getTaskQueueStats(),
    })
  } catch (e) {
    console.error('[api/tasks]', e)
    return NextResponse.json({ tasks: [], counts: null, pagination: { page: 1, limit: 20, total: 0, totalPages: 1, hasMore: false } })
  }
}
