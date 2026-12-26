import { routerChat, routerVision } from './router'

export interface LLMOptions {
  temperature?: number
  maxTokens?: number
  thinking?: boolean
}

/** Compatibility shim forwarding legacy zai callers through the unified model router. */
export async function llmChat(system: string, user: string, opts: LLMOptions = {}): Promise<string> {
  return routerChat(system, user, {
    taskKind: opts.thinking ? 'analyze' : 'chat',
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
  })
}

export async function llmVision(
  instruction: string,
  imageBase64: string,
  mime = 'image/png',
): Promise<string> {
  return routerVision(instruction, imageBase64, mime)
}
