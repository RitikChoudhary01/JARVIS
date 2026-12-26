import { db } from '@/lib/db'
import { createLogger } from '@/lib/logger'
import { decryptValue, encryptValue } from '@/lib/aria/vault'
import { getJarvisConfig } from '@/core/config'
import { createModelAdapter } from './adapters'
import type {
  ModelMessage,
  ModelResponse,
  ModelRole,
  ModelTaskKind,
  ProviderCredentials,
  ProviderKind,
} from './types'

const log = createLogger('core.models.router')

const KIND_TO_ROLE: Record<ModelTaskKind, ModelRole> = {
  chat: 'fast',
  reply: 'fast',
  classify: 'fast',
  summarize: 'fast',
  extract: 'extract',
  plan: 'reasoning',
  analyze: 'reasoning',
  report: 'reasoning',
  debug: 'reasoning',
  deep: 'reasoning',
  vision: 'vision',
}

interface BreakerState {
  failures: number
  openUntil: number
  lastError?: string
}

const breakers = new Map<string, BreakerState>()

function isOpen(key: string): boolean {
  const b = breakers.get(key)
  if (!b) return false
  if (Date.now() > b.openUntil) {
    breakers.delete(key)
    return false
  }
  return true
}

function recordFailure(key: string, errMsg: string): void {
  const permanent = /\b(404|410)\b|DeploymentNotFound|Deprecated/i.test(errMsg)
  const prev = breakers.get(key) ?? { failures: 0, openUntil: 0 }
  const failures = prev.failures + 1
  const cooldownMs = permanent ? 24 * 60 * 60 * 1000 : failures >= 3 ? 60_000 : 0
  breakers.set(key, {
    failures,
    openUntil: cooldownMs ? Date.now() + cooldownMs : 0,
    lastError: errMsg.slice(0, 200),
  })
}

function recordSuccess(key: string): void {
  breakers.delete(key)
}

function parseModelsJson(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : []
  } catch {
    return []
  }
}

/** Seed initial providers/routes from environment variables once so existing .env works seamlessly. */
export async function ensureDefaultProvidersSeeded(): Promise<void> {
  const cfg = getJarvisConfig()
  const existing = await db.providerConfig.count()
  if (existing === 0) {
    const azureEndpoint = (cfg.AZURE_OPENAI_ENDPOINT || cfg.AZURE_OPENAI_BASE_URL || '').trim()
    const azureKey = (cfg.AZURE_OPENAI_API_KEY || '').trim()
    if (azureEndpoint && azureKey) {
      const sealed = encryptValue(azureKey)
      const models = Array.from(
        new Set(
          [
            cfg.ARIA_MODEL_FAST,
            cfg.ARIA_MODEL_GENERAL,
            cfg.ARIA_MODEL_REASONING,
            cfg.ARIA_MODEL_VISION,
            cfg.AZURE_OPENAI_MODEL,
            'gpt-4.1-mini',
            'model-router',
          ].filter((m): m is string => Boolean(m && m.trim())),
        ),
      )
      const azure = await db.providerConfig.create({
        data: {
          slug: 'azure-foundry',
          name: 'Azure AI Foundry',
          kind: 'azure_foundry',
          baseUrl: azureEndpoint,
          apiVersion: cfg.AZURE_OPENAI_API_VERSION,
          apiKeyEnc: sealed.valueEnc,
          iv: sealed.iv,
          tag: sealed.tag,
          enabled: true,
          modelsJson: JSON.stringify(models),
        },
      })
      const fastModel = cfg.ARIA_MODEL_FAST || cfg.ARIA_MODEL_GENERAL || cfg.AZURE_OPENAI_MODEL || 'gpt-4.1-mini'
      const reasonModel = cfg.ARIA_MODEL_REASONING || cfg.ARIA_MODEL_GENERAL || fastModel
      const visionModel = cfg.ARIA_MODEL_VISION || cfg.ARIA_MODEL_GENERAL || fastModel
      const roles: Array<{ role: ModelRole; modelId: string }> = [
        { role: 'fast', modelId: fastModel },
        { role: 'reasoning', modelId: reasonModel },
        { role: 'vision', modelId: visionModel },
        { role: 'extract', modelId: fastModel },
      ]
      for (const r of roles) {
        await db.modelRoute.upsert({
          where: { role: r.role },
          update: {},
          create: {
            role: r.role,
            providerId: azure.id,
            modelId: r.modelId,
            fallbackProviderId: azure.id,
            fallbackModelId: fastModel,
          },
        })
      }
    }

    if (cfg.OPENAI_API_KEY) {
      const sealed = encryptValue(cfg.OPENAI_API_KEY)
      await db.providerConfig.create({
        data: {
          slug: 'openai',
          name: 'OpenAI',
          kind: 'openai',
          baseUrl: cfg.OPENAI_BASE_URL || 'https://api.openai.com/v1',
          apiKeyEnc: sealed.valueEnc,
          iv: sealed.iv,
          tag: sealed.tag,
          enabled: true,
          modelsJson: JSON.stringify(['gpt-4.1-mini', 'gpt-4.1', 'o4-mini']),
        },
      })
    }

    if (cfg.ANTHROPIC_API_KEY) {
      const sealed = encryptValue(cfg.ANTHROPIC_API_KEY)
      await db.providerConfig.create({
        data: {
          slug: 'anthropic',
          name: 'Anthropic',
          kind: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          apiKeyEnc: sealed.valueEnc,
          iv: sealed.iv,
          tag: sealed.tag,
          enabled: true,
          modelsJson: JSON.stringify(['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest']),
        },
      })
    }

    if (cfg.GEMINI_API_KEY) {
      const sealed = encryptValue(cfg.GEMINI_API_KEY)
      await db.providerConfig.create({
        data: {
          slug: 'gemini',
          name: 'Google Gemini',
          kind: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKeyEnc: sealed.valueEnc,
          iv: sealed.iv,
          tag: sealed.tag,
          enabled: true,
          modelsJson: JSON.stringify(['gemini-2.5-flash', 'gemini-2.5-pro']),
        },
      })
    }
  }
}

