'use client'

import { useCallback, useEffect, useState } from 'react'
import { Activity, Cpu, FileSearch, Hourglass, Timer } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { Space } from '../shell'

interface MissionEntry {
  taskId: string
  goal: string
  lane: string
  status: string
}

interface MonitorData {
  when: string
  research: { id: string; title: string; mode: string; depth: string; stage: string; status: string; startedAgoMs: number; live: boolean }[]
  tasks: { id: string; title: string; startedAgoMs: number }[]
  awaitingConfirmation: { id: string; title: string; waitingOn: number }[]
  scheduler: { enabled: number; nextName: string | null }
  attention: { draftsWaiting: number; overdueTodos: number }
  server: { cpuPercent: number; memPercent: number; cores: number; uptimeHours: number } | null
}

const LANE_LABEL: Record<string, string> = {
  foreground_desktop: 'Desktop',
  background_browser: 'Chrome BG',
  os_headless: 'OS Fast',
  research_pool: 'Research',
}

const STAGE_LABEL: Record<string, string> = {
  understand: 'reading the objective',
  plan: 'shaping the investigation',
  search: 'searching the web',
  investigate: 'reading sources',
  verify: 'cross-checking claims',
  analyze: 'weighing the evidence',
  report: 'writing the report',
  done: 'done',
  cancelled: 'stopped',
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return `${s}s`
  const m = Math.round(s / 60)
  return `${m}m`
}

/** Right now — the quiet monitor of everything she's in the middle of. */
export function WorkMonitor({ onGo }: { onGo: (s: Space) => void }) {
  const [data, setData] = useState<MonitorData | null>(null)
  const [missions, setMissions] = useState<MissionEntry[]>([])

  const load = useCallback(async () => {
    const [monRes, misRes] = await Promise.all([
      fetch('/api/monitor').catch(() => null),
      fetch('/api/jarvis/missions', { cache: 'no-store' }).catch(() => null),
    ])
    const json = monRes ? await monRes.json().catch(() => null) : null
    if (json?.research) setData(json as MonitorData)
    const mJson = misRes ? await misRes.json().catch(() => null) : null
    if (Array.isArray(mJson?.active)) setMissions(mJson.active as MissionEntry[])
  }, [])

  useEffect(() => {
    const first = setTimeout(() => void load(), 60)
    const iv = setInterval(() => void load(), 2500)
    return () => {
      clearTimeout(first)
      clearInterval(iv)
    }
  }, [load])

  if (!data) {
    return (
      <section className="mt-8" aria-label="Right now">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-primary" aria-hidden />
          <p className="aria-overline">right now</p>
        </div>
        <Skeleton className="mt-3 h-12 w-full rounded-2xl" />
      </section>
    )
  }

  const rows: React.ReactNode[] = []

  for (const r of data.research) {
    rows.push(
      <button
        key={`r-${r.id}`}
        type="button"
        onClick={() => onGo('research')}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-primary/[0.05]"
      >
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
        </span>
        <FileSearch className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          digging into <span className="font-medium">{r.title}</span>
          <span className="text-muted-foreground"> — {STAGE_LABEL[r.stage] ?? r.stage}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
          <Timer className="h-3 w-3" aria-hidden />
          {ago(r.startedAgoMs)}
        </span>
      </button>,
    )
  }

  for (const m of missions) {
    rows.push(
      <div key={`m-${m.taskId}`} className="flex w-full items-center gap-3 px-4 py-2.5">
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
        </span>
        <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          <span className="mr-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
            {LANE_LABEL[m.lane] ?? m.lane}
          </span>
          <span className="font-medium">{m.goal}</span>
        </span>
        <span className="shrink-0 text-[10.5px] uppercase tracking-wider text-muted-foreground">{m.status}</span>
      </div>,
    )
  }

  for (const t of data.tasks) {
    rows.push(
      <div key={`t-${t.id}`} className="flex w-full items-center gap-3 px-4 py-2.5">
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
        </span>
        <Activity className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          working on <span className="font-medium">{t.title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
          <Timer className="h-3 w-3" aria-hidden />
          {ago(t.startedAgoMs)}
        </span>
      </div>,
    )
  }

  for (const t of data.awaitingConfirmation) {
    rows.push(
      <div key={`w-${t.id}`} className="flex w-full items-center gap-3 px-4 py-2.5">
        <Hourglass className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          waiting on your OK — <span className="font-medium">{t.title}</span>
        </span>
      </div>,
    )
  }

  if (data.attention.draftsWaiting > 0) {
    rows.push(
      <div key="drafts" className="flex w-full items-center gap-3 px-4 py-2.5">
        <Hourglass className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          {data.attention.draftsWaiting} outreach draft{data.attention.draftsWaiting === 1 ? '' : 's'} waiting for your eyes
        </span>
      </div>,
    )
  }

  const busy = rows.length > 0

  return (
    <section className="mt-8" aria-label="Right now">
      <div className="flex items-center gap-2">
        <Activity className="h-3.5 w-3.5 text-primary" aria-hidden />
        <p className="aria-overline">right now</p>
      </div>

      <div
        className={cn(
          'mt-3 overflow-hidden rounded-2xl border border-border/50 bg-card/70',
          !busy && 'py-0.5',
        )}
      >
        {busy ? (
          <div className="divide-y divide-border/40">{rows}</div>
        ) : (
          <p className="px-4 py-3 text-[12.5px] text-muted-foreground">
            Quiet — she&apos;s caught up{data.scheduler.enabled > 0 ? `, keeping ${data.scheduler.enabled} of your routines` : ''}.
            {data.attention.overdueTodos > 0 ? ` ${data.attention.overdueTodos} todo${data.attention.overdueTodos === 1 ? '' : 's'} slipped past due, though.` : ''}
          </p>
        )}
      </div>

      {data.server && (
        <p className="mt-2 flex items-center gap-1.5 pl-1 text-[10.5px] text-muted-foreground/70">
          <Cpu className="h-3 w-3" aria-hidden />
          her machine: {data.server.cpuPercent}% CPU · {data.server.memPercent}% RAM · up {data.server.uptimeHours}h
        </p>
      )}
    </section>
  )
}
