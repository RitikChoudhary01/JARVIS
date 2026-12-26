import { NextRequest, NextResponse } from 'next/server'
import { getResearchJobForApi } from '@/lib/aria/research/manager'

export const dynamic = 'force-dynamic'

/**
 * GET /api/research/[id]?sinceSeq=N - the full research snapshot: job, plan,
 * sources, findings, notes and (when sinceSeq given) only the newer events.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const sinceSeq = Number(new URL(req.url).searchParams.get('sinceSeq') || 0)
    const data = await getResearchJobForApi(id, Number.isFinite(sinceSeq) && sinceSeq > 0 ? sinceSeq : 0)
    if (!data) return NextResponse.json({ error: 'Research run not found.' }, { status: 404 })
    return NextResponse.json(data)
  } catch (e) {
    console.error('[api/research/[id]]', e)
    return NextResponse.json({ error: 'Could not load the research run.' }, { status: 500 })
  }
}
