/* ------------------------------------------------------------------------
   ARIA AI - her mind uses Azure AI Foundry `model-router` / Azure OpenAI.
   Strict neural TTS (Neerja & Swara) via Python device bridge edge-tts.
------------------------------------------------------------------------- */

import dns from 'node:dns'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { synthesize, type SpeakOptions, type SpokenAudio } from './tts.ts'

dns.setDefaultResultOrder('ipv4first')

const HERE = path.dirname(fileURLToPath(import.meta.url))

function hasAzureEnv(): boolean {
  return Boolean(
    (process.env.AZURE_OPENAI_BASE_URL || process.env.AZURE_OPENAI_ENDPOINT) &&
    process.env.AZURE_OPENAI_API_KEY,
  )
}

function loadRootEnvIfNeeded() {
  if (hasAzureEnv()) return
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(HERE, '../../.env'),
  ]
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      const content = fs.readFileSync(file, 'utf8')
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        if (eq === -1) continue
        const key = line.slice(0, eq).trim()
        let val = line.slice(eq + 1).trim()
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1)
        }
        if (!(key in process.env)) process.env[key] = val
      }
      if (hasAzureEnv()) return
    } catch {
      /* ignore */
    }
  }
}

function getAzureConfig(deploymentOverride?: string) {
  loadRootEnvIfNeeded()
  const rawEndpoint = (process.env.AZURE_OPENAI_BASE_URL || process.env.AZURE_OPENAI_ENDPOINT || '')
    .trim()
    .replace(/\/+$/, '')
  const apiKey = (process.env.AZURE_OPENAI_API_KEY || '').trim()
  const apiVersion = (process.env.AZURE_OPENAI_API_VERSION || '2025-04-01-preview').trim()
  const routerDeployment = (
    process.env.ARIA_MODEL_FAST ||
    process.env.AZURE_OPENAI_MODEL ||
    'gpt-4.1-mini'
  ).trim()
  const voiceDeployment = (
    deploymentOverride ||
    process.env.AZURE_OPENAI_VOICE_DEPLOYMENT ||
    'gpt-4.1-mini'
  ).trim()

  if (!rawEndpoint || !apiKey) {
    throw new Error('Azure OpenAI configuration missing in .env')
  }

  let baseHost = rawEndpoint
  let usesV1 = /\/openai\/v1$/i.test(rawEndpoint)
  try {
    const u = new URL(rawEndpoint)
    baseHost = `${u.protocol}//${u.host}`
    if (/\/openai\/v1\/?$/i.test(u.pathname)) usesV1 = true
  } catch {
    /* keep rawEndpoint */
  }

  const urlFor = (dep: string) =>
    usesV1
      ? `${baseHost}/openai/v1/chat/completions`
      : `${baseHost}/openai/deployments/${encodeURIComponent(dep)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`

  return { url: urlFor(voiceDeployment), urlFor, apiKey, deployment: voiceDeployment, fallbackDeployment: routerDeployment }
}

/** Pre-warm TLS/DNS connection pool to Azure OpenAI and discover Speech region + STS token on startup. */
let cachedSpeechRegion = (process.env.AZURE_SPEECH_REGION || '').trim()
let cachedSpeechToken = ''
let cachedSpeechTokenExpiresAt = 0

async function resolveSpeechCredentials(): Promise<{ key: string; region: string; token: string } | null> {
  loadRootEnvIfNeeded()
  const key = (process.env.AZURE_SPEECH_KEY || process.env.AZURE_SPEECH_API_KEY || process.env.AZURE_OPENAI_API_KEY || '').trim()
  if (!key) return null
  const now = Date.now()
  if (cachedSpeechRegion && cachedSpeechToken && now < cachedSpeechTokenExpiresAt) {
    return { key, region: cachedSpeechRegion, token: cachedSpeechToken }
  }
  const rawEndpoint = (process.env.AZURE_OPENAI_BASE_URL || process.env.AZURE_OPENAI_ENDPOINT || '').trim()
  if (!rawEndpoint) return null
  try {
    const u = new URL(rawEndpoint)
    const stsRes = await fetch(`${u.protocol}//${u.host}/sts/v1.0/issueToken`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': key },
      signal: AbortSignal.timeout(5000),
    })
    if (stsRes.ok) {
      const jwt = (await stsRes.text()).trim()
      const payload = jwt.split('.')[1]
      if (payload) {
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { region?: string }
        if (claims.region) {
          cachedSpeechRegion = String(claims.region).trim()
          cachedSpeechToken = jwt
          cachedSpeechTokenExpiresAt = now + 7 * 60_000
          return { key, region: cachedSpeechRegion, token: cachedSpeechToken }
        }
      }
    }
  } catch {
    /* ignore */
  }
  if (cachedSpeechRegion) {
    return { key, region: cachedSpeechRegion, token: cachedSpeechToken }
  }
  return null
}

