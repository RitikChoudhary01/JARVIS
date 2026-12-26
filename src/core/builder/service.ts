import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { db } from '@/lib/db'
import { getServerStats } from '@/lib/aria/sysinfo'
import { bridgeFetch } from '@/lib/aria/bridge'
import { listPermissions } from '@/lib/aria/permissions'
import { getPersistedExecutionDiagnostics } from '@/lib/aria/traces'
import { ensureBuiltinCapabilitiesRegistered } from '@/core/capabilities/packs/builtin'
import { listCapabilitiesWithStatus } from '@/core/capabilities/registry'
import { listProvidersSafe } from '@/core/models/router'
import { getJarvisWsClient } from '@/core/bridge/ws-client'

const execFileAsync = promisify(execFile)

async function probeNvidiaGpu(): Promise<{
  available: boolean
  name?: string
  utilizationPct?: number
  memoryUsedMb?: number
  memoryTotalMb?: number
  temperatureC?: number
}> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      [
        '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu',
        '--format=csv,noheader,nounits',
      ],
      { timeout: 2500 },
    )
    const line = stdout.trim().split(/\r?\n/)[0]
    if (!line) return { available: false }
    const [name, util, memUsed, memTotal, temp] = line.split(',').map((s) => s.trim())
    return {
      available: true,
      name,
      utilizationPct: Number(util) || 0,
      memoryUsedMb: Number(memUsed) || 0,
      memoryTotalMb: Number(memTotal) || 0,
      temperatureC: Number(temp) || 0,
    }
  } catch {
    return { available: false }
  }
}

export async function getArchitectureOverview() {
  ensureBuiltinCapabilitiesRegistered()
  const ws = getJarvisWsClient()
  const wsConnected = await ws.connect().catch(() => false)
  const bridgePing = wsConnected ? { ok: true } : await bridgeFetch('/ping').catch(() => ({ ok: false }))

  const modules = [
    {
      id: 'ui-shell',
      name: 'JARVIS OS Shell',
      plane: 'UI',
      path: 'src/components/jarvis/',
      status: 'healthy',
      dependencies: ['api-gateway', 'ws-bridge'],
      description: '6-tab dark-first React 19 interface with Assistant, Research, Work, Memory, Builder, Settings.',
    },
    {
      id: 'fast-path',
      name: 'Fast Path Router',
      plane: 'Control',
      path: 'src/core/orchestrator/fast-path.ts',
      status: 'healthy',
      dependencies: ['capability-registry', 'safety-policy', 'ws-bridge'],
      description: 'Zero-LLM deterministic dispatcher for OS apps, UIA clicks, browser navigation, files, and Chrome Web-AI.',
    },
    {
      id: 'langgraph-engine',
      name: 'LangGraph Intelligent Path',
      plane: 'Runtime',
      path: 'device-agent/jarvis_runtime/langgraph_engine.py',
      status: bridgePing.ok ? 'healthy' : 'offline',
      dependencies: ['model-router', 'capability-registry', 'sqlite-wal'],
      description: 'Python StateGraph planner with checkpoints, error recovery, HITL interrupts, and cancellation.',
    },
    {
      id: 'model-router',
      name: 'Provider-Independent Model Router',
      plane: 'Control',
      path: 'src/core/models/',
      status: 'healthy',
      dependencies: ['vault-crypto', 'sqlite-wal'],
      description: 'Multi-provider adapter layer (Azure, OpenAI, Anthropic, Gemini, Ollama) with circuit breaker & persisted metrics.',
    },
    {
      id: 'capability-registry',
      name: 'Capability Registry',
      plane: 'Control',
      path: 'src/core/capabilities/',
      status: 'healthy',
      dependencies: ['safety-policy', 'sqlite-wal'],
      description: 'Declarative Zod-validated tool manifests, permissions, health checks, and Tool Laboratory tests.',
    },
    {
      id: 'safety-engine',
      name: 'Safety & Permission Engine',
      plane: 'Control',
      path: 'src/lib/aria/safety.ts + permissions.ts',
      status: 'healthy',
      dependencies: ['sqlite-wal'],
      description: 'Layer-A deterministic path/command policy, 3-level HITL permissions, and Layer-B prompt-injection guard.',
    },
    {
      id: 'ws-bridge',
      name: 'WebSocket & Python Runtime (:8844)',
      plane: 'Runtime',
      path: 'src/core/bridge/ws-client.ts + device-agent/',
      status: wsConnected ? 'healthy' : bridgePing.ok ? 'degraded' : 'offline',
      dependencies: [],
      description: 'Persistent WebSocket RPC + MSS/OpenCV adaptive perception + comtypes UIA + Playwright CDP.',
    },
    {
      id: 'memory-vault',
      name: 'Sealed Memory & RAG Engine',
      plane: 'Data',
      path: 'src/lib/aria/vault.ts + rag.ts',
      status: 'healthy',
      dependencies: ['sqlite-wal'],
      description: 'AES-256-GCM sealed memory vault across 4 categories with hybrid semantic RAG.',
    },
  ]

  return {
    modules,
    wsStatus: ws.getStatus(),
    runtimeConnected: Boolean(bridgePing.ok),
  }
}

export async function getSystemMonitorSnapshot() {
  const [server, gpu, providers, routes, recentMetrics, diag, caps, perms, memoryCount, taskCounts] =
    await Promise.all([
      getServerStats(),
      probeNvidiaGpu(),
      listProvidersSafe(),
      db.modelRoute.findMany(),
      db.modelCallMetric.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
      getPersistedExecutionDiagnostics(25),
      listCapabilitiesWithStatus(),
      listPermissions(),
      db.memory.count(),
      db.task.groupBy({ by: ['status'], _count: { status: true } }),
    ])

  const wsStatus = getJarvisWsClient().getStatus()
  const okMetrics = recentMetrics.filter((m) => m.ok)
  const avgModelLatencyMs = okMetrics.length
    ? Math.round(okMetrics.reduce((a, m) => a + m.durationMs, 0) / okMetrics.length)
    : 0
  const modelErrorCount = recentMetrics.filter((m) => !m.ok).length

  return {
    server,
    gpu,
    wsStatus,
    providers,
    routes,
    modelTelemetry: {
      totalRecent: recentMetrics.length,
      avgLatencyMs: avgModelLatencyMs,
      errorCount: modelErrorCount,
      recent: recentMetrics.slice(0, 15).map((m) => ({
        ...m,
        createdAt: m.createdAt.toISOString(),
      })),
    },
    diagnostics: diag,
    capabilitiesSummary: {
      total: caps.length,
      enabled: caps.filter((c) => c.enabled).length,
      healthy: caps.filter((c) => c.health === 'healthy').length,
    },
    permissionsCount: perms.length,
    memoryCount,
    taskCounts: Object.fromEntries(taskCounts.map((t) => [t.status, t._count.status])),
  }
}
