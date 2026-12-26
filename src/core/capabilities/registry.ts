import { db } from '@/lib/db'
import { createLogger } from '@/lib/logger'
import { getPermissionLevel } from '@/lib/aria/permissions'
import { checkActionPolicy } from '@/lib/aria/safety'
import type { CapabilityContext, CapabilityDefinition, CapabilityInvocationResult } from './types'

const log = createLogger('core.capabilities.registry')

const globalForCap = globalThis as unknown as {
  __jarvisCapabilities?: Map<string, CapabilityDefinition>
  __jarvisCapSynced?: boolean
}

const registry: Map<string, CapabilityDefinition> =
  globalForCap.__jarvisCapabilities ?? (globalForCap.__jarvisCapabilities = new Map())

export function registerCapability<I extends import('zod').ZodTypeAny, O extends import('zod').ZodTypeAny>(
  def: CapabilityDefinition<I, O>,
): void {
  registry.set(def.id, def as unknown as CapabilityDefinition)
}

export function getCapability(id: string): CapabilityDefinition | undefined {
  return registry.get(id)
}

export function listRegisteredCapabilities(): CapabilityDefinition[] {
  return Array.from(registry.values())
}

export async function syncCapabilitiesToDb(): Promise<void> {
  if (globalForCap.__jarvisCapSynced) return
  try {
    for (const cap of registry.values()) {
      await db.capability.upsert({
        where: { id: cap.id },
        update: {
          name: cap.name,
          description: cap.description,
          version: cap.version,
          category: cap.category,
          permissionKey: cap.permissionKey,
          riskClass: cap.riskClass,
          schemaJson: JSON.stringify(cap.schemaDescription),
          source: cap.source ?? 'builtin',
        },
        create: {
          id: cap.id,
          name: cap.name,
          description: cap.description,
          version: cap.version,
          category: cap.category,
          permissionKey: cap.permissionKey,
          riskClass: cap.riskClass,
          enabled: true,
          health: 'unknown',
          schemaJson: JSON.stringify(cap.schemaDescription),
          source: cap.source ?? 'builtin',
        },
      })
    }
    globalForCap.__jarvisCapSynced = true
  } catch (e) {
    log.warn('Capability DB sync deferred', { error: e instanceof Error ? e.message : String(e) })
  }
}

export async function listCapabilitiesWithStatus() {
  await syncCapabilitiesToDb()
  const rows = await db.capability.findMany({ orderBy: [{ category: 'asc' }, { id: 'asc' }] })
  const lastRuns = await db.capabilityTestRun.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  const latestByCap = new Map<string, (typeof lastRuns)[number]>()
  for (const r of lastRuns) {
    if (!latestByCap.has(r.capabilityId)) latestByCap.set(r.capabilityId, r)
  }
  return rows.map((r) => {
    const def = registry.get(r.id)
    const lastRun = latestByCap.get(r.id)
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      version: r.version,
      category: r.category,
      permissionKey: r.permissionKey,
      riskClass: r.riskClass,
      enabled: r.enabled,
      health: r.health,
      lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      lastError: r.lastError,
      source: r.source,
      schema: safeJsonParse(r.schemaJson),
      hasSampleInput: Boolean(def?.sampleInput),
      sampleInput: def?.sampleInput ?? {},
      lastTest: lastRun
        ? {
            passed: lastRun.passed,
            durationMs: lastRun.durationMs,
            createdAt: lastRun.createdAt.toISOString(),
            error: lastRun.error,
          }
        : null,
    }
  })
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

export async function setCapabilityEnabled(id: string, enabled: boolean) {
  const row = await db.capability.findUnique({ where: { id } })
  if (!row) return null
  if (!enabled && row.riskClass === 'critical') {
    throw new Error('Core safety capabilities cannot be disabled.')
  }
  return db.capability.update({ where: { id }, data: { enabled } })
}

