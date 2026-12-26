'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  CalendarClock,
  CornerDownRight,
  Cpu,
  Loader2,
  Mic,
  NotebookPen,
  Send,
  Sunrise,
  Telescope,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { Orb, type OrbState } from '../orb'
import type { Space } from '../shell'
import type { DashboardData } from '../types'

const FALLBACK_OPENERS = [
  'What does my day look like?',
  'Find me businesses that could use an AI voice agent',
  'How sure are you about what you found lately?',
]

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return 'You are up late'
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  if (h < 22) return 'Good evening'
  return 'A little late, huh'
}

function relTime(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 6) return `${h}h ago`
  const d = new Date(iso)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return fmtTime(iso)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return `yesterday, ${fmtTime(iso)}`
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function fmtMoney(n: number): string {
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(n)
}

/* what she says when the note is thin - stitched from what's real */
function letterFallback(d: DashboardData): string | null {
  const bits: string[] = []
  const done = d.today.tasksToday
  if (done > 0) bits.push(`I handled ${done} thing${done === 1 ? '' : 's'} for you`)
  if (d.today.draftsAwaiting > 0) bits.push(`there's ${d.today.draftsAwaiting === 1 ? 'a draft' : `${d.today.draftsAwaiting} drafts`} waiting for your OK`)
  if (d.pipeline.total > 0) bits.push(`${d.pipeline.total} lead${d.pipeline.total === 1 ? '' : 's'} in your care`)
  if (bits.length === 0) return null
  const head = bits.slice(0, -1).join(', ')
  return `${bits.length > 1 ? `${head} and ${bits[bits.length - 1]}` : bits[0]} — that's the shape of it so far. Ask me anything, or hand me something new.`
}

interface Props {
  orbState: OrbState
  statusText: string
  deviceConnected: boolean
  onAsk: (text: string) => void
  onGo: (space: Space) => void
  onLive?: () => void
  modelName?: string
}