export async function warmAzure(): Promise<void> {
  try {
    void resolveSpeechCredentials()
    const { url, apiKey, deployment } = getAzureConfig()
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
      body: JSON.stringify({
        model: deployment,
        messages: [{ role: 'user', content: 'hi' }],
        max_completion_tokens: 1,
        stream: false,
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => undefined)
  } catch {
    /* non-fatal */
  }
}

function isAbortError(e: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (e instanceof Error && e.name === 'AbortError') return true
  return false
}

/** Fast backoff with jitter for 429 rate limits and transient network/5xx errors. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 2, baseDelayMs = 250, signal?: AbortSignal): Promise<T> {
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      return await fn()
    } catch (e) {
      if (isAbortError(e, signal)) throw e
      lastError = e
      const msg = e instanceof Error ? e.message : String(e)
      const retryable =
        /429|too many requests|rate limit|timeout|econnreset|enotfound|fetch failed/i.test(msg) ||
        /status 5\d{2}/.test(msg)
      if (!retryable || i === attempts - 1) throw e
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i + Math.random() * 150))
    }
  }
  throw lastError
}

function normalizeMessages(messages: { role: 'assistant' | 'user' | 'system'; content: string }[]) {
  if (messages.length > 0 && messages[0].role === 'assistant') {
    return [{ role: 'system' as const, content: messages[0].content }, ...messages.slice(1)]
  }
  return messages
}

function getAriaToken(): string {
  try {
    const tokenFile = path.resolve(HERE, '../../device-agent/aria_token.txt')
    if (fs.existsSync(tokenFile)) {
      return fs.readFileSync(tokenFile, 'utf8').trim()
    }
  } catch {
    /* ignore */
  }
  return process.env.ARIA_TOKEN || ''
}

const JARVIS_PHRASE_HINTS = [
  'Jarvis',
  'JARVIS',
  'Hey Jarvis',
  'Hello Jarvis',
  'ChatGPT',
  'Perplexity',
  'Claude',
  'Gemini',
  'Antigravity',
  'Chrome',
  'Edge',
  'YouTube',
  'Google',
  'GitHub',
  'WhatsApp',
  'Discord',
  'Spotify',
  'Notepad',
  'Calculator',
  'VS Code',
  'Visual Studio Code',
  'Obsidian',
  'PowerShell',
  'Terminal',
  'Skydive',
  'n8n',
  'Next.js',
  'Python',
  'Haan',
  'Nahi',
  'Ruko',
  'Kholo',
  'Bolo',
  'Band karo',
  'Chalu karo',
  'Kaise ho',
  'Kya haal hai',
]

export interface StreamingRecognizer {
  pushPcm: (pcm: Buffer) => void
  finish: (timeoutMs?: number) => Promise<{ text: string; confidence: number; locale: string } | null>
  cancel: () => void
}

function buildSpeechTextMessage(pathName: string, reqId: string, body: Record<string, unknown>): string {
  return `X-RequestId:${reqId}\r\nContent-Type:application/json; charset=utf-8\r\nPath:${pathName}\r\n\r\n${JSON.stringify(body)}`
}

function buildSpeechAudioMessage(reqId: string, chunk: Buffer): Buffer {
  const hdr = Buffer.from(
    `Path:audio\r\nX-RequestId:${reqId}\r\nX-Timestamp:${new Date().toISOString()}\r\nContent-Type:audio/x-wav\r\n\r\n`,
    'utf8',
  )
  const out = Buffer.allocUnsafe(2 + hdr.length + chunk.length)
  out.writeUInt16BE(hdr.length, 0)
  hdr.copy(out, 2)
  chunk.copy(out, 2 + hdr.length)
  return out
}

