import { NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import {
  listProvidersSafe,
  routeCompletion,
  upsertProviderConfig,
} from '@/core/models/router'

export const dynamic = 'force-dynamic'

const ActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('upsert_provider'),
    slug: z.string().min(2),
    name: z.string().min(1),
    kind: z.enum(['azure_foundry', 'openai', 'anthropic', 'gemini', 'openai_compatible']),
    baseUrl: z.string().optional(),
    apiVersion: z.string().optional(),
    apiKey: z.string().optional(),
    models: z.array(z.string()).optional(),
    enabled: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('set_route'),
    role: z.enum(['fast', 'reasoning', 'vision', 'extract', 'voice']),
    providerId: z.string().min(1),
    modelId: z.string().min(1),
    fallbackProviderId: z.string().optional(),
    fallbackModelId: z.string().optional(),
    temperature: z.number().min(0).max(2).optional(),
  }),
  z.object({
    action: z.literal('probe'),
    taskKind: z.enum(['chat', 'plan', 'analyze', 'vision', 'extract']).default('chat'),
    prompt: z.string().default('Reply with OK'),
  }),
])

export async function GET() {
  const [providers, routes] = await Promise.all([
    listProvidersSafe(),
    db.modelRoute.findMany({ orderBy: { role: 'asc' } }),
  ])
  return NextResponse.json({ providers, routes })
}

export async function POST(req: Request) {
  try {
    const raw = await req.json()
    const parsed = ActionSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    if (parsed.data.action === 'upsert_provider') {
      const saved = await upsertProviderConfig(parsed.data)
      return NextResponse.json({
        ok: true,
        provider: { id: saved.id, slug: saved.slug, name: saved.name, kind: saved.kind },
      })
    }

    if (parsed.data.action === 'set_route') {
      const saved = await db.modelRoute.upsert({
        where: { role: parsed.data.role },
        update: {
          providerId: parsed.data.providerId,
          modelId: parsed.data.modelId,
          fallbackProviderId: parsed.data.fallbackProviderId ?? null,
          fallbackModelId: parsed.data.fallbackModelId ?? null,
          ...(parsed.data.temperature !== undefined ? { temperature: parsed.data.temperature } : {}),
        },
        create: {
          role: parsed.data.role,
          providerId: parsed.data.providerId,
          modelId: parsed.data.modelId,
          fallbackProviderId: parsed.data.fallbackProviderId ?? null,
          fallbackModelId: parsed.data.fallbackModelId ?? null,
          temperature: parsed.data.temperature ?? 0.3,
        },
      })
      return NextResponse.json({ ok: true, route: saved })
    }

    const res = await routeCompletion({
      taskKind: parsed.data.taskKind,
      messages: [{ role: 'user', content: parsed.data.prompt }],
      maxTokens: 64,
    })
    return NextResponse.json({ ok: true, result: res })
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    )
  }
}
