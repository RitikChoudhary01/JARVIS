import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { detectAndLearnFromTalk, listAllLessons, upsertLesson } from '@/core/learning/self-improve'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const lessons = await listAllLessons()
    const totalHits = lessons.reduce((acc, l) => acc + l.hitCount, 0)
    return NextResponse.json({
      lessons,
      summary: {
        total: lessons.length,
        enabled: lessons.filter((l) => l.enabled).length,
        totalHits,
      },
    })
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Failed to list lessons' },
      { status: 500 },
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: 'create' | 'toggle' | 'delete' | 'learn_from_talk'
      id?: string
      enabled?: boolean
      domain?: string
      triggerPattern?: string
      mistakeSummary?: string
      betterRule?: string
      userMessage?: string
      message?: string
      history?: Array<{ role: string; content: string }>
    }

    if (body.action === 'toggle' && body.id) {
      const updated = await db.jarvisLesson.update({
        where: { id: body.id },
        data: { enabled: Boolean(body.enabled) },
      })
      return NextResponse.json({ ok: true, lesson: updated })
    }

    if (body.action === 'delete' && body.id) {
      await db.jarvisLesson.delete({ where: { id: body.id } }).catch(() => undefined)
      return NextResponse.json({ ok: true })
    }

    const talkMsg = String(body.userMessage || body.message || '').trim()
    if (body.action === 'learn_from_talk' && talkMsg) {
      const learned = await detectAndLearnFromTalk({
        userMessage: talkMsg,
        recentHistory: Array.isArray(body.history) ? body.history : [],
      })
      return NextResponse.json({ ok: Boolean(learned), lesson: learned })
    }

    const triggerPattern = String(body.triggerPattern || '').trim()
    const betterRule = String(body.betterRule || '').trim()
    if (!triggerPattern || !betterRule) {
      return NextResponse.json({ ok: false, error: 'triggerPattern and betterRule are required' }, { status: 400 })
    }

    const lesson = await upsertLesson({
      domain: String(body.domain || 'correction'),
      triggerPattern,
      mistakeSummary: String(body.mistakeSummary || 'User preference / instruction'),
      betterRule,
      source: 'manual',
      confidence: 90,
    })
    if (!lesson) {
      return NextResponse.json({ ok: false, error: 'Blocked by safety/permission policy' }, { status: 400 })
    }
    return NextResponse.json({ ok: true, lesson })
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'Failed to update lesson' },
      { status: 500 },
    )
  }
}
