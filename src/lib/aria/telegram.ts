import { Prisma } from '@prisma/client'
import { db } from '../db'
import { decryptValue, encryptValue, readMemories, type Sealed } from './vault'
import { getSettings } from './settings'
import { loadEnabledSkills } from './skills'
import { isBridgeConnected, bridgeFetch } from './bridge'
import { getActiveProject } from './project-copilot'
import { think } from './brain'
import { resolveConfirmation, startTask } from './orchestrator'

const TERMINAL_TASK_STATUSES = ['completed', 'failed', 'cancelled'] as const

const KEY_TOKEN = 'telegram.botTokenEnc'
const KEY_CHAT_ID = 'telegram.allowedChatId'
const KEY_ENABLED = 'telegram.enabled'
const KEY_USERNAME = 'telegram.botUsername'
const KEY_API_BASE = 'telegram.apiBase'

interface TelegramRuntimeState {
  polling: boolean
  timer: ReturnType<typeof setTimeout> | null
  offset: number
  lastUpdateAt: string | null
  lastError: string | null
}

const globalForTg = globalThis as unknown as {
  __ariaTelegramState?: TelegramRuntimeState
}

const rt: TelegramRuntimeState =
  globalForTg.__ariaTelegramState ??
  (globalForTg.__ariaTelegramState = {
    polling: false,
    timer: null,
    offset: 0,
    lastUpdateAt: null,
    lastError: null,
  })

export interface TelegramPublicStatus {
  configured: boolean
  enabled: boolean
  botUsername: string | null
  allowedChatId: string | null
  polling: boolean
  lastUpdateAt: string | null
  lastError: string | null
}

async function readSetting(key: string): Promise<string> {
  const row = await db.setting.findUnique({ where: { key } })
  return row?.value ?? ''
}

async function writeSetting(key: string, value: string): Promise<void> {
  await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
}

async function readRawToken(): Promise<string> {
  const raw = await readSetting(KEY_TOKEN)
  if (!raw) return ''
  try {
    const sealed = JSON.parse(raw) as Sealed
    return decryptValue(sealed)
  } catch {
    return ''
  }
}

async function getApiBase(): Promise<string> {
  const custom = (await readSetting(KEY_API_BASE)).trim().replace(/\/+$/, '')
  return custom || 'https://api.telegram.org'
}

async function tgCall<T = unknown>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
  baseOverride?: string,
  timeoutMs = 10_000,
): Promise<{ ok: boolean; result?: T; description?: string }> {
  const base = (baseOverride || (await getApiBase())).replace(/\/+$/, '')
  const url = `${base}/bot${encodeURIComponent(token)}/${method}`
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return (await res.json()) as { ok: boolean; result?: T; description?: string }
}

export async function getTelegramStatus(): Promise<TelegramPublicStatus> {
  const [token, enabled, chatId, username] = await Promise.all([
    readRawToken(),
    readSetting(KEY_ENABLED),
    readSetting(KEY_CHAT_ID),
    readSetting(KEY_USERNAME),
  ])
  return {
    configured: Boolean(token),
    enabled: enabled === 'true' && Boolean(token),
    botUsername: username || null,
    allowedChatId: chatId || null,
    polling: rt.polling,
    lastUpdateAt: rt.lastUpdateAt,
    lastError: rt.lastError,
  }
}

export async function saveTelegramConfig(input: {
  botToken?: string
  allowedChatId?: string
  enabled?: boolean
  apiBase?: string
}): Promise<TelegramPublicStatus> {
  if (typeof input.apiBase === 'string') {
    await writeSetting(KEY_API_BASE, input.apiBase.trim())
  }
  if (typeof input.botToken === 'string') {
    const clean = input.botToken.trim()
    if (clean) {
      const sealed = encryptValue(clean)
      await writeSetting(KEY_TOKEN, JSON.stringify(sealed))
      const me = await tgCall<{ username?: string }>(clean, 'getMe', undefined, input.apiBase).catch(() => null)
      if (me?.ok && me.result?.username) {
        await writeSetting(KEY_USERNAME, String(me.result.username))
      } else if (me && !me.ok) {
        throw new Error(me.description || 'Telegram rejected that bot token')
      }
    } else {
      await db.setting.deleteMany({ where: { key: { in: [KEY_TOKEN, KEY_USERNAME] } } })
    }
  }
  if (typeof input.allowedChatId === 'string') {
    await writeSetting(KEY_CHAT_ID, input.allowedChatId.trim())
  }
  if (typeof input.enabled === 'boolean') {
    await writeSetting(KEY_ENABLED, input.enabled ? 'true' : 'false')
    if (input.enabled) startTelegramPolling()
    else stopTelegramPolling()
  }
  return getTelegramStatus()
}

