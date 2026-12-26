import { NextResponse } from 'next/server'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/**
 * POST /api/jarvis/dispatch
 * Dispatches a laptop/browser/research goal to the single backend (Skydive for
 * computer-use, Multi-Agent Coordinator for complex research/coding).
 *
 * Body: { message | goal, mode?: 'auto'|'skydive'|'coordinator', background?: boolean,
 *         taskId?: string, confirmedTool?: object, preferPath?: string }
 * Defaults to background=true so the caller (voice UI) can watch real task events.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      message?: string
      goal?: string
      goals?: string[]
      mode?: string
      lane?: string
      preferPath?: string
      background?: boolean
      taskId?: string
      confirmedTool?: Record<string, unknown>
      conversationId?: string
    }
    const background = body.background !== false
    const mode = body.mode && body.mode !== 'auto' ? body.mode : 'auto'

    // Multi-execution batch dispatch across isolated lanes when `goals[]` is supplied
    if (Array.isArray(body.goals) && body.goals.length > 0) {
      const cleanGoals = body.goals.map((g) => String(g || '').trim()).filter(Boolean)
      if (cleanGoals.length === 0) {
        return NextResponse.json({ ok: false, error: 'Missing goals' }, { status: 400 })
      }
      const r = await fetch(`${CORE_URL}/tasks/run-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ goals: cleanGoals, mode, background }),
        signal: AbortSignal.timeout(background ? 15_000 : 180_000),
      })
      const raw = (await r.json().catch(() => ({}))) as Record<string, unknown>
      return NextResponse.json({ ok: Boolean(raw.ok ?? r.ok), ...raw }, { status: r.status })
    }

    const goal = String(body.goal || body.message || '').trim()
    if (!goal) {
      return NextResponse.json({ ok: false, error: 'Missing goal/message' }, { status: 400 })
    }
    const r = await fetch(`${CORE_URL}/tasks/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        goal,
        mode,
        lane: body.lane || undefined,
        background,
        task_id: body.taskId || undefined,
        confirmed_tool: body.confirmedTool || undefined,
        conversation_id: body.conversationId || undefined,
      }),
      signal: AbortSignal.timeout(background ? 15_000 : 180_000),
    })
    const raw = (await r.json().catch(() => ({}))) as Record<string, unknown>
    const taskId = String(raw.taskId || raw.task_id || '')
    const summary = String(raw.summary || raw.final_summary || '')
    const resolvedMode = String(raw.mode || (mode === 'auto' ? 'skydive' : mode))
    return NextResponse.json(
      {
        ok: Boolean(raw.ok ?? r.ok),
        path: resolvedMode === 'skydive' ? 'skydive' : resolvedMode,
        mode: resolvedMode,
        taskId: taskId || null,
        status: raw.status ?? null,
        summary,
        requiresApproval: Boolean(raw.requiresApproval),
        approvalReason: String(raw.approvalReason || ''),
        pendingConfirmationTool: raw.pendingConfirmationTool ?? null,
        background,
        data: { answerText: summary, ...raw },
      },
      { status: r.status },
    )
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'JARVIS Core offline' },
      { status: 503 },
    )
  }
}