function buildPcmWavHeader(): Buffer {
  const hdr = Buffer.alloc(44)
  hdr.write('RIFF', 0)
  hdr.writeUInt32LE(36, 4)
  hdr.write('WAVE', 8)
  hdr.write('fmt ', 12)
  hdr.writeUInt32LE(16, 16)
  hdr.writeUInt16LE(1, 20)
  hdr.writeUInt16LE(1, 22)
  hdr.writeUInt32LE(16000, 24)
  hdr.writeUInt32LE(32000, 28)
  hdr.writeUInt16LE(2, 32)
  hdr.writeUInt16LE(16, 34)
  hdr.write('data', 36)
  hdr.writeUInt32LE(0, 40)
  return hdr
}

/**
 * Real-time Azure Speech WebSocket streaming recognizer with PhraseList biasing.
 * Emits live word-by-word partial transcripts while the user is still speaking.
 */
export function createStreamingRecognizer(opts: {
  language?: string
  onPartial: (text: string) => void
}): StreamingRecognizer {
  const locale = opts.language?.toLowerCase().startsWith('hi') ? 'hi-IN' : 'en-IN'
  const reqId = randomUUID().replace(/-/g, '')
  const connId = randomUUID().replace(/-/g, '')
  const pendingPcm: Buffer[] = []
  let pendingBytes = 0
  let ws: WebSocket | null = null
  let wsOpen = false
  let cancelled = false
  let endedAudioSent = false
  let finishRequested = false
  let settled = false
  let resolveFinish: ((v: { text: string; confidence: number; locale: string } | null) => void) | null = null
  let finishTimer: ReturnType<typeof setTimeout> | null = null
  const finalSegments: string[] = []
  const confidences: number[] = []
  let lastHyp = ''

  const cleanup = () => {
    if (finishTimer) {
      clearTimeout(finishTimer)
      finishTimer = null
    }
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close()
        }
      } catch {
        /* ignore */
      }
      ws = null
    }
  }

  const settle = () => {
    if (settled) return
    settled = true
    cleanup()
    const combined = finalSegments.join(' ').trim() || lastHyp.trim()
    const avgConf = confidences.length
      ? confidences.reduce((a, b) => a + b, 0) / confidences.length
      : lastHyp
        ? 0.62
        : 0
    if (resolveFinish) {
      const res = resolveFinish
      resolveFinish = null
      if (!combined || (avgConf > 0 && avgConf < 0.45)) {
        res(null)
      } else {
        res({ text: combined, confidence: avgConf || 0.7, locale })
      }
    }
  }

  const sendEndOfAudio = () => {
    if (!ws || !wsOpen || endedAudioSent) return
    endedAudioSent = true
    try {
      ws.send(buildSpeechAudioMessage(reqId, Buffer.alloc(0)))
    } catch {
      settle()
    }
  }

  void (async () => {
    try {
      const creds = await resolveSpeechCredentials()
      if (!creds || cancelled) {
        if (finishRequested) settle()
        return
      }
      const wsUrl = `wss://${creds.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(locale)}&format=detailed&profanity=raw&X-ConnectionId=${connId}`
      const headers: Record<string, string> = creds.token
        ? { Authorization: `Bearer ${creds.token}` }
        : { 'Ocp-Apim-Subscription-Key': creds.key }
      const socket = new WebSocket(wsUrl, { headers, handshakeTimeout: 5000 })
      ws = socket

      socket.on('open', () => {
        if (cancelled) {
          cleanup()
          return
        }
        wsOpen = true
        try {
          socket.send(
            buildSpeechTextMessage('speech.config', reqId, {
              context: {
                system: { version: '1.0' },
                os: { platform: 'Windows', name: 'JARVIS', version: '2.0' },
                device: { manufacturer: 'JARVIS', model: 'Voice', version: '2' },
              },
            }),
          )
          socket.send(
            buildSpeechTextMessage('speech.context', reqId, {
              phraseDetection: { mode: 'Conversation' },
              dgi: {
                Groups: [
                  {
                    Type: 'Generic',
                    Items: JARVIS_PHRASE_HINTS.map((Text) => ({ Text })),
                  },
                ],
              },
            }),
          )
          socket.send(buildSpeechAudioMessage(reqId, buildPcmWavHeader()))
          for (const chunk of pendingPcm) {
            socket.send(buildSpeechAudioMessage(reqId, chunk))
          }
          pendingPcm.length = 0
          pendingBytes = 0
          if (finishRequested) sendEndOfAudio()
        } catch {
          settle()
        }
      })

      socket.on('message', (data) => {
        if (cancelled) return
        const raw = typeof data === 'string' ? data : data.toString('utf8')
        const sep = raw.indexOf('\r\n\r\n')
        if (sep === -1) return
        const hdr = raw.slice(0, sep)
        const body = raw.slice(sep + 4).trim()
        const pathMatch = hdr.match(/Path:([^\r\n]+)/i)
        const msgPath = pathMatch?.[1]?.trim().toLowerCase()
        if (!msgPath) return

        if (msgPath === 'speech.hypothesis') {
          try {
            const parsed = JSON.parse(body) as { Text?: string }
            const hyp = (parsed.Text || '').trim()
            if (hyp) {
              lastHyp = hyp
              const liveText = [...finalSegments, hyp].join(' ').trim()
              if (liveText) opts.onPartial(liveText)
            }
          } catch {
            /* ignore partial parse error */
          }
          return
        }

        if (msgPath === 'speech.phrase') {
          try {
            const parsed = JSON.parse(body) as {
              RecognitionStatus?: string
              DisplayText?: string
              NBest?: { Display?: string; Confidence?: number }[]
            }
            if (parsed.RecognitionStatus === 'Success') {
              const top = parsed.NBest?.[0]
              const seg = (parsed.DisplayText || top?.Display || '').trim()
              const conf = Number(top?.Confidence ?? 0) || 0
              if (seg) {
                finalSegments.push(seg)
                lastHyp = ''
                if (conf > 0) confidences.push(conf)
                opts.onPartial(finalSegments.join(' ').trim())
              }
            }
          } catch {
            /* ignore */
          }
          return
        }

        if (msgPath === 'turn.end') {
          settle()
        }
      })

      socket.on('error', () => {
        if (finishRequested) settle()
      })
      socket.on('close', () => {
        wsOpen = false
        if (finishRequested) settle()
      })
    } catch {
      if (finishRequested) settle()
    }
  })()

  return {
    pushPcm(pcm: Buffer) {
      if (cancelled || endedAudioSent || pcm.length === 0) return
      if (ws && wsOpen && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(buildSpeechAudioMessage(reqId, pcm))
        } catch {
          /* fallback handled on finish */
        }
        return
      }
      if (pendingBytes < 512 * 1024) {
        pendingPcm.push(pcm)
        pendingBytes += pcm.length
      }
    },
    finish(timeoutMs = 2400) {
      if (cancelled || settled) return Promise.resolve(null)
      finishRequested = true
      return new Promise((resolve) => {
        resolveFinish = resolve
        if (ws && wsOpen) {
          sendEndOfAudio()
        } else if (!ws && pendingBytes === 0) {
          settle()
          return
        }
        finishTimer = setTimeout(() => {
          settle()
        }, timeoutMs)
      })
    },
    cancel() {
      cancelled = true
      settled = true
      if (resolveFinish) {
        const res = resolveFinish
        resolveFinish = null
        res(null)
      }
      cleanup()
    },
  }
}

