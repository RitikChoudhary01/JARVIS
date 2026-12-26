import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getSettings } from '@/lib/aria/settings'
import { TERMINAL_TASK_STATUSES } from '@/components/aria/types'

export const dynamic = 'force-dynamic'

/** Pull the most relevant briefing-style report and a clean excerpt for the Home card. */
async function getBriefing(dayStart: Date, now: Date) {
  const latest = await db.report.findFirst({
    where: { title: { startsWith: 'Morning report' } },
    orderBy: { createdAt: 'desc' },
  })
  const other = latest
    ? null
    : await db.report.findFirst({ where: { title: { startsWith: 'Weekly report' } }, orderBy: { createdAt: 'desc' } })
  const report = latest ?? other
  if (!report) return { latest: null, builtToday: false, dueNow: now.getHours() >= 8 }

  // excerpt: the "Where things stand" bullets (or first bullet block) + Aria's note
  const lines = report.content.split('\n')
  const bullets: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('- ') && bullets.length < 6) bullets.push(t.slice(2).replace(/[*_`]/g, ''))
    if (t.startsWith('## ') && !t.includes('Where things stand') && bullets.length > 0) break
  }
  const noteMatch = report.content.match(/\*\*Aria says:\*\*\s*(.+)/)
  const ariaNote = noteMatch ? noteMatch[1].trim() : null

  const isMorning = report.title.startsWith('Morning report')
  const builtToday = isMorning && report.createdAt >= dayStart
  return {
    latest: {
      id: report.id,
      title: report.title,
      createdAt: report.createdAt,
      kind: isMorning ? 'morning' : 'weekly',
      bullets: bullets.slice(0, 6),
      ariaNote,
    },
    builtToday,
    // past 08:00 with no morning briefing yet today -> Home offers to build it now
    dueNow: now.getHours() >= 8 && !builtToday,
  }
}

/** GET /api/dashboard - everything the Home screen shows, from real data. */
export async function GET() {
  try {
    const now = new Date()
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const settings = await getSettings()

    const [todos, runningTasks, recentTasks, activities, leads, drafts, reports, projects, lessons, finance] = await Promise.all([
      db.todo.findMany({ where: { status: { not: 'done' } }, orderBy: [{ dueAt: 'asc' }, { createdAt: 'desc' }], take: 10, include: { project: true } }),
      db.task.findMany({ where: { status: { notIn: TERMINAL_TASK_STATUSES } }, orderBy: { createdAt: 'desc' }, take: 5 }),
      db.task.findMany({ orderBy: { createdAt: 'desc' }, take: 6, include: { steps: { orderBy: { index: 'asc' } } } }),
      db.activity.findMany({ orderBy: { createdAt: 'desc' }, take: 12 }),
      db.lead.findMany({ orderBy: { createdAt: 'desc' }, take: 5 }),
      db.outreachDraft.findMany({ where: { status: 'awaiting_approval' }, take: 50, include: { lead: true } }),
      db.report.findMany({ orderBy: { createdAt: 'desc' }, take: 4 }),
      db.project.findMany({ where: { status: 'active' }, orderBy: { updatedAt: 'desc' }, take: 4 }),
      db.learningLesson.findMany({ orderBy: { createdAt: 'desc' }, take: 3 }),
      db.financeEntry.findMany({ where: { date: { gte: dayStart } }, take: 50 }),
    ])

    const allLeadStatuses = await db.lead.groupBy({ by: ['status'], _count: true })
    const pipelineCounts: Record<string, number> = {}
    for (const g of allLeadStatuses) pipelineCounts[g.status] = g._count

    const briefing = await getBriefing(dayStart, now)

    const dueToday = todos.filter((t) => t.dueAt && t.dueAt >= dayStart && t.dueAt < new Date(dayStart.getTime() + 86400000))
    const overdue = todos.filter((t) => t.dueAt && t.dueAt < dayStart)
    const monthRevenue = finance.filter((f) => f.kind === 'revenue').reduce((a, f) => a + f.amount, 0)

    return NextResponse.json({
      userName: settings.userName,
      briefing,
      runningTasks: runningTasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        createdAt: t.createdAt,
      })),
      today: {
        dueTodos: dueToday.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt, priority: t.priority, projectName: t.project?.name ?? null })),
        overdueCount: overdue.length,
        overdue: overdue.slice(0, 5).map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt })),
        tasksToday: recentTasks.filter((t) => t.createdAt >= dayStart).length,
        draftsAwaiting: drafts.length,
        drafts: drafts.slice(0, 5).map((d) => ({ id: d.id, channel: d.channel, leadName: d.lead?.name ?? null, subject: d.subject })),
      },
      pipeline: {
        counts: pipelineCounts,
        total: Object.values(pipelineCounts).reduce((a, n) => a + n, 0),
        won: pipelineCounts['Won'] ?? 0,
      },
      recentLeads: leads.map((l) => ({ id: l.id, name: l.name, score: l.score, status: l.status, industry: l.industry })),
      recentTasks: recentTasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        summary: t.summary,
        createdAt: t.createdAt,
        stepCount: t.steps.length,
        doneSteps: t.steps.filter((s) => s.status === 'done').length,
      })),
      recentActivity: activities.map((a) => ({ id: a.id, kind: a.kind, title: a.title, createdAt: a.createdAt })),
      recentReports: reports.map((r) => ({ id: r.id, title: r.title, createdAt: r.createdAt })),
      projects: projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
      lessons: lessons.map((l) => ({ id: l.id, title: l.title, createdAt: l.createdAt })),
      monthRevenue,
    })
  } catch (e) {
    console.error('[api/dashboard]', e)
    return NextResponse.json({ userName: '', briefing: { latest: null, builtToday: false, dueNow: false }, runningTasks: [], today: { dueTodos: [], overdueCount: 0, overdue: [], tasksToday: 0, draftsAwaiting: 0, drafts: [] }, pipeline: { counts: {}, total: 0, won: 0 }, recentLeads: [], recentTasks: [], recentActivity: [], recentReports: [], projects: [], lessons: [], monthRevenue: 0 })
  }
}