export async function notifyTelegram(text: string): Promise<boolean> {
  const [token, chatId, enabled] = await Promise.all([
    readRawToken(),
    readSetting(KEY_CHAT_ID),
    readSetting(KEY_ENABLED),
  ])
  if (!token || !chatId || enabled !== 'true') return false
  try {
    const res = await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: text.slice(0, 4000),
    })
    return Boolean(res.ok)
  } catch (e) {
    rt.lastError = e instanceof Error ? e.message : 'Telegram send failed'
    return false
  }
}

async function handleTelegramText(text: string, chatId: string, token: string): Promise<void> {
  const clean = text.trim()
  if (!clean) return

  if (clean === '/start' || clean === '/help') {
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Aria online. Mujhe seedha message ya laptop/project command bhejo. Commands: /status, /approve, /reject.',
    })
    return
  }

  if (clean === '/status') {
    const [health, tasks, activeProj] = await Promise.all([
      bridgeFetch('/health').catch(() => ({ ok: false, data: null })),
      db.task.findMany({ orderBy: { createdAt: 'desc' }, take: 5 }).catch(() => []),
      getActiveProject().catch(() => null),
    ])
    const d = (health.data ?? {}) as Record<string, any>
    const ramPct = d.memory?.percent ?? d.ram_percent ?? '?'
    const batPct = d.battery?.percent !== undefined ? ` · Bat ${d.battery.percent}%` : ''
    const running = tasks.filter((t) => !['completed', 'failed', 'cancelled'].includes(t.status))
    const lines = [
      health.ok ? `Laptop: CPU ${d.cpu_percent ?? '?'}% · RAM ${ramPct}%${batPct}` : 'Laptop Bridge: offline',
      activeProj ? `Project: ${activeProj.name}` : 'Project: none active',
      `Active tasks: ${running.length}${running[0] ? ` (${running[0].title} - ${running[0].status})` : ''}`,
    ]
    await tgCall(token, 'sendMessage', { chat_id: chatId, text: lines.join('\n') })
    return
  }

  if (clean === '/approve' || clean === '/confirm' || clean === '/reject') {
    const approve = clean !== '/reject'
    const waiting = await db.task.findFirst({
      where: { status: 'awaiting_confirmation' },
      orderBy: { updatedAt: 'desc' },
    })
    if (!waiting) {
      await tgCall(token, 'sendMessage', { chat_id: chatId, text: 'Abhi koi task approval ke liye pending nahi hai.' })
      return
    }
    await resolveConfirmation(waiting.id, approve)
    await tgCall(token, 'sendMessage', {
      chat_id: chatId,
      text: approve ? `Approved "${waiting.title}", aage badh rahi hoon.` : `Cancelled "${waiting.title}".`,
    })
    return
  }

  // Natural language command routed through Aria's real brain
  await tgCall(token, 'sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined)

  const convTitle = `Telegram · ${chatId}`
  let conv = await db.conversation.findFirst({ where: { title: convTitle } })
  if (!conv) {
    conv = await db.conversation.create({ data: { title: convTitle } })
  }
  const prior = await db.message.findMany({
    where: { conversationId: conv.id },
    orderBy: { createdAt: 'desc' },
    take: 10,
  })
  prior.reverse()
  await db.message.create({ data: { conversationId: conv.id, role: 'user', content: clean } })

  const [settings, skills, bridgeConnected, activeProj] = await Promise.all([
    getSettings(),
    loadEnabledSkills(),
    isBridgeConnected(),
    getActiveProject(),
  ])
  const memories = settings.memoryEnabled ? await readMemories({ orderBy: 'recent', take: 15 }) : []
  const nextM = activeProj?.milestones.find((m) => m.status !== 'done')

  const brain = await think({
    message: clean,
    history: prior.map((m) => ({ role: m.role, content: m.content, kind: m.kind })),
    memories: memories.map((m) => ({ category: m.category, key: m.key, value: m.value })),
    settings,
    bridgeConnected,
    isFirst: prior.length === 0,
    skills,
    conversationId: conv.id,
    activeProject: activeProj
      ? {
          id: activeProj.id,
          name: activeProj.name,
          repoPath: activeProj.repoPath,
          stack: activeProj.stack,
          nextMilestone: nextM ? `${nextM.id} (${nextM.title})` : null,
        }
      : null,
  })

  await db.message.create({ data: { conversationId: conv.id, role: 'assistant', kind: 'text', content: brain.reply } })

  if (brain.intent === 'task' && brain.plan.length > 0) {
    const task = await db.task.create({
      data: {
        conversationId: conv.id,
        title: brain.title || clean.slice(0, 80),
        goal: clean,
        status: 'running',
        steps: {
          create: brain.plan.map((s, i) => ({
            index: i,
            description: s.description && s.description !== s.step ? `${s.step} - ${s.description}` : s.step,
            tool: s.tool,
            params: s.params as Prisma.InputJsonValue,
            dependsOn: JSON.stringify(s.dependsOn),
            status: 'pending',
          })),
        },
      },
    })
    await db.message.create({ data: { conversationId: conv.id, role: 'assistant', kind: 'task', content: task.id } })
    startTask(task.id)
    await tgCall(token, 'sendMessage', { chat_id: chatId, text: brain.reply })

    // Wait briefly (up to 20s) to report completion right back on Telegram
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200))
      const t = await db.task.findUnique({ where: { id: task.id } })
      if (!t) break
      if (t.status === 'awaiting_confirmation') {
        await tgCall(token, 'sendMessage', {
          chat_id: chatId,
          text: `Approval chahiye "${t.title}" ke liye. Reply /approve ya /reject.`,
        })
        break
      }
      if (TERMINAL_TASK_STATUSES.includes(t.status as (typeof TERMINAL_TASK_STATUSES)[number])) {
        const outcome = t.summary || t.error || `Task ${t.status}.`
        await tgCall(token, 'sendMessage', { chat_id: chatId, text: outcome.slice(0, 3800) })
        break
      }
    }
    return
  }

  await tgCall(token, 'sendMessage', { chat_id: chatId, text: brain.reply.slice(0, 3800) })
}