/**
 * her ears - audio (base64 WAV) to words.
 * Primary: Azure Speech STT (en-IN / hi-IN) for high-accuracy recognition of apps,
 *          Indian English, and Hinglish.
 * Fallback: Python device bridge Faster-Whisper (:8844/audio/transcribe).
 */
async function azureSttOnce(
  creds: { key: string; region: string },
  wavBuf: Buffer,
  locale: string,
): Promise<{ text: string; confidence: number; locale: string } | null> {
  const sttUrl = `https://${creds.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(locale)}&format=detailed&profanity=raw`
  const azRes = await fetch(sttUrl, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': creds.key,
      'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
      Accept: 'application/json',
    },
    body: new Uint8Array(wavBuf),
    signal: AbortSignal.timeout(8000),
  })
  if (!azRes.ok) return null
  const data = (await azRes.json()) as {
    RecognitionStatus?: string
    DisplayText?: string
    NBest?: { Display?: string; Confidence?: number }[]
  }
  const top = data?.NBest?.[0]
  const text = (data?.DisplayText || top?.Display || '').trim()
  const conf = Number(top?.Confidence ?? 0) || 0
  if (!text || (conf > 0 && conf < 0.45)) return null
  return { text, confidence: conf || 0.65, locale }
}

export async function transcribe(audioB64: string, language = 'auto'): Promise<string> {
  const cleanB64 = audioB64.replace(/^data:[^,]+,/, '').trim()
  if (!cleanB64) return ''

  // 1. Primary: Azure Speech STT — keeps clean Latin/English script (`en-IN` / `en-US`) unless user pins Hindi (`hi`)
  try {
    const creds = await resolveSpeechCredentials()
    if (creds) {
      const wavBuf = Buffer.from(cleanB64, 'base64')
      if (wavBuf.length > 1000) {
        const t0 = Date.now()
        const norm = language.toLowerCase()
        if (norm.startsWith('hi')) {
          const hiRes = await azureSttOnce(creds, wavBuf, 'hi-IN')
          if (hiRes?.text) {
            console.info(`[voice-stt] azure(hi-IN conf=${hiRes.confidence.toFixed(2)}) ${Date.now() - t0}ms: "${hiRes.text}"`)
            return hiRes.text
          }
        } else {
          const [inRes, usRes] = await Promise.all([
            azureSttOnce(creds, wavBuf, 'en-IN').catch(() => null),
            azureSttOnce(creds, wavBuf, 'en-US').catch(() => null),
          ])
          const picked =
            inRes && usRes
              ? inRes.confidence + 0.04 >= usRes.confidence
                ? inRes
                : usRes
              : inRes || usRes
          if (picked?.text) {
            console.info(`[voice-stt] azure(${picked.locale} conf=${picked.confidence.toFixed(2)}) ${Date.now() - t0}ms: "${picked.text}"`)
            return picked.text
          }
        }
      }
    }
  } catch (err) {
    console.warn('[voice-stt] azure fallback:', err instanceof Error ? err.message : err)
  }

  // 2. Offline Fallback: Python device bridge Faster-Whisper
  const token = getAriaToken()
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (token) headers['X-Aria-Token'] = token
    const res = await fetch('http://127.0.0.1:8844/audio/transcribe', {
      method: 'POST',
      headers,
      body: JSON.stringify({ audio_base64: cleanB64, language }),
      signal: AbortSignal.timeout(18000),
    })
    if (res.ok) {
      const data = (await res.json()) as { data?: { text?: string }; text?: string }
      const text = (data?.data?.text ?? data?.text ?? '').trim()
      if (text) return text
    }
  } catch {
    /* bridge asleep or timeout */
  }

  return ''
}

