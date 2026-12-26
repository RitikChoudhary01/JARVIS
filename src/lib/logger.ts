/**
 * Structured JSON logger with automatic secret redaction.
 * Ensures API keys, Bearer tokens, passphrases, and local bridge tokens
 * are never emitted to logs, traces, or UI diagnostics.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]'],
  [/\b(sk-[A-Za-z0-9_\-]{10,})\b/g, '[REDACTED_OPENAI_KEY]'],
  [/\b(sk-ant-[A-Za-z0-9_\-]{10,})\b/g, '[REDACTED_ANTHROPIC_KEY]'],
  [/\b(AIza[0-9A-Za-z\-_]{20,})\b/g, '[REDACTED_GOOGLE_KEY]'],
  [/\b(pplx-[A-Za-z0-9_\-]{10,})\b/g, '[REDACTED_PERPLEXITY_KEY]'],
  [/(["']?(?:api[_-]?key|token|secret|password|passphrase|x-aria-token|authorization)["']?\s*[:=]\s*["']?)([^"'\s,;}{]{6,})/gi, '$1[REDACTED]'],
]

export function redactSecrets(input: string): string {
  let out = input
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, replacement)
  }
  return out
}

export function redactUnknown(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[TRUNCATED]'
  if (typeof value === 'string') return redactSecrets(value)
  if (Array.isArray(value)) return value.map((v) => redactUnknown(v, depth + 1))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(apiKey|token|secret|password|passphrase|bridgeToken|headersEnc|envEnc|apiKeyEnc)$/i.test(k)) {
        out[k] = v ? '[REDACTED]' : ''
      } else {
        out[k] = redactUnknown(v, depth + 1)
      }
    }
    return out
  }
  return value
}

function emit(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    msg: redactSecrets(message),
    ...(meta ? { meta: redactUnknown(meta) } : {}),
  }
  const line = JSON.stringify(entry)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else if (level === 'debug' && process.env.LOG_LEVEL !== 'debug') return
  else console.log(line)
}

export function createLogger(scope: string) {
  return {
    debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', scope, msg, meta),
    info: (msg: string, meta?: Record<string, unknown>) => emit('info', scope, msg, meta),
    warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', scope, msg, meta),
    error: (msg: string, meta?: Record<string, unknown>) => emit('error', scope, msg, meta),
  }
}
