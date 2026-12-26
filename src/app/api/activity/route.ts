import { NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const activity = await db.activity.findMany({ orderBy: { createdAt: 'desc' }, take: 80 })
    return NextResponse.json({ activity })
  } catch (e) {
    console.error('[api/activity GET]', e)
    return NextResponse.json({ error: 'Failed to load activity' }, { status: 500 })
  }
}
