'use client'

import { useState } from 'react'
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  Lock,
  MinusCircle,
  Pause,
  Play,
  X,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Orb } from './orb'
import type { TaskState } from './types'

/* the states, color-coded for dark premium UI */
const TASK_STATUS: Record<string, { label: string; dotClass: string; badgeClass: string }> = {
  running: {
    label: 'Running',
    dotClass: 'bg-amber-400 animate-pulse',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  awaiting_confirmation: {
    label: 'Needs approval',
    dotClass: 'bg-amber-300 animate-ping',
    badgeClass: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
  },
  pausing: {
    label: 'Pausing',
    dotClass: 'bg-amber-400/80',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  },
  paused: {
    label: 'Paused',
    dotClass: 'bg-sky-400',
    badgeClass: 'border-sky-500/35 bg-sky-500/15 text-sky-300',
  },
  cancelling: {
    label: 'Cancelling',
    dotClass: 'bg-red-400 animate-pulse',
    badgeClass: 'border-red-500/35 bg-red-500/15 text-red-300',
  },
  completed: {
    label: 'Completed',
    dotClass: 'bg-emerald-400',
    badgeClass: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  failed: {
    label: 'Failed',
    dotClass: 'bg-red-400',
    badgeClass: 'border-red-500/40 bg-red-500/15 text-red-300',
  },
  cancelled: {
    label: 'Cancelled',
    dotClass: 'bg-zinc-400',
    badgeClass: 'border-white/10 bg-white/[0.05] text-zinc-400',
  },
}

/* what she's doing right now, in her voice */
const LIVE_LINE: Record<string, string> = {
  running: 'working on it',
  awaiting_confirmation: 'waiting on you',
  pausing: 'finishing what is in flight',
  paused: 'paused - say the word to continue',
  cancelling: 'winding down',
  completed: 'done',
  failed: 'ran into something',
  cancelled: 'stopped',
}

function StepIcon({ status }: { status: string }) {
  const cls = 'h-4 w-4 shrink-0'
  switch (status) {
    case 'running':
      return <Loader2 className={cn(cls, 'animate-spin text-amber-400')} />
    case 'done':
      return <CheckCircle2 className={cn(cls, 'text-emerald-400')} />
    case 'failed':
      return <XCircle className={cn(cls, 'text-red-400')} />
    case 'awaiting_confirmation':
      return <Clock className={cn(cls, 'text-amber-400')} />
    case 'rejected':
      return <Ban className={cn(cls, 'text-zinc-400')} />
    case 'blocked':
      return <Lock className={cn(cls, 'text-red-400')} />
    case 'skipped':
      return <MinusCircle className={cn(cls, 'text-zinc-500')} />
    default:
      return <span className={cn(cls, 'rounded-full border-2 border-dashed border-muted-foreground/40')} />
  }
}

interface Props {
  task: TaskState
  onConfirm?: (approve: boolean) => void
  confirmBusy?: boolean
  defaultExpanded?: boolean
  onControl?: (action: 'pause' | 'resume' | 'cancel') => void
  controlBusy?: boolean
  /** dashboard mode: full width, no chat bubble constraints */
  flat?: boolean
}

/** Her working on something - progress the way a person would show it. */
export function TaskCard({
  task,
  onConfirm,
  confirmBusy,
  defaultExpanded = false,
  onControl,
  controlBusy,
  flat,
}: Props) {
  const [open, setOpen] = useState(defaultExpanded)
  const [expandedSteps, setExpandedSteps] = useState<Set<string>>(new Set())
  const [internalBusy, setInternalBusy] = useState(false)

  const statusMeta = TASK_STATUS[task.status] ?? TASK_STATUS.running
  const isRunning = task.status === 'running'
  const isInFlight = ['running', 'pausing', 'cancelling', 'awaiting_confirmation'].includes(task.status)

  const total = task.steps.length || 1
  const finished = task.steps.filter((s) =>
    ['done', 'failed', 'rejected', 'skipped', 'blocked'].includes(s.status),
  ).length
  const rawPercent = task.progress ?? Math.round((finished / total) * 100)
  const percent = isRunning ? Math.max(6, rawPercent) : rawPercent
  const canPause = task.status === 'running'
  const canResume = task.status === 'paused'
  const canCancel = !['completed', 'failed', 'cancelled', 'cancelling'].includes(task.status)
  const busy = Boolean(controlBusy || internalBusy)

  const handleControl = async (action: 'pause' | 'resume' | 'cancel') => {
    if (busy) return
    if (onControl) {
      onControl(action)
      return
    }
    setInternalBusy(true)
    try {
      await fetch(`/api/tasks/${task.id}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      }).catch(() => undefined)
    } finally {
      setInternalBusy(false)
    }
  }

  const toggleStep = (id: string) => {
    setExpandedSteps((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const confirmStep = task.steps.find((s) => s.status === 'awaiting_confirmation')

  return (
    <div className={flat ? 'w-full' : 'max-w-[92%] sm:max-w-[85%]'}>
      <div
        className={cn(
          'rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4 shadow-sm backdrop-blur-md transition-all duration-200 ease-out',
          task.status === 'running' && 'border-amber-500/25 shadow-[0_0_24px_-12px_rgba(245,158,11,0.28)]',
          task.status === 'awaiting_confirmation' && 'border-amber-400/50 shadow-[0_0_24px_-10px_rgba(245,158,11,0.35)]',
          task.status === 'completed' && 'border-emerald-500/25',
          task.status === 'failed' && 'border-red-500/30',
        )}
      >
        {/* header: orb + title + status badge + controls */}
        <div className="flex items-start gap-3">
          <Orb
            size={26}
            state={isRunning ? 'working' : task.status === 'awaiting_confirmation' ? 'thinking' : 'idle'}
            className="mt-0.5 shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[14px] font-medium leading-snug text-[#f5f2eb]">{task.title}</p>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium tracking-wide transition-colors duration-200',
                  statusMeta.badgeClass,
                )}
              >
                <span className={cn('h-1.5 w-1.5 rounded-full', statusMeta.dotClass)} aria-hidden />
                {statusMeta.label}
              </span>
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
              {isRunning && <span className="aria-dots" aria-hidden />}
              <span>{LIVE_LINE[task.status] ?? 'working on it'}</span>
              <span aria-hidden>·</span>
              <span className="tabular-nums text-sky-300/90">
                {finished} of {task.steps.length} done
              </span>
              {(task.stepCounts?.running ?? 0) > 1 && (
                <>
                  <span aria-hidden>·</span>
                  <span className="tabular-nums text-amber-300">{task.stepCounts?.running} in parallel</span>
                </>
              )}
            </p>
          </div>

          {(canPause || canResume || canCancel) && (
            <div className="flex shrink-0 items-center gap-1">
              {canResume && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-emerald-500/15 hover:text-emerald-300"
                  disabled={busy}
                  onClick={() => void handleControl('resume')}
                  aria-label="Resume task"
                  title="Resume"
                >
                  <Play className="h-3.5 w-3.5" />
                </Button>
              )}
              {canPause && (
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-amber-500/15 hover:text-amber-300"
                  disabled={busy}
                  onClick={() => void handleControl('pause')}
                  aria-label="Pause task"
                  title="Pause - in-flight steps finish, nothing new starts"
                >
                  <Pause className="h-3.5 w-3.5" />
                </Button>
              )}
              {canCancel && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 gap-1 rounded-lg border border-red-500/20 bg-red-500/[0.06] px-2.5 text-[11.5px] text-red-300 transition-all duration-200 hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-200"
                  disabled={busy}
                  onClick={() => void handleControl('cancel')}
                  aria-label="Cancel task"
                  title="Cancel active task"
                >
                  {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                  <span className="hidden sm:inline">Cancel</span>
                </Button>
              )}
            </div>
          )}
        </div>

        {/* smooth progress bar */}
        <div className="mt-3 flex items-center gap-3">
          <div className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={cn(
                'h-full rounded-full transition-all duration-500 ease-out',
                task.status === 'failed'
                  ? 'bg-red-500/80'
                  : task.status === 'completed'
                    ? 'bg-emerald-400/85'
                    : task.status === 'paused'
                      ? 'bg-sky-400/80'
                      : 'bg-gradient-to-r from-amber-500 via-amber-300 to-sky-400',
              )}
              style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
            />
            {isInFlight && (
              <div
                className="pointer-events-none absolute inset-y-0 left-0 animate-pulse rounded-full bg-gradient-to-r from-transparent via-white/30 to-transparent transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(12, percent))}%` }}
              />
            )}
          </div>
          <span className="w-9 text-right font-mono text-[10.5px] tabular-nums text-sky-300/80">
            {percent}%
          </span>
        </div>

        {/* steps */}
        <div className="mt-3 space-y-1">
          {task.steps.map((step) => (
            <div key={step.id} className="text-sm">
              <button
                type="button"
                onClick={() => toggleStep(step.id)}
                disabled={!step.output}
                className={cn(
                  'flex w-full items-start gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors duration-200',
                  step.output && 'hover:bg-white/[0.04]',
                )}
              >
                <span className="mt-0.5">
                  <StepIcon status={step.status} />
                </span>
                <span
                  className={cn(
                    'min-w-0 flex-1 text-[13px] leading-snug',
                    ['done', 'skipped', 'rejected', 'blocked'].includes(step.status)
                      ? 'text-muted-foreground'
                      : 'text-[#f5f2eb]',
                  )}
                >
                  {step.description}
                </span>
                {step.output && (
                  <ChevronDown
                    className={cn(
                      'mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200',
                      expandedSteps.has(step.id) && 'rotate-180',
                    )}
                  />
                )}
              </button>
              {step.output && expandedSteps.has(step.id) && (
                <div className="ml-7 mt-0.5">
                  <p className="mb-1 text-[10.5px] font-medium uppercase tracking-[0.12em] text-muted-foreground/60">
                    the receipts
                  </p>
                  <pre className="aria-scroll max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-white/[0.06] bg-[#09090b] px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-300">
                    {step.output}
                  </pre>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* confirmation prompt */}
        {task.status === 'awaiting_confirmation' && onConfirm && (
          <div className="mt-4 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] p-3">
            <p className="text-[12.5px] leading-relaxed text-amber-200">
              Before I go ahead —{' '}
              <span className="font-medium text-amber-100">{confirmStep?.description ?? 'one more move'}</span>. This
              one changes something, so I wanted to check with you first.
            </p>
            <div className="mt-2.5 flex gap-2">
              <Button
                size="sm"
                disabled={confirmBusy}
                onClick={() => onConfirm(true)}
                className="h-8 gap-1 rounded-lg bg-amber-500 text-zinc-950 hover:bg-amber-400"
              >
                <Check className="h-3.5 w-3.5" />
                Go ahead
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={confirmBusy}
                onClick={() => onConfirm(false)}
                className="h-8 gap-1 rounded-lg border-white/15 hover:bg-white/[0.06]"
              >
                <X className="h-3.5 w-3.5" />
                Not yet
              </Button>
            </div>
          </div>
        )}

        {/* summary report */}
        {task.summary && ['completed', 'failed', 'cancelled'].includes(task.status) && (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="mt-3 flex w-full items-center justify-between gap-2 border-t border-dashed border-white/10 pt-3 text-left transition-colors hover:text-foreground"
          >
            <span className="line-clamp-1 text-[12px] text-muted-foreground">{task.summary}</span>
            <span className="flex shrink-0 items-center gap-1 text-[10.5px] uppercase tracking-[0.1em] text-muted-foreground/70">
              receipts
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform duration-200', open && 'rotate-180')}
              />
            </span>
          </button>
        )}
        {open && task.summary && (
          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-muted-foreground">
            {task.summary}
          </p>
        )}
      </div>
    </div>
  )
}
