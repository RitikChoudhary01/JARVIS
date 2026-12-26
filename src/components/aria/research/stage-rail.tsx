'use client'

/* The stage rail: understand -> plan -> search -> investigate -> verify ->
 * analyze -> report -> done. Only real stage transitions move it — the parent
 * derives how far she actually got from the recorded events. */

import { cn } from '@/lib/utils'
import { STAGE_ORDER, type ResearchStage, type ResearchStatus } from './types'

interface Props {
  /** index of the furthest stage she has touched */
  furthest: number
  /** index of the stage she is on now (-1 when she is not on one) */
  current: number
  status: ResearchStatus
}

const STAGE_LABELS: Record<ResearchStage, string> = {
  understand: 'Understand',
  plan: 'Plan',
  search: 'Search',
  investigate: 'Investigate',
  verify: 'Verify',
  analyze: 'Analyze',
  report: 'Report',
  done: 'Done',
  cancelled: 'Stopped',
}

export function StageRail({ furthest, current, status }: Props) {
  const failed = status === 'failed'
  const cancelled = status === 'cancelled'

  return (
    <section aria-label="Run stages">
      <div className="aria-scroll overflow-x-auto pb-1">
        <ol className="relative flex min-w-[620px] items-start">
          {/* the track the dots sit on */}
          <span
            aria-hidden
            className="absolute left-[calc(100%/16)] right-[calc(100%/16)] top-[7px] h-px bg-border/70"
          />
          {STAGE_ORDER.map((s, i) => {
            const isCurrent = i === current
            const done = i <= furthest && !isCurrent
            const pending = !done && !isCurrent
            return (
              <li key={s} className="flex flex-1 flex-col items-center gap-2">
                <span
                  className={cn(
                    'relative z-10 flex h-3.5 w-3.5 items-center justify-center rounded-full border-[1.5px] transition-colors',
                    done && 'border-primary/50 bg-primary/25',
                    isCurrent &&
                      cn(
                        'border-primary/70',
                        failed
                          ? 'bg-rose-500/30'
                          : cancelled
                            ? 'bg-muted'
                            : status === 'running'
                              ? 'animate-pulse bg-primary/20'
                              : 'bg-primary/10',
                      ),
                    pending && 'border-border/80 bg-muted/50',
                    isCurrent && failed && 'border-rose-500/70',
                  )}
                >
                  {done && <span className="h-1 w-1 rounded-full bg-primary" aria-hidden />}
                  {isCurrent && (
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        failed ? 'bg-rose-500' : 'bg-primary',
                      )}
                      aria-hidden
                    />
                  )}
                </span>
                <span
                  className={cn(
                    'text-[9.5px] font-semibold uppercase tracking-[0.12em] transition-colors',
                    done && 'text-foreground/60',
                    isCurrent &&
                      (failed
                        ? 'text-rose-500'
                        : cancelled
                          ? 'text-muted-foreground/60'
                          : 'text-primary'),
                    pending && 'text-muted-foreground/45',
                  )}
                >
                  {STAGE_LABELS[s]}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
      {cancelled && (
        <p className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">
          Stopped where she was — the sources and findings she had by then are kept.
        </p>
      )}
    </section>
  )
}