export async function listProvidersSafe() {
  await ensureDefaultProvidersSeeded()
  const rows = await db.providerConfig.findMany({ orderBy: { createdAt: 'asc' } })
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    kind: r.kind as ProviderKind,
    baseUrl: r.baseUrl ?? '',
    apiVersion: r.apiVersion ?? '',
    hasApiKey: Boolean(r.apiKeyEnc),
    enabled: r.enabled,
    models: parseModelsJson(r.modelsJson),
    updatedAt: r.updatedAt.toISOString(),
  }))
}

export async function upsertProviderConfig(input: {
  slug: string
  name: string
  kind: ProviderKind
  baseUrl?: string
  apiVersion?: string
  apiKey?: string
  models?: string[]
  enabled?: boolean
}) {
  const existing = await db.providerConfig.findUnique({ where: { slug: input.slug } })
  const sealed = input.apiKey ? encryptValue(input.apiKey.trim()) : null
  const data = {
    name: input.name,
    kind: input.kind,
    baseUrl: input.baseUrl ?? existing?.baseUrl ?? null,
    apiVersion: input.apiVersion ?? existing?.apiVersion ?? null,
    enabled: input.enabled ?? existing?.enabled ?? true,
    modelsJson: input.models ? JSON.stringify(input.models) : (existing?.modelsJson ?? '[]'),
    ...(sealed ? { apiKeyEnc: sealed.valueEnc, iv: sealed.iv, tag: sealed.tag } : {}),
  }
  const saved = existing
    ? await db.providerConfig.update({ where: { slug: input.slug }, data })
    : await db.providerConfig.create({ data: { slug: input.slug, ...data } })
  return saved
}

async function resolveProviderCreds(providerId: string): Promise<ProviderCredentials | null> {
  const row = await db.providerConfig.findUnique({ where: { id: providerId } })
  if (!row || !row.enabled) return null
  const apiKey = decryptValue({ valueEnc: row.apiKeyEnc, iv: row.iv, tag: row.tag })
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    kind: row.kind as ProviderKind,
    baseUrl: row.baseUrl || '',
    apiVersion: row.apiVersion || undefined,
    apiKey,
    models: parseModelsJson(row.modelsJson),
    enabled: row.enabled,
  }
}

export async function persistModelMetric(metric: {
  role: string
  taskKind: string
  provider: string
  model: string
  fallbackUsed: boolean
  ok: boolean
  durationMs: number
  inputTokens?: number
  outputTokens?: number
  errorCode?: string
}): Promise<void> {
  try {
    await db.modelCallMetric.create({
      data: {
        role: metric.role,
        taskKind: metric.taskKind,
        provider: metric.provider,
        model: metric.model,
        fallbackUsed: metric.fallbackUsed,
        ok: metric.ok,
        durationMs: metric.durationMs,
        inputTokens: metric.inputTokens ?? 0,
        outputTokens: metric.outputTokens ?? 0,
        errorCode: metric.errorCode?.slice(0, 120) ?? null,
      },
    })
  } catch (e) {
    log.warn('Failed to persist ModelCallMetric', { error: e instanceof Error ? e.message : String(e) })
  }
}

