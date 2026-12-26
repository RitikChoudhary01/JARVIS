import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/** GET /api/jarvis/cursor — live cursor position (0..1000 monitor grid) for the Live Screen overlay. */
export async function GET() {
  try {
    const r = await fetch(`${CORE_URL}/perception/cursor`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    })
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
    if (!r.ok) {
      return NextResponse.json({ ok: false, error: data.error || `Core ${r.status}`, x: 0, y: 0 }, { status: r.status })
    }
    return NextResponse.json(data, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'JARVIS Core offline', x: 0, y: 0 },
      { status: 503 },
    )
  }
}
