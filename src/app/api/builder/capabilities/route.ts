import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ensureBuiltinCapabilitiesRegistered } from '@/core/capabilities/packs/builtin'
import {
  listCapabilitiesWithStatus,
  setCapabilityEnabled,
  testCapabilityInLab,
} from '@/core/capabilities/registry'

export const dynamic = 'force-dynamic'

const ActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('toggle'),
    id: z.string().min(1),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal('test'),
    id: z.string().min(1),
    input: z.record(z.string(), z.any()).optional(),
    dryRun: z.boolean().optional(),
  }),
])

export async function GET() {
  ensureBuiltinCapabilitiesRegistered()
  const capabilities = await listCapabilitiesWithStatus()
  return NextResponse.json({ capabilities })
}

export async function POST(req: Request) {
  try {
    ensureBuiltinCapabilitiesRegistered()
    const raw = await req.json()
    const parsed = ActionSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    if (parsed.data.action === 'toggle') {
      const updated = await setCapabilityEnabled(parsed.data.id, parsed.data.enabled)
      if (!updated) return NextResponse.json({ error: 'Capability not found' }, { status: 404 })
      return NextResponse.json({ ok: true, capability: updated })
    }

    const out = await testCapabilityInLab(
      parsed.data.id,
      parsed.data.input,
      Boolean(parsed.data.dryRun),
    )
    return NextResponse.json({ ok: out.result.ok, ...out })
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    )
  }
}
