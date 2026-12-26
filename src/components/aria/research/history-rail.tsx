'use client'

/* The history rail: every run she has on file. Live ones pin themselves to
 * the top with a pulse; the rest keep their place, newest first. */

import { FileText, RotateCcw } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { JOB_STATUS_DOT, LIVE_STATUSES, relTime, type ResearchJobSummary } from './types'

interface Props {
  jobs: ResearchJobSummary[] | null
  onSelect: (id: string) => void
  onRefresh: () => void
}

export function HistoryRail({ jobs, onSelect, onRefresh }: Props) {
  const sorted =
    jobs === null
      ? []
      : [...jobs].sort((a, b) => {
          const la = LIVE_STATUSES.includes(a.status) ? 0 : 1
          const lb = LIVE_STATUSES.includes(b.status) ? 0 : 1
          return la - lb
        })

  return (
    <section className="mt-12" aria-label="Her past runs">
      <div className="flex items-center justify-between gap-3">
        <p className="aria-overline">her past runs</p>
        <button
          type="button"
          onClick={onRefresh}
          aria-label="Refresh the runs"
          className="flex min-h-9 items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" aria-hidden />
          refresh
        </button>
      </div>
      <div className="aria-rule mt-3" />

      <div className="mt-2 space-y-1">
        {jobs === null ? (
          <>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14 w-full rounded-xl" />
            ))}
          </>
        ) : sorted.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 rounded-2xl border border-dashed border-border/70 px-6 py-10 text-center">
            <p className="aria-masthead text-[16px]">Nothing on file yet</p>
            <p className="max-w-[300px] text-[12px] leading-relaxed text-muted-foreground">
              Every run she finishes lands here — with its sources, its findings, and the report
              she wrote.
            </p>
          </div>
        ) : (
          sorted.map((j) => <HistoryRow key={j.id} j={j} onSelect={onSelect} />)
        )}
      </div>
    </section>
  )
}

function HistoryRow({ j, onSelect }: { j: ResearchJobSummary; onSelect: (id: string) => void }) {
  const live = LIVE_STATUSES.includes(j.status)
  return (
    <button
      type="button"
      onClick={() => onSelect(j.id)}
      className="aria-press flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-card/70"
    >
      <span
        className={cn(
          'h-2 w-2 shrink-0 rounded-full',
          JOB_STATUS_DOT[j.status] ?? 'bg-muted-foreground/40',
          live && 'animate-pulse',
          live && j.status === 'running' && 'shadow-[0_0_6px] shadow-primary/40',
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium leading-snug" title={j.objective}>
          {j.title}
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
          {j.mode} · {j.depth} · {relTime(j.createdAt)} · {j.sources} source
          {j.sources === 1 ? '' : 's'} · {j.findings} finding{j.findings === 1 ? '' : 's'}
          {j.status === 'failed' && <span className="text-rose-500/80"> · failed</span>}
          {j.status === 'cancelled' && <span className="text-muted-foreground/60"> · stopped</span>}
        </span>
      </span>
      {live ? (
        <span className="shrink-0 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-primary">
          live
        </span>
      ) : j.hasReport ? (
        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" aria-hidden />
      ) : null}
    </button>
  )
}
