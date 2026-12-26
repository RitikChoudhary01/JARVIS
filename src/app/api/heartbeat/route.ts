import { NextRequest, NextResponse } from 'next/server'
import { runHeartbeat } from '@/lib/aria/heartbeat'
import { getSettings } from '@/lib/aria/settings'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const [settings, recentRuns] = await Promise.all([
      getSettings(),
      db.jobRun.findMany({
        where: { jobKey: 'proactive_heartbeat' },
        orderBy: { startedAt: 'desc' },
        take: 5,
      }),
    ])
    return NextResponse.json({
      enabled: settings.heartbeatEnabled,
      intervalMin: settings.heartbeatIntervalMin,
      recentRuns,
    })
  } catch (e) {
    console.error('[api/heartbeat GET]', e)
    return NextResponse.json({ enabled: true, intervalMin: 15, recentRuns: [] })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const report = await runHeartbeat({ force: body.force !== false })
    return NextResponse.json(report)
  } catch (e) {
    console.error('[api/heartbeat POST]', e)
    return NextResponse.json({ ran: false, error: 'Heartbeat check failed' }, { status: 500 })
  }
}