/**
 * her voice - words to audio.
 *
 * The actual engine (Azure Speech / this laptop's Windows neural voices)
 * lives in ./tts, so her mouth can be replaced without touching the
 * conversation pipeline.
 */
export async function speak(
  text: string,
  voice: string,
  speed: number,
  style?: SpeakOptions['style'],
  language?: SpeakOptions['language'],
): Promise<SpokenAudio> {
  return withRetry(() => synthesize(text, { voice, speed, style, language }), 2, 400)
}

/** her mind - one completion via Azure AI Foundry model-router */
export async function complete(
  messages: { role: 'assistant' | 'user'; content: string }[],
  signal?: AbortSignal,
): Promise<string> {
  const { url, apiKey, deployment } = getAzureConfig()
  try {
    const json = await withRetry(
      async () => {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify({
            model: deployment,
            messages: normalizeMessages(messages),
            max_completion_tokens: 3000,
            temperature: Math.min(2, Math.max(0, Number(process.env.ARIA_CHAT_TEMPERATURE || 0.72) || 0.72)),
            top_p: 0.9,
            presence_penalty: 0.35,
            frequency_penalty: 0.3,
            stream: false,
          }),
          signal,
        })
        if (!res.ok) {
          throw new Error(`Azure OpenAI request failed with status ${res.status}: ${await res.text()}`)
        }
        return (await res.json()) as {
          model?: string
          choices?: { message?: { content?: string } }[]
        }
      },
      4,
      1000,
      signal,
    )
    console.info(`[model-router] tag=voice-complete deployment=${deployment} routed_model=${json.model || 'unknown'}`)
    return json.choices?.[0]?.message?.content ?? ''
  } catch (e) {
    if (isAbortError(e, signal)) return ''
    throw e
  }
}

