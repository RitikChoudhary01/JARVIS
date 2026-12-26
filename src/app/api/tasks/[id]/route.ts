import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { cancelTask, getTaskStatus } from '@/lib/aria/orchestrator'

export const dynamic = 'force-dynamic'
const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/** GET /api/tasks/[id] - single task with steps (DB or in-memory orchestrator task). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const [task, managed] = await Promise.all([
      db.task.findUnique({
        where: { id },
        select: {
          id: true,
          conversationId: true,
          title: true,
          goal: true,
          status: true,
          summary: true,
          error: true,
          priority: true,
          queuedAt: true,
          startedAt: true,
          pausedAt: true,
          endedAt: true,
          createdAt: true,
          updatedAt: true,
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
            },
          },
        },
      }),
      Promise.resolve(getTaskStatus(id)),
    ])

    if (!task && !managed) {
      // Fallback to live Skydive / jarvis_core task state (status, steps, approval info)
      try {
        const r = await fetch(`${CORE_URL}/tasks/${encodeURIComponent(id)}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        })
        if (r.ok) {
          const data = (await r.json()) as { task?: Record<string, unknown> }
          const t = data?.task
          if (t) {
            const rawStatus = String(t.status || 'running')
            const uiStatus =
              rawStatus === 'awaiting_approval'
                ? 'awaiting_confirmation'
                : ['observing', 'deciding', 'queued', 'pending'].includes(rawStatus)
                  ? 'running'
                  : rawStatus
            const createdAtRaw = t.createdAt
            const createdAt =
              typeof createdAtRaw === 'number'
                ? new Date(createdAtRaw * (createdAtRaw < 1e12 ? 1000 : 1)).toISOString()
                : typeof createdAtRaw === 'string'
                  ? createdAtRaw
                  : new Date().toISOString()
            const steps = (Array.isArray(t.steps) ? t.steps : []).map(
              (st: Record<string, unknown>, i: number) => ({
                id: String(st.id ?? `${id}-step-${i}`),
                index: Number(st.index ?? i),
                description: String(st.description ?? 'Action'),
                tool: st.tool ? String(st.tool) : null,
                status: String(st.status ?? 'done'),
                output: st.output ? String(st.output) : null,
                level: Number(st.level ?? 2),
                attempt: Number(st.attempt ?? 1),
              }),
            )
            return NextResponse.json({
              id: t.id ?? t.taskId ?? id,
              title: t.title ?? 'Laptop task',
              goal: t.goal ?? '',
              status: uiStatus,
              summary: t.summary ?? '',
              error: t.error ?? null,
              requiresApproval: Boolean(t.requiresApproval),
              approvalReason: t.approvalReason ?? '',
              pendingConfirmationTool: t.pendingConfirmationTool ?? null,
              createdAt,
              startedAt: createdAt,
              endedAt: ['completed', 'failed', 'cancelled'].includes(rawStatus) ? createdAt : null,
              steps,
              mode: 'skydive',
              live: true,
            })
          }
        }
      } catch {
        /* core offline */
      }
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    if (!task && managed) {
      return NextResponse.json({
        id: managed.taskId,
        title: managed.title ?? managed.type,
        status: managed.status,
        type: managed.type,
        priority: managed.priority,
        createdAt: managed.createdAt,
        startedAt: managed.startedAt ?? null,
        endedAt: managed.endedAt ?? null,
        result: managed.result,
        error: managed.error ?? null,
        steps: [],
      })
    }

    return NextResponse.json({
      ...task,
      managedStatus: managed?.status ?? null,
      type: managed?.type ?? null,
    })
  } catch (e) {
    console.error('[api/tasks/[id]]', e)
    return NextResponse.json({ error: 'Failed to load task' }, { status: 500 })
  }
}

/** DELETE /api/tasks/[id] - cancel a running or queued task. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const result = await cancelTask(id)
    if (!result.ok) {
      if (result.error === 'Task not found') {
        // Live Skydive task cancel via jarvis_core
        try {
          const r = await fetch(`${CORE_URL}/tasks/${encodeURIComponent(id)}/cancel`, {
            method: 'POST',
            signal: AbortSignal.timeout(5000),
          })
          const data = await r.json().catch(() => ({}))
          if (r.ok) return NextResponse.json(data)
          if (r.status !== 404) return NextResponse.json(data, { status: r.status })
        } catch {
          /* core offline */
        }
        return NextResponse.json(result, { status: 404 })
      }
      return NextResponse.json(result, { status: 400 })
    }
    return NextResponse.json(result)
  } catch (e) {
    console.error('[api/tasks/[id] DELETE]', e)
    return NextResponse.json({ error: 'Failed to cancel task' }, { status: 500 })
  }
}
