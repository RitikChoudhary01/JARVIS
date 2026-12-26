export type ProviderKind =
  | 'azure_foundry'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openai_compatible'

export type ModelRole = 'fast' | 'reasoning' | 'vision' | 'extract' | 'voice'

export type ModelTaskKind =
  | 'chat'
  | 'reply'
  | 'classify'
  | 'summarize'
  | 'extract'
  | 'plan'
  | 'analyze'
  | 'report'
  | 'debug'
  | 'deep'
  | 'vision'

export interface ModelContentPart {
  type: 'text' | 'image_url'
  text?: string
  imageUrl?: string
}

export interface ModelMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | ModelContentPart[]
}

export interface ModelRequest {
  model: string
  messages: ModelMessage[]
  temperature?: number
  maxTokens?: number
  jsonMode?: boolean
  timeoutMs?: number
}

export interface ModelResponse {
  text: string
  model: string
  provider: string
  usage: {
    inputTokens: number
    outputTokens: number
  }
  durationMs: number
}

export interface ModelStreamChunk {
  delta: string
  done?: boolean
}

export interface ProviderCredentials {
  id: string
  slug: string
  name: string
  kind: ProviderKind
  baseUrl: string
  apiVersion?: string
  apiKey: string
  models: string[]
  enabled: boolean
}

export interface ModelAdapter {
  readonly slug: string
  readonly kind: ProviderKind
  complete(req: ModelRequest, signal?: AbortSignal): Promise<ModelResponse>
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamChunk>
  healthCheck(model?: string): Promise<{ ok: boolean; latencyMs: number; detail?: string }>
}
