import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const reports = await db.report.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })
    return NextResponse.json({
      reports: reports.map((r) => ({
        id: r.id,
        title: r.title,
        content: r.content,
        createdAt: r.createdAt,
      })),
    })
  } catch (e) {
    console.error('[api/reports GET]', e)
    return NextResponse.json({ error: 'Failed to load reports' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = new URL(req.url).searchParams.get('id') || ''
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    await db.report.delete({ where: { id } }).catch(() => undefined)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/reports DELETE]', e)
    return NextResponse.json({ error: 'Failed to delete report' }, { status: 500 })
  }
}
