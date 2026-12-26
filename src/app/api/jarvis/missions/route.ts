import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/** GET /api/jarvis/missions — active & recent parallel tasks across all 4 execution lanes. */
export async function GET() {
  try {
    const r = await fetch(`${CORE_URL}/missions`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
    const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
    if (!r.ok) {
      return NextResponse.json({ ok: false, error: data.error || `Core ${r.status}` }, { status: r.status })
    }
    return NextResponse.json({ ok: true, ...data })
  } catch (e) {
    return NextResponse.json(
      { ok: false, active: [], recent: [], lanes: {}, error: e instanceof Error ? e.message : 'JARVIS Core offline' },
      { status: 503 },
    )
  }
}