/** Today - her letter, what she did, what today holds. Said like a person, not a dashboard. */
export function TodayView({
  orbState,
  statusText,
  deviceConnected,
  onAsk,
  onGo,
  onLive,
  modelName = 'gpt-4.1-mini',
}: Props) {
  const { toast } = useToast()
  const [data, setData] = useState<DashboardData | null>(null)
  const [online, setOnline] = useState(true)
  const [openers, setOpeners] = useState<string[]>(FALLBACK_OPENERS)
  const [handoff, setHandoff] = useState('')
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [savingNote, setSavingNote] = useState(false)
  const handoffRef = useRef<HTMLTextAreaElement>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/dashboard').catch(() => null)
    const body = res ? await res.json().catch(() => null) : null
    if (res?.ok && body) {
      setData(body as DashboardData)
      setOnline(true)
    } else {
      setOnline(false)
    }
  }, [])

  useEffect(() => {
    void load()
    const iv = setInterval(() => void load(), 60000)
    return () => clearInterval(iv)
  }, [load])

  useEffect(() => {
    let cancelled = false
    void fetch('/api/aria/suggestions')
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && Array.isArray(d.suggestions)) setOpeners(d.suggestions.slice(0, 3))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const handItOver = () => {
    const text = handoff.trim()
    if (!text) return
    setHandoff('')
    if (handoffRef.current) handoffRef.current.style.height = 'auto'
    onAsk(text)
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
        toast({ title: 'Quick note saved', description: 'Added to today\u2019s reminders.' })
        await load()
      } else {
        toast({ title: 'Could not save note', description: 'Try again in a moment.' })
      }
    } finally {
      setSavingNote(false)
    }
  }

  const name = data?.userName?.trim()
  const now = new Date()
  const dateLine = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
  const timeLine = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

  const letter = data?.briefing.latest?.ariaNote ?? (data ? letterFallback(data) : null)
  const stats: { num: string; label: string; hint: string }[] = []
  if (data) {
    if (data.today.tasksToday > 0)
      stats.push({ num: String(data.today.tasksToday), label: 'things she did today', hint: 'quietly' })
    if (data.pipeline.total > 0)
      stats.push({ num: String(data.pipeline.total), label: 'leads in your care', hint: 'kept warm' })
    if (data.today.draftsAwaiting > 0)
      stats.push({ num: String(data.today.draftsAwaiting), label: 'waiting on your OK', hint: 'when you can' })
    if (data.monthRevenue > 0)
      stats.push({ num: `\u20B9${fmtMoney(data.monthRevenue)}`, label: 'came in this month', hint: 'so far' })
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="aria-view-in mx-auto w-full max-w-[700px] px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
          {/* ---------------- masthead + status indicator ---------------- */}
          <header>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="aria-overline" suppressHydrationWarning>{dateLine}</p>
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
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
                  {online ? 'Online' : 'Offline'}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 font-mono text-[10.5px] text-sky-300">
                  <Cpu className="h-3 w-3" />
                  {modelName}
                </span>
              </div>
            </div>
            <h1 className="aria-masthead mt-2 text-[2.35rem] leading-[1.08] text-[#f5f2eb] sm:text-[2.75rem]" suppressHydrationWarning>
              {greeting()}
              {name ? `, ${name}` : ''}.
            </h1>
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-muted-foreground" suppressHydrationWarning>
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400',
                  orbState !== 'idle' && 'animate-pulse',
                )}
                aria-hidden
              />
              <span className="truncate">
                <span className="hidden md:inline">{statusText} · </span>
                {timeLine}
                {deviceConnected ? ' · with your laptop' : ''}
              </span>
            </div>

            {/* Quick action buttons */}
            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => (onLive ? onLive() : onGo('talk'))}
                className="h-9 gap-1.5 rounded-xl bg-amber-500 text-zinc-950 transition-all duration-200 hover:bg-amber-400"
              >
                <Mic className="h-3.5 w-3.5" />
                Start voice
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onGo('research')}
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
              <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-[#111114]/90 p-2 transition-all duration-200">
                <Input
                  value={noteText}
                  onChange={(e) => setNoteText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void saveQuickNote()}
                  placeholder="Jot down a reminder for today…"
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
          </header>

          {/* ---------------- today at a glance ---------------- */}
          <section className="mt-7" aria-label="Today at a glance">
            {data === null ? (
              <div className="grid grid-cols-3 gap-2.5">
                <Skeleton className="h-16 rounded-xl bg-white/[0.05]" />
                <Skeleton className="h-16 rounded-xl bg-white/[0.05]" />
                <Skeleton className="h-16 rounded-xl bg-white/[0.05]" />
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() => onGo('work')}
                  className="rounded-xl border border-white/[0.08] bg-[#111114]/80 px-3.5 py-3 text-left transition-all duration-200 hover:border-amber-500/40"
                >
                  <p className="text-[10.5px] uppercase tracking-wider text-muted-foreground">Running</p>
                  <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-amber-300">
                    {data.runningTasks.length}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onAsk('What do I have due today?')}
                  className="rounded-xl border border-white/[0.08] bg-[#111114]/80 px-3.5 py-3 text-left transition-all duration-200 hover:border-sky-500/40"
                >
                  <p className="text-[10.5px] uppercase tracking-wider text-muted-foreground">Due today</p>
                  <p className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-sky-300">
                    {data.today.dueTodos.length}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onAsk('What slipped past its day?')}
                  className="rounded-xl border border-white/[0.08] bg-[#111114]/80 px-3.5 py-3 text-left transition-all duration-200 hover:border-amber-500/40"
                >
                  <p className="text-[10.5px] uppercase tracking-wider text-muted-foreground">Overdue</p>
                  <p
                    className={cn(
                      'mt-0.5 font-mono text-lg font-semibold tabular-nums',
                      data.today.overdueCount > 0 ? 'text-amber-400' : 'text-[#f5f2eb]',
                    )}
                  >
                    {data.today.overdueCount}
                  </p>
                </button>
              </div>
            )}
          </section>

          {/* ---------------- her letter ---------------- */}
          <section className="mt-8" aria-label="Her note for today">
            <div className="aria-letter border-white/[0.08] bg-[#111114]/90 p-6 pt-7 sm:p-8">
              {data === null ? (
                <div className="space-y-3">
                  <Skeleton className="h-4 w-24 rounded-full bg-white/[0.06]" />
                  <Skeleton className="h-4 w-full rounded bg-white/[0.05]" />
                  <Skeleton className="h-4 w-[85%] rounded bg-white/[0.05]" />
                  <Skeleton className="h-4 w-[60%] rounded bg-white/[0.05]" />
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3">
                    <p className="aria-overline">her note for today</p>
                    {data.briefing.latest && (
                      <p className="text-[11px] leading-[1.4] text-muted-foreground">{relTime(data.briefing.latest.createdAt)}</p>
                    )}
                  </div>
                  {letter ? (
                    <div className="mt-4">
                      <p className="aria-letter-text text-[#f5f2eb]">{letter}</p>
                      <p
                        className="aria-masthead mt-4 text-right text-[15px] italic text-amber-400/90"
                        style={{ fontWeight: 480 }}
                      >
                        — Aria
                      </p>
                    </div>
                  ) : data.briefing.dueNow ? (
                    <div className="mt-4">
                      <p className="aria-letter-text text-[#f5f2eb]">
                        The day is going and I haven&apos;t put your note together yet — give me a moment and I will.
                      </p>
                      <Button
                        size="sm"
                        className="mt-4 h-9 gap-1.5 rounded-xl bg-amber-500 px-4 text-zinc-950 hover:bg-amber-400"
                        onClick={() => onAsk('Put together my morning note for today - the real one, from my actual data')}
                      >
                        <Sunrise className="h-4 w-4" />
                        Write it now
                      </Button>
                    </div>
                  ) : (
                    <p className="aria-letter-text mt-4 text-[#f5f2eb]">
                      Nothing stirring yet. When your day starts filling up, I&apos;ll be the first to tell you.
                    </p>
                  )}

                  {/* the quiet numbers */}
                  {stats.length > 0 && (
                    <div className="aria-stagger mt-6 grid auto-rows-fr grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {stats.map((s, i) => (
                        <button
                          key={i}
                          type="button"
                          className="aria-stat aria-press flex min-w-0 flex-col p-4 text-left"
                          onClick={() =>
                            onAsk(
                              i === 1
                                ? 'Walk me through my latest leads - which ones are worth my time?'
                                : i === 2
                                  ? 'What drafts are waiting for my OK?'
                                  : i === 3
                                    ? 'How is the money looking this month?'
                                    : 'What did you get done for me today?',
                            )
                          }
                        >
                          <p className="aria-stat-num text-sky-300">{s.num}</p>
                          <p className="mt-1.5 text-balance text-[11.5px] font-medium leading-snug text-muted-foreground">
                            {s.label}
                          </p>
                          <p className="mt-auto pt-1.5 text-[10.5px] leading-tight text-muted-foreground">{s.hint}</p>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>

          {/* ---------------- she's on it right now ---------------- */}
          {data && data.runningTasks.length > 0 && (
            <section className="mt-10" aria-label="What she is working on">
              <div className="flex items-center justify-between gap-3">
                <p className="aria-overline">she&apos;s on it right now</p>
                <button
                  type="button"
                  onClick={() => onGo('work')}
                  className="flex items-center gap-1 text-[11.5px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
                >
                  her work
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="aria-rule mt-3" />
              <div className="aria-stagger mt-3 space-y-1">
                {data.runningTasks.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onGo('work')}
                    className="aria-press flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-[#111114]/80"
                  >
                    <Orb size={20} state="working" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-[#f5f2eb]">{t.title}</span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-amber-300/80">
                        <span className="aria-dots" aria-hidden>
                          <span />
                          <span />
                          <span />
                        </span>
                        working on it
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* ---------------- what today holds ---------------- */}
          {data && (data.today.dueTodos.length > 0 || data.today.overdueCount > 0 || data.today.drafts.length > 0) && (
            <section className="mt-10" aria-label="What today holds">
              <p className="aria-overline flex items-center gap-2">
                <CalendarClock className="h-3.5 w-3.5 text-sky-400" />
                what today holds
              </p>
              <div className="aria-rule mt-3" />

              {data.today.overdueCount > 0 && (
                <button
                  type="button"
                  onClick={() => onAsk('What slipped past its day that I should catch up on?')}
                  className="aria-press mt-3 flex w-full items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-4 py-3 text-left"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                  <span className="min-w-0 flex-1 text-[13.5px] text-amber-200">
                    {data.today.overdueCount === 1
                      ? 'One thing slipped past its day'
                      : `${data.today.overdueCount} things slipped past their day`}
                    <span className="text-muted-foreground"> — she can tell you which</span>
                  </span>
                  <CornerDownRight className="h-4 w-4 shrink-0 text-amber-400" />
                </button>
              )}

              {data.today.dueTodos.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onAsk('What do I have coming up today?')}
                  className="aria-press mt-2 flex w-full items-center gap-3.5 rounded-xl px-2 py-2.5 text-left hover:bg-[#111114]/80"
                >
                  <span className="w-16 shrink-0 rounded-full border border-sky-500/25 bg-sky-500/10 py-1 text-center text-[10.5px] font-medium tabular-nums text-sky-300">
                    {t.dueAt ? fmtTime(t.dueAt) : 'today'}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[14px] text-[#f5f2eb]">{t.title}</span>
                  {t.projectName && (
                    <span className="hidden shrink-0 text-[11px] text-muted-foreground/70 sm:block">{t.projectName}</span>
                  )}
                </button>
              ))}

              {data.today.drafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onAsk('What drafts are waiting for my OK?')}
                  className="aria-press mt-2 flex w-full items-center gap-3.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-4 py-3 text-left"
                >
                  <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                  <span className="min-w-0 flex-1 text-[13.5px] text-[#f5f2eb]">
                    A {d.channel === 'email' ? 'letter' : 'note'} for {d.leadName ?? 'someone'} is drafted
                    <span className="text-muted-foreground"> — waiting for your OK</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-amber-500/15 px-3 py-1.5 text-[12px] font-medium text-amber-300">tell me</span>
                </button>
              ))}
            </section>
          )}

          {/* ---------------- while you were away ---------------- */}
          {data && data.recentActivity.length > 0 && (
            <section className="mt-10" aria-label="While you were away">
              <p className="aria-overline">while you were away</p>
              <div className="aria-rule mt-3" />
              <div className="mt-4 space-y-4">
                {data.recentActivity.slice(0, 8).map((a) => (
                  <div key={a.id} className="aria-tl-item">
                    <span className="aria-tl-dot" aria-hidden />
                    <p className="text-[13.5px] leading-snug text-[#f5f2eb]">
                      {a.title.endsWith('.') ? a.title.slice(0, -1) : a.title}
                      {a.detail && (
                        <span className="block line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">
                          {a.detail}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground/70">{relTime(a.createdAt)}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ---------------- what she found lately ---------------- */}
          {data && data.recentLeads.length > 0 && (
            <section className="mt-10" aria-label="What she found lately">
              <p className="aria-overline">what she found lately</p>
              <div className="aria-rule mt-3" />
              <div className="aria-stagger mt-2 space-y-0.5">
                {data.recentLeads.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => onAsk(`Tell me about ${l.name} - is it worth my time?`)}
                    className="aria-press flex w-full items-baseline gap-3 rounded-xl px-2 py-2.5 text-left hover:bg-[#111114]/80"
                  >
                    <span className="aria-masthead min-w-0 flex-1 truncate text-[15.5px] font-normal text-[#f5f2eb]">{l.name}</span>
                    <span className="hidden shrink-0 text-[11.5px] text-muted-foreground sm:block">
                      {l.industry ?? '—'}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums text-[12px] font-medium text-sky-300">{l.score}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onAsk('Walk me through my latest leads - which ones are worth my time?')}
                  className="aria-press mt-2 flex w-full items-center gap-1.5 rounded-xl px-2 py-2 text-[12px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
                >
                  all of them, properly
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </section>
          )}

          {/* ---------------- hand it to her ---------------- */}
          <section className="mt-10" aria-label="Hand it to her">
            <p className="aria-overline">hand it to her</p>
            <div className="mt-3 flex items-end gap-2 rounded-2xl border border-white/10 bg-[#111114]/85 p-2 shadow-sm backdrop-blur focus-within:border-amber-500/50 focus-within:ring-2 focus-within:ring-amber-500/15">
              <Textarea
                ref={handoffRef}
                value={handoff}
                onChange={(e) => {
                  setHandoff(e.target.value)
                  const el = e.target as HTMLTextAreaElement
                  el.style.height = 'auto'
                  el.style.height = Math.min(el.scrollHeight, 120) + 'px'
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    handItOver()
                  }
                }}
                rows={1}
                placeholder="Anything on your mind — she'll take it from here."
                className="max-h-[120px] min-h-[40px] flex-1 resize-none border-0 bg-transparent p-2 text-[14.5px] text-[#f5f2eb] shadow-none focus-visible:ring-0 dark:bg-transparent"
                aria-label="Hand something to Aria"
              />
              <Button
                type="button"
                size="icon"
                onClick={handItOver}
                disabled={!handoff.trim()}
                aria-label="Hand it to her"
                className="h-10 w-10 shrink-0 rounded-xl bg-amber-500 text-zinc-950 shadow-sm hover:bg-amber-400 disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {openers.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  onClick={() => onAsk(idea)}
                  className="aria-suggest-in flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#111114]/70 px-3.5 py-1.5 text-[12px] leading-snug text-muted-foreground backdrop-blur transition-all duration-200 hover:border-amber-500/40 hover:text-[#f5f2eb]"
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-gradient-to-br from-amber-400 to-sky-400" />
                  {idea}
                </button>
              ))}
            </div>
          </section>
        </div>
      </ScrollArea>
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[#0a0a0a] to-transparent md:hidden"
        aria-hidden
      />
    </div>
  )
}