export async function routeCompletion(opts: {
  taskKind: ModelTaskKind
  messages: ModelMessage[]
  temperature?: number
  maxTokens?: number
  jsonMode?: boolean
  signal?: AbortSignal
}): Promise<ModelResponse> {
  await ensureDefaultProvidersSeeded()
  const role = KIND_TO_ROLE[opts.taskKind] ?? 'fast'
  const route = await db.modelRoute.findUnique({ where: { role } })

  const attempts: Array<{ providerId: string; modelId: string; isFallback: boolean }> = []
  if (route) {
    attempts.push({ providerId: route.providerId, modelId: route.modelId, isFallback: false })
    if (route.fallbackProviderId && route.fallbackModelId) {
      if (route.fallbackProviderId !== route.providerId || route.fallbackModelId !== route.modelId) {
        attempts.push({ providerId: route.fallbackProviderId, modelId: route.fallbackModelId, isFallback: true })
      }
    }
  } else {
    const first = await db.providerConfig.findFirst({ where: { enabled: true } })
    if (first) {
      const models = parseModelsJson(first.modelsJson)
      attempts.push({ providerId: first.id, modelId: models[0] || 'gpt-4.1-mini', isFallback: false })
    }
  }

  if (attempts.length === 0) {
    throw new Error('No enabled AI provider is configured. Configure one in Builder -> Model Studio or .env.')
  }

  let lastError: Error | null = null
  for (const att of attempts) {
    const creds = await resolveProviderCreds(att.providerId)
    if (!creds) continue
    const key = `${creds.slug}:${att.modelId}`
    if (isOpen(key)) continue

    const adapter = createModelAdapter(creds)
    const started = Date.now()
    try {
      const res = await adapter.complete(
        {
          model: att.modelId,
          messages: opts.messages,
          temperature: opts.temperature ?? route?.temperature,
          maxTokens: opts.maxTokens ?? route?.maxTokens ?? undefined,
          jsonMode: opts.jsonMode,
        },
        opts.signal,
      )
      recordSuccess(key)
      void persistModelMetric({
        role,
        taskKind: opts.taskKind,
        provider: creds.slug,
        model: att.modelId,
        fallbackUsed: att.isFallback,
        ok: true,
        durationMs: res.durationMs,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
      })
      return res
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      lastError = e instanceof Error ? e : new Error(msg)
      recordFailure(key, msg)
      void persistModelMetric({
        role,
        taskKind: opts.taskKind,
        provider: creds.slug,
        model: att.modelId,
        fallbackUsed: att.isFallback,
        ok: false,
        durationMs: Date.now() - started,
        errorCode: msg.slice(0, 80),
      })
    }
  }

  throw lastError ?? new Error('All model routing attempts failed or circuit-broken.')
}

export async function* routeStream(opts: {
  taskKind: ModelTaskKind
  messages: ModelMessage[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}): AsyncGenerator<{ delta?: string; done?: boolean; model?: string; provider?: string }> {
  await ensureDefaultProvidersSeeded()
  const role = KIND_TO_ROLE[opts.taskKind] ?? 'fast'
  const route = await db.modelRoute.findUnique({ where: { role } })

  const attempts: Array<{ providerId: string; modelId: string; isFallback: boolean }> = []
  if (route) {
    attempts.push({ providerId: route.providerId, modelId: route.modelId, isFallback: false })
    if (route.fallbackProviderId && route.fallbackModelId) {
      if (route.fallbackProviderId !== route.providerId || route.fallbackModelId !== route.modelId) {
        attempts.push({ providerId: route.fallbackProviderId, modelId: route.fallbackModelId, isFallback: true })
      }
    }
  } else {
    const first = await db.providerConfig.findFirst({ where: { enabled: true } })
    if (first) {
      const models = parseModelsJson(first.modelsJson)
      attempts.push({ providerId: first.id, modelId: models[0] || 'gpt-4.1-mini', isFallback: false })
    }
  }

  let lastError: Error | null = null
  for (const att of attempts) {
    const creds = await resolveProviderCreds(att.providerId)
    if (!creds) continue
    const key = `${creds.slug}:${att.modelId}`
    if (isOpen(key)) continue

    const adapter = createModelAdapter(creds)
    const started = Date.now()
    let streamedAny = false
    try {
      for await (const chunk of adapter.stream(
        {
          model: att.modelId,
          messages: opts.messages,
          temperature: opts.temperature ?? route?.temperature,
          maxTokens: opts.maxTokens ?? route?.maxTokens ?? undefined,
        },
        opts.signal,
      )) {
        if (chunk.delta) {
          streamedAny = true
          yield { delta: chunk.delta, model: att.modelId, provider: creds.slug }
        }
      }
      recordSuccess(key)
      void persistModelMetric({
        role,
        taskKind: opts.taskKind,
        provider: creds.slug,
        model: att.modelId,
        fallbackUsed: att.isFallback,
        ok: true,
        durationMs: Date.now() - started,
      })
      yield { done: true, model: att.modelId, provider: creds.slug }
      return
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      lastError = e instanceof Error ? e : new Error(msg)
      recordFailure(key, msg)
      void persistModelMetric({
        role,
        taskKind: opts.taskKind,
        provider: creds.slug,
        model: att.modelId,
        fallbackUsed: att.isFallback,
        ok: false,
        durationMs: Date.now() - started,
        errorCode: msg.slice(0, 80),
      })
      if (streamedAny) throw lastError
    }
  }

  throw lastError ?? new Error('No enabled AI provider available for streaming.')
}
