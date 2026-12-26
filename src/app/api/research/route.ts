import { NextRequest, NextResponse } from 'next/server'
import { createResearchJob, listResearchJobsForApi } from '@/lib/aria/research/manager'
import { isDepth, isMode } from '@/lib/aria/research/types'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/research - hand Aria a research objective. Takes a natural-language
 * objective, a research mode and a depth, then1, queues the autonomous
 * investigation (which keeps running server-side even if this page closes).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const objective = String(body.objective ?? '').trim()
    if (!objective) {
      return NextResponse.json({ error: 'Tell me what to dig into.' }, { status: 400 })
    }
    if (objective.length > 2000) {
      return NextResponse.json({ error: 'That is a lot - keep the objective under 2000 characters.' }, { status: 400 })
    }
    const mode = isMode(body.mode) ? body.mode : 'deep'
    const depth = isDepth(body.depth) ? body.depth : 'standard'
    const { job, duplicate } = await createResearchJob({ objective, mode, depth })
    return NextResponse.json({ ok: true, jobId: job.id, status: job.status, duplicate })
  } catch (e) {
    console.error('[api/research POST]', e)
    return NextResponse.json({ error: 'Could not start the research run.' }, { status: 500 })
  }
}

/** GET /api/research - every run she has on file (for the history rail). */
export async function GET() {
  try {
    const jobs = await listResearchJobsForApi()
    return NextResponse.json({ jobs })
  } catch (e) {
    console.error('[api/research GET]', e)
    return NextResponse.json({ error: 'Could not load the research history.' }, { status: 500 })
  }
}