export async function invokeCapability(
  id: string,
  rawInput: Record<string, unknown>,
  ctx: CapabilityContext = {},
): Promise<CapabilityInvocationResult> {
  const started = Date.now()
  const def = registry.get(id)
  if (!def) {
    return {
      ok: false,
      status: 'failed',
      summary: `Unknown capability "${id}"`,
      error: `Capability "${id}" is not registered.`,
      durationMs: Date.now() - started,
    }
  }

  await syncCapabilitiesToDb()
  const dbRow = await db.capability.findUnique({ where: { id } })
  if (dbRow && !dbRow.enabled) {
    return {
      ok: false,
      status: 'blocked',
      summary: `Capability "${id}" is disabled in Builder Mode.`,
      error: 'Capability disabled',
      durationMs: Date.now() - started,
    }
  }

  const parsed = def.inputSchema.safeParse(rawInput ?? {})
  if (!parsed.success) {
    return {
      ok: false,
      status: 'failed',
      summary: `Invalid input for ${id}`,
      error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      durationMs: Date.now() - started,
    }
  }

  // Layer A deterministic policy gate + DB permission check
  const policy = checkActionPolicy(id, parsed.data as Record<string, unknown>, Boolean(ctx.confirmed))
  if (policy.verdict === 'block') {
    return {
      ok: false,
      status: 'blocked',
      summary: policy.reason,
      error: policy.reason,
      durationMs: Date.now() - started,
    }
  }

  const perm = await getPermissionLevel(def.permissionKey)
  if (perm.level >= 3) {
    return {
      ok: false,
      status: 'blocked',
      summary: `Blocked by permission policy (${def.permissionKey} = never).`,
      error: 'Permission level 3 (locked)',
      durationMs: Date.now() - started,
    }
  }
  if ((perm.level === 2 || policy.verdict === 'confirm') && !ctx.confirmed) {
    return {
      ok: false,
      status: 'awaiting_approval',
      summary: `Approval required before running ${def.name}.`,
      durationMs: Date.now() - started,
    }
  }

  if (ctx.dryRun) {
    return {
      ok: true,
      status: 'completed',
      data: { dryRun: true, validatedInput: parsed.data },
      summary: `Dry-run validated ${id}`,
      durationMs: Date.now() - started,
    }
  }

  try {
    const output = await def.run(parsed.data, ctx)
    const outParsed = def.outputSchema.safeParse(output)
    const data = (outParsed.success ? outParsed.data : output) as Record<string, unknown>
    await db.capability
      .update({
        where: { id },
        data: { health: 'healthy', lastCheckedAt: new Date(), lastError: null },
      })
      .catch(() => undefined)
    return {
      ok: true,
      status: data.status === 'needs_user_auth' || data.status === 'needs_user_captcha' ? 'needs_user' : 'completed',
      data,
      summary: String(data.summary ?? data.message ?? `Executed ${def.name}`),
      durationMs: Date.now() - started,
    }
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e)
    await db.capability
      .update({
        where: { id },
        data: { health: 'degraded', lastCheckedAt: new Date(), lastError: err.slice(0, 300) },
      })
      .catch(() => undefined)
    return {
      ok: false,
      status: 'failed',
      summary: `Capability ${def.name} failed: ${err}`,
      error: err,
      durationMs: Date.now() - started,
    }
  }
}

export async function testCapabilityInLab(
  id: string,
  input?: Record<string, unknown>,
  dryRun = false,
) {
  const def = registry.get(id)
  if (!def) throw new Error(`Unknown capability: ${id}`)
  const payload = input && Object.keys(input).length > 0 ? input : ((def.sampleInput as Record<string, unknown>) ?? {})
  const res = await invokeCapability(id, payload, { confirmed: true, dryRun })
  const run = await db.capabilityTestRun.create({
    data: {
      capabilityId: id,
      passed: res.ok,
      durationMs: res.durationMs,
      inputJson: JSON.stringify(payload),
      outputJson: JSON.stringify(res.data ?? { summary: res.summary }),
      error: res.error ?? null,
    },
  })
  return { result: res, testRun: run }
}
