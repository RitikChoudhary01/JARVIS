'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  BarChart3,
  Bot,
  CalendarClock,
  ChevronRight,
  Cpu,
  FileText,
  GraduationCap,
  Loader2,
  Mic,
  NotebookPen,
  Plus,
  Send,
  Sparkles,
  Sunrise,
  Telescope,
  Users,
  Workflow,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import type { DashboardData, NudgeItem, View } from '../types'

interface Props {
  onNavigate: (view: View) => void
  onCommand: (text: string) => void
  onMic?: () => void
  recording?: boolean
  nudges?: NudgeItem[]
  onOpenReports?: () => void
  modelName?: string
}

function greeting(d: Date): string {
  const h = d.getHours()
  if (h < 5) return 'Still up'
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

function fmtAgoBrief(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function HomeView({
  onNavigate,
  onCommand,
  onMic,
  recording,
  nudges,
  onOpenReports,
  modelName = 'gpt-4.1-mini',
}: Props) {
  const { toast } = useToast()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [online, setOnline] = useState(true)
  const [command, setCommand] = useState('')
  const [buildingBriefing, setBuildingBriefing] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [savingNote, setSavingNote] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/dashboard').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    if (res?.ok && json) {
      setData(json)
      setOnline(true)
    } else {
      setOnline(false)
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
    const iv = setInterval(() => void load(), 20000)
    return () => clearInterval(iv)
  }, [load])

  const submit = () => {
    const t = command.trim()
    if (!t) return
    setCommand('')
    onCommand(t)
  }

  const saveQuickNote = async () => {
    const title = noteText.trim()
    if (!title || savingNote) return
    setSavingNote(true)
    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          dueAt: new Date().toISOString(),
          priority: 'medium',
        }),
      }).catch(() => null)
      if (res?.ok) {
        setNoteText('')
        setNoteOpen(false)
        toast({ title: 'Quick note saved', description: 'Added to today\u2019s tasks & reminders.' })
        await load()
      } else {
        toast({ title: 'Could not save note', description: 'Try again in a moment.' })
      }
    } finally {
      setSavingNote(false)
    }
  }

  const buildBriefing = async () => {
    if (buildingBriefing) return
    setBuildingBriefing(true)
    try {
      const res = await fetch('/api/automations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: 'morning_report' }),
      }).catch(() => null)
      const json = res ? await res.json().catch(() => null) : null
      if (res?.ok && json?.ok) {
        toast({ title: 'Morning briefing built', description: json.message ?? 'Written from your real data - todos, pipeline, follow-ups.' })
        await load()
      } else {
        toast({ title: 'Could not build the briefing', description: json?.error ?? 'Try again in a moment.' })
      }
    } finally {
      setBuildingBriefing(false)
    }
  }

  if (loading || !data) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-4 p-4 sm:p-6">
        <Skeleton className="h-8 w-64 bg-white/[0.06]" />
        <Skeleton className="h-32 w-full rounded-2xl bg-white/[0.05]" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-24 rounded-xl bg-white/[0.05]" />
          <Skeleton className="h-24 rounded-xl bg-white/[0.05]" />
          <Skeleton className="h-24 rounded-xl bg-white/[0.05]" />
          <Skeleton className="h-24 rounded-xl bg-white/[0.05]" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-56 rounded-2xl bg-white/[0.05]" />
          <Skeleton className="h-56 rounded-2xl bg-white/[0.05]" />
        </div>
      </div>
    )
  }

  const name = data.userName || 'friend'
  const now = new Date()
  const bLatest = data.briefing?.latest ?? null
  const bBuiltToday = Boolean(data.briefing?.builtToday)
  const bDueNow = Boolean(data.briefing?.dueNow)

  return (
    <ScrollArea className="aria-scroll h-full">
      <div className="mx-auto w-full max-w-5xl space-y-5 p-4 pb-10 sm:p-6">
        {/* greeting + Aria status + command center */}
        <section className="aria-hero rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-5 transition-all duration-200 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground">
              {now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}
            </p>
            {/* Aria status indicator */}
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium',
                  online
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300',
                )}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    online ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400',
                  )}
                  aria-hidden
                />
                {online ? 'Aria Online' : 'Reconnecting'}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 font-mono text-[11px] text-sky-300">
                <Cpu className="h-3 w-3" />
                {modelName}
              </span>
            </div>
          </div>

          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#f5f2eb] sm:text-3xl">
            {greeting(now)}, <span className="aria-gradient-text">{name}</span>.
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Tell me what you want - I&apos;ll figure out how to do it.
          </p>

          {/* Primary Quick Actions */}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => (onMic ? onMic() : onNavigate('chat'))}
              className="h-9 gap-1.5 rounded-xl bg-amber-500 text-zinc-950 transition-all duration-200 hover:bg-amber-400"
            >
              <Mic className="h-3.5 w-3.5" />
              Start voice
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onNavigate('research')}
              className="h-9 gap-1.5 rounded-xl border-sky-500/30 bg-sky-500/10 text-sky-300 transition-all duration-200 hover:border-sky-400/50 hover:bg-sky-500/20 hover:text-sky-200"
            >
              <Telescope className="h-3.5 w-3.5" />
              New research
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setNoteOpen((v) => !v)}
              className={cn(
                'h-9 gap-1.5 rounded-xl border-white/10 transition-all duration-200 hover:border-amber-500/40',
                noteOpen && 'border-amber-500/40 bg-amber-500/10 text-amber-300',
              )}
            >
              <NotebookPen className="h-3.5 w-3.5" />
              Quick note
            </Button>
          </div>

          {noteOpen && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-[#0a0a0a]/80 p-2 transition-all duration-200">
              <Input
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void saveQuickNote()}
                placeholder="Write a quick reminder or note for today…"
                className="h-9 flex-1 border-0 bg-transparent text-[13px] shadow-none focus-visible:ring-0"
                aria-label="Quick note"
                autoFocus
              />
              <Button
                size="sm"
                onClick={() => void saveQuickNote()}
                disabled={savingNote || !noteText.trim()}
                className="h-8 rounded-lg bg-amber-500 text-zinc-950 hover:bg-amber-400"
              >
                {savingNote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setNoteOpen(false)}
                className="h-8 w-8 text-muted-foreground"
                aria-label="Close quick note"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}

          <div className="mt-4 flex items-center gap-2">
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
              placeholder='Try: "Find 20 dental clinics in Texas that need an AI receptionist"'
              className="h-11 flex-1 rounded-xl border-white/10 bg-[#0a0a0a]/80 text-[14px]"
              aria-label="Ask Aria anything"
            />
            {onMic && (
              <Button
                variant={recording ? 'destructive' : 'outline'}
                size="icon"
                className={cn('h-11 w-11 shrink-0 rounded-xl border-white/10', recording && 'aria-recording')}
                onClick={onMic}
                aria-label="Speak to Aria"
              >
                {recording ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4 text-amber-400" />}
              </Button>
            )}
            <Button
              size="icon"
              className="h-11 w-11 shrink-0 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400"
              onClick={submit}
              aria-label="Send"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {[
              'Find potential clients for my AI services',
              'Prepare my daily report',
              'Teach me AI agents today',
              'Check my follow-ups',
            ].map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => onCommand(q)}
                className="rounded-full border border-white/[0.08] bg-[#0a0a0a]/70 px-3 py-1.5 text-[12px] text-muted-foreground transition-all duration-200 hover:border-amber-500/40 hover:text-[#f5f2eb]"
              >
                {q}
              </button>
            ))}
          </div>
        </section>

        {/* today's overview */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <OverviewTile
            icon={<Users className="h-4 w-4 text-sky-400" />}
            label="Leads in CRM"
            value={data.pipeline.total}
            hint={`${data.pipeline.won} won`}
            onClick={() => onNavigate('crm')}
          />
          <OverviewTile
            icon={<CalendarClock className="h-4 w-4 text-amber-400" />}
            label="Due today"
            value={data.today.dueTodos.length}
            hint={data.today.overdueCount > 0 ? `${data.today.overdueCount} overdue` : 'on track'}
            alert={data.today.overdueCount > 0}
            onClick={() => onNavigate('projects')}
          />
          <OverviewTile
            icon={<Bot className="h-4 w-4 text-amber-400" />}
            label="Tasks running"
            value={data.runningTasks.length}
            hint={data.today.tasksToday > 0 ? `${data.today.tasksToday} today` : 'idle'}
            onClick={() => onNavigate('tasks')}
          />
          <OverviewTile
            icon={<Send className="h-4 w-4 text-sky-400" />}
            label="Drafts to review"
            value={data.today.draftsAwaiting}
            hint={data.today.draftsAwaiting > 0 ? 'awaiting approval' : 'all clear'}
            alert={data.today.draftsAwaiting > 0}
            onClick={() => onNavigate('outreach')}
          />
        </section>

        {/* today's briefing - written by scheduled autonomy */}
        <section>
          <Card className="overflow-hidden border-amber-500/25 bg-gradient-to-br from-amber-500/[0.07] via-[#111114]/90 to-[#111114]/70">
            <CardContent className="space-y-3.5 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                    <Sunrise className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[15px] font-semibold leading-tight text-[#f5f2eb]">Today&apos;s briefing</h2>
                      {bBuiltToday && (
                        <Badge variant="outline" className="border-0 bg-emerald-500/15 px-2 text-[10px] text-emerald-300">
                          built today
                        </Badge>
                      )}
                      {!bBuiltToday && bDueNow && (
                        <Badge variant="outline" className="border-0 bg-amber-500/15 px-2 text-[10px] text-amber-300">
                          due now
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                      {bBuiltToday && bLatest
                        ? `Built this morning at ${new Date(bLatest.createdAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} - straight from your real data`
                        : bLatest
                          ? `Last built ${fmtAgoBrief(bLatest.createdAt)} - a fresh one writes itself every morning at 8:00`
                          : 'Every morning at 8:00 - your todos, pipeline and follow-ups, assembled on their own'}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {bLatest && onOpenReports && (
                    <Button variant="outline" size="sm" className="h-8 rounded-xl border-white/10 text-xs" onClick={onOpenReports}>
                      Read full
                    </Button>
                  )}
                  {!bBuiltToday && (
                    <Button
                      size="sm"
                      className="h-8 gap-1.5 rounded-xl bg-amber-500 text-xs text-zinc-950 hover:bg-amber-400"
                      onClick={() => void buildBriefing()}
                      disabled={buildingBriefing}
                    >
                      {buildingBriefing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {buildingBriefing ? 'Building…' : bDueNow ? 'Build it now' : 'Build one now'}
                    </Button>
                  )}
                </div>
              </div>

              {bLatest && bLatest.bullets.length > 0 && (
                <div className="grid gap-x-6 gap-y-0 sm:grid-cols-2">
                  {bLatest.bullets.map((b, i) => {
                    const idx = b.indexOf(':')
                    const label = idx > 0 ? b.slice(0, idx) : b
                    const value = idx > 0 ? b.slice(idx + 1).trim() : ''
                    return (
                      <div key={i} className="flex items-baseline justify-between gap-3 border-b border-white/[0.06] py-1.5 text-[12.5px] last:border-0 [&:nth-last-child(2)]:border-0">
                        <span className="min-w-0 truncate text-muted-foreground">{label}</span>
                        <span className="shrink-0 font-medium tabular-nums text-sky-300">{value}</span>
                      </div>
                    )
                  })}
                </div>
              )}

              {bLatest && bLatest.ariaNote && (
                <p className="rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
                  <span className="font-medium text-amber-400">Aria — </span>
                  {bLatest.ariaNote}
                </p>
              )}

              {!bLatest && (
                <p className="rounded-xl border border-dashed border-white/10 px-3.5 py-3 text-[12.5px] leading-relaxed text-muted-foreground">
                  No briefing yet. Nothing is invented here - it gets written from your todos, pipeline, drafts and
                  research the moment you build it, and every morning after that.
                </p>
              )}
            </CardContent>
          </Card>
        </section>

        {/* Aria noticed - proactive nudges */}
        {(nudges ?? []).length > 0 && (
          <section className="space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f5f2eb]">
              <Sparkles className="h-4 w-4 text-amber-400" />
              Aria noticed
              <span className="text-[11px] font-normal text-muted-foreground">- handled before you had to ask</span>
            </h2>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {(nudges ?? []).slice(0, 4).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => n.actionView && onNavigate(n.actionView as View)}
                  className={cn(
                    'flex items-start gap-3 rounded-xl border bg-[#111114]/80 p-3.5 text-left transition-colors duration-200 hover:border-amber-500/40',
                    n.severity === 'urgent'
                      ? 'border-red-500/30'
                      : n.severity === 'attention'
                        ? 'border-amber-500/30'
                        : 'border-white/[0.08]',
                  )}
                >
                  <span
                    className={cn(
                      'mt-1 h-2 w-2 shrink-0 rounded-full',
                      n.severity === 'urgent'
                        ? 'bg-red-500'
                        : n.severity === 'attention'
                          ? 'bg-amber-400'
                          : 'bg-sky-400/70',
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{n.title}</span>
                    {n.detail && (
                      <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{n.detail}</span>
                    )}
                  </span>
                  {n.actionView && (
                    <span className="shrink-0 text-[10.5px] font-medium text-amber-400">
                      {n.actionLabel ?? 'Open'} →
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="grid gap-4 lg:grid-cols-2">
          {/* active work */}
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                <Bot className="h-4 w-4 text-amber-400" /> Live &amp; recent work
              </CardTitle>
              <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground" onClick={() => onNavigate('tasks')}>
                Task center <ChevronRight className="h-3 w-3" />
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {data.runningTasks.length === 0 && data.recentTasks.length === 0 && (
                <Empty
                  icon={<Sparkles className="h-4 w-4" />}
                  text='Nothing running. Ask me for research, reports or lead generation.'
                />
              )}
              {data.runningTasks.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onNavigate('tasks')}
                  className="flex w-full items-center gap-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-3 text-left transition-colors duration-200 hover:border-amber-400/50"
                >
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-70" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{t.title}</span>
                    <span className="text-[11px] text-amber-300/80">working on it now</span>
                  </span>
                </button>
              ))}
              {data.recentTasks
                .filter((t) => !data.runningTasks.some((r) => r.id === t.id))
                .slice(0, 4)
                .map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onNavigate('tasks')}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 p-3 text-left transition-colors duration-200 hover:border-amber-500/35"
                  >
                    <Badge
                      variant="outline"
                      className={cn(
                        'h-auto shrink-0 border-0 px-2 text-[10px]',
                        t.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : t.status === 'failed'
                            ? 'bg-red-500/15 text-red-300'
                            : 'bg-white/[0.06] text-muted-foreground',
                      )}
                    >
                      {t.status}
                    </Badge>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{t.title}</span>
                      {t.summary && <span className="line-clamp-1 text-[11px] text-muted-foreground">{t.summary}</span>}
                    </span>
                    <span className="hidden font-mono text-[11px] text-sky-300/80 sm:block">
                      {t.doneSteps}/{t.stepCount}
                    </span>
                  </button>
                ))}
            </CardContent>
          </Card>

          {/* today's tasks & reminders at a glance */}
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                <CalendarClock className="h-4 w-4 text-sky-400" /> Today&apos;s tasks &amp; reminders
              </CardTitle>
              <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground" onClick={() => onNavigate('projects')}>
                Planner <ChevronRight className="h-3 w-3" />
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {data.today.dueTodos.length === 0 && data.today.overdueCount === 0 && (
                <Empty icon={<CalendarClock className="h-4 w-4" />} text="No todos due today. Use Quick note above to capture a reminder." />
              )}
              {data.today.overdue.map((t) => (
                <TodoRow key={t.id} title={t.title} meta="overdue" tone="alert" onNavigate={() => onNavigate('projects')} />
              ))}
              {data.today.dueTodos.slice(0, 6).map((t) => (
                <TodoRow
                  key={t.id}
                  title={t.title}
                  meta={[t.priority !== 'medium' ? t.priority : '', t.projectName ?? ''].filter(Boolean).join(' - ') || 'today'}
                  tone={t.priority === 'high' ? 'alert' : 'normal'}
                  onNavigate={() => onNavigate('projects')}
                />
              ))}
              {data.today.drafts.length > 0 && (
                <div className="pt-1">
                  <p className="pb-1.5 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/60">
                    Follow-ups waiting
                  </p>
                  {data.today.drafts.slice(0, 3).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => onNavigate('outreach')}
                      className="flex w-full items-center gap-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.05] p-3 text-left transition-colors duration-200 hover:border-amber-500/40"
                    >
                      <Send className="h-4 w-4 shrink-0 text-amber-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">
                          {d.leadName ?? 'New prospect'}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {d.channel} draft - needs your approval
                        </span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          {/* pipeline summary */}
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                <BarChart3 className="h-4 w-4 text-sky-400" /> Pipeline
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.pipeline.total === 0 ? (
                <Empty icon={<Users className="h-4 w-4" />} text="No leads yet. Tell me who to find and I'll research them." cta="Find clients" onCta={() => onNavigate('research')} />
              ) : (
                <div className="space-y-1.5">
                  {Object.entries(data.pipeline.counts)
                    .filter(([, n]) => n > 0)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 6)
                    .map(([status, count]) => (
                      <div key={status} className="flex items-center gap-2 text-[13px]">
                        <span className="w-32 truncate text-muted-foreground">{status}</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-sky-500 to-sky-300"
                            style={{ width: `${Math.max(4, Math.round((count / data.pipeline.total) * 100))}%` }}
                          />
                        </div>
                        <span className="w-6 text-right font-mono tabular-nums text-sky-300">{count}</span>
                      </div>
                    ))}
                  {data.monthRevenue > 0 && (
                    <p className="pt-2 text-[12px] text-muted-foreground">
                      Revenue this month: <span className="font-semibold text-emerald-300">₹{data.monthRevenue.toLocaleString()}</span>
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* recent leads / projects */}
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                {data.recentLeads.length > 0 ? <Users className="h-4 w-4 text-sky-400" /> : <Workflow className="h-4 w-4 text-amber-400" />}
                {data.recentLeads.length > 0 ? 'Latest leads' : 'Projects'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {data.recentLeads.length === 0 && data.projects.length === 0 && (
                <Empty icon={<Workflow className="h-4 w-4" />} text="Nothing here yet." cta="Add a project" onCta={() => onNavigate('projects')} />
              )}
              {data.recentLeads.length > 0
                ? data.recentLeads.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => onNavigate('crm')}
                      className="flex w-full items-center gap-2 rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 p-2.5 text-left transition-colors duration-200 hover:border-sky-500/40"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{l.name}</span>
                        <span className="text-[11px] text-muted-foreground">{l.industry ?? l.status}</span>
                      </span>
                      <Badge variant="outline" className="shrink-0 border-0 bg-sky-500/15 font-mono text-[11px] text-sky-300">
                        {l.score}
                      </Badge>
                    </button>
                  ))
                : data.projects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onNavigate('projects')}
                      className="flex w-full items-center gap-2 rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 p-2.5 text-left transition-colors duration-200 hover:border-amber-500/40"
                    >
                      <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400/80" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#f5f2eb]">{p.name}</span>
                      <span className="text-[11px] text-muted-foreground">{p.status}</span>
                    </button>
                  ))}
            </CardContent>
          </Card>

          {/* activity feed */}
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                <FileText className="h-4 w-4 text-sky-400" /> Activity
              </CardTitle>
            </CardHeader>
            <CardContent>
              {data.recentActivity.length === 0 ? (
                <Empty icon={<Sparkles className="h-4 w-4" />} text="Your history will appear here." />
              ) : (
                <div className="space-y-2.5">
                  {data.recentActivity.slice(0, 8).map((a) => (
                    <div key={a.id} className="flex gap-2.5">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400/70" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] leading-tight text-[#f5f2eb]">{a.title}</p>
                        <p className="text-[10.5px] text-muted-foreground">
                          {a.kind} - {new Date(a.createdAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* quick access row */}
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <QuickLink icon={<GraduationCap className="h-4 w-4" />} label="Keep learning" sub={data.lessons[0]?.title ?? 'pick a subject'} onClick={() => onNavigate('learning')} />
          <QuickLink icon={<FileText className="h-4 w-4" />} label="Reports" sub={data.recentReports[0]?.title ?? 'generated by Aria'} onClick={() => onNavigate('research')} />
          <QuickLink icon={<Bot className="h-4 w-4" />} label="Routines" sub="desktop automations" onClick={() => onNavigate('work')} />
          <QuickLink icon={<Plus className="h-4 w-4" />} label="New chat" sub="talk to me" onClick={() => onNavigate('chat')} />
        </section>
      </div>
    </ScrollArea>
  )
}

function OverviewTile(props: {
  icon: React.ReactNode
  label: string
  value: number
  hint: string
  alert?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className={cn(
        'flex items-center gap-3 rounded-xl border border-white/[0.08] bg-[#111114]/85 p-3.5 text-left transition-all duration-200 hover:border-amber-500/40',
        props.alert && 'border-amber-500/35',
      )}
    >
      <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.05]', props.alert && 'bg-amber-500/15')}>
        {props.icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] text-muted-foreground">{props.label}</span>
        <span className="block text-[17px] font-semibold leading-tight tabular-nums text-[#f5f2eb]">{props.value}</span>
      </span>
      <span className="ml-auto hidden max-w-[30%] truncate text-[10.5px] text-muted-foreground sm:block">{props.hint}</span>
    </button>
  )
}

function TodoRow(props: { title: string; meta: string; tone: 'normal' | 'alert'; onNavigate: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onNavigate}
      className="flex w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 p-3 text-left transition-colors duration-200 hover:border-amber-500/35"
    >
      <span className={cn('h-2 w-2 shrink-0 rounded-full', props.tone === 'alert' ? 'bg-amber-400' : 'bg-sky-400')} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{props.title}</span>
        <span className="text-[11px] text-muted-foreground">{props.meta}</span>
      </span>
      <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  )
}

function QuickLink(props: { icon: React.ReactNode; label: string; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex items-center gap-3 rounded-xl border border-white/[0.08] bg-[#111114]/70 p-3 text-left transition-all duration-200 hover:border-amber-500/40 hover:bg-[#111114]"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
        {props.icon}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-[#f5f2eb]">{props.label}</span>
        <span className="block truncate text-[11px] text-muted-foreground">{props.sub}</span>
      </span>
    </button>
  )
}

function Empty(props: { icon: React.ReactNode; text: string; cta?: string; onCta?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 py-6 text-center">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.05] text-muted-foreground">{props.icon}</span>
      <p className="max-w-[260px] text-[12.5px] text-muted-foreground">{props.text}</p>
      {props.cta && props.onCta && (
        <Button variant="outline" size="sm" className="h-7 rounded-lg border-white/10 text-xs" onClick={props.onCta}>
          {props.cta}
        </Button>
      )}
    </div>
  )
}
