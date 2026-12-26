import { NextRequest, NextResponse } from 'next/server'
import { cancelResearchJob } from '@/lib/aria/research/manager'

export const dynamic = 'force-dynamic'

/** POST /api/research/[id]/cancel - stop a live run; partial findings are kept. */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const result = await cancelResearchJob(id)
    return NextResponse.json(result, { status: result.ok ? 200 : 409 })
  } catch (e) {
    console.error('[api/research/cancel]', e)
    return NextResponse.json({ ok: false, note: 'Could not reach the run.' }, { status: 500 })
  }
}
