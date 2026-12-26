import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { generateOutreachDraft, markDraftStatus } from '@/lib/aria/outreach'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams
    const status = sp.get('status') || ''
    const drafts = await db.outreachDraft.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { lead: true },
    })
    const filtered = status ? drafts.filter((d) => d.status === status) : drafts
    return NextResponse.json({
      drafts: filtered.map((d) => ({
        id: d.id,
        leadId: d.leadId,
        leadName: d.lead?.name ?? null,
        channel: d.channel,
        subject: d.subject,
        body: d.body,
        status: d.status,
        sequenceStep: d.sequenceStep,
        createdAt: d.createdAt,
      })),
      counts: {
        awaiting_approval: drafts.filter((d) => d.status === 'awaiting_approval').length,
        approved: drafts.filter((d) => d.status === 'approved').length,
        sent: drafts.filter((d) => d.status === 'sent').length,
        dismissed: drafts.filter((d) => d.status === 'dismissed').length,
      },
    })
  } catch (e) {
    console.error('[api/outreach GET]', e)
    return NextResponse.json({ drafts: [], counts: {} })
  }
}

/** POST - generate a personalized draft with the LLM (never sends). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const channel = String(body.channel || 'email')
    if (!['email', 'linkedin', 'whatsapp'].includes(channel)) {
      return NextResponse.json({ error: 'channel must be email, linkedin or whatsapp' }, { status: 400 })
    }
    const res = await generateOutreachDraft({
      leadId: body.leadId ? String(body.leadId) : undefined,
      channel: channel as 'email' | 'linkedin' | 'whatsapp',
      goal: body.goal ? String(body.goal) : undefined,
      tone: body.tone ? String(body.tone) : undefined,
    })
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 500 })
    return NextResponse.json({ ok: true, draftId: res.draftId })
  } catch (e) {
    console.error('[api/outreach POST]', e)
    return NextResponse.json({ error: 'Draft generation failed' }, { status: 500 })
  }
}

/** PATCH - approve / dismiss / mark sent (the user's own action, always). */
export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const id = String(body.id || '')
    const status = String(body.status || '')
    if (!id || !status) return NextResponse.json({ error: 'id and status are required' }, { status: 400 })
    const res = await markDraftStatus(id, status)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/outreach PATCH]', e)
    return NextResponse.json({ error: 'Could not update the draft' }, { status: 500 })
  }
}
