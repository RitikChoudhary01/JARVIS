import { NextRequest } from 'next/server'
import { db } from '@/lib/db'
import { cancelTask, completeTask, enqueueTask, failTask } from '@/lib/aria/orchestrator'
import { getJarvisWsClient } from '@/core/bridge/ws-client'
import { runJarvisChatTurn } from '@/core/orchestrator/jarvis-chat'

export const maxDuration = 300

function sse(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

/**
 * POST /api/chat/stream — Unified JARVIS streaming pipeline.
 *
 * Replaces ARIA's legacy JSON-envelope buffering + extra pre-classifier roundtrips
 * with three clean paths:
 *   1. Fast Path (<30ms, zero LLM) for deterministic desktop/Chrome/file/Perplexity ops
 *   2. Intelligent Path (Python LangGraph over persistent WebSocket) for multi-step tasks
 *   3. Direct Token Streaming (provider-independent ModelRouter) for natural conversation
 */
export async function POST(req: NextRequest) {
  const requestStart = Date.now()
  const abortController = new AbortController()

  let conversationIdForAbort = ''
  let partialSoFar = ''
  let persisted = false
  let ttftMs = 0
  let firstTokenRecorded = false
  let streamSettled = false

  const persistPartial = async () => {
    if (persisted || !conversationIdForAbort) return
    const text = partialSoFar.trim()
    if (!text) return
    persisted = true
    await db.message
      .create({
        data: { conversationId: conversationIdForAbort, role: 'assistant', kind: 'text', content: text },
      })
      .catch(() => undefined)
  }

  const streamTaskId = enqueueTask({
    type: 'custom',
    source: 'chat',
    priority: 'high',
    title: 'JARVIS streaming turn',
    abortController,
    cleanup: () => {
      void getJarvisWsClient().cancelTask(streamTaskId)
      void persistPartial()
    },
  })

  const handleAbort = () => {
    if (!abortController.signal.aborted) abortController.abort()
    if (!streamSettled) {
      streamSettled = true
      void cancelTask(streamTaskId).catch(() => undefined)
    }
    void getJarvisWsClient().cancelTask(streamTaskId)
    void persistPartial()
  }

  if (req.signal.aborted) {
    handleAbort()
  } else {
    req.signal.addEventListener('abort', handleAbort, { once: true })
  }

  const pendingChunks: Uint8Array[] = []
  const encoder = new TextEncoder()
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
  let open = true
  let headersResolved = false
  let resolveHeaders!: () => void
  const headersReady = new Promise<void>((resolve) => {
    resolveHeaders = resolve
  })

  const markHeadersReady = () => {
    if (headersResolved) return
    headersResolved = true
    resolveHeaders()
  }

  const send = (obj: unknown) => {
    if (!open) return
    const encoded = encoder.encode(sse(obj))
    if (!streamController) {
      pendingChunks.push(encoded)
      return
    }
    try {
      streamController.enqueue(encoded)
    } catch {
      open = false
    }
  }

  const closeStream = () => {
    open = false
    markHeadersReady()
    if (streamController) {
      try {
        streamController.close()
      } catch {
        /* already closed */
      }
    }
  }

  const runPipeline = async () => {
    try {
      let body: Record<string, unknown>
      try {
        body = (await req.json()) as Record<string, unknown>
      } catch {
        ttftMs = Date.now() - requestStart
        send({ type: 'error', error: 'Invalid JSON request body.' })
        return
      }

      const message = String(body?.message ?? '').trim()
      const editMessageId = body?.editMessageId ? String(body.editMessageId) : ''
      const regenerate = Boolean(body?.regenerate)

      if (!message && !regenerate) {
        ttftMs = Date.now() - requestStart
        send({ type: 'error', error: 'Message is required' })
        return
      }
      if (message.length > 8000) {
        ttftMs = Date.now() - requestStart
        send({ type: 'error', error: 'Message exceeds 8000 character limit.' })
        return
      }
      if (abortController.signal.aborted) {
        ttftMs = Date.now() - requestStart
        return
      }

      let conversationId = body?.conversationId ? String(body.conversationId) : ''
      let conversation = conversationId
        ? await db.conversation.findUnique({ where: { id: conversationId } })
        : null
      if (!conversation) {
        conversation = await db.conversation.create({ data: {} })
        conversationId = conversation.id
      }
      conversationIdForAbort = conversationId

      if (editMessageId) {
        const target = await db.message.findUnique({ where: { id: editMessageId } })
        if (target && target.conversationId === conversationId && target.role === 'user') {
          await db.message.deleteMany({
            where: { conversationId, createdAt: { gt: target.createdAt } },
          })
          await db.message.update({ where: { id: target.id }, data: { content: message } })
        }
      } else if (regenerate) {
        const msgs = await db.message.findMany({
          where: { conversationId },
          orderBy: { createdAt: 'desc' },
          take: 20,
        })
        const lastUser = msgs.reverse().find((m) => m.role === 'user')
        if (!lastUser) {
          ttftMs = Date.now() - requestStart
          send({ type: 'error', error: 'Nothing to regenerate from.' })
          return
        }
        await db.message.deleteMany({
          where: { conversationId, createdAt: { gt: lastUser.createdAt }, role: 'assistant', kind: 'text' },
        })
      } else {
        await db.message.create({ data: { conversationId, role: 'user', content: message } })
      }

      const prior = await db.message.findMany({
        where: { conversationId, kind: { not: 'task' } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      })
      prior.reverse()
      const allDialogue = prior.map((m) => ({ role: m.role, content: m.content }))
      const history =
        allDialogue.length > 0 && allDialogue[allDialogue.length - 1].role === 'user'
          ? allDialogue.slice(0, -1)
          : allDialogue
      const effectiveMessage =
        (regenerate ? [...history].reverse().find((m) => m.role === 'user')?.content : message) || message

      send({ type: 'meta', conversationId })

      const result = await runJarvisChatTurn({
        conversationId,
        message: effectiveMessage,
        history,
        signal: abortController.signal,
        emit: (ev) => send(ev),
        onToken: (delta) => {
          if (!firstTokenRecorded) {
            firstTokenRecorded = true
            ttftMs = Date.now() - requestStart
            markHeadersReady()
          }
          partialSoFar += delta
          send({ type: 'delta', text: delta })
        },
      })

      if (!firstTokenRecorded) {
        firstTokenRecorded = true
        ttftMs = Date.now() - requestStart
        markHeadersReady()
      }

      if (abortController.signal.aborted) {
        await persistPartial()
        send({ type: 'done', conversationId, stopped: true, ttftMs, text: partialSoFar.trim() })
        return
      }

      const savedText = (result.replyText || partialSoFar).trim() || 'Ready, Sir.'
      persisted = true
      const assistantMsg = await db.message.create({
        data: { conversationId, role: 'assistant', kind: 'text', content: savedText },
      })
      if (result.taskId) {
        await db.message
          .create({
            data: { conversationId, role: 'assistant', kind: 'task', content: result.taskId },
          })
          .catch(() => undefined)
      }

      if (!streamSettled) {
        streamSettled = true
        completeTask(streamTaskId, { conversationId, messageId: assistantMsg.id, ttftMs })
      }

      send({
        type: 'done',
        conversationId,
        messageId: assistantMsg.id,
        intent: result.pathMode === 'stream' ? 'chat' : 'task',
        pathMode: result.pathMode,
        model: result.model,
        provider: result.provider,
        taskId: null,
        skydiveTaskId: result.taskId ?? null,
        ttftMs,
        text: savedText,
      })
    } catch (e) {
      if (!streamSettled) {
        streamSettled = true
        failTask(streamTaskId, e)
      }
      await persistPartial()
      if (!firstTokenRecorded) ttftMs = Date.now() - requestStart
      send({
        type: 'error',
        error: e instanceof Error ? e.message : 'Something went wrong in JARVIS pipeline.',
      })
    } finally {
      if (!streamSettled) {
        streamSettled = true
        if (abortController.signal.aborted) void cancelTask(streamTaskId).catch(() => undefined)
        else completeTask(streamTaskId)
      }
      req.signal.removeEventListener('abort', handleAbort)
      closeStream()
    }
  }

  const pipelineDone = runPipeline()
  await Promise.race([headersReady, pipelineDone])

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
      while (pendingChunks.length > 0) {
        const chunk = pendingChunks.shift()!
        try {
          controller.enqueue(chunk)
        } catch {
          open = false
          break
        }
      }
      if (!open) {
        try {
          controller.close()
        } catch {}
      }
    },
    cancel() {
      open = false
      handleAbort()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'X-TTFT': String(ttftMs),
    },
  })
}