/**
 * Her mind, streaming via low-latency Azure voice deployment (with fallback to model-router).
 * Tokens call onToken() the moment they land. Pass an AbortSignal to cancel mid-stream (barge-in).
 */
export async function completeStream(
  messages: { role: 'assistant' | 'user'; content: string }[],
  onToken: (token: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const { urlFor, apiKey, deployment, fallbackDeployment } = getAzureConfig()
  const candidates = deployment === fallbackDeployment ? [deployment] : [deployment, fallbackDeployment]
  let full = ''
  let lastError: unknown = null

  for (const dep of candidates) {
    const depController = new AbortController()
    const onAbort = () => depController.abort(signal?.reason)
    if (signal?.aborted) return full
    signal?.addEventListener('abort', onAbort, { once: true })
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const armTimeout = (ms: number) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => depController.abort(new Error('stream timeout')), ms)
    }
    armTimeout(25_000)

    try {
      const res = await withRetry(
        async () => {
          const r = await fetch(urlFor(dep), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'api-key': apiKey,
            },
            body: JSON.stringify({
              model: dep,
              messages: normalizeMessages(messages),
              max_completion_tokens: 800,
              temperature: Math.min(2, Math.max(0, Number(process.env.ARIA_CHAT_TEMPERATURE || 0.72) || 0.72)),
              top_p: 0.9,
              presence_penalty: 0.35,
              frequency_penalty: 0.3,
              response_format: { type: 'json_object' },
              stream: true,
            }),
            signal: depController.signal,
          })
          if (!r.ok) {
            throw new Error(`Azure OpenAI request failed with status ${r.status}: ${await r.text()}`)
          }
          return r
        },
        2,
        250,
        depController.signal,
      )

      if (res.body) {
        reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let loggedModel = false
        for (; ;) {
          armTimeout(25_000)
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data:')) continue
            const data = trimmed.slice(5).trim()
            if (!data || data === '[DONE]') continue
            try {
              const parsed = JSON.parse(data) as {
                model?: string
                choices?: { delta?: { content?: string }; message?: { content?: string } }[]
              }
              if (!loggedModel && parsed.model) {
                console.info(`[model-router] tag=voice-stream deployment=${dep} routed_model=${parsed.model} (stream)`)
                loggedModel = true
              }
              const token =
                parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? ''
              if (token) {
                full += token
                onToken(token)
              }
            } catch {
              /* a malformed line never kills the stream */
            }
          }
        }
        if (full) return full
        throw new Error('stream produced no content')
      }

      const fallback = (await res.json()) as { model?: string; choices?: { message?: { content?: string } }[] }
      console.info(`[model-router] tag=voice-stream deployment=${dep} routed_model=${fallback.model || 'unknown'}`)
      const text = fallback?.choices?.[0]?.message?.content ?? ''
      if (!text) throw new Error('empty completion')
      onToken(text)
      return text
    } catch (e) {
      if (isAbortError(e, signal)) return full
      lastError = e
      console.warn(`[voice-ai] ${dep} failed:`, e instanceof Error ? e.message.slice(0, 140) : e)
      if (full) return full // already started speaking; don't switch mid-reply
    } finally {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (reader) {
        try {
          await reader.cancel().catch(() => {})
        } catch {
          /* ignore */
        }
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('voice completion failed')
}