/** Execute one clean poll iteration against Telegram Bot API (long poll or immediate test). */
export async function pollTelegramOnce(timeoutSec = 0): Promise<{ processed: number; detectedChatId?: string }> {
  const [token, allowedChatId, enabled] = await Promise.all([
    readRawToken(),
    readSetting(KEY_CHAT_ID),
    readSetting(KEY_ENABLED),
  ])
  if (!token || enabled !== 'true') return { processed: 0 }

  try {
    const res = await tgCall<{ update_id: number; message?: { chat?: { id?: number | string }; text?: string } }[]>(
      token,
      'getUpdates',
      { offset: rt.offset, timeout: timeoutSec, allowed_updates: ['message'] },
      undefined,
      (timeoutSec + 8) * 1000,
    )
    if (!res.ok) {
      rt.lastError = res.description || 'Telegram getUpdates error'
      return { processed: 0 }
    }
    rt.lastError = null
    const updates = Array.isArray(res.result) ? res.result : []
    let processed = 0
    let detectedChatId: string | undefined

    for (const u of updates) {
      if (typeof u.update_id === 'number' && u.update_id >= rt.offset) {
        rt.offset = u.update_id + 1
      }
      const chatId = u.message?.chat?.id !== undefined ? String(u.message.chat.id) : ''
      const text = u.message?.text || ''
      if (chatId) detectedChatId = chatId
      rt.lastUpdateAt = new Date().toISOString()

      // Security gate: ONLY execute messages from the configured owner chatId
      if (!allowedChatId || chatId !== allowedChatId) {
        if (chatId && !allowedChatId) {
          await tgCall(token, 'sendMessage', {
            chat_id: chatId,
            text: `Your Telegram Chat ID is ${chatId}. Paste this in Aria Settings -> Telegram Bridge to authorize control.`,
          }).catch(() => undefined)
        }
        continue
      }

      if (text) {
        processed++
        await handleTelegramText(text, chatId, token)
      }
    }
    return { processed, detectedChatId }
  } catch (e) {
    rt.lastError = e instanceof Error ? e.message : 'Telegram poll error'
    return { processed: 0 }
  }
}

export function startTelegramPolling(): void {
  if (rt.polling) return
  rt.polling = true
  const loop = async () => {
    if (!rt.polling) return
    await pollTelegramOnce(20).catch(() => undefined)
    if (rt.polling) {
      rt.timer = setTimeout(() => void loop(), 600)
    }
  }
  void loop()
}

export function stopTelegramPolling(): void {
  rt.polling = false
  if (rt.timer) {
    clearTimeout(rt.timer)
    rt.timer = null
  }
}
