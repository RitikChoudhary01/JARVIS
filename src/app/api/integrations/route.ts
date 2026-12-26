import { NextResponse } from 'next/server'
import { listIntegrations } from '@/lib/aria/integrations'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const integrations = await listIntegrations()
    return NextResponse.json({ integrations })
  } catch (e) {
    console.error('[api/integrations]', e)
    return NextResponse.json({ integrations: [] })
  }
}
