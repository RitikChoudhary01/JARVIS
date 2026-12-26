'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  Bot,
  Boxes,
  CheckCircle2,
  Cpu,
  FlaskConical,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

type BuilderTab = 'architecture' | 'capabilities' | 'models' | 'traces' | 'self-improve'

interface LessonRow {
  id: string
  domain: string
  triggerPattern: string
  mistakeSummary: string
  betterRule: string
  source: string
  confidence: number
  hitCount: number
  enabled: boolean
  lastAppliedAt?: string | null
  updatedAt: string
}

interface ModuleNode {
  id: string
  name: string
  plane: string
  path: string
  status: 'healthy' | 'degraded' | 'offline'
  dependencies: string[]
  description: string
}

interface CapabilityRow {
  id: string
  name: string
  description: string
  version: string
  category: string
  permissionKey: string
  riskClass: string
  enabled: boolean
  health: string
  lastError: string | null
  sampleInput: Record<string, unknown>
  lastTest: { passed: boolean; durationMs: number; createdAt: string; error: string | null } | null
}

interface ProviderRow {
  id: string
  slug: string
  name: string
  kind: string
  baseUrl: string
  hasApiKey: boolean
  enabled: boolean
  models: string[]
}

interface RouteRow {
  role: string
  providerId: string
  modelId: string
}

interface OverviewPayload {
  architecture: {
    modules: ModuleNode[]
    wsStatus: { connected: boolean; lastError: string | null }
    runtimeConnected: boolean
  }
  monitor: {
    server: {
      cpu?: { usagePercent?: number; cores?: number }
      memory?: { usedMb?: number; totalMb?: number; percent?: number }
      uptimeSec?: number
    }
    gpu: {
      available: boolean
      name?: string
      utilizationPct?: number
      memoryUsedMb?: number
      memoryTotalMb?: number
      temperatureC?: number
    }
    providers: ProviderRow[]
    routes: RouteRow[]
    modelTelemetry: {
      totalRecent: number
      avgLatencyMs: number
      errorCount: number
    }
    diagnostics: {
      summary: {
        totalRuns: number
        completionRate: number
        p50DurationMs: number
        p95DurationMs: number
        avgModelCalls: number
        blockedInjections: number
      }
      traces: Array<{
        id: string
        pathMode?: 'fast' | 'intelligent'
        goal: string
        status: string
        durationMs: number
        modelCalls: number
        actionsUsed: number
        startedAt: string
      }>
    }
    capabilitiesSummary: { total: number; enabled: number; healthy: number }
    memoryCount: number
    taskCounts: Record<string, number>
  }
}

const STATUS_BADGE: Record<string, string> = {
  healthy: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400',
  degraded: 'border-amber-500/30 bg-amber-500/10 text-amber-400',
  offline: 'border-red-500/30 bg-red-500/10 text-red-400',
  unknown: 'border-white/10 bg-white/5 text-muted-foreground',
}

