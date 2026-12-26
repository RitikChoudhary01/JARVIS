import { NextRequest, NextResponse } from 'next/server'
import { parseCsv, csvRowToLeadInput, saveLeadBatch } from '@/lib/aria/crm'

export const dynamic = 'force-dynamic'

/** POST /api/leads/import { csv: "..." } - import CSV with dedupe. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const csv = String(body.csv || '')
    if (!csv.trim()) return NextResponse.json({ error: 'Paste some CSV text first' }, { status: 400 })
    const rows = parseCsv(csv.slice(0, 2_000_000))
    if (rows.length === 0) return NextResponse.json({ error: 'No data rows found in that CSV' }, { status: 400 })
    const records = rows.map(csvRowToLeadInput).filter((r) => r && String(r.name ?? '').trim())
    const res = await saveLeadBatch(records, { source: 'import' })
    return NextResponse.json({ ok: true, rows: rows.length, ...res })
  } catch (e) {
    console.error('[api/leads/import]', e)
    return NextResponse.json({ error: 'Import failed - check the CSV format' }, { status: 500 })
  }
}
