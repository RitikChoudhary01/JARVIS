import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * PATCH /api/research/[id]/sources/[sid] - keep a source in the saved set
 * (saved sources always stay attached to the report's source explorer).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string; sid: string }> }) {
  try {
    const { id, sid } = await params
    const body = await req.json().catch(() => ({}))
    const saved = Boolean(body.saved)
    const row = await db.researchSource.update({
      where: { id: sid, jobId: id },
      data: { saved },
    })
    return NextResponse.json({ ok: true, source: { id: row.id, saved: row.saved } })
  } catch (e) {
    console.error('[api/research/source PATCH]', e)
    return NextResponse.json({ error: 'Could not update that source.' }, { status: 500 })
  }
}

/** DELETE /api/research/[id]/sources/[sid] - remove an irrelevant source (its findings stay, unattached). */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string; sid: string }> }) {
  try {
    const { id, sid } = await params
    await db.researchFinding.updateMany({ where: { jobId: id, sourceId: sid }, data: { sourceId: null } })
    await db.researchSource.delete({ where: { id: sid, jobId: id } })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/research/source DELETE]', e)
    return NextResponse.json({ error: 'Could not remove that source.' }, { status: 500 })
  }
}
