'use client'

import { useCallback, useEffect, useState } from 'react'
import { Database, Loader2, RefreshCw, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/hooks/use-toast'

interface RagResult {
  id: string
  sourceType: string
  title: string
  content: string
  score: number
}

export function MemoryRag() {
  const { toast } = useToast()
  const [stats, setStats] = useState<{ total: number; byType: Record<string, number> } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<RagResult[]>([])
  const [latencyMs, setLatencyMs] = useState<number | null>(null)

  const loadStats = useCallback(async () => {
    const res = await fetch('/api/rag').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data?.stats) setStats(data.stats)
  }, [])

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  const syncNow = async () => {
    setSyncing(true)
    try {
      const res = await fetch('/api/rag', { method: 'POST' })
      const data = await res.json().catch(() => null)
      if (data?.stats) setStats(data.stats)
      toast({
        title: 'Semantic index updated',
        description: `${data?.totalChunks ?? 0} chunks ready (${data?.durationMs ?? 0}ms).`,
      })
    } finally {
      setSyncing(false)
    }
  }

  const runSearch = async () => {
    if (!query.trim() || searching) return
    setSearching(true)
    try {
      const res = await fetch(`/api/rag?q=${encodeURIComponent(query.trim())}`)
      const data = await res.json().catch(() => null)
      if (data?.stats) setStats(data.stats)
      setResults(data?.results ?? [])
      setLatencyMs(typeof data?.durationMs === 'number' ? data.durationMs : null)
    } finally {
      setSearching(false)
    }
  }

  return (
    <section className="mt-8 rounded-2xl border border-border/50 bg-card/70 p-4 sm:p-5" aria-label="Semantic knowledge index">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-primary" />
          <p className="text-[14px] font-medium">Semantic Project &amp; Knowledge Index</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 rounded-full px-3 text-[11px]"
          onClick={() => void syncNow()}
          disabled={syncing}
        >
          {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          Sync Index
        </Button>
      </div>
      <p className="mt-1 text-[12px] text-muted-foreground">
        Fast local recall across project blueprints, research reports, and earlier conversations (sealed vault
        notes stay encrypted and are never listed here).
      </p>

      {stats && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge variant="outline" className="rounded-full text-[10.5px]">
            {stats.total} chunks total
          </Badge>
          {Object.entries(stats.byType).map(([k, v]) => (
            <Badge key={k} variant="outline" className="rounded-full text-[10.5px] text-muted-foreground">
              {k}: {v}
            </Badge>
          ))}
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
          placeholder="Search blueprints, reports, past talks..."
          className="h-9 text-[12.5px]"
        />
        <Button type="button" size="sm" className="h-9 gap-1.5 rounded-xl px-4" onClick={() => void runSearch()} disabled={searching || !query.trim()}>
          {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Recall
        </Button>
      </div>

      {results.length > 0 && (
        <div className="mt-3 space-y-2">
          {latencyMs !== null && (
            <p className="text-[10.5px] text-muted-foreground">Retrieved {results.length} matches in {latencyMs}ms</p>
          )}
          {results.slice(0, 4).map((r) => (
            <div key={r.id} className="rounded-xl border border-border/40 bg-background/50 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[12px] font-medium">{r.title}</p>
                <Badge variant="outline" className="shrink-0 text-[9.5px]">
                  {r.sourceType} · {r.score.toFixed(2)}
                </Badge>
              </div>
              <p className="mt-1 line-clamp-2 text-[11.5px] text-muted-foreground">{r.content}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
