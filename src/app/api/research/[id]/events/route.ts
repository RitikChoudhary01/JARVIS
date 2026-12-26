import { NextRequest } from 'next/server'
import { getResearchJobForApi, isJobLive, subscribeJobEvents, type EventEnvelope } from '@/lib/aria/research/manager'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * GET /api/research/[id]/events - the live execution stream (Server-Sent
 * Events). Real backend events only: every stage change, search, opened page,
 * extracted finding, verification, retry and error as it actually happens.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const job = await getResearchJobForApi(id, 0).catch(() => null)
  if (!job) return new Response('research run not found', { status: 404 })

  const encoder = new TextEncoder()
  let closed = false
  let unsubscribe: (() => void) | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null

  const stream = new ReadableStream({
    start(controller) {
      const send = (e: EventEnvelope) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`))
        } catch {
          closed = true
        }
      }

      // catch the client up: replay anything persisted after their last seq
      const since = Number(new URL(req.url).searchParams.get('sinceSeq') || 0)
      const pending = job.events.filter((e) => e.seq > since)
      for (const e of pending) send(e)

      // then the live wire
      unsubscribe = subscribeJobEvents(id, send)

      heartbeat = setInterval(() => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(': heartbeat\n\n'))
        } catch {
          closed = true
        }
      }, 15000)

      // if the run is already over, wind down soon after the replay
      if (!isJobLive(id) && ['completed', 'failed', 'cancelled'].includes(job.job.status)) {
        setTimeout(() => {
          if (!closed) {
            closed = true
            unsubscribe?.()
            if (heartbeat) clearInterval(heartbeat)
            try {
              controller.close()
            } catch {
              /* already closed */
            }
          }
        }, 2000)
      }

      req.signal.addEventListener('abort', () => {
        closed = true
        unsubscribe?.()
        if (heartbeat) clearInterval(heartbeat)
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      })
    },
    cancel() {
      closed = true
      unsubscribe?.()
      if (heartbeat) clearInterval(heartbeat)
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  })
}
