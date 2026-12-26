'use client'

import { useCallback, useEffect, useState } from 'react'
import { Lock, ShieldCheck } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import type { PermissionItem } from '../types'

const LEVELS = [
  {
    level: 1,
    title: 'Level 1 - Automatic',
    hint: 'Aria runs these without asking. Flip any to make her ask first.',
    badge: 'auto',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300',
  },
  {
    level: 2,
    title: 'Level 2 - Asks you first',
    hint: 'She pauses mid-task and waits for your OK in the chat.',
    badge: 'ask first',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300',
  },
  {
    level: 3,
    title: 'Level 3 - Locked forever',
    hint: 'Never executed, no exceptions. Destruction stays in your hands.',
    badge: 'never',
    badgeClass: 'border-red-500/40 bg-red-500/15 text-red-600 dark:text-red-300',
  },
]

export function PermissionsView() {
  const [permissions, setPermissions] = useState<PermissionItem[] | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/permissions').catch(() => null)
    const data = res ? await res.json().catch(() => ({ permissions: [] })) : { permissions: [] }
    setPermissions(data.permissions ?? [])
  }, [])

  useEffect(() => {
    let alive = true
    fetch('/api/permissions')
      .then((r) => r.json())
      .then((d) => {
        if (alive) setPermissions(d.permissions ?? [])
      })
      .catch(() => {
        if (alive) setPermissions([])
      })
    return () => {
      alive = false
    }
  }, [])

  const setLevel = async (action: string, level: number) => {
    setPermissions((prev) =>
      prev ? prev.map((p) => (p.action === action ? { ...p, level: Math.max(p.floor, level) } : p)) : prev
    )
    await fetch('/api/permissions', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, level }),
    })
    await load()
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <div className="mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <ShieldCheck className="h-5 w-5 text-rose-500" />
          Action permissions
        </h2>
        <p className="text-sm text-muted-foreground">
          You said WHAT you want - Aria figures out HOW. These rules keep the HOW safe.
        </p>
      </div>

      {permissions === null ? (
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-40 rounded-2xl" />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {LEVELS.map(({ level, title, hint, badge, badgeClass }) => {
            const items = permissions.filter((p) => p.level === level)
            return (
              <section key={level} className="rounded-2xl border bg-card p-4 shadow-sm">
                <div className="mb-1 flex items-center gap-2">
                  <h3 className="text-sm font-semibold">{title}</h3>
                  <Badge variant="outline" className={cn('text-[10px]', badgeClass)}>
                    {items.length} {badge}
                  </Badge>
                </div>
                <p className="mb-3 text-xs text-muted-foreground">{hint}</p>
                <div className="space-y-1">
                  {items.map((p) => (
                    <div
                      key={p.action}
                      className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-accent/50"
                    >
                      {level === 3 ? (
                        <Lock className="h-3.5 w-3.5 shrink-0 text-red-400" />
                      ) : (
                        <Switch
                          checked={level === 1}
                          disabled={p.floor > 1 && level < p.floor}
                          onCheckedChange={(checked) => void setLevel(p.action, checked ? 1 : 2)}
                          aria-label={`Toggle ${p.name}`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium">{p.name}</p>
                        <p className="text-[11px] text-muted-foreground">{p.description}</p>
                      </div>
                      <span className="shrink-0 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/70">
                        {level === 1 ? 'automatic' : level === 2 ? 'asks you' : 'locked'}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
          <p className="px-1 text-center text-[11px] text-muted-foreground">
            Install software and account changes can never drop below ask-first. Locked actions can
            never be unlocked - by you or by Aria.
          </p>
        </div>
      )}
    </div>
  )
}
