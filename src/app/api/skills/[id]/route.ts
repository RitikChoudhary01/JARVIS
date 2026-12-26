import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { logActivity } from '@/lib/aria/activity'

export const dynamic = 'force-dynamic'

/** PATCH /api/skills/[id] - rename, re-explain, or pause/resume a taught way of working. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const data: Record<string, unknown> = {}
    if (body.name !== undefined) {
      const name = String(body.name).trim().slice(0, 80)
      if (!name) return NextResponse.json({ error: 'It needs a name.' }, { status: 400 })
      data.name = name
    }
    if (body.description !== undefined) data.description = String(body.description).trim().slice(0, 400)
    if (body.enabled !== undefined) data.enabled = Boolean(body.enabled)
    if (body.steps !== undefined) {
      const steps = Array.isArray(body.steps)
        ? body.steps.map((s: unknown) => String(s ?? '').trim()).filter(Boolean)
        : String(body.stepsText ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      if (steps.length === 0) return NextResponse.json({ error: 'Keep at least one step.' }, { status: 400 })
      data.steps = JSON.stringify(steps.slice(0, 24))
    }
    const row = await db.skill.update({
      where: { id },
      data: {
        ...data,
        updatedAt: new Date(),
      } as { name?: string; description?: string; steps?: string; enabled?: boolean; updatedAt?: Date },
    })
    return NextResponse.json({ ok: true, id: row.id })
  } catch (e) {
    console.error('[api/skills PATCH]', e)
    return NextResponse.json({ error: 'Could not update that way of working.' }, { status: 500 })
  }
}

/** DELETE /api/skills/[id] - forget a taught way of working. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const row = await db.skill.findUnique({ where: { id } })
    await db.skill.delete({ where: { id } })
    await logActivity('system', `Forgot a way of working: ${row?.name ?? id}`)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/skills DELETE]', e)
    return NextResponse.json({ error: 'Could not forget that one.' }, { status: 500 })
  }
}
