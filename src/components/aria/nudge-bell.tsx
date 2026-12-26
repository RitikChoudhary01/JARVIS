'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Bell,
  CalendarClock,
  CheckCheck,
  ListTodo,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { Orb } from './orb'
import type { NudgeItem } from './types'

const KIND_ICON: Record<string, LucideIcon> = {
  todo: CalendarClock,
  outreach: Send,
  crm: Users,
  task: ListTodo,
  verification: ShieldCheck,
  system: Sparkles,
}

const SEVERITY_STYLE: Record<string, { dot: string; badge: string; ring: string }> = {
  urgent: {
    dot: 'bg-red-500',
    badge: 'bg-red-500/15 text-red-600 dark:text-red-400',
    ring: 'border-red-500/30',
  },
  attention: {
    dot: 'bg-amber-500',
    badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    ring: 'border-amber-500/30',
  },
  info: {
    dot: 'bg-muted-foreground/50',
    badge: 'bg-muted text-muted-foreground',
    ring: 'border-border/60',
  },
}

/* what she asks herself when you tap "tell me" - conversation, not navigation */
const ASK_HER: Record<string, string> = {
  crm: 'Walk me through my latest leads - which ones are worth my time?',
  outreach: 'What drafts are waiting for my OK?',
  tasks: 'How are the things you are working on doing?',
  task: 'How are the things you are working on doing?',
  todos: 'What do I have coming up today?',
  todo: 'What do I have coming up today?',
  verification: 'How sure are you about what you found lately? Show me your receipts.',
  automations: 'What did your scheduled work turn up while I was away?',
  research: 'Show me the latest thing you dug up for me.',
  reports: 'Show me the latest report you put together.',
  learning: 'What is next for me to learn?',
  files: 'What is in my files right now?',
  analytics: 'Give me the honest numbers on how things are going.',
  finance: 'How is the money looking this month?',
}

function fmtAgo(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

interface Props {
  onAsk: (text: string) => void
  onNudges?: (nudges: NudgeItem[]) => void
}

export function NudgeBell({ onAsk, onNudges }: Props) {
  const [open, setOpen] = useState(false)
  const [nudges, setNudges] = useState<NudgeItem[] | null>(null)
  const [unread, setUnread] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/nudges').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (!data) return
    setNudges(data.nudges ?? [])
    setUnread(data.unread ?? 0)
    onNudges?.(data.nudges ?? [])
  }, [onNudges])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const iv = setInterval(() => void load(), 45000)
    return () => clearInterval(iv)
  }, [load])

  const act = async (id: string, action: 'read' | 'resolve') => {
    if (action === 'resolve') setDismissed(id)
    await fetch('/api/nudges', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, action }),
    }).catch(() => undefined)
    await load()
  }

  const tellMe = (n: NudgeItem) => {
    void act(n.id, 'read')
    setOpen(false)
    const ask = n.actionView ? ASK_HER[n.actionView] : undefined
    if (ask) onAsk(ask)
  }

  const markAllRead = async () => {
    for (const n of (nudges ?? []).filter((x) => !x.read)) {
      await fetch('/api/nudges', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: n.id, action: 'read' }),
      }).catch(() => undefined)
    }
    await load()
  }

  const list = nudges ?? []
  const hasUrgent = list.some((n) => n.severity === 'urgent')

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="relative h-11 w-11 shrink-0 md:h-10 md:w-10"
        onClick={() => setOpen(true)}
        aria-label={`Things she noticed${unread > 0 ? ` - ${unread} unread` : ''}`}
      >
        <Bell className={cn('h-[18px] w-[18px]', unread > 0 ? 'text-primary' : 'text-muted-foreground')} />
        {unread > 0 && (
          <span
            className={cn(
              'absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold text-white ring-2 ring-background',
              hasUrgent ? 'bg-red-500' : 'bg-primary'
            )}
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b px-4 py-4">
            <SheetTitle className="flex items-center gap-2.5 text-left text-base">
              <Orb size={26} state="idle" />
              She noticed something
              {unread > 0 && (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary dark:text-primary/90">
                  {unread} new
                </span>
              )}
            </SheetTitle>
            <SheetDescription className="text-left text-[12px] text-muted-foreground">
              Things worth your attention from your real life - she keeps an eye so you don&apos;t have
              to. They clear up on their own once handled.
            </SheetDescription>
          </SheetHeader>

          {nudges === null ? (
            <div className="space-y-2 p-4">
              <div className="h-16 animate-pulse rounded-xl bg-muted/60" />
              <div className="h-16 animate-pulse rounded-xl bg-muted/60" />
            </div>
          ) : list.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
                <CheckCheck className="h-6 w-6" />
              </span>
              <p className="text-sm font-medium">All quiet right now</p>
              <p className="max-w-[260px] text-[12px] text-muted-foreground">
                Nothing needs you. She&apos;s still watching - your week, your pipeline, the work she
                has running - you&apos;ll hear from her the moment something matters.
              </p>
            </div>
          ) : (
            <>
              {unread > 0 && (
                <div className="border-b px-4 py-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1.5 rounded-lg text-[11.5px] text-muted-foreground"
                    onClick={() => void markAllRead()}
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    Mark all as seen
                  </Button>
                </div>
              )}
              <ScrollArea className="aria-scroll min-h-0 flex-1">
                <div className="space-y-2.5 p-4 pb-8">
                  {list.map((n) => {
                    const Icon = KIND_ICON[n.kind] ?? Sparkles
                    const style = SEVERITY_STYLE[n.severity] ?? SEVERITY_STYLE.info
                    const ask = n.actionView ? ASK_HER[n.actionView] : undefined
                    return (
                      <div
                        key={n.id}
                        className={cn(
                          'group rounded-xl border bg-card/80 p-3.5 transition-colors',
                          style.ring,
                          dismissed === n.id && 'opacity-40'
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', style.badge)}>
                            <Icon className="h-4 w-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-[13px] font-semibold leading-snug">{n.title}</p>
                              <button
                                type="button"
                                onClick={() => void act(n.id, 'resolve')}
                                className="hidden h-6 w-6 shrink-0 rounded-md text-muted-foreground/60 hover:text-foreground group-hover:block"
                                aria-label="Let it go"
                              >
                                <X className="mx-auto h-3.5 w-3.5" />
                              </button>
                            </div>
                            {n.detail && (
                              <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{n.detail}</p>
                            )}
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground/80">
                                <span className={cn('h-1.5 w-1.5 rounded-full', style.dot)} />
                                {fmtAgo(n.createdAt)}
                              </span>
                              {ask && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 gap-1 rounded-lg px-2.5 text-[11px]"
                                  onClick={() => tellMe(n)}
                                >
                                  <Sparkles className="h-3 w-3 text-primary" />
                                  Tell me
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </ScrollArea>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  )
}
