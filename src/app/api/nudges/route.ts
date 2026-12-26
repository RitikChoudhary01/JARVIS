import { NextRequest, NextResponse } from 'next/server'
import { scanNudges, listNudges, actOnNudge } from '@/lib/aria/nudges'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** GET - scan (throttled) and return active nudges + unread count. */
export async function GET() {
  try {
    await scanNudges(false).catch(() => undefined)
    return NextResponse.json(await listNudges())
  } catch (e) {
    console.error('[api/nudges GET]', e)
    return NextResponse.json({ nudges: [], unread: 0 })
  }
}

/** POST - mark a nudge read or resolve/dismiss it. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const id = String(body.id || '')
    const action = body.action === 'resolve' ? 'resolve' : 'read'
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const res = await actOnNudge(id, action)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/nudges POST]', e)
    return NextResponse.json({ error: 'Could not update the nudge' }, { status: 500 })
  }
}
