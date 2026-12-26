import { NextResponse } from 'next/server'
import { routerStats } from '@/lib/aria/router'

export const dynamic = 'force-dynamic'

/**
 * GET /api/router/stats - live routing telemetry:
 * totals, per-role/per-deployment breakdown, circuit-breaker health,
 * resolved deployment configuration and the last 25 routing decisions.
 */
export async function GET() {
  try {
    return NextResponse.json(routerStats())
  } catch (e) {
    console.error('[api/router/stats]', e)
    return NextResponse.json({ error: 'Failed to read router stats' }, { status: 500 })
  }
}
