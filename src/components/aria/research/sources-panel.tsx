'use client'

/* The source explorer: every page she registered for the run - where it is,
 * how she graded it, whether she read it, and what you want kept. */

import { useState, type ReactNode } from 'react'
import { Bookmark, BookmarkCheck, ExternalLink, Globe, Loader2, Trash2 } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  domainOfUrl,
  fmtDate,
  RELIABILITY_COLORS,
  SOURCE_STATUS_LABEL,
  type ResearchSource,
} from './types'

interface Props {
  sources: ResearchSource[]
  /** removal is a post-run curation move - not while she is still working */
  canManage: boolean
  busyId: string | null
  onToggleSave: (s: ResearchSource) => void
  onRemove: (s: ResearchSource) => void
}

export function SourcesPanel({ sources, canManage, busyId, onToggleSave, onRemove }: Props) {
  const savedCount = sources.filter((s) => s.saved).length
  const [savedOnly, setSavedOnly] = useState(false)
  const visible = savedOnly ? sources.filter((s) => s.saved) : sources

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11.5px] text-muted-foreground">
          {sources.length === 0
            ? 'No sources yet.'
            : `${sources.length} source${sources.length === 1 ? '' : 's'} · ${savedCount} kept`}
        </p>
        {sources.some((s) => s.saved) && (
          <button
            type="button"
            onClick={() => setSavedOnly((v) => !v)}
            aria-pressed={savedOnly}
            className={cn(
              'aria-press min-h-9 inline-flex items-center gap-1.5 rounded-full border px-3 text-[11px] font-medium transition-colors',
              savedOnly
                ? 'border-primary/45 bg-primary/10 text-primary'
                : 'border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
          >
            <Bookmark className="h-3 w-3" aria-hidden />
            kept only
          </button>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-border/70 px-4 py-8 text-center text-[12px] leading-relaxed text-muted-foreground">
          {sources.length === 0
            ? 'No sources yet — they appear the moment she searches.'
            : 'Nothing kept yet — tap the bookmark on a source to keep it with the report.'}
        </p>
      ) : (
        <ul className="aria-scroll mt-2 max-h-[440px] divide-y divide-border/40 overflow-y-auto rounded-2xl border border-border/50 bg-card/30">
          {visible.map((s) => (
            <SourceRow
              key={s.id}
              s={s}
              canManage={canManage}
              busy={busyId === s.id}
              onToggleSave={onToggleSave}
              onRemove={onRemove}
            />
          ))}
        </ul>
      )}

      {sources.length > 0 && (
        <p className="mt-2 px-1 text-[10.5px] leading-relaxed text-muted-foreground/70">
          Kept sources stay attached to the report. Removing one only unlinks its findings.
        </p>
      )}
    </div>
  )
}

function SourceRow({
  s,
  canManage,
  busy,
  onToggleSave,
  onRemove,
}: {
  s: ResearchSource
  canManage: boolean
  busy: boolean
  onToggleSave: (s: ResearchSource) => void
  onRemove: (s: ResearchSource) => void
}) {
  const domain = s.domain || domainOfUrl(s.url) || s.url
  return (
    <li className="group flex items-start gap-3 px-3 py-3 transition-colors hover:bg-card/60">
      <Globe className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground/60" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-snug" title={s.title}>
          {s.title}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-muted-foreground">
          <span className="truncate">{domain}</span>
          {s.category && (
            <span className="uppercase tracking-wider text-muted-foreground/60">{s.category}</span>
          )}
          {s.reliability && (
            <span
              className={cn(
                'rounded px-1.5 py-px text-[10px] font-semibold',
                RELIABILITY_COLORS[s.reliability] ?? 'bg-muted text-muted-foreground',
              )}
              title={`Reliability grade ${s.reliability}`}
            >
              {s.reliability}
            </span>
          )}
          {s.publishedDate && <span>{fmtDate(s.publishedDate)}</span>}
          <StatusMark status={s.status} />
        </p>
        {s.summary && (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground/75" title={s.summary}>
            {s.summary}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Working on this source" />
        ) : (
          <>
            <ActionTip label="Open the original page">
              <a
                href={s.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open the original page at ${domain}`}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-card hover:text-foreground sm:h-9 sm:w-9"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              </a>
            </ActionTip>
            <ActionTip label={s.saved ? 'Drop it from the kept set' : 'Keep this source'}>
              <button
                type="button"
                onClick={() => onToggleSave(s)}
                aria-pressed={s.saved}
                aria-label={s.saved ? `Stop keeping ${domain}` : `Keep ${domain}`}
                className={cn(
                  'inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors hover:bg-card sm:h-9 sm:w-9',
                  s.saved ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {s.saved ? (
                  <BookmarkCheck className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Bookmark className="h-3.5 w-3.5" aria-hidden />
                )}
              </button>
            </ActionTip>
            {canManage && (
              <ActionTip label="Remove this source">
                <button
                  type="button"
                  onClick={() => onRemove(s)}
                  aria-label={`Remove ${domain} from the run`}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground/70 transition-colors hover:bg-rose-500/10 hover:text-rose-500 sm:h-9 sm:w-9"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </ActionTip>
            )}
          </>
        )}
      </div>
    </li>
  )
}

function StatusMark({ status }: { status: string }) {
  if (status === 'reading') {
    return (
      <span className="flex items-center gap-1 text-primary/80">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        reading…
      </span>
    )
  }
  const tone =
    status === 'read'
      ? 'text-emerald-600 dark:text-emerald-400/80'
      : status === 'failed'
        ? 'text-rose-500/80'
        : 'text-muted-foreground/60'
  return <span className={tone}>{SOURCE_STATUS_LABEL[status] ?? status}</span>
}

function ActionTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" className="text-[11px]">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
