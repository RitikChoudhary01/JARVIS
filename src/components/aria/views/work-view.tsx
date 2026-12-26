'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, MessageCircle, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { TaskCard } from '../task-card'
import type { Space } from '../shell'
import { WorkMonitor } from './work-monitor'
import { TERMINAL_TASK_STATUSES, type AutomationItem, type TaskState } from '../types'

interface Props {
  onGo: (space: Space) => void
}

type Filter = 'active' | 'paused' | 'completed' | 'failed' | 'all'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'paused', label: 'Paused' },
  { key: 'completed', label: 'Completed' },
  { key: 'failed', label: 'Failed' },
  { key: 'all', label: 'All' },
]

function relTime(iso: string | null): string {
  if (!iso) return 'never yet'
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function duration(startedAt?: string | null, endedAt?: string | null): string {
  if (!startedAt) return ''
  const end = endedAt ? new Date(endedAt).getTime() : Date.now()
  const s = Math.max(0, Math.round((end - new Date(startedAt).getTime()) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

/** Her work - the multitasking dashboard: what's running, what's queued,
 *  what finished, every task controllable while it runs. */
export function WorkView({ onGo }: Props) {
  const [tasks, setTasks] = useState<TaskState[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [automations, setAutomations] = useState<AutomationItem[] | null>(null)
  const [confirmBusy, setConfirmBusy] = useState<string | null>(null)
  const [controlBusy, setControlBusy] = useState<string | null>(null)
  const [toggling, setToggling] = useState<string | null>(null)
  const [runningKey, setRunningKey] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('active')

  const runNow = async (a: AutomationItem) => {
    if (runningKey) return
    setRunningKey(a.key)
    try {
      await fetch('/api/automations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: a.key }),
      }).catch(() => null)
      await loadAutomations()
    } finally {
      setRunningKey(null)
    }
  }

  const loadTasks = useCallback(async () => {
    const res = await fetch('/api/tasks').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data && Array.isArray(data.tasks)) {
      setTasks(data.tasks as TaskState[])
      setCounts(data.counts ?? null)
    }
  }, [])

  const loadAutomations = useCallback(async () => {
    const res = await fetch('/api/automations').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data && Array.isArray(data.automations)) setAutomations(data.automations as AutomationItem[])
  }, [])

  useEffect(() => {
    void loadTasks()
    void loadAutomations()
  }, [loadTasks, loadAutomations])

  /* live while she works */
  useEffect(() => {
    const anyLive = (tasks ?? []).some((t) => !TERMINAL_TASK_STATUSES.includes(t.status) && t.status !== 'paused')
    if (!anyLive) return
    const iv = setInterval(() => void loadTasks(), 2500)
    return () => clearInterval(iv)
  }, [tasks, loadTasks])

  const confirm = async (taskId: string, approve: boolean) => {
    setConfirmBusy(taskId)
    try {
      await fetch(`/api/tasks/${taskId}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approve }),
      }).catch(() => undefined)
      await loadTasks()
    } finally {
      setConfirmBusy(null)
    }
  }

  const control = async (taskId: string, action: 'pause' | 'resume' | 'cancel') => {
    setControlBusy(taskId)
    try {
      await fetch(`/api/tasks/${taskId}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      }).catch(() => undefined)
      await loadTasks()
    } finally {
      setControlBusy(null)
    }
  }

  const toggle = async (a: AutomationItem, enabled: boolean) => {
    setToggling(a.key)
    setAutomations((prev) => prev?.map((x) => (x.key === a.key ? { ...x, enabled } : x)) ?? prev)
    try {
      await fetch('/api/automations', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: a.key, enabled }),
      }).catch(() => undefined)
    } finally {
      setToggling(null)
    }
  }

  const all = tasks ?? []
  const byFilter: Record<Filter, TaskState[]> = {
    active: all.filter((t) => ['running', 'awaiting_confirmation', 'pausing', 'cancelling', 'queued'].includes(t.status)),
    paused: all.filter((t) => t.status === 'paused'),
    completed: all.filter((t) => t.status === 'completed'),
    failed: all.filter((t) => t.status === 'failed'),
    all,
  }
  const live = byFilter.active
  const shown = filter === 'active' ? [...live].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)) : byFilter[filter].slice(0, 25)

  return (
    <ScrollArea className="aria-scroll min-h-0 flex-1">
      <div className="aria-view-in mx-auto w-full max-w-3xl px-4 pb-10 pt-8 sm:px-6 sm:pt-12">
        {/* masthead */}
        <header>
          <p className="aria-overline">delegated work</p>
          <h1 className="aria-masthead mt-2 text-[2rem] leading-[1.1] text-[#f5f2eb] sm:text-[2.4rem]">She carries the load.</h1>
          <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-muted-foreground">
            Hand her anything — research, documents to make sense of, the work you&apos;d rather not
            carry. Independent steps run in parallel; everything is pausable, resumable and honest
            about what was proven.
          </p>
        </header>

        {/* ---------------- right now (the quiet monitor) ---------------- */}
        <WorkMonitor onGo={onGo} />

        {/* ---------------- the task board ---------------- */}
        <section className="mt-10" aria-label="Task board">
          <div className="flex flex-wrap items-center gap-2">
            <p className="aria-overline mr-auto">the board</p>
            {counts && (
              <span className="font-mono text-[11px] text-sky-300/80">
                {counts.active} active · {counts.paused} paused · {counts.completed} done · {counts.failed} failed
              </span>
            )}
          </div>
          <div className="aria-rule mt-3" />

          {/* filters */}
          <div className="mt-4 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Task filters">
            {FILTERS.map((f) => {
              const n = byFilter[f.key].length
              const on = filter === f.key
              return (
                <button
                  key={f.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setFilter(f.key)}
                  className={cn(
                    'aria-press shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-all duration-200',
                    on
                      ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                      : 'border-white/[0.08] bg-[#111114]/70 text-muted-foreground hover:border-amber-500/30 hover:text-[#f5f2eb]',
                  )}
                >
                  {f.label}
                  {n > 0 && <span className="ml-1.5 font-mono text-[10.5px] text-sky-300/80">{n}</span>}
                </button>
              )
            })}
          </div>

          <div className="mt-4 space-y-4">
            {tasks === null ? (
              <div className="space-y-3">
                <Skeleton className="h-28 w-full rounded-2xl bg-white/[0.05]" />
                <Skeleton className="h-28 w-full rounded-2xl bg-white/[0.05]" />
              </div>
            ) : shown.length === 0 ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 px-6 py-10 text-center">
                <p className="aria-masthead text-[17px] text-[#f5f2eb]">
                  {filter === 'active' ? 'Nothing on her plate right now' : `No ${filter} tasks`}
                </p>
                <p className="max-w-[280px] text-[12.5px] leading-relaxed text-muted-foreground">
                  {filter === 'active'
                    ? "She's caught up. Hand her something — research, a report, anything you'd rather not carry yourself."
                    : 'This board keeps every job she has run, with its receipts.'}
                </p>
                {filter === 'active' && (
                  <Button
                    size="sm"
                    className="mt-1 h-9 gap-1.5 rounded-xl bg-amber-500 px-4 text-zinc-950 hover:bg-amber-400"
                    onClick={() => onGo('talk')}
                  >
                    <MessageCircle className="h-4 w-4" />
                    Hand her something
                  </Button>
                )}
              </div>
            ) : (
              shown.map((t) => (
                <div key={t.id} className="flex flex-col gap-1">
                  <TaskCard
                    task={t}
                    flat
                    onConfirm={(approve) => void confirm(t.id, approve)}
                    confirmBusy={confirmBusy === t.id}
                    onControl={(action) => void control(t.id, action)}
                    controlBusy={controlBusy === t.id}
                    defaultExpanded={t.status === 'awaiting_confirmation'}
                  />
                  <p className="pl-1 font-mono text-[10.5px] text-muted-foreground/75">
                    {t.startedAt ? `started ${relTime(t.startedAt)}` : 'not started yet'}
                    {t.startedAt ? ` · ${duration(t.startedAt, t.endedAt)}` : ''}
                    {(t.priority ?? 0) > 0 ? ` · priority ${t.priority}` : ''}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* ---------------- her routine ---------------- */}
        <section className="mt-12" aria-label="Her routine">
          <p className="aria-overline">the routine she keeps</p>
          <div className="aria-rule mt-3" />
          <div className="mt-3 space-y-1">
            {automations === null ? (
              <div className="space-y-2 pt-1">
                <Skeleton className="h-14 w-full rounded-xl bg-white/[0.05]" />
                <Skeleton className="h-14 w-full rounded-xl bg-white/[0.05]" />
                <Skeleton className="h-14 w-full rounded-xl bg-white/[0.05]" />
              </div>
            ) : automations.length === 0 ? (
              <div className="rounded-xl border border-white/[0.06] bg-[#111114]/40 px-4 py-6 text-center">
                <p className="text-[12.5px] text-muted-foreground">
                  No desktop routines scheduled yet. Ask Aria to set up a routine (e.g. &ldquo;Every morning at 10 clean up my Downloads&rdquo;).
                </p>
              </div>
            ) : (
              automations.map((a) => (
                <div
                  key={a.id}
                  className="aria-press flex items-center gap-4 rounded-xl px-3 py-3 transition-colors duration-200 hover:bg-[#111114]/80"
                >
                  <span
                    className={
                      'h-2 w-2 shrink-0 rounded-full ' +
                      (a.enabled ? 'bg-emerald-400 shadow-[0_0_8px] shadow-emerald-400/60' : 'bg-muted-foreground/30')
                    }
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-medium leading-snug text-[#f5f2eb]">{a.name}</p>
                    <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                      {a.schedule.replace(' (when the app is open)', '')} · last ran {relTime(a.lastRunAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={runningKey === a.key}
                      onClick={() => void runNow(a)}
                      className="h-8 w-8 rounded-lg p-0 text-muted-foreground hover:bg-white/[0.06] hover:text-amber-300"
                      title={`Run ${a.name} now`}
                      aria-label={`Run ${a.name} now`}
                    >
                      {runningKey === a.key ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current" />
                      )}
                    </Button>
                    <Switch
                      checked={a.enabled}
                      disabled={toggling === a.key}
                      onCheckedChange={(v) => void toggle(a, v)}
                      aria-label={`${a.enabled ? 'Pause' : 'Resume'} ${a.name}`}
                    />
                  </div>
                </div>
              ))
            )}
            <p className="px-3 pt-2 text-[11px] leading-relaxed text-muted-foreground/70">
              She runs these on her own whenever the app is open — and leaves a note about what turned up.
              Want one changed? Just tell her.
            </p>
          </div>
        </section>
      </div>
    </ScrollArea>
  )
}
