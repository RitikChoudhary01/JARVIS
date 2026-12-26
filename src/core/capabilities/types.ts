import type { z } from 'zod'

export type CapabilityCategory =
  | 'os'
  | 'browser'
  | 'perception'
  | 'research'
  | 'memory'
  | 'files'
  | 'dev'
  | 'mcp'

export type RiskClass = 'safe' | 'low' | 'medium' | 'high' | 'critical'

export interface CapabilityContext {
  taskId?: string
  conversationId?: string
  confirmed?: boolean
  dryRun?: boolean
  signal?: AbortSignal
}

export interface CapabilityInvocationResult<T = Record<string, unknown>> {
  ok: boolean
  status: 'completed' | 'awaiting_approval' | 'blocked' | 'needs_user' | 'failed'
  data?: T
  summary: string
  error?: string
  durationMs: number
}

export interface CapabilityDefinition<I extends z.ZodTypeAny = z.ZodTypeAny, O extends z.ZodTypeAny = z.ZodTypeAny> {
  id: string
  name: string
  description: string
  version: string
  category: CapabilityCategory
  permissionKey: string
  riskClass: RiskClass
  source?: 'builtin' | 'plugin' | 'mcp'
  inputSchema: I
  outputSchema: O
  schemaDescription: Record<string, unknown>
  run: (input: z.infer<I>, ctx: CapabilityContext) => Promise<Record<string, unknown>>
  healthCheck?: () => Promise<{ ok: boolean; detail?: string }>
  sampleInput?: z.infer<I>
}
