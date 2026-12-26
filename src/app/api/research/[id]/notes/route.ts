import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { answerFollowUp } from '@/lib/aria/research/followup'

export const dynamic = 'force-dynamic'
export const maxDuration = 150

/** GET /api/research/[id]/notes - the follow-up thread on a finished report. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const notes = await db.researchNote.findMany({ where: { jobId: id }, orderBy: { createdAt: 'asc' } })
    return NextResponse.json({ notes })
  } catch (e) {
    console.error('[api/research/notes GET]', e)
    return NextResponse.json({ error: 'Could not load the follow-up thread.' }, { status: 500 })
  }
}

/** POST /api/research/[id]/notes - ask a follow-up question about the report. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const question = String(body.question ?? '').trim()
    if (!question) return NextResponse.json({ error: 'Ask her something about the report.' }, { status: 400 })
    if (question.length > 2000) return NextResponse.json({ error: 'That is a long one - shorten it a bit.' }, { status: 400 })

    const userNote = await db.researchNote.create({ data: { jobId: id, role: 'user', content: question } })
    const answer = await answerFollowUp(id, question)
    const ariaNote = await db.researchNote.create({ data: { jobId: id, role: 'aria', content: answer } })
    return NextResponse.json({ notes: [userNote, ariaNote].map((n) => ({ id: n.id, role: n.role, content: n.content, createdAt: n.createdAt.toISOString() })) })
  } catch (e) {
    console.error('[api/research/notes POST]', e)
    return NextResponse.json({ error: 'The follow-up went sideways - try again.' }, { status: 500 })
  }
}
