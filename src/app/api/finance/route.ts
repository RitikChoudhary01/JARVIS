import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { logActivity } from '@/lib/aria/activity'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const entries = await db.financeEntry.findMany({ orderBy: { date: 'desc' }, take: 500 })
    return NextResponse.json({
      entries: entries.map((e) => ({
        id: e.id,
        kind: e.kind,
        category: e.category,
        description: e.description,
        amount: e.amount,
        date: e.date,
      })),
    })
  } catch (e) {
    console.error('[api/finance GET]', e)
    return NextResponse.json({ entries: [] })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const kind = body.kind === 'expense' ? 'expense' : 'revenue'
    const amount = Number(body.amount)
    const description = String(body.description || '').trim()
    if (!description) return NextResponse.json({ error: 'What was this for?' }, { status: 400 })
    if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'Enter a real amount' }, { status: 400 })
    const date = body.date ? new Date(String(body.date)) : new Date()
    await db.financeEntry.create({
      data: {
        kind,
        description: description.slice(0, 200),
        amount,
        category: body.category ? String(body.category).slice(0, 60) : null,
        date: Number.isNaN(date.getTime()) ? new Date() : date,
      },
    })
    await logActivity('finance', `${kind === 'revenue' ? 'Revenue' : 'Expense'} recorded: ${amount}`, description.slice(0, 120))
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/finance POST]', e)
    return NextResponse.json({ error: 'Could not record that entry' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get('id') || ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  await db.financeEntry.delete({ where: { id } }).catch(() => undefined)
  return NextResponse.json({ ok: true })
}
