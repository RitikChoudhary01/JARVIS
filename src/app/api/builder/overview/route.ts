import { NextResponse } from 'next/server'
import { getArchitectureOverview, getSystemMonitorSnapshot } from '@/core/builder/service'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const [architecture, monitor] = await Promise.all([
      getArchitectureOverview(),
      getSystemMonitorSnapshot(),
    ])
    return NextResponse.json({ architecture, monitor })
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    )
  }
}
