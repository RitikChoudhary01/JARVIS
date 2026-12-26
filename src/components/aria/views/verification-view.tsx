'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BadgeCheck,
  CircleAlert,
  Clock,
  ExternalLink,
  Gauge,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  Unplug,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import type { EvidenceItem, EvidenceOverview, ReceiptItem, View } from '../types'

type Filter = 'all' | 'unverified' | 'verified' | 'failed' | 'stale'

const STATUS_META: Record<string, { icon: LucideIcon; badge: string; label: string }> = {
  verified: { icon: BadgeCheck, badge: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400', label: 'verified' },
  unverified: { icon: Clock, badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400', label: 'unverified' },
  failed: { icon: ShieldX, badge: 'bg-red-500/15 text-red-600 dark:text-red-400', label: 'failed' },
  stale: { icon: Unplug, badge: 'bg-muted text-muted-foreground', label: 'stale' },
}

function confidenceTone(c: number): string {
  if (c >= 85) return 'text-emerald-600 dark:text-emerald-400'
  if (c >= 60) return 'text-amber-600 dark:text-amber-400'
  return 'text-red-600 dark:text-red-400'
}

function fmtDuration(ms: number | null): string {
  if (ms == null) return '-'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function VerificationView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [data, setData] = useState<EvidenceOverview | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [verifying, setVerifying] = useState<string | 'batch' | null>(null)
  const [openReceipt, setOpenReceipt] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/evidence').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    if (json) setData({ stats: json.stats ?? null, receipts: json.receipts ?? [], evidence: json.evidence ?? [] })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const verify = async (ids: string[]) => {
    if (ids.length === 0) return
    setVerifying(ids.length === 1 ? ids[0] : 'batch')
    try {
      const res = await fetch('/api/evidence', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids }),
      }).catch(() => null)
      const json = res ? await res.json().catch(() => null) : null
      if (res?.ok && json?.ok) {
        toast({
          title: 'Verification pass done',
          description: `${json.verified ?? 0} of ${json.checked ?? 0} links verified live${json.failed ? `, ${json.failed} failed` : ''}.`,
        })
        await load()
      } else {
        toast({ title: 'Verification failed', description: json?.error ?? 'Try again in a moment.' })
      }
    } finally {
      setVerifying(null)
    }
  }

  const stats = data?.stats
  const filtered = useMemo(() => {
    const list = data?.evidence ?? []
    if (filter === 'all') return list
    return list.filter((e) => e.status === filter)
  }, [data, filter])

  const needsWork = (stats?.unverified ?? 0) + (stats?.stale ?? 0) + (stats?.failed ?? 0)

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
            <ShieldCheck className="h-6 w-6 shrink-0 text-rose-500" />
            Verification
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Trust layer: every claim carries evidence, every source link gets fetched and checked, every finished task
            ships a receipt.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 rounded-xl"
            onClick={() => void load()}
            aria-label="Refresh verification data"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            size="sm"
            className="gap-1.5 rounded-xl"
            disabled={verifying !== null || needsWork === 0}
            onClick={() => void verify(filtered.map((e) => e.id).slice(0, 50))}
          >
            {verifying === 'batch' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
            {verifying === 'batch' ? 'Checking links...' : 'Verify shown'}
          </Button>
        </div>
      </div>

      {/* stats */}
      {!stats ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="border-border/70 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Evidence pieces</p>
              <p className="mt-1.5 text-2xl font-semibold">{stats.total}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {stats.verified} verified · {stats.unverified} pending
              </p>
            </CardContent>
          </Card>
          <Card className="border-border/70 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Failed links</p>
              <p className={cn('mt-1.5 text-2xl font-semibold', stats.failed > 0 ? 'text-red-600 dark:text-red-400' : '')}>
                {stats.failed}
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {stats.stale} gone stale (7+ days old)
              </p>
            </CardContent>
          </Card>
          <Card className="border-border/70 bg-card/80">
            <CardContent className="p-4">
              <p className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                <Gauge className="h-3 w-3" /> Avg confidence
              </p>
              <p className={cn('mt-1.5 text-2xl font-semibold', confidenceTone(stats.avgConfidence))}>
                {stats.avgConfidence}%
              </p>
              <Progress value={stats.avgConfidence} className="mt-2 h-1.5" />
            </CardContent>
          </Card>
          <Card className="border-border/70 bg-card/80">
            <CardContent className="p-4">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Run receipts</p>
              <p className="mt-1.5 text-2xl font-semibold">{data?.receipts.length ?? 0}</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">finished tasks with sealed proof</p>
            </CardContent>
          </Card>
        </div>
      )}

      {/* receipts */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          Run receipts
          <span className="text-[11px] font-normal text-muted-foreground">- what each finished task actually proved</span>
        </h2>
        {(data?.receipts ?? []).length === 0 ? (
          <Card className="border-border/70 border-dashed bg-card/40">
            <CardContent className="flex flex-col items-center gap-2.5 py-8 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
                <ShieldCheck className="h-5 w-5" />
              </span>
              <p className="max-w-[400px] text-[13px] text-muted-foreground">
                No receipts yet. Run a research task - when it finishes, its receipt appears here listing every step
                outcome, every source link and the confidence behind the result.
              </p>
              <Button variant="outline" size="sm" className="h-8 rounded-lg text-xs" onClick={() => onNavigate?.('chat')}>
                Give Aria a job
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {(data?.receipts ?? []).map((r: ReceiptItem) => (
              <Card key={r.id} className="border-border/70 bg-card/80">
                <CardContent className="p-4">
                  <button
                    type="button"
                    className="flex w-full items-start justify-between gap-3 text-left"
                    onClick={() => setOpenReceipt(openReceipt === r.id ? null : r.id)}
                    aria-expanded={openReceipt === r.id}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-semibold">{r.taskTitle}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
                        <span>{r.stepsDone} steps done{r.stepsFailed > 0 ? `, ${r.stepsFailed} problem steps` : ''}</span>
                        <span>
                          {r.evidenceTotal} evidence{r.verifiedCount > 0 ? `, ${r.verifiedCount} verified` : ''}
                          {r.failedCount > 0 ? `, ${r.failedCount} failed` : ''}
                        </span>
                        <span>took {fmtDuration(r.durationMs)}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className={cn('text-lg font-bold', confidenceTone(r.avgConfidence))}>
                        {r.avgConfidence}%
                      </span>
                      <Badge
                        variant="outline"
                        className={cn(
                          'border-0 px-2 text-[10px]',
                          r.failedCount > 0
                            ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                            : r.verifiedCount > 0
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : r.evidenceTotal > 0
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                : 'bg-muted text-muted-foreground'
                        )}
                      >
                        {r.failedCount > 0
                          ? 'needs a look'
                          : r.verifiedCount > 0
                            ? 'proof sealed'
                            : r.evidenceTotal > 0
                              ? 'sources unverified'
                              : 'no sources'}
                      </Badge>
                    </div>
                  </button>
                  {openReceipt === r.id && (
                    <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
                      {(r.checks ?? []).map((c, i) => (
                        <div key={i} className="flex items-start gap-2 text-[12px]">
                          {c.ok ? (
                            <BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                          ) : (
                            <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate font-medium">{c.name}</p>
                            <p className="text-muted-foreground">{c.detail}</p>
                          </div>
                        </div>
                      ))}
                      {(data?.evidence ?? [])
                        .filter((e) => e.taskId === r.taskId)
                        .slice(0, 8)
                        .map((e) => (
                          <EvidenceRow key={e.id} item={e} verifying={verifying} onVerify={() => void verify([e.id])} compact />
                        ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* evidence ledger */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Evidence ledger</h2>
          <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
            <TabsList className="h-8 rounded-xl p-0.5">
              <TabsTrigger value="all" className="h-7 rounded-lg px-3 text-[11.5px]">All {stats ? `(${stats.total})` : ''}</TabsTrigger>
              <TabsTrigger value="unverified" className="h-7 rounded-lg px-3 text-[11.5px]">Pending {stats ? `(${stats.unverified})` : ''}</TabsTrigger>
              <TabsTrigger value="verified" className="h-7 rounded-lg px-3 text-[11.5px]">Verified {stats ? `(${stats.verified})` : ''}</TabsTrigger>
              <TabsTrigger value="failed" className="h-7 rounded-lg px-3 text-[11.5px]">Failed {stats ? `(${stats.failed})` : ''}</TabsTrigger>
              <TabsTrigger value="stale" className="h-7 rounded-lg px-3 text-[11.5px]">Stale {stats ? `(${stats.stale})` : ''}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {data === null ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16 rounded-xl" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <Card className="border-border/70 border-dashed bg-card/40">
            <CardContent className="flex flex-col items-center gap-2 py-8 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
                <BadgeCheck className="h-5 w-5" />
              </span>
              <p className="max-w-[380px] text-[13px] text-muted-foreground">
                {filter === 'all'
                  ? 'No evidence captured yet - it appears automatically when research steps mention source URLs.'
                  : `Nothing ${STATUS_META[filter]?.label ?? filter} right now.`}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1 aria-scroll">
            {filtered.map((e) => (
              <EvidenceRow key={e.id} item={e} verifying={verifying} onVerify={() => void verify([e.id])} />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function EvidenceRow({
  item,
  verifying,
  onVerify,
  compact = false,
}: {
  item: EvidenceItem
  verifying: string | 'batch' | null
  onVerify: () => void
  compact?: boolean
}) {
  const meta = STATUS_META[item.status] ?? STATUS_META.unverified
  const StatusIcon = meta.icon
  const isVerifying = verifying === item.id
  return (
    <div className={cn('flex items-start gap-3 rounded-xl border border-border/60 bg-card/60', compact ? 'p-2.5' : 'p-3.5')}>
      <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', meta.badge)}>
        <StatusIcon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium leading-snug">{item.label}</p>
        {item.url ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span className="truncate">{item.url}</span>
          </a>
        ) : (
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{item.content}</p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-muted-foreground/80">
          <span className={cn('font-semibold', confidenceTone(item.confidence))}>{item.confidence}% confidence</span>
          {item.checkNote && <span className="truncate">{item.checkNote}</span>}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <Badge variant="outline" className={cn('border-0 px-2 text-[10px]', meta.badge)}>
          {meta.label}
        </Badge>
        {(item.status === 'unverified' || item.status === 'stale' || item.status === 'failed') && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 gap-1 rounded-lg px-2 text-[10.5px]"
            disabled={verifying !== null}
            onClick={onVerify}
          >
            {isVerifying ? <Loader2 className="h-3 w-3 animate-spin" /> : <BadgeCheck className="h-3 w-3" />}
            Check
          </Button>
        )}
      </div>
    </div>
  )
}
