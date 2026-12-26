'use client'

/* The research lab. One view, two states: the objective bar when nothing is
 * open, and the live workspace when a run is underway or picked from history.
 * The wiring is real events only - a snapshot on open, a Server-Sent Events
 * stream while she works, a slow safety-net refetch, and a final snapshot on
 * the terminal event. The run itself lives server-side; leaving this page
 * never stops her. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  CircleSlash,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/hooks/use-toast'
import { ActivityFeed } from '../research/activity-feed'
import { FindingsPanel } from '../research/findings-panel'
import { HistoryRail } from '../research/history-rail'
import { applyEvent, isTerminalEvent, snapshotToModel } from '../research/model'
import { ObjectiveBar } from '../research/objective-bar'
import { ReportPanel } from '../research/report-panel'
import { SourcesPanel } from '../research/sources-panel'
import { StageRail } from '../research/stage-rail'
import { StatsStrip } from '../research/stats-strip'
import {
  LIVE_STATUSES,
  RESEARCH_MODES,
  STAGE_ORDER,
  TERMINAL_STATUSES,
  parseBrief,
  pStr,
  relTime,
  type FeedEvent,
  type PlanBrief,
  type ResearchDepth,
  type ResearchJobSummary,
  type ResearchMode,
  type ResearchNote,
  type ResearchSnapshot,
  type ResearchSource,
  type ResearchStage,
  type ResearchStatus,
  type RunModel,
} from '../research/types'

export function ResearchView({
  onAsk,
  onNavigate,
}: {
  onAsk: (text: string) => void
  onNavigate: (v: string) => void
}) {
  const { toast } = useToast()

  /* the objective bar */
  const [objective, setObjective] = useState('')
  const [mode, setMode] = useState<ResearchMode>('deep')
  const [depth, setDepth] = useState<ResearchDepth>('standard')
  const [starting, setStarting] = useState(false)

  /* the runs on file */
  const [jobs, setJobs] = useState<ResearchJobSummary[] | null>(null)

  /* the run that is open */
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [model, setModel] = useState<RunModel | null>(null)
  const [snapLoading, setSnapLoading] = useState(false)
  const [snapError, setSnapError] = useState<string | null>(null)

  /* the live stream */
  const [feed, setFeed] = useState<FeedEvent[]>([])
  const [connected, setConnected] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  /* panel work */
  const [noteBusy, setNoteBusy] = useState(false)
  const [sourceBusy, setSourceBusy] = useState<string | null>(null)
  const [briefOpen, setBriefOpen] = useState(false)

  /* refs the stream and guards hang from */
  const currentIdRef = useRef<string | null>(null)
  const feedSeqRef = useRef(0)
  const endedRef = useRef(false)
  const esRef = useRef<EventSource | null>(null)
  const autoOpenedRef = useRef(false)

  const job = model?.job ?? null
  const running = job !== null && LIVE_STATUSES.includes(job.status)

  /* ------------------------------ the loaders ------------------------------ */

  const loadJobs = useCallback(async (): Promise<ResearchJobSummary[]> => {
    const res = await fetch('/api/research').catch(() => null)
    const json = res && res.ok ? await res.json().catch(() => null) : null
    const list: unknown = json?.jobs
    const arr = Array.isArray(list) ? (list as ResearchJobSummary[]) : []
    setJobs(arr)
    return arr
  }, [])

  const fetchSnapshot = useCallback(async (id: string, sinceSeq: number): Promise<ResearchSnapshot | null> => {
    const res = await fetch(`/api/research/${id}${sinceSeq > 0 ? `?sinceSeq=${sinceSeq}` : ''}`).catch(
      () => null,
    )
    if (!res || !res.ok) return null
    const json = await res.json().catch(() => null)
    if (!json || typeof json !== 'object' || !('job' in json)) return null
    return json as ResearchSnapshot
  }, [])

  /** feed lines only ever append - seq is the gate */
  const appendFeedEvents = useCallback((events: FeedEvent[]) => {
    const fresh = events.filter((ev) => ev && typeof ev.seq === 'number' && ev.seq > feedSeqRef.current)
    if (fresh.length === 0) return
    for (const ev of fresh) feedSeqRef.current = Math.max(feedSeqRef.current, ev.seq)
    setFeed((prev) => [...prev, ...fresh])
  }, [])

  /** a snapshot is the truth of record - take it wholesale, feed catches up */
  const absorbSnapshot = useCallback(
    (snap: ResearchSnapshot) => {
      setModel(snapshotToModel(snap))
      appendFeedEvents(Array.isArray(snap.events) ? snap.events : [])
    },
    [appendFeedEvents],
  )

  const selectJob = useCallback(
    async (id: string) => {
      currentIdRef.current = id
      setCurrentId(id)
      setSnapLoading(true)
      setSnapError(null)
      setModel(null)
      setFeed([])
      setConnected(false)
      setBriefOpen(false)
      feedSeqRef.current = 0
      endedRef.current = false
      esRef.current?.close()
      esRef.current = null
      const snap = await fetchSnapshot(id, 0)
      if (currentIdRef.current !== id) return
      setSnapLoading(false)
      if (!snap) {
        setSnapError('The run would not load — she could not reach her records of it.')
        return
      }
      absorbSnapshot(snap)
    },
    [fetchSnapshot, absorbSnapshot],
  )

  /* --------------------------- the end of a run --------------------------- */

  const finalize = useCallback(
    async (ev: FeedEvent) => {
      const id = currentIdRef.current
      if (!id) return
      /* let the last writes land, then take the full picture */
      await new Promise((r) => setTimeout(r, 700))
      const snap = await fetchSnapshot(id, 0)
      if (currentIdRef.current === id && snap) absorbSnapshot(snap)
      await loadJobs()
      if (currentIdRef.current !== id) return
      if (ev.type === 'done') {
        if (pStr(ev.payload, 'status') === 'completed') {
          toast({
            title: 'Research back',
            description: `${pStr(ev.payload, 'title') ?? 'The report'} — filed under the run.`,
          })
        } else {
          toast({
            title: 'She ran into something',
            description:
              pStr(ev.payload, 'message') ?? 'The run failed — open it to see how far she got.',
            variant: 'destructive',
          })
        }
      } else if (ev.type === 'cancelled') {
        toast({ title: 'Run stopped', description: pStr(ev.payload, 'note') ?? 'Stopped by you.' })
      } else if (ev.type === 'error') {
        toast({
          title: 'She ran into something',
          description: pStr(ev.payload, 'message') ?? 'The run failed.',
          variant: 'destructive',
        })
      }
    },
    [fetchSnapshot, absorbSnapshot, loadJobs, toast],
  )

  const handleLiveEvent = useCallback(
    (ev: FeedEvent) => {
      if (!ev || typeof ev.seq !== 'number' || ev.seq <= feedSeqRef.current) return
      feedSeqRef.current = ev.seq
      setFeed((prev) => [...prev, ev])
      setModel((prev) => (prev ? applyEvent(prev, ev) : prev))
      if (isTerminalEvent(ev) && !endedRef.current) {
        endedRef.current = true
        esRef.current?.close()
        esRef.current = null
        setConnected(false)
        void finalize(ev)
      }
    },
    [finalize],
  )

  /* ------------------------------- the effects ------------------------------- */

  /* on mount: the runs on file, and open it up if she is mid-run somewhere */
  useEffect(() => {
    void (async () => {
      const list = await loadJobs()
      if (autoOpenedRef.current) return
      autoOpenedRef.current = true
      const liveJob = list.find((j) => LIVE_STATUSES.includes(j.status))
      if (liveJob) void selectJob(liveJob.id)
    })()
  }, [loadJobs, selectJob])

  /* closing the workspace clears everything */
  useEffect(() => {
    if (currentId === null) {
      currentIdRef.current = null
      setModel(null)
      setFeed([])
      setConnected(false)
      setSnapError(null)
      setBriefOpen(false)
      feedSeqRef.current = 0
      endedRef.current = false
      esRef.current?.close()
      esRef.current = null
    }
  }, [currentId])

  /* the live wire - reconnects from the last seq she sent, capped, with backoff */
  useEffect(() => {
    if (!currentId || !running) return
    const id = currentId
    let disposed = false
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | null = null

    const open = () => {
      if (disposed || endedRef.current) return
      const es = new EventSource(`/api/research/${id}/events?sinceSeq=${feedSeqRef.current}`)
      esRef.current = es
      es.onopen = () => {
        if (!disposed) setConnected(true)
      }
      es.onmessage = (m) => {
        attempts = 0
        try {
          const ev = JSON.parse(String(m.data)) as FeedEvent
          handleLiveEvent(ev)
        } catch {
          /* a malformed line never breaks the stream */
        }
      }
      es.onerror = () => {
        setConnected(false)
        es.close()
        if (esRef.current === es) esRef.current = null
        if (disposed || endedRef.current) return
        attempts += 1
        if (attempts > 5) return /* the safety-net poll carries it from here */
        timer = setTimeout(open, Math.min(1200 * attempts, 8000))
      }
    }
    open()

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      esRef.current?.close()
      esRef.current = null
      setConnected(false)
    }
  }, [currentId, running, handleLiveEvent])

  /* the safety net - a full snapshot every ~6s while she works, and the
   * honest close if the stream dies without a terminal event */
  useEffect(() => {
    if (!currentId || !running) return
    const id = currentId
    const iv = setInterval(() => {
      void (async () => {
        const snap = await fetchSnapshot(id, feedSeqRef.current)
        if (!snap || currentIdRef.current !== id) return
        absorbSnapshot(snap)
        if (!endedRef.current && TERMINAL_STATUSES.includes(snap.job.status)) {
          endedRef.current = true
          esRef.current?.close()
          esRef.current = null
          setConnected(false)
          void loadJobs()
        }
      })()
    }, 6000)
    return () => clearInterval(iv)
  }, [currentId, running, fetchSnapshot, absorbSnapshot, loadJobs])

  /* the elapsed clock - real time against her server-side start */
  useEffect(() => {
    if (!running) return
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [running])

  /* ------------------------------- the actions ------------------------------- */

  const startRun = useCallback(async () => {
    const text = objective.trim()
    if (!text || starting) return
    setStarting(true)
    try {
      const res = await fetch('/api/research', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ objective: text, mode, depth }),
      }).catch(() => null)
      const json = res ? await res.json().catch(() => null) : null
      const jobId: unknown = json?.jobId
      if (typeof jobId === 'string' && jobId) {
        if (json?.duplicate === true) {
          toast({
            title: 'She had this one on file',
            description: 'The same objective is already running or just finished — opening that run.',
          })
        } else {
          toast({
            title: 'She is on it',
            description: 'Out on the open web now — every move she makes will show up live.',
          })
          setObjective('')
        }
        await loadJobs()
        void selectJob(jobId)
      } else {
        toast({
          title: 'Could not start the run',
          description: String(json?.error ?? 'The engine did not take it — try again in a moment.'),
          variant: 'destructive',
        })
      }
    } finally {
      setStarting(false)
    }
  }, [objective, starting, mode, depth, toast, loadJobs, selectJob])

  const cancelRun = useCallback(async () => {
    const id = currentIdRef.current
    if (!id || !job || !running) return
    const res = await fetch(`/api/research/${id}/cancel`, { method: 'POST' }).catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    if (json && typeof json.note === 'string') {
      if (json.ok) {
        toast({ title: 'Stopping the run', description: json.note })
      } else {
        toast({ title: 'Could not stop it', description: json.note })
      }
    } else {
      toast({
        title: 'That did not go through',
        description: 'Try it again in a moment.',
        variant: 'destructive',
      })
    }
  }, [job, running, toast])

  /** pick an interrupted run back up from its checkpoint */
  const resumeRun = useCallback(async () => {
    const id = currentIdRef.current
    if (!id) return
    const res = await fetch(`/api/research/${id}/resume`, { method: 'POST' }).catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    if (json?.ok) {
      toast({
        title: 'Picking it back up',
        description: json.note ?? 'Continuing from where it was interrupted.',
      })
      endedRef.current = false
      setFeed([])
      feedSeqRef.current = 0
      await loadJobs()
      const snap = await fetchSnapshot(id, 0)
      if (snap && currentIdRef.current === id) absorbSnapshot(snap)
    } else {
      toast({
        title: 'Could not resume it',
        description: String(json?.note ?? 'Try again in a moment.'),
        variant: 'destructive',
      })
    }
  }, [toast, loadJobs, fetchSnapshot, absorbSnapshot])

  const toggleSave = useCallback(
    async (s: ResearchSource) => {
      const id = currentIdRef.current
      if (!id || sourceBusy) return
      const next = !s.saved
      setSourceBusy(s.id)
      setModel((prev) =>
        prev
          ? { ...prev, sources: prev.sources.map((x) => (x.id === s.id ? { ...x, saved: next } : x)) }
          : prev,
      )
      const res = await fetch(`/api/research/${id}/sources/${s.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ saved: next }),
      }).catch(() => null)
      if (!res || !res.ok) {
        setModel((prev) =>
          prev
            ? { ...prev, sources: prev.sources.map((x) => (x.id === s.id ? { ...x, saved: s.saved } : x)) }
            : prev,
        )
        toast({
          title: 'Could not keep that one',
          description: 'The change did not reach her records — try again.',
          variant: 'destructive',
        })
      }
      setSourceBusy(null)
    },
    [sourceBusy, toast],
  )

  const removeSource = useCallback(
    async (s: ResearchSource) => {
      const id = currentIdRef.current
      if (!id || sourceBusy) return
      setSourceBusy(s.id)
      setModel((prev) =>
        prev
          ? {
              ...prev,
              sources: prev.sources.filter((x) => x.id !== s.id),
              findings: prev.findings.map((f) => (f.sourceId === s.id ? { ...f, sourceId: null } : f)),
            }
          : prev,
      )
      const res = await fetch(`/api/research/${id}/sources/${s.id}`, { method: 'DELETE' }).catch(
        () => null,
      )
      if (!res || !res.ok) {
        toast({
          title: 'Could not remove that source',
          description: 'Try again in a moment.',
          variant: 'destructive',
        })
        const snap = await fetchSnapshot(id, feedSeqRef.current)
        if (snap && currentIdRef.current === id) absorbSnapshot(snap)
      }
      setSourceBusy(null)
    },
    [sourceBusy, toast, fetchSnapshot, absorbSnapshot],
  )

  const askFollowUp = useCallback(
    async (question: string) => {
      const id = currentIdRef.current
      if (!id || !job || job.status !== 'completed' || noteBusy) return
      setNoteBusy(true)
      try {
        const res = await fetch(`/api/research/${id}/notes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question }),
        }).catch(() => null)
        const json = res ? await res.json().catch(() => null) : null
        const pair: unknown = json?.notes
        if (res && res.ok && Array.isArray(pair)) {
          setModel((prev) =>
            prev ? { ...prev, notes: [...prev.notes, ...(pair as ResearchNote[])] } : prev,
          )
        } else {
          toast({
            title: 'She lost that one for a second',
            description: String(json?.error ?? 'The follow-up did not go through — try asking again.'),
            variant: 'destructive',
          })
        }
      } finally {
        setNoteBusy(false)
      }
    },
    [job, noteBusy, toast],
  )

  const retryObjective = useCallback((text: string) => {
    setObjective(text)
    setCurrentId(null)
  }, [])

  /** send the objective around again as a fresh, deeper run */
  const continueResearch = useCallback(
    async (original: string) => {
      const text = `${original.replace(/\s*\.+\s*$/, '')} — go deeper than the previous run: what it missed, what changed since, and the gaps it admitted`
      setStarting(true)
      try {
        const res = await fetch('/api/research', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ objective: text, mode, depth: 'thorough' }),
        }).catch(() => null)
        const json = res ? await res.json().catch(() => null) : null
        const jobId: unknown = json?.jobId
        if (typeof jobId === 'string' && jobId) {
          toast({
            title: 'She took it deeper',
            description: 'A fresh thorough run is underway — she has the previous report to build on.',
          })
          await loadJobs()
          void selectJob(jobId)
        } else {
          toast({
            title: 'Could not start the deeper run',
            description: String(json?.error ?? 'Try again in a moment.'),
            variant: 'destructive',
          })
        }
      } finally {
        setStarting(false)
      }
    },
    [mode, toast, loadJobs, selectJob],
  )

  /* ------------------------------- derived ------------------------------- */

  const elapsedMs = useMemo(() => {
    if (!job) return 0
    const fromStats = typeof job.stats.startedAt === 'number' ? job.stats.startedAt : undefined
    const startedAtMs =
      fromStats && fromStats > 0 ? fromStats : job.startedAt ? Date.parse(job.startedAt) : NaN
    if (running && Number.isFinite(startedAtMs)) return Math.max(0, now - startedAtMs)
    const e = job.stats.elapsedMs
    return typeof e === 'number' && Number.isFinite(e) ? e : 0
  }, [job, running, now])

  const stageInfo = useMemo(() => {
    let furthest = -1
    for (const ev of feed) {
      if (ev.type !== 'stage') continue
      const key = pStr(ev.payload, 'key')
      if (!key) continue
      const i = STAGE_ORDER.indexOf(key as ResearchStage)
      if (i > furthest) furthest = i
    }
    if (job) {
      const i = STAGE_ORDER.indexOf(job.stage as ResearchStage)
      if (i > furthest) furthest = i
    }
    let current = job ? STAGE_ORDER.indexOf(job.stage as ResearchStage) : -1
    if (job && job.status === 'completed') current = -1
    return { furthest, current }
  }, [feed, job])

  const statNum = useCallback(
    (k: string): number | undefined => {
      const v = job?.stats[k]
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined
    },
    [job],
  )

  const brief = job ? parseBrief(job.plan) : null
  const modeLabel = job ? (RESEARCH_MODES.find((m) => m.key === job.mode)?.label ?? job.mode) : ''

  /* ------------------------------- the view ------------------------------- */

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="aria-view-in mx-auto w-full max-w-6xl px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
          <AnimatePresence mode="wait" initial={false}>
            {currentId === null ? (
              <motion.div
                key="entry"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.28, ease: 'easeOut' }}
              >
                <ObjectiveBar
                  objective={objective}
                  onObjective={setObjective}
                  mode={mode}
                  onMode={setMode}
                  depth={depth}
                  onDepth={setDepth}
                  starting={starting}
                  onStart={() => void startRun()}
                />
                <HistoryRail
                  jobs={jobs}
                  onSelect={(id) => void selectJob(id)}
                  onRefresh={() => void loadJobs()}
                />
              </motion.div>
            ) : (
              <motion.div
                key="workspace"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.28, ease: 'easeOut' }}
              >
                {snapLoading || !model ? (
                  <WorkspaceSkeleton />
                ) : snapError ? (
                  <div className="rounded-2xl border border-dashed border-border/70 px-6 py-12 text-center">
                    <p className="aria-masthead text-[17px]">Could not load this run</p>
                    <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">{snapError}</p>
                    <Button
                      className="mt-4 h-11 gap-1.5 rounded-xl"
                      onClick={() => void selectJob(currentId)}
                    >
                      <RotateCcw className="h-4 w-4" aria-hidden />
                      Try again
                    </Button>
                  </div>
                ) : job ? (
                  <>
                    {/* ---------------- the run header ---------------- */}
                    <header className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setCurrentId(null)}
                          aria-label="Back to all runs"
                          className="h-11 shrink-0 rounded-xl px-3 text-muted-foreground hover:text-foreground sm:h-9"
                        >
                          <ChevronLeft className="h-4 w-4" aria-hidden />
                          <span className="hidden sm:inline">All runs</span>
                        </Button>
                        <div className="min-w-0">
                          <h2 className="aria-masthead truncate text-[17px] leading-snug sm:text-[19px]">
                            {job.title}
                          </h2>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                            <span>{modeLabel} mode</span>
                            <span aria-hidden>·</span>
                            <span>{job.depth} depth</span>
                            <span aria-hidden>·</span>
                            <span>
                              {job.startedAt
                                ? `started ${relTime(job.startedAt)}`
                                : `queued ${relTime(job.createdAt)}`}
                            </span>
                            {running && (
                              <span className={connected ? 'text-primary/80' : 'text-amber-500/80'}>
                                {connected ? '· stream live' : '· reconnecting'}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <StatusPill status={job.status} />
                        {running && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void cancelRun()}
                            className="h-11 gap-1.5 rounded-xl border-rose-500/30 px-4 text-[12px] text-rose-600 hover:bg-rose-500/10 hover:text-rose-500 dark:text-rose-400 sm:h-9"
                          >
                            <Square className="h-3 w-3" aria-hidden />
                            Stop
                          </Button>
                        )}
                      </div>
                    </header>
                    <p className="mt-3 line-clamp-2 max-w-3xl text-[12.5px] leading-relaxed text-muted-foreground/85">
                      {job.objective}
                    </p>

                    {/* ---------------- how far she is ---------------- */}
                    <div className="mt-6">
                      <StageRail
                        furthest={stageInfo.furthest}
                        current={stageInfo.current}
                        status={job.status}
                      />
                    </div>
                    <div className="mt-4">
                      <StatsStrip
                        searches={statNum('searches') ?? 0}
                        sources={statNum('sources') ?? model.sources.length}
                        sourcesRead={model.sources.filter((s) => s.status === 'read').length}
                        pagesRead={statNum('pagesRead') ?? 0}
                        pagesFailed={statNum('pagesFailed') ?? 0}
                        findings={statNum('findings') ?? model.findings.length}
                        verified={
                          model.findings.filter((f) => f.verification === 'verified').length
                        }
                        retries={statNum('retries') ?? 0}
                        elapsedMs={elapsedMs}
                        running={running}
                      />
                    </div>

                    {/* ---------------- the lab floor ---------------- */}
                    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
                      <div className="min-w-0 space-y-6">
                        <ActivityFeed events={feed} running={running} connected={connected} />

                        {brief && (
                          <Collapsible open={briefOpen} onOpenChange={setBriefOpen}>
                            <CollapsibleTrigger className="aria-press flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-card/70">
                              <span className="aria-overline shrink-0">the brief she wrote</span>
                              <span className="h-px flex-1 bg-border/60" aria-hidden />
                              <span className="shrink-0 text-[10.5px] text-muted-foreground">
                                {brief.questions.length} question
                                {brief.questions.length === 1 ? '' : 's'} · {brief.subtopics.length}{' '}
                                subtopic{brief.subtopics.length === 1 ? '' : 's'}
                              </span>
                              <ChevronDown
                                className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-300 ${
                                  briefOpen ? 'rotate-180' : ''
                                }`}
                                aria-hidden
                              />
                            </CollapsibleTrigger>
                            <CollapsibleContent className="px-3 pb-3">
                              <Brief brief={brief} />
                            </CollapsibleContent>
                          </Collapsible>
                        )}

                        {job.status === 'completed' && job.reportMd ? (
                          <ReportPanel
                            job={job}
                            sources={model.sources}
                            notes={model.notes}
                            noteBusy={noteBusy}
                            onAskFollowUp={(q) => void askFollowUp(q)}
                            onAsk={onAsk}
                            onNavigate={onNavigate}
                            onContinue={(o) => void continueResearch(o)}
                          />
                        ) : job.status === 'completed' ? (
                          <p className="rounded-2xl border border-dashed border-border/60 px-4 py-6 text-center text-[12px] text-muted-foreground">
                            Filing the report…
                          </p>
                        ) : job.status === 'failed' ? (
                          <FailedPanel job={job} onRetry={() => retryObjective(job.objective)} onResume={() => void resumeRun()} />
                        ) : job.status === 'cancelled' ? (
                          <CancelledNote job={job} />
                        ) : null}
                      </div>

                      <aside className="min-w-0" aria-label="Sources and findings">
                        <Tabs defaultValue="sources">
                          <TabsList className="grid w-full grid-cols-2">
                            <TabsTrigger value="sources" className="text-[12px]">
                              her sources · {model.sources.length}
                            </TabsTrigger>
                            <TabsTrigger value="findings" className="text-[12px]">
                              what she found · {model.findings.length}
                            </TabsTrigger>
                          </TabsList>
                          <TabsContent value="sources" className="mt-3">
                            <SourcesPanel
                              sources={model.sources}
                              canManage={!running}
                              busyId={sourceBusy}
                              onToggleSave={(s) => void toggleSave(s)}
                              onRemove={(s) => void removeSource(s)}
                            />
                          </TabsContent>
                          <TabsContent value="findings" className="mt-3">
                            <FindingsPanel findings={model.findings} sources={model.sources} />
                          </TabsContent>
                        </Tabs>
                      </aside>
                    </div>
                  </>
                ) : null}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </ScrollArea>
    </div>
  )
}

/* ------------------------------ small pieces ------------------------------ */

function StatusPill({ status }: { status: ResearchStatus }) {
  if (status === 'running') {
    return (
      <span className="aria-status px-3 py-1.5 text-[11px] font-medium text-foreground/85">
        <span className="aria-presence" aria-hidden />
        working
      </span>
    )
  }
  if (status === 'queued') {
    return (
      <span className="aria-status px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary/60" aria-hidden />
        queued
      </span>
    )
  }
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-3 w-3" aria-hidden />
        completed
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
        <XCircle className="h-3 w-3" aria-hidden />
        failed
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/30 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
      <CircleSlash className="h-3 w-3" aria-hidden />
      stopped
    </span>
  )
}

function Brief({ brief }: { brief: PlanBrief }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {brief.questions.length > 0 && (
        <div>
          <p className="aria-overline">the questions she is after</p>
          <ol className="mt-2 space-y-1.5">
            {brief.questions.map((q, i) => (
              <li key={q} className="text-[12px] leading-relaxed text-muted-foreground">
                <span className="text-muted-foreground/50">{i + 1}.</span> {q}
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="space-y-5">
        {brief.subtopics.length > 0 && (
          <div>
            <p className="aria-overline">subtopics</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {brief.subtopics.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-border/60 bg-card/50 px-2.5 py-1 text-[11px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
        )}
        {brief.entities.length > 0 && (
          <div>
            <p className="aria-overline">entities she knows to look for</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {brief.entities.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-border/60 bg-card/50 px-2.5 py-1 text-[11px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
          </div>
        )}
        {brief.sourceCategories.length > 0 && (
          <div>
            <p className="aria-overline">where she looks</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {brief.sourceCategories.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-border/60 bg-card/50 px-2.5 py-1 text-[11px] text-muted-foreground"
                >
                  {t}
                </span>
              ))}
            </div>
            {brief.timeframe && (
              <p className="mt-2 text-[11px] text-muted-foreground/70">timeframe: {brief.timeframe}</p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function FailedPanel({ job, onRetry, onResume }: { job: RunModel['job']; onRetry: () => void; onResume: () => void }) {
  const stageKnown = STAGE_ORDER.includes(job.stage as ResearchStage)
  return (
    <section
      className="rounded-2xl border border-rose-500/25 bg-rose-500/[0.04] px-4 py-4 sm:px-5"
      aria-label="The run failed"
    >
      <p className="aria-overline">the run failed</p>
      <p className="mt-2 break-words font-mono text-[12px] leading-relaxed text-rose-600 dark:text-rose-400">
        {job.error ?? 'Something went wrong before she could finish.'}
      </p>
      <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
        {stageKnown
          ? `She got as far as the ${job.stage} stage — the sources she had already read are kept on the right.`
          : 'The sources she had already read are kept on the right.'}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={onResume}
          className="h-11 gap-1.5 rounded-xl bg-gradient-to-r from-primary to-[var(--chart-2)] px-5 text-white sm:h-9"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          Resume from where it stopped
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={onRetry}
          className="h-11 gap-1.5 rounded-xl px-5 sm:h-9"
        >
          Start something else
        </Button>
      </div>
    </section>
  )
}

function CancelledNote({ job }: { job: RunModel['job'] }) {
  return (
    <section
      className="rounded-2xl border border-border/60 bg-muted/20 px-4 py-4 sm:px-5"
      aria-label="The run was stopped"
    >
      <p className="aria-overline">stopped by you</p>
      <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">
        {job.summary ?? 'Stopped before it finished.'} The sources and findings she had by then
        are kept on the right.
      </p>
    </section>
  )
}

function WorkspaceSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the run">
      <Skeleton className="h-16 w-full rounded-2xl" />
      <Skeleton className="h-10 w-full rounded-2xl" />
      <Skeleton className="h-8 w-2/3 rounded-2xl" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6">
          <Skeleton className="h-[440px] w-full rounded-2xl" />
          <Skeleton className="h-40 w-full rounded-2xl" />
        </div>
        <Skeleton className="h-[440px] w-full rounded-2xl" />
      </div>
    </div>
  )
}
