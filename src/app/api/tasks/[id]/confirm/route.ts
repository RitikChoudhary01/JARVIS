import { NextRequest, NextResponse } from 'next/server'
import { resolveConfirmation } from '@/lib/aria/orchestrator'

export const dynamic = 'force-dynamic'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/**
 * POST /api/tasks/[id]/confirm - the Level-2 approval gate.
 * { approve: true }  -> the paused step executes and the task resumes.
 * { approve: false } -> the step is rejected and remaining steps are skipped.
 *
 * Works for both the legacy DB-backed orchestrator tasks and the live
 * Skydive (jarvis_core) tasks which keep a resumable loop snapshot.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const approve = Boolean(body.approve)

    // 1. Legacy DB-backed task confirmation
    const result = await resolveConfirmation(id, approve).catch(() => ({ ok: false, error: 'Task not found' }))
    if (result.ok) return NextResponse.json(result)

    // 2. Live Skydive task paused awaiting approval / user action (CAPTCHA/login/password)
    try {
      const r = await fetch(`${CORE_URL}/tasks/${encodeURIComponent(id)}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approve, note: typeof body.note === 'string' ? body.note : undefined }),
        signal: AbortSignal.timeout(120_000),
      })
      const data = await r.json().catch(() => ({}))
      if (r.ok || r.status !== 404) return NextResponse.json(data, { status: r.status })
    } catch {
      /* core offline */
    }

    return NextResponse.json(result, { status: 400 })
  } catch (e) {
    console.error('[api/tasks/confirm]', e)
    return NextResponse.json({ error: 'Failed to resolve the approval' }, { status: 500 })
  }
}
