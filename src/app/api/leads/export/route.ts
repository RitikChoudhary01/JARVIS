import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { leadsToCsv } from '@/lib/aria/crm'

export const dynamic = 'force-dynamic'

/** GET /api/leads/export?status=&q= - download the CRM as CSV. */
export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams
    const status = sp.get('status') || ''
    const q = (sp.get('q') || '').trim().toLowerCase()
    let leads = await db.lead.findMany({ orderBy: [{ score: 'desc' }, { createdAt: 'desc' }], take: 5000 })
    if (status) leads = leads.filter((l) => l.status === status)
    if (q) {
      leads = leads.filter((l) =>
        [l.name, l.website, l.industry, l.location, l.email, l.notes].filter(Boolean).some((v) =>
          String(v).toLowerCase().includes(q)
        )
      )
    }
    const csv = leadsToCsv(leads as unknown as Record<string, unknown>[])
    return new NextResponse(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="aria-crm-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    })
  } catch (e) {
    console.error('[api/leads/export GET]', e)
    return NextResponse.json({ error: 'Failed to export leads' }, { status: 500 })
  }
}
