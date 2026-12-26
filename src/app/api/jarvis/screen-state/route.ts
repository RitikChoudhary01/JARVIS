import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/** GET /api/jarvis/screen-state — live screen metadata (active app/window, privacy, capture + live perception status). */
export async function GET() {
  try {
    const r = await fetch(`${CORE_URL}/perception/live`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    })
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
    if (!r.ok) {
      return NextResponse.json({ ok: false, error: data.error || `Core ${r.status}` }, { status: r.status })
    }
    return NextResponse.json({ ok: true, ...data })
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'JARVIS Core offline' },
      { status: 503 },
    )
  }
}
