import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { pauseTask, resumeTask, cancelTask, setTaskPriority, isRunning } from '@/lib/aria/orchestrator'

export const dynamic = 'force-dynamic'
const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

async function coreControl(id: string, action: 'pause' | 'resume' | 'cancel' | 'steer', instruction?: string) {
  try {
    const r = await fetch(`${CORE_URL}/tasks/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: action === 'steer' ? JSON.stringify({ instruction: instruction || '' }) : undefined,
      signal: AbortSignal.timeout(action === 'resume' ? 120_000 : 15_000),
    })
    const data = await r.json().catch(() => ({}))
    return { status: r.status, data }
  } catch (e) {
    return { status: 503, data: { ok: false, error: e instanceof Error ? e.message : 'JARVIS Core offline' } }
  }
}

/**
 * POST /api/tasks/[id]/control - the multitasking controls.
 * Body: { action: "pause" | "resume" | "cancel" | "steer" | "priority" | "status", priority?: number, instruction?: string }
 * Falls back to the live Skydive runtime in jarvis_core when the task is not DB-backed.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const action = String(body.action || '')

    if (action === 'pause') {
      const r = await pauseTask(id)
      if (r.ok) return NextResponse.json(r)
      const c = await coreControl(id, 'pause')
      return NextResponse.json(c.data, { status: c.status })
    }
    if (action === 'resume') {
      const r = await resumeTask(id)
      if (r.ok) return NextResponse.json(r)
      const c = await coreControl(id, 'resume')
      return NextResponse.json(c.data, { status: c.status })
    }
    if (action === 'cancel') {
      const r = await cancelTask(id)
      if (r.ok) return NextResponse.json(r)
      const c = await coreControl(id, 'cancel')
      return NextResponse.json(c.data, { status: c.status })
    }
    if (action === 'steer') {
      const c = await coreControl(id, 'steer', String(body.instruction || body.steer || ''))
      return NextResponse.json(c.data, { status: c.status })
    }
    if (action === 'priority') {
      const r = await setTaskPriority(id, Number(body.priority ?? 0))
      return NextResponse.json(r, { status: r.ok ? 200 : 400 })
    }
    if (action === 'status') {
      return NextResponse.json({ ok: true, running: isRunning(id) })
    }
    return NextResponse.json({ ok: false, error: 'Unknown action' }, { status: 400 })
  } catch (e) {
    console.error('[api/tasks/[id]/control]', e)
    return NextResponse.json({ error: 'Control request failed' }, { status: 500 })
  }
}