export function BuilderView() {
  const [tab, setTab] = useState<BuilderTab>('architecture')
  const [overview, setOverview] = useState<OverviewPayload | null>(null)
  const [capabilities, setCapabilities] = useState<CapabilityRow[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedCapId, setSelectedCapId] = useState<string>('system.health')
  const [labInput, setLabInput] = useState<string>('{}')
  const [labResult, setLabResult] = useState<string>('')
  const [labBusy, setLabBusy] = useState(false)
  const [probeBusy, setProbeBusy] = useState(false)
  const [probeResult, setProbeResult] = useState<string>('')

  // New provider form state
  const [provSlug, setProvSlug] = useState('')
  const [provName, setProvName] = useState('')
  const [provKind, setProvKind] = useState<'openai' | 'anthropic' | 'gemini' | 'azure_foundry' | 'openai_compatible'>('openai_compatible')
  const [provUrl, setProvUrl] = useState('http://127.0.0.1:11434')
  const [provKey, setProvKey] = useState('')
  const [provModels, setProvModels] = useState('llama3.2')
  const [lessons, setLessons] = useState<LessonRow[]>([])
  const [lessonSummary, setLessonSummary] = useState<{ total: number; enabled: number; totalHits: number }>({
    total: 0,
    enabled: 0,
    totalHits: 0,
  })
  const [teachDomain, setTeachDomain] = useState('web_ai')
  const [teachTrigger, setTeachTrigger] = useState('')
  const [teachRule, setTeachRule] = useState('')
  const [teachErr, setTeachErr] = useState('')
  const [teachBusy, setTeachBusy] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [ovRes, capRes, lesRes] = await Promise.all([
        fetch('/api/builder/overview').then((r) => r.json()).catch(() => null),
        fetch('/api/builder/capabilities').then((r) => r.json()).catch(() => null),
        fetch('/api/builder/lessons').then((r) => r.json()).catch(() => null),
      ])
      if (ovRes && !ovRes.error) setOverview(ovRes as OverviewPayload)
      if (capRes?.capabilities) setCapabilities(capRes.capabilities as CapabilityRow[])
      if (lesRes?.lessons) {
        setLessons(lesRes.lessons as LessonRow[])
        if (lesRes.summary) setLessonSummary(lesRes.summary)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const selectCapability = (cap: CapabilityRow) => {
    setSelectedCapId(cap.id)
    setLabInput(JSON.stringify(cap.sampleInput ?? {}, null, 2))
    setLabResult('')
  }

  const toggleCapability = async (cap: CapabilityRow, next: boolean) => {
    await fetch('/api/builder/capabilities', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'toggle', id: cap.id, enabled: next }),
    }).catch(() => null)
    void refresh()
  }

  const runToolLab = async (dryRun: boolean) => {
    setLabBusy(true)
    setLabResult('')
    try {
      const parsed = JSON.parse(labInput || '{}') as Record<string, unknown>
      const res = await fetch('/api/builder/capabilities', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'test', id: selectedCapId, input: parsed, dryRun }),
      })
      const data = await res.json()
      setLabResult(JSON.stringify(data, null, 2))
      void refresh()
    } catch (e) {
      setLabResult(`Error: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLabBusy(false)
    }
  }

  const probeModel = async () => {
    setProbeBusy(true)
    setProbeResult('')
    try {
      const res = await fetch('/api/builder/models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'probe', taskKind: 'chat', prompt: 'Reply with OK' }),
      })
      const data = await res.json()
      setProbeResult(JSON.stringify(data, null, 2))
      void refresh()
    } finally {
      setProbeBusy(false)
    }
  }

  const saveProvider = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!provSlug.trim() || !provName.trim()) return
    await fetch('/api/builder/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'upsert_provider',
        slug: provSlug.trim(),
        name: provName.trim(),
        kind: provKind,
        baseUrl: provUrl.trim(),
        apiKey: provKey.trim() || undefined,
        models: provModels.split(',').map((s) => s.trim()).filter(Boolean),
        enabled: true,
      }),
    })
    setProvKey('')
    void refresh()
  }

  const mon = overview?.monitor
  const arch = overview?.architecture

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-6 py-4">
        <div>
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-amber-400" />
            <h1 className="text-lg font-semibold tracking-tight text-[#f5f2eb]">JARVIS Builder Mode</h1>
            <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-[10px] text-amber-300">
              Internal Engineering Studio
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Inspect modules, test capabilities in Tool Lab, configure multi-AI routing, and monitor live runtime telemetry.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className={cn('text-[11px]', arch?.wsStatus.connected ? STATUS_BADGE.healthy : STATUS_BADGE.offline)}>
            WS Runtime: {arch?.wsStatus.connected ? 'connected' : arch?.runtimeConnected ? 'HTTP only' : 'offline'}
          </Badge>
          <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading} className="h-8 gap-1.5 border-white/10 bg-white/[0.03]">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex gap-1 border-b border-white/[0.06] px-6 py-2">
        {[
          { id: 'architecture' as const, label: 'Architecture & Monitor', icon: Cpu },
          { id: 'capabilities' as const, label: 'Capabilities & Tool Lab', icon: FlaskConical },
          { id: 'models' as const, label: 'Model Studio', icon: Bot },
          { id: 'traces' as const, label: 'Execution Inspector', icon: Activity },
          { id: 'self-improve' as const, label: `Self-Improve (${lessonSummary.enabled})`, icon: Sparkles },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              tab === id
                ? 'bg-amber-500/15 text-amber-300'
                : 'text-muted-foreground hover:bg-white/[0.04] hover:text-[#f5f2eb]',
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-6xl space-y-6 p-6">
          {tab === 'architecture' && (
            <>
              {/* Live telemetry strip */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <p className="text-[11px] text-muted-foreground">System CPU / RAM</p>
                  <p className="mt-1 text-lg font-semibold">
                    {mon?.server.cpu?.usagePercent ?? 0}% CPU · {mon?.server.memory?.percent ?? 0}% RAM
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {mon?.server.memory?.usedMb ?? 0} / {mon?.server.memory?.totalMb ?? 0} MB
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <p className="text-[11px] text-muted-foreground">GPU Telemetry</p>
                  <p className="mt-1 truncate text-lg font-semibold">
                    {mon?.gpu.available ? `${mon.gpu.utilizationPct}% · ${mon.gpu.temperatureC}°C` : 'Unavailable'}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    {mon?.gpu.available ? `${mon.gpu.name} (${mon.gpu.memoryUsedMb}/${mon.gpu.memoryTotalMb} MB)` : 'No nvidia-smi response'}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <p className="text-[11px] text-muted-foreground">Capabilities & Memory</p>
                  <p className="mt-1 text-lg font-semibold">
                    {mon?.capabilitiesSummary.enabled ?? 0}/{mon?.capabilitiesSummary.total ?? 0} active
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {mon?.memoryCount ?? 0} sealed memories
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <p className="text-[11px] text-muted-foreground">Model Latency & Errors</p>
                  <p className="mt-1 text-lg font-semibold">{mon?.modelTelemetry.avgLatencyMs ?? 0} ms avg</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {mon?.modelTelemetry.totalRecent ?? 0} calls · {mon?.modelTelemetry.errorCount ?? 0} errors
                  </p>
                </div>
              </div>

              {/* Architecture module graph */}
              <div>
                <h2 className="mb-3 flex items-center gap-2 text-sm font-medium">
                  <Boxes className="h-4 w-4 text-sky-400" />
                  Architecture Explorer
                </h2>
                <div className="grid gap-3 md:grid-cols-2">
                  {(arch?.modules ?? []).map((m) => (
                    <div key={m.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium text-[#f5f2eb]">{m.name}</p>
                          <p className="font-mono text-[11px] text-muted-foreground">{m.path}</p>
                        </div>
                        <Badge variant="outline" className={cn('text-[10px]', STATUS_BADGE[m.status] ?? STATUS_BADGE.unknown)}>
                          {m.plane} · {m.status}
                        </Badge>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">{m.description}</p>
                      {m.dependencies.length > 0 && (
                        <p className="mt-2 font-mono text-[10px] text-muted-foreground/80">
                          deps: {m.dependencies.join(' → ')}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === 'capabilities' && (
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="space-y-2 lg:col-span-7">
                <h2 className="text-sm font-medium">Capability Registry ({capabilities.length})</h2>
                {capabilities.map((cap) => (
                  <div
                    key={cap.id}
                    onClick={() => selectCapability(cap)}
                    className={cn(
                      'cursor-pointer rounded-xl border p-3.5 transition-colors',
                      selectedCapId === cap.id
                        ? 'border-amber-500/40 bg-amber-500/[0.07]'
                        : 'border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.04]',
                    )}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">{cap.name}</span>
                          <Badge variant="outline" className="border-white/10 text-[10px]">
                            {cap.category}
                          </Badge>
                          <Badge variant="outline" className={cn('text-[10px]', STATUS_BADGE[cap.health] ?? STATUS_BADGE.unknown)}>
                            {cap.health}
                          </Badge>
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                          {cap.id} · perm:{cap.permissionKey} · v{cap.version}
                        </p>
                      </div>
                      <Switch
                        checked={cap.enabled}
                        onCheckedChange={(v) => void toggleCapability(cap, v)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Toggle ${cap.name}`}
                      />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{cap.description}</p>
                    {cap.lastTest && (
                      <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        {cap.lastTest.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-red-400" />
                        )}
                        Last test: {cap.lastTest.passed ? 'PASS' : 'FAIL'} ({cap.lastTest.durationMs}ms)
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {/* Tool Laboratory */}
              <div className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 lg:col-span-5">
                <div className="flex items-center gap-2">
                  <FlaskConical className="h-4 w-4 text-amber-400" />
                  <h2 className="text-sm font-medium">Tool Laboratory</h2>
                </div>
                <p className="font-mono text-xs text-amber-300">{selectedCapId}</p>
                <textarea
                  value={labInput}
                  onChange={(e) => setLabInput(e.target.value)}
                  rows={7}
                  className="w-full rounded-lg border border-white/10 bg-[#0a0a0c] p-3 font-mono text-xs text-[#f5f2eb] outline-none focus:border-amber-500/40"
                  aria-label="Tool Lab JSON input"
                />
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => void runToolLab(true)} disabled={labBusy} className="border-white/10">
                    Dry Run
                  </Button>
                  <Button size="sm" onClick={() => void runToolLab(false)} disabled={labBusy} className="gap-1.5 bg-amber-500 text-black hover:bg-amber-400">
                    <Play className="h-3.5 w-3.5" />
                    Execute Live
                  </Button>
                </div>
                {labResult && (
                  <pre className="max-h-72 overflow-auto rounded-lg border border-white/10 bg-[#08080a] p-3 font-mono text-[11px] text-emerald-300">
                    {labResult}
                  </pre>
                )}
              </div>
            </div>
          )}

          {tab === 'models' && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-medium">Configured AI Providers (Secrets Sealed)</h2>
                  <Button size="sm" variant="outline" onClick={() => void probeModel()} disabled={probeBusy} className="h-8 gap-1.5 border-white/10">
                    <Shield className="h-3.5 w-3.5 text-sky-400" />
                    {probeBusy ? 'Probing…' : 'Probe Active Route'}
                  </Button>
                </div>
                {(mon?.providers ?? []).map((p) => (
                  <div key={p.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">{p.name}</span>
                      <Badge variant="outline" className="border-white/10 text-[10px]">
                        {p.kind} · {p.hasApiKey ? 'key sealed' : 'no key'}
                      </Badge>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{p.baseUrl || '(default)'}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">models: {p.models.join(', ') || 'none'}</p>
                  </div>
                ))}
                {probeResult && (
                  <pre className="max-h-56 overflow-auto rounded-lg border border-white/10 bg-[#08080a] p-3 font-mono text-[11px] text-sky-300">
                    {probeResult}
                  </pre>
                )}
              </div>

              <form onSubmit={(e) => void saveProvider(e)} className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                <h2 className="text-sm font-medium">Add / Update Provider</h2>
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder="slug (e.g. ollama)" value={provSlug} onChange={(e) => setProvSlug(e.target.value)} className="bg-[#0a0a0c]" />
                  <Input placeholder="Display Name" value={provName} onChange={(e) => setProvName(e.target.value)} className="bg-[#0a0a0c]" />
                </div>
                <select
                  value={provKind}
                  onChange={(e) => setProvKind(e.target.value as typeof provKind)}
                  className="h-9 w-full rounded-md border border-white/10 bg-[#0a0a0c] px-3 text-xs"
                >
                  <option value="openai_compatible">OpenAI-Compatible / Ollama</option>
                  <option value="azure_foundry">Azure AI Foundry</option>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="gemini">Google Gemini</option>
                </select>
                <Input placeholder="Base URL" value={provUrl} onChange={(e) => setProvUrl(e.target.value)} className="bg-[#0a0a0c]" />
                <Input type="password" placeholder="API Key (stored encrypted, optional for Ollama)" value={provKey} onChange={(e) => setProvKey(e.target.value)} className="bg-[#0a0a0c]" />
                <Input placeholder="Models (comma separated)" value={provModels} onChange={(e) => setProvModels(e.target.value)} className="bg-[#0a0a0c]" />
                <Button type="submit" size="sm" className="bg-amber-500 text-black hover:bg-amber-400">
                  Save Provider
                </Button>
              </form>
            </div>
          )}

          {tab === 'traces' && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <p className="text-[11px] text-muted-foreground">Persisted Runs</p>
                  <p className="text-base font-semibold">{mon?.diagnostics.summary.totalRuns ?? 0}</p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <p className="text-[11px] text-muted-foreground">Completion Rate</p>
                  <p className="text-base font-semibold">{mon?.diagnostics.summary.completionRate ?? 0}%</p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <p className="text-[11px] text-muted-foreground">p50 / p95 Duration</p>
                  <p className="text-base font-semibold">
                    {mon?.diagnostics.summary.p50DurationMs ?? 0}ms / {mon?.diagnostics.summary.p95DurationMs ?? 0}ms
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
                  <p className="text-[11px] text-muted-foreground">Injections Blocked</p>
                  <p className="text-base font-semibold">{mon?.diagnostics.summary.blockedInjections ?? 0}</p>
                </div>
              </div>

              <div className="space-y-2">
                <h2 className="text-sm font-medium">Execution Inspector (Fast Path + LangGraph)</h2>
                {(mon?.diagnostics.traces ?? []).length === 0 ? (
                  <p className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 text-xs text-muted-foreground">
                    No persisted traces yet. Run a Fast Path command or Tool Lab execution to inspect trace spans.
                  </p>
                ) : (
                  (mon?.diagnostics.traces ?? []).map((t) => (
                    <div key={t.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className="border-sky-500/30 bg-sky-500/10 text-[10px] text-sky-300">
                            {t.pathMode === 'fast' ? 'FAST PATH' : 'LANGGRAPH'}
                          </Badge>
                          <span className="truncate text-sm font-medium">{t.goal}</span>
                        </div>
                        <span className="font-mono text-xs text-muted-foreground">
                          {t.status} · {t.durationMs}ms · {t.modelCalls} LLM
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'self-improve' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Active Rules</div>
                  <div className="mt-1 text-xl font-semibold text-amber-300">{lessonSummary.enabled} / {lessonSummary.total}</div>
                  <div className="text-[11px] text-muted-foreground">Recalled automatically in Chat &amp; LangGraph</div>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Applied Hits</div>
                  <div className="mt-1 text-xl font-semibold text-emerald-300">{lessonSummary.totalHits}</div>
                  <div className="text-[11px] text-muted-foreground">Times past mistakes/rules guided execution</div>
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Safety Guard</div>
                  <div className="mt-1 text-sm font-semibold text-sky-300">HITL Policy Protected</div>
                  <div className="text-[11px] text-muted-foreground">Rules cannot bypass confirmation or security walls</div>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                <div className="mb-3 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <Plus className="h-3.5 w-3.5 text-amber-400" />
                  Teach JARVIS a Rule / Correction
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <select
                    value={teachDomain}
                    onChange={(e) => setTeachDomain(e.target.value)}
                    className="h-9 rounded-md border border-white/10 bg-[#0d1016] px-2.5 text-xs text-[#f5f2eb]"
                  >
                    <option value="web_ai">web_ai</option>
                    <option value="browser">browser</option>
                    <option value="desktop">desktop</option>
                    <option value="chat">chat</option>
                    <option value="voice">voice</option>
                    <option value="correction">correction</option>
                  </select>
                  <Input
                    value={teachTrigger}
                    onChange={(e) => setTeachTrigger(e.target.value)}
                    placeholder="Trigger keywords (e.g. perplexity citations)"
                    className="border-white/10 bg-white/[0.03] text-xs"
                  />
                  <Input
                    value={teachRule}
                    onChange={(e) => setTeachRule(e.target.value)}
                    placeholder="Rule to apply (e.g. Always verify links first)"
                    className="border-white/10 bg-white/[0.03] text-xs sm:col-span-2"
                  />
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-rose-400">{teachErr}</span>
                  <Button
                    size="sm"
                    disabled={teachBusy || !teachTrigger.trim() || !teachRule.trim()}
                    onClick={async () => {
                      setTeachBusy(true)
                      setTeachErr('')
                      try {
                        const res = await fetch('/api/builder/lessons', {
                          method: 'POST',
                          headers: { 'content-type': 'application/json' },
                          body: JSON.stringify({
                            action: 'create',
                            domain: teachDomain,
                            triggerPattern: teachTrigger,
                            betterRule: teachRule,
                          }),
                        }).then((r) => r.json())
                        if (!res.ok) {
                          setTeachErr(res.error || 'Rejected by safety policy')
                        } else {
                          setTeachTrigger('')
                          setTeachRule('')
                          void refresh()
                        }
                      } finally {
                        setTeachBusy(false)
                      }
                    }}
                    className="h-8 gap-1.5 bg-amber-500 text-black hover:bg-amber-400"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Save Rule
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                {lessons.length === 0 ? (
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-6 text-center text-xs text-muted-foreground">
                    No learned rules yet. Talk naturally to correct JARVIS (&ldquo;Remember next time…&rdquo;) or teach a rule above.
                  </div>
                ) : (
                  lessons.map((l) => (
                    <div key={l.id} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-[10px] text-amber-300">
                            {l.domain}
                          </Badge>
                          <Badge variant="outline" className="border-white/10 text-[10px] text-muted-foreground">
                            {l.source}
                          </Badge>
                          <span className="font-mono text-xs text-[#f5f2eb]">{l.triggerPattern}</span>
                          <span className="text-[11px] text-muted-foreground">
                            conf {l.confidence}% · hits {l.hitCount}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={l.enabled}
                            onCheckedChange={async (checked) => {
                              await fetch('/api/builder/lessons', {
                                method: 'POST',
                                headers: { 'content-type': 'application/json' },
                                body: JSON.stringify({ action: 'toggle', id: l.id, enabled: checked }),
                              })
                              void refresh()
                            }}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-rose-400"
                            onClick={async () => {
                              await fetch('/api/builder/lessons', {
                                method: 'POST',
                                headers: { 'content-type': 'application/json' },
                                body: JSON.stringify({ action: 'delete', id: l.id }),
                              })
                              void refresh()
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                      <p className="mt-2 text-sm text-[#f5f2eb]">{l.betterRule}</p>
                      <p className="mt-1 text-[11px] text-muted-foreground">Trigger/Mistake: {l.mistakeSummary}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
