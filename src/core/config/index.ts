import { z } from 'zod'

const EnvSchema = z.object({
  DATABASE_URL: z.string().default('file:../db/custom.db'),
  JARVIS_RUNTIME_URL: z.string().default('http://127.0.0.1:8844'),
  JARVIS_RUNTIME_WS: z.string().default('ws://127.0.0.1:8844/ws'),
  AZURE_OPENAI_ENDPOINT: z.string().optional(),
  AZURE_OPENAI_BASE_URL: z.string().optional(),
  AZURE_OPENAI_API_KEY: z.string().optional(),
  AZURE_OPENAI_API_VERSION: z.string().default('2025-04-01-preview'),
  AZURE_OPENAI_MODEL: z.string().optional(),
  AZURE_OPENAI_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(90000),
  ARIA_MODEL_FAST: z.string().optional(),
  ARIA_MODEL_GENERAL: z.string().optional(),
  ARIA_MODEL_REASONING: z.string().optional(),
  ARIA_MODEL_VISION: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  OLLAMA_BASE_URL: z.string().default('http://127.0.0.1:11434'),
})

export type JarvisEnvConfig = z.infer<typeof EnvSchema>

let cachedConfig: JarvisEnvConfig | null = null

export function getJarvisConfig(): JarvisEnvConfig {
  if (!cachedConfig) {
    const parsed = EnvSchema.safeParse(process.env)
    cachedConfig = parsed.success ? parsed.data : EnvSchema.parse({})
  }
  return cachedConfig
}

export function resetJarvisConfigCache(): void {
  cachedConfig = null
}
