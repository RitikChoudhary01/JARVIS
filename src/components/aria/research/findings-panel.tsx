'use client'

/* What she found: every extracted claim with its kind, its verification, its
 * confidence and the quote it came from - filtered by whatever you care about. */

import { useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  FINDING_KIND_COLORS,
  VERIFICATION_COLORS,
  type ResearchFinding,
  type ResearchSource,
} from './types'

interface Props {
  findings: ResearchFinding[]
  sources: ResearchSource[]
}

export function FindingsPanel({ findings, sources }: Props) {
  const [kind, setKind] = useState<string | null>(null)

  const kinds = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of findings) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [findings])

  const sourceById = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources])
  const visible = kind ? findings.filter((f) => f.kind === kind) : findings

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setKind(null)}
          aria-pressed={kind === null}
          className={cn(
            'aria-press min-h-9 rounded-full border px-3 text-[11px] font-medium transition-colors',
            kind === null
              ? 'border-primary/45 bg-primary/10 text-primary'
              : 'border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
          )}
        >
          all · {findings.length}
        </button>
        {kinds.map(([k, n]) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(kind === k ? null : k)}
            aria-pressed={kind === k}
            className={cn(
              'aria-press min-h-9 rounded-full border px-3 text-[11px] font-medium transition-colors',
              kind === k
                ? 'border-primary/45 bg-primary/10 text-primary'
                : 'border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
          >
            {k} · {n}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-border/70 px-4 py-8 text-center text-[12px] leading-relaxed text-muted-foreground">
          {findings.length === 0
            ? 'Nothing extracted yet — findings appear as she reads the pages.'
            : `No ${kind} findings in this run.`}
        </p>
      ) : (
        <ul className="aria-scroll mt-2 max-h-[440px] space-y-2 overflow-y-auto pr-1">
          {visible.map((f) => (
            <FindingRow
              key={f.id}
              f={f}
              source={f.sourceId ? sourceById.get(f.sourceId) ?? null : null}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function FindingRow({ f, source }: { f: ResearchFinding; source: ResearchSource | null }) {
  return (
    <li className="rounded-xl border border-border/50 bg-card/40 px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
            FINDING_KIND_COLORS[f.kind] ?? 'bg-muted text-muted-foreground',
          )}
        >
          {f.kind}
        </span>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-semibold',
            VERIFICATION_COLORS[f.verification] ?? 'bg-muted text-muted-foreground',
          )}
        >
          {f.verification}
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
          {f.confidence}%
        </span>
        {f.round > 0 && <span className="text-[10px] text-muted-foreground/50">round {f.round}</span>}
        {f.dateAttributed && (
          <span className="text-[10px] text-muted-foreground/50">{f.dateAttributed}</span>
        )}
      </div>
      <p className="mt-1.5 break-words text-[12.5px] leading-relaxed">{f.content}</p>
      {f.quote && (
        <blockquote className="mt-1.5 break-words border-l-2 border-primary/40 pl-2.5 text-[11.5px] italic leading-relaxed text-muted-foreground">
          “{f.quote}”
        </blockquote>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px]">
        {source ? (
          <a
            href={source.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
            aria-label={`Open the source: ${source.domain}`}
          >
            {source.domain}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        ) : f.sourceId ? (
          <span className="text-muted-foreground/50">source removed</span>
        ) : null}
        {f.note && (
          <span className="line-clamp-3 break-words basis-full text-muted-foreground/60" title={f.note}>
            {f.note}
          </span>
        )}
      </div>
    </li>
  )
}
