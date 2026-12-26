import { randomUUID } from 'node:crypto'
import { ensureBuiltinCapabilitiesRegistered } from '@/core/capabilities/packs/builtin'
import { invokeCapability } from '@/core/capabilities/registry'
import { recordExecutionTrace } from '@/lib/aria/traces'

export interface FastPathMatch {
  capabilityId: string
  input: Record<string, unknown>
  reason: string
}

const APP_SHORTCUTS: Record<string, string> = {
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  edge: 'Microsoft Edge',
  notepad: 'Notepad',
  calculator: 'Calculator',
  calc: 'Calculator',
  explorer: 'File Explorer',
  'file explorer': 'File Explorer',
  vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code',
  code: 'Visual Studio Code',
  terminal: 'Windows Terminal',
  powershell: 'Windows PowerShell',
  spotify: 'Spotify',
  whatsapp: 'WhatsApp',
  settings: 'Settings',
}

/**
 * Deterministic zero-LLM Fast Path classifier.
 * Dispatches obvious single-intent commands in <30ms without spinning up an LLM.
 */
export function matchFastPath(rawMessage: string): FastPathMatch | null {
  const msg = rawMessage
    .trim()
    .replace(/^(?:hey\s+)?jarvis[\s,.:!?-]+/i, '')
    .replace(/^(?:please|kindly)\s+/i, '')
    .replace(/[.!?।\u0965,]+$/g, '')
    .replace(/\s+(?:please|now)$/i, '')
    .trim()
  if (!msg || msg.length > 120) return null

  // Only unambiguous atomic hardware/single-target shortcuts skip the AI orchestrator.
  // Any multi-step, YouTube/song/search/AI-web, or natural-language request MUST go to LangGraph AI.
  if (/\b(and|then|after|before|play|search|seach|find|ask|write|type|click|compare|analyze|plan|debug|build|create|save|song|video|music|gaana|bajao|chala[oy]?|for\s+me)\b/i.test(msg)) {
    return null
  }

  // 1. Volume commands ("volume 50%", "mute", "unmute", "volume up", "sound kam karo")
  const volSet = msg.match(/^(?:set\s+)?(?:volume|sound|awaaz)\s*(?:to|at|karo|kro)?\s*(\d{1,3})\s*%?$/i) ??
    msg.match(/^(\d{1,3})\s*%$/)
  if (volSet) {
    const level = Math.max(0, Math.min(100, Number(volSet[1])))
    return { capabilityId: 'os.volume', input: { action: 'set', level }, reason: `Fast Path volume ${level}%` }
  }
  if (/^(?:mute|sound\s*band|awaaz\s*band)$/i.test(msg)) {
    return { capabilityId: 'os.volume', input: { action: 'mute' }, reason: 'Fast Path mute' }
  }
  if (/^(?:unmute|sound\s*on)$/i.test(msg)) {
    return { capabilityId: 'os.volume', input: { action: 'unmute' }, reason: 'Fast Path unmute' }
  }
  if (/^(?:volume\s*up|awaaz\s*badhao|sound\s*up)$/i.test(msg)) {
    return { capabilityId: 'os.volume', input: { action: 'up' }, reason: 'Fast Path volume up' }
  }
  if (/^(?:volume\s*down|awaaz\s*kam|sound\s*kam|sound\s*down)$/i.test(msg)) {
    return { capabilityId: 'os.volume', input: { action: 'down' }, reason: 'Fast Path volume down' }
  }

  // 2. Media controls ("pause music", "next track", "previous song")
  if (/^(?:pause|play\/?pause|resume)\s*(?:music|media)?$/i.test(msg)) {
    return { capabilityId: 'os.media', input: { action: 'play_pause' }, reason: 'Fast Path media play/pause' }
  }
  if (/^(?:next|skip)\s*(?:track|song)?$/i.test(msg)) {
    return { capabilityId: 'os.media', input: { action: 'next' }, reason: 'Fast Path next track' }
  }
  if (/^(?:prev|previous|back)\s*(?:track|song)?$/i.test(msg)) {
    return { capabilityId: 'os.media', input: { action: 'previous' }, reason: 'Fast Path previous track' }
  }

  // 3. Brightness ("brightness 60%")
  const brightSet = msg.match(/^(?:set\s+)?brightness\s*(?:to|at)?\s*(\d{1,3})\s*%?$/i)
  if (brightSet) {
    const level = Math.max(0, Math.min(100, Number(brightSet[1])))
    return { capabilityId: 'os.brightness', input: { action: 'set', level }, reason: `Fast Path brightness ${level}%` }
  }

  // 4. Strictly bare single app launch ("open notepad", "open chrome")
  const openMatch =
    msg.match(/^(?:open|launch|start)\s+([a-z0-9 ._-]{2,30})$/i) ??
    msg.match(/^([a-z0-9 ._-]{2,30})\s+(?:kholo|khol|chalu karo)$/i)
  if (openMatch) {
    const rawTarget = openMatch[1].trim().toLowerCase()
    if (rawTarget in APP_SHORTCUTS) {
      return {
        capabilityId: 'os.app_open',
        input: { target: APP_SHORTCUTS[rawTarget] },
        reason: `Fast Path app launch (${APP_SHORTCUTS[rawTarget]})`,
      }
    }
  }

  // 5. Strictly bare URL navigation ("open https://...")
  const urlMatch = msg.match(/^(?:open|go to|navigate to|visit)\s+(https?:\/\/\S+)$/i)
  if (urlMatch) {
    return {
      capabilityId: 'browser.navigate',
      input: { url: urlMatch[1], profile: 'auto' },
      reason: 'Fast Path direct URL navigation',
    }
  }

  // 6. Live active window / system telemetry / single-file lookup
  if (/^(?:active\s+window|what(?:'s| is)\s+on\s+(?:my\s+)?screen\s*right\s*now|kya\s+khula\s+hai)$/i.test(msg)) {
    return { capabilityId: 'perception.live', input: {}, reason: 'Fast Path live desktop context' }
  }
  if (/^(?:system\s+health|check\s+(?:cpu|ram|system\s+stats?)|server\s+status)$/i.test(msg)) {
    return { capabilityId: 'system.health', input: {}, reason: 'Fast Path system telemetry' }
  }
  const readMatch = msg.match(/^read\s+(?:file\s+)?([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,8})$/i)
  if (readMatch) {
    return { capabilityId: 'files.read', input: { path: readMatch[1] }, reason: 'Fast Path workspace file read' }
  }

  // 10. Laptop power control (respects configured laptop_power permission level; runs directly when Level 1)
  if (/\b(?:abort|cancel|stop|rok[oe]?)\s+(?:the\s+)?(?:shutdown|shut\s*down|restart|reboot)\b|\b(?:shutdown|restart)\s+(?:cancel|stop|abort|roko)\b/i.test(msg)) {
    return { capabilityId: 'os.power', input: { action: 'abort' }, reason: 'Fast Path abort scheduled power action' }
  }
  if (/\b(?:shutdown|shut\s*down|power\s*off|turn\s*off)\b.*\b(?:laptop|pc|computer|system|machine)\b|\b(?:laptop|pc|computer|system|machine)\b.*\b(?:shutdown|shut\s*down|power\s*off|turn\s*off|band\s*k[ar]*r)\b|^(?:please\s+|ab\s+|good\s*night[,\s]*(?:and\s+)?)?(?:shutdown|shut\s*down)(?:\s+(?:kr|kar)\s*d[eo])?(?:\s+now)?$/i.test(msg)) {
    return { capabilityId: 'os.power', input: { action: 'shutdown' }, reason: 'Fast Path laptop shutdown' }
  }
  if (/\b(?:restart|reboot)\b.*\b(?:laptop|pc|computer|system|machine)\b|\b(?:laptop|pc|computer|system|machine)\b.*\b(?:restart|reboot)\b|^(?:restart|reboot)(?:\s+(?:laptop|pc|now))?$/i.test(msg)) {
    return { capabilityId: 'os.power', input: { action: 'restart' }, reason: 'Fast Path laptop restart (requires confirmation)' }
  }
  if (/\b(?:sleep|hibernate|suspend)\b.*\b(?:laptop|pc|computer|system|machine)\b|\b(?:laptop|pc|computer|system|machine)\b.*\b(?:sleep|hibernate|suspend)\b|^(?:sleep\s+(?:laptop|pc|now))$/i.test(msg)) {
    return { capabilityId: 'os.power', input: { action: 'sleep' }, reason: 'Fast Path laptop sleep (requires confirmation)' }
  }
  if (/\b(?:lock)\b.*\b(?:laptop|screen|pc|computer|system|workstation)\b|\b(?:laptop|screen)\b.*\b(?:lock)\b|^lock\s+(?:screen|laptop)$/i.test(msg)) {
    return { capabilityId: 'os.power', input: { action: 'lock' }, reason: 'Fast Path lock workstation (requires confirmation)' }
  }

  return null
}

export async function executeFastPath(match: FastPathMatch, goal: string, confirmed = false) {
  ensureBuiltinCapabilitiesRegistered()
  const startedAt = new Date()
  const t0 = Date.now()
  const res = await invokeCapability(match.capabilityId, match.input, { confirmed })
  const durationMs = Date.now() - t0

  recordExecutionTrace({
    id: randomUUID(),
    pathMode: 'fast',
    goal,
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
    durationMs,
    ttfaMs: durationMs,
    status: res.ok ? 'completed' : res.status === 'awaiting_approval' ? 'needs_user' : 'failed',
    success: res.ok,
    usedResponsesApi: false,
    modelCalls: 0,
    actionsUsed: 1,
    screenshotsSent: 0,
    recoveredErrors: 0,
    blockedInjections: 0,
    summary: res.summary,
    spans: [
      {
        seq: 1,
        kind: 'act',
        name: match.capabilityId,
        status: res.ok ? 'ok' : res.status === 'blocked' ? 'blocked' : 'error',
        startedAt: startedAt.toISOString(),
        durationMs,
        detail: res.summary,
      },
    ],
  })

  return { match, result: res }
}
