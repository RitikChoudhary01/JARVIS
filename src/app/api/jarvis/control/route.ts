import { NextResponse } from 'next/server'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: string
      reason?: string
      taskId?: string
      instruction?: string
    }
    const action = String(body.action || '').toLowerCase()
    const taskId = body.taskId ? String(body.taskId) : ''

    // Per-task Skydive controls when a taskId is provided
    if (taskId && ['pause', 'resume', 'cancel', 'stop', 'steer'].includes(action)) {
      const endpoint = action === 'stop' ? 'cancel' : action
      const r = await fetch(`${CORE_URL}/tasks/${encodeURIComponent(taskId)}/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: action === 'steer' ? JSON.stringify({ instruction: body.instruction || body.reason || '' }) : undefined,
        signal: AbortSignal.timeout(action === 'resume' ? 120_000 : 15_000),
      })
      return NextResponse.json(await r.json().catch(() => ({})), { status: r.status })
    }

    if (action === 'pause' || action === 'stop') {
      const r = await fetch(`${CORE_URL}/emergency-stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: body.reason || `UI ${action}` }),
      })
      return NextResponse.json(await r.json(), { status: r.status })
    }
    if (action === 'resume' || action === 'reset') {
      const r = await fetch(`${CORE_URL}/emergency-stop/reset`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ acknowledged: true, note: 'UI resumed' }),
      })
      return NextResponse.json(await r.json(), { status: r.status })
    }
    return NextResponse.json({ ok: false, error: `Unsupported action: ${action}` }, { status: 400 })
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'JARVIS Core offline' },
      { status: 503 },
    )
  }
}
