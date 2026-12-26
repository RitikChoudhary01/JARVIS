import { NextRequest, NextResponse } from 'next/server'
import { resumeResearchJob } from '@/lib/aria/research/manager'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/research/{id}/resume - pick an interrupted run back up.
 * Everything already on file (sources, findings, events) is kept; the pipeline
 * continues from the checkpointed state instead of starting from zero.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const result = await resumeResearchJob(id)
    return NextResponse.json(result, { status: result.ok ? 200 : 400 })
  } catch (e) {
    console.error('[api/research resume]', e)
    return NextResponse.json({ ok: false, note: 'Could not resume this run.' }, { status: 500 })
  }
}
