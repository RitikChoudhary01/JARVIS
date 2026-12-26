import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { generateLesson } from '@/lib/aria/learning'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const topics = await db.learningTopic.findMany({
      orderBy: { updatedAt: 'desc' },
      include: { lessons: { orderBy: { index: 'asc' } } },
    })
    return NextResponse.json({
      topics: topics.map((t) => ({
        id: t.id,
        subject: t.subject,
        level: t.level,
        status: t.status,
        createdAt: t.createdAt,
        lessons: t.lessons.map((l) => ({
          id: l.id,
          index: l.index,
          title: l.title,
          content: l.content,
          quiz: l.quiz,
          score: l.score,
        })),
      })),
    })
  } catch (e) {
    console.error('[api/learning GET]', e)
    return NextResponse.json({ topics: [] })
  }
}

/** POST - start a new topic, or generate the next lesson for one. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    if (body.topicId) {
      const res = await generateLesson(String(body.topicId), body.focus ? String(body.focus) : undefined)
      if (!res.ok) return NextResponse.json({ error: res.error }, { status: 500 })
      return NextResponse.json({ ok: true, lessonId: res.lessonId })
    }
    const subject = String(body.subject || '').trim()
    if (!subject) return NextResponse.json({ error: 'What should I teach you?' }, { status: 400 })
    const level = ['beginner', 'intermediate', 'advanced'].includes(body.level) ? body.level : 'beginner'
    const topic = await db.learningTopic.create({ data: { subject: subject.slice(0, 120), level } })
    const res = await generateLesson(topic.id, body.focus ? String(body.focus) : undefined)
    if (!res.ok) return NextResponse.json({ ok: true, topicId: topic.id, error: res.error })
    return NextResponse.json({ ok: true, topicId: topic.id, lessonId: res.lessonId })
  } catch (e) {
    console.error('[api/learning POST]', e)
    return NextResponse.json({ error: 'Could not generate the lesson' }, { status: 500 })
  }
}

/** PATCH - record a quiz score, set level or mark mastered. */
export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    if (body.lessonId) {
      const score = Math.max(0, Math.min(100, Math.round(Number(body.score) || 0)))
      await db.learningLesson.update({ where: { id: String(body.lessonId) }, data: { score } })
      return NextResponse.json({ ok: true })
    }
    if (body.topicId) {
      const patch: Record<string, unknown> = {}
      if (['beginner', 'intermediate', 'advanced'].includes(body.level)) patch.level = body.level
      if (['learning', 'mastered'].includes(body.status)) patch.status = body.status
      if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
      await db.learningTopic.update({ where: { id: String(body.topicId) }, data: patch })
      return NextResponse.json({ ok: true })
    }
    return NextResponse.json({ error: 'lessonId or topicId required' }, { status: 400 })
  } catch {
    return NextResponse.json({ error: 'Could not save that' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get('topicId') || ''
  if (!id) return NextResponse.json({ error: 'topicId is required' }, { status: 400 })
  await db.learningTopic.delete({ where: { id } }).catch(() => undefined)
  return NextResponse.json({ ok: true })
}
