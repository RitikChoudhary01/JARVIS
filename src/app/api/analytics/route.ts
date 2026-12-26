import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { LEAD_STATUSES } from '@/lib/aria/crm'

export const dynamic = 'force-dynamic'

/** Analytics computed from REAL records only - empty data shows empty charts. */
export async function GET() {
  try {
    const now = new Date()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const [leads, tasks, todos, finance, lessons, drafts] = await Promise.all([
      db.lead.findMany({ take: 5000 }),
      db.task.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
      db.todo.findMany({ take: 1000 }),
      db.financeEntry.findMany({ orderBy: { date: 'desc' }, take: 1000 }),
      db.learningLesson.findMany({ take: 500 }),
      db.outreachDraft.findMany({ take: 500 }),
    ])

    const pipeline = LEAD_STATUSES.map((status) => ({
      status,
      count: leads.filter((l) => l.status === status).length,
      value: leads.filter((l) => l.status === status).reduce((a, l) => a + (l.value ?? 0), 0),
    }))

    const scoreBuckets = [
      { range: '0-19', count: 0 }, { range: '20-39', count: 0 }, { range: '40-59', count: 0 },
      { range: '60-79', count: 0 }, { range: '80-100', count: 0 },
    ]
    for (const l of leads) {
      const i = Math.min(4, Math.floor(l.score / 20))
      scoreBuckets[i].count++
    }

    // leads added per day (last 14 days)
    const leadsPerDay: { date: string; count: number }[] = []
    for (let i = 13; i >= 0; i--) {
      const day = new Date(now.getTime() - i * 86400000)
      const key = day.toISOString().slice(0, 10)
      leadsPerDay.push({ date: key.slice(5), count: leads.filter((l) => l.createdAt.toISOString().slice(0, 10) === key).length })
    }

    const revenue = finance.filter((f) => f.kind === 'revenue')
    const expenses = finance.filter((f) => f.kind === 'expense')
    const revenueByMonth = monthBuckets(finance.filter((f) => f.kind === 'revenue'), 6)
    const expensesByMonth = monthBuckets(finance.filter((f) => f.kind === 'expense'), 6)

    const financeThisMonth = finance.filter((f) => f.date >= monthStart)
    const monthRevenue = financeThisMonth.filter((f) => f.kind === 'revenue').reduce((a, f) => a + f.amount, 0)
    const monthExpenses = financeThisMonth.filter((f) => f.kind === 'expense').reduce((a, f) => a + f.amount, 0)

    const wonLeads = leads.filter((l) => l.status === 'Won')
    const wonValue = wonLeads.reduce((a, l) => a + (l.value ?? 0), 0)

    return NextResponse.json({
      kpis: {
        totalLeads: leads.length,
        qualified: leads.filter((l) => ['Qualified', 'Interested', 'Meeting Scheduled', 'Proposal Sent'].includes(l.status)).length,
        won: wonLeads.length,
        wonValue,
        avgScore: leads.length > 0 ? Math.round(leads.reduce((a, l) => a + l.score, 0) / leads.length) : 0,
        openTodos: todos.filter((t) => t.status !== 'done').length,
        doneTodos: todos.filter((t) => t.status === 'done').length,
        tasksCompleted: tasks.filter((t) => t.status === 'completed').length,
        tasksFailed: tasks.filter((t) => t.status === 'failed').length,
        lessonsCompleted: lessons.filter((l) => (l.score ?? 0) >= 60).length,
        draftsAwaiting: drafts.filter((d) => d.status === 'awaiting_approval').length,
        monthRevenue,
        monthExpenses,
        profitThisMonth: monthRevenue - monthExpenses,
      },
      pipeline,
      scoreBuckets,
      leadsPerDay,
      revenueByMonth,
      expensesByMonth,
      hasData: leads.length + tasks.length + todos.length + finance.length > 0,
    })
  } catch (e) {
    console.error('[api/analytics]', e)
    return NextResponse.json({ kpis: {}, pipeline: [], scoreBuckets: [], leadsPerDay: [], revenueByMonth: [], expensesByMonth: [], hasData: false })
  }
}

function monthBuckets(entries: { date: Date; amount: number }[], months: number) {
  const now = new Date()
  const out: { month: string; total: number }[] = []
  for (let i = months - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 1)
    const total = entries
      .filter((e) => e.date >= start && e.date < end)
      .reduce((a, e) => a + e.amount, 0)
    out.push({ month: start.toLocaleString('en', { month: 'short' }), total })
  }
  return out
}
