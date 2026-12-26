import { NextRequest, NextResponse } from 'next/server'
import { listSkills, saveSkill } from '@/lib/aria/skills'
import { logActivity } from '@/lib/aria/activity'

export const dynamic = 'force-dynamic'

/** GET /api/skills - the ways of working they have taught her. */
export async function GET() {
  try {
    const skills = await listSkills()
    return NextResponse.json({ skills })
  } catch (e) {
    console.error('[api/skills GET]', e)
    return NextResponse.json({ error: 'Could not load the ways of working.' }, { status: 500 })
  }
}

/** POST /api/skills - teach her a new way of working (or re-teach, updating it). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const name = String(body.name ?? '').trim()
    const description = String(body.description ?? '').trim()
    const steps = Array.isArray(body.steps)
      ? body.steps.map((s: unknown) => String(s ?? '').trim()).filter(Boolean)
      : String(body.stepsText ?? '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
    if (!name) return NextResponse.json({ error: 'Give this way of working a name.' }, { status: 400 })
    if (steps.length === 0) return NextResponse.json({ error: 'Explain at least one step.' }, { status: 400 })
    const skill = await saveSkill({ name, description, steps })
    await logActivity('system', `Learned a way of working: ${skill.name}`, `${steps.length} steps`)
    return NextResponse.json({ skill })
  } catch (e) {
    console.error('[api/skills POST]', e)
    return NextResponse.json({ error: 'Could not learn that one.' }, { status: 500 })
  }
}
