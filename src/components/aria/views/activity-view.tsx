'use client'

import { useEffect, useState } from 'react'
import {
  Activity as ActivityIcon,
  Bot,
  Cpu,
  History,
  Mic,
  MonitorSmartphone,
  ShieldCheck,
  Zap,
} from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { ActivityItem } from '../types'

const KIND_ICON: Record<string, { icon: React.ComponentType<{ className?: string }>; className: string }> = {
  chat: { icon: Bot, className: 'bg-rose-500/15 text-rose-500' },
  task: { icon: Zap, className: 'bg-amber-500/15 text-amber-500' },
  tool: { icon: ActivityIcon, className: 'bg-emerald-500/15 text-emerald-500' },
  voice: { icon: Mic, className: 'bg-pink-500/15 text-pink-500' },
  system: { icon: Cpu, className: 'bg-orange-500/15 text-orange-500' },
  permission: { icon: ShieldCheck, className: 'bg-violet-500/15 text-violet-500' },
  device: { icon: MonitorSmartphone, className: 'bg-teal-500/15 text-teal-500' },
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const m = Math.floor(diff / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

export function ActivityView() {
  const [activity, setActivity] = useState<ActivityItem[] | null>(null)

  useEffect(() => {
    let alive = true
    const pull = () => {
      fetch('/api/activity')
        .then((r) => r.json())
        .then((d) => {
          if (alive) setActivity(d.activity ?? [])
        })
        .catch(() => undefined)
    }
    pull()
    const iv = setInterval(pull, 8000)
    return () => {
      alive = false
      clearInterval(iv)
    }
  }, [])

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <History className="h-5 w-5 text-rose-500" />
        Activity
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Every action Aria takes is recorded - she verifies and reports honestly.
      </p>

      {activity === null ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 rounded-2xl" />
          ))}
        </div>
      ) : activity.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          Quiet so far - start a chat and this fills up.
        </div>
      ) : (
        <div className="relative space-y-2.5 border-l pl-5" style={{ borderColor: 'color-mix(in oklab, currentColor 15%, transparent)' }}>
          {activity.map((a) => {
            const conf = KIND_ICON[a.kind] ?? KIND_ICON.chat
            return (
              <div key={a.id} className="relative">
                <span
                  className={cn(
                    'absolute -left-[26px] flex h-6 w-6 items-center justify-center rounded-full',
                    conf.className
                  )}
                  style={{ left: '-34px', top: '2px' }}
                >
                  <conf.icon className="h-3.5 w-3.5" />
                </span>
                <div className="rounded-2xl border bg-card px-4 py-2.5 shadow-sm">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[13px] font-medium">{a.title}</p>
                    <span className="shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground/70">
                      {timeAgo(a.createdAt)}
                    </span>
                  </div>
                  {a.detail && (
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{a.detail}</p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
