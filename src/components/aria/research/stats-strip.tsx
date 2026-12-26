'use client'

/* The numbers strip: real counts off the stats events and the live model -
 * searches run, sources discovered, sources actually read, pages, findings,
 * verified claims, retries, elapsed. Nothing simulated. */

import { BookOpen, CircleSlash, Clock, FileCheck2, Globe, RotateCcw, Search, ShieldCheck, Sparkles } from 'lucide-react'
import { fmtDuration } from './types'

interface Props {
  searches: number
  sources: number
  sourcesRead: number
  pagesRead: number
  pagesFailed: number
  findings: number
  verified: number
  retries: number
  elapsedMs: number
  running: boolean
}

export function StatsStrip({
  searches,
  sources,
  sourcesRead,
  pagesRead,
  pagesFailed,
  findings,
  verified,
  retries,
  elapsedMs,
  running,
}: Props) {
  const chips: { icon: typeof Search; label: string; value: string }[] = [
    { icon: Search, label: 'searches', value: String(searches) },
    { icon: Globe, label: 'sources found', value: String(sources) },
    { icon: FileCheck2, label: 'sources read', value: String(sourcesRead) },
    { icon: BookOpen, label: 'pages read', value: String(pagesRead) },
    ...(pagesFailed > 0
      ? [{ icon: CircleSlash as typeof Search, label: 'unreadable', value: String(pagesFailed) }]
      : []),
    { icon: Sparkles, label: 'findings', value: String(findings) },
    { icon: ShieldCheck, label: 'verified', value: String(verified) },
    { icon: RotateCcw, label: 'retries', value: String(retries) },
    { icon: Clock, label: running ? 'elapsed' : 'took', value: fmtDuration(elapsedMs) },
  ]

  return (
    <div className="flex flex-wrap gap-2" aria-label="Run numbers">
      {chips.map((c) => (
        <span
          key={c.label}
          className="inline-flex items-center gap-2 rounded-full border border-border/50 bg-card/50 px-3 py-1.5"
        >
          <c.icon className="h-3.5 w-3.5 text-muted-foreground/70" aria-hidden />
          <span className="font-mono text-[12px] font-medium tabular-nums">{c.value}</span>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
            {c.label}
          </span>
        </span>
      ))}
    </div>
  )
}
