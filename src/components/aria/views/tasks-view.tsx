'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Bot, Loader2, RefreshCw, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { TaskCard } from '../task-card'
import { TERMINAL_TASK_STATUSES, type TaskState, type TaskStatus, type View } from '../types'

type FilterKey = 'running' | 'awaiting_confirmation' | 'completed' | 'failed' | 'all'

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'running', label: 'Running' },
  { key: 'awaiting_confirmation', label: 'Needs approval' },
  { key: 'completed', label: 'Completed' },
  { key: 'failed', label: 'Failed' },
  { key: 'all', label: 'All' },
]

interface Props {
  onNavigate?: (v: View) => void
}

function fmtDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const same = d.toDateString() === now.toDateString()
  return same
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function TasksView({ onNavigate }: Props) {
  const { toast } = useToast()
  const [tasks, setTasks] = useState<TaskState[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<FilterKey>('all')
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/tasks').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    const list: unknown = json?.tasks
    setTasks(Array.isArray(list) ? (list as TaskState[]) : [])
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /* poll every 2.5s while at least one task is still live */
  const hasActive = tasks?.some((t) => !TERMINAL_TASK_STATUSES.includes(t.status)) ?? true
  useEffect(() => {
    if (!hasActive) return
    const iv = setInterval(() => void load(), 2500)
    return () => clearInterval(iv)
  }, [hasActive, load])

  const counts = useMemo(() => {
    const by = (s: TaskStatus) => tasks?.filter((t) => t.status === s).length ?? 0
    return {
      running: by('running'),
      awaiting_confirmation: by('awaiting_confirmation'),
      completed: by('completed'),
      failed: by('failed'),
      all: tasks?.length ?? 0,
    }
  }, [tasks])

  const visible = useMemo(() => {
    const list = tasks ?? []
    return filter === 'all' ? list : list.filter((t) => t.status === filter)
  }, [tasks, filter])

  const confirm = async (id: string, approve: boolean) => {
    setBusyId(id)
    try {
      const res = await fetch(`/api/tasks/${id}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ approve }),
      }).catch(() => null)
      const json = res ? await res.json().catch(() => null) : null
      if (json && json.ok === false) {
        toast({
          title: 'Approval failed',
          description: String(json.error ?? 'The task did not accept that decision.'),
          variant: 'destructive',
        })
      } else {
        toast({
          title: approve ? 'Approved' : 'Declined',
          description: approve ? 'Aria is running the step now.' : 'Aria will skip the remaining steps.',
        })
      }
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const control = async (id: string, action: 'pause' | 'resume' | 'cancel') => {
    setBusyId(id)
    try {
      const res = await fetch(`/api/tasks/${id}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      }).catch(() => null)
      if (res?.ok) {
        toast({
          title: action === 'cancel' ? 'Task cancelled' : action === 'pause' ? 'Task paused' : 'Task resumed',
          description: action === 'cancel' ? 'Aria stopped this task.' : undefined,
        })
      }
      await load()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-[#f5f2eb] sm:text-2xl">
            <Bot className="h-5 w-5 text-amber-400" />
            Task Center
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Every autonomous run - live steps, approvals and results in one place.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 rounded-lg border-white/10"
          onClick={() => {
            setLoading(true)
            void load().finally(() => setLoading(false))
          }}
          aria-label="Refresh tasks"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          Refresh
        </Button>
      </header>

      <Tabs value={filter} onValueChange={(v) => setFilter(v as FilterKey)}>
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1 border border-white/[0.08] bg-[#111114] p-1 sm:w-auto">
          {FILTERS.map((f) => (
            <TabsTrigger key={f.key} value={f.key} className="flex-none gap-1.5 px-3 py-1.5 text-[12.5px] transition-all duration-200">
              {f.label}
              <span
                className={cn(
                  'rounded-full px-1.5 font-mono text-[10px] tabular-nums',
                  counts[f.key] > 0
                    ? 'bg-sky-500/15 text-sky-300'
                    : 'bg-white/[0.05] text-muted-foreground/70',
                )}
              >
                {counts[f.key]}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {tasks === null ? (
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36 w-full rounded-2xl bg-white/[0.05]" />
          ))}
        </div>
      ) : tasks.length === 0 ? (
        <Card className="border-white/[0.08] bg-[#111114]/90">
          <CardContent className="flex flex-col items-center gap-2.5 py-12 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
              <Sparkles className="h-5 w-5" />
            </span>
            <p className="max-w-[360px] text-[13px] leading-relaxed text-muted-foreground">
              Nothing has run yet. Ask Aria for research, a report or a lesson - or use the Research panel.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="outline" size="sm" className="h-8 rounded-lg border-white/10" onClick={() => onNavigate?.('research')}>
                Open Research
              </Button>
              <Button variant="ghost" size="sm" className="h-8 rounded-lg text-muted-foreground" onClick={() => onNavigate?.('chat')}>
                Ask Aria in chat
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : visible.length === 0 ? (
        <Card className="border-white/[0.08] bg-[#111114]/90">
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.05] text-muted-foreground">
              <Loader2 className="h-4 w-4" />
            </span>
            <p className="text-[12.5px] text-muted-foreground">No tasks in this bucket right now.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {visible.map((t) => {
            const active = !TERMINAL_TASK_STATUSES.includes(t.status)
            return (
              <div key={t.id} className="space-y-1">
                <div className="flex items-center justify-between gap-3 px-1">
                  <p className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground" title={t.goal}>
                    {t.goal}
                  </p>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-sky-300/75">
                    {active && <Loader2 className="h-3 w-3 animate-spin text-amber-400" />}
                    {fmtDate(t.createdAt)}
                  </span>
                </div>
                <div className="[&>div]:w-full [&>div]:max-w-full">
                  <TaskCard
                    task={t}
                    flat
                    onConfirm={(a) => void confirm(t.id, a)}
                    confirmBusy={busyId === t.id}
                    onControl={(action) => void control(t.id, action)}
                    controlBusy={busyId === t.id}
                    defaultExpanded={t.status === 'failed' || t.status === 'awaiting_confirmation'}
                  />
                </div>
                {t.status === 'failed' && t.error && (
                  <p className="px-1 text-[11.5px] text-red-400">{t.error}</p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
