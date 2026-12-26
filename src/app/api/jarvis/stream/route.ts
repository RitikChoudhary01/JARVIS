import { NextRequest } from 'next/server'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const ac = new AbortController()
  req.signal.addEventListener('abort', () => ac.abort(), { once: true })

  try {
    const upstream = await fetch(`${CORE_URL}/stream`, {
      signal: ac.signal,
      cache: 'no-store',
    })
    if (!upstream.ok || !upstream.body) {
      return new Response('Stream unavailable', { status: upstream.status || 503 })
    }
    const reader = upstream.body.getReader()
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            return
          }
          controller.enqueue(value)
        } catch {
          controller.close()
        }
      },
      cancel() {
        ac.abort()
        void reader.cancel().catch(() => undefined)
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'multipart/x-mixed-replace; boundary=frame',
        'cache-control': 'no-cache, no-store, must-revalidate',
      },
    })
  } catch {
    return new Response('JARVIS Core stream offline', { status: 503 })
  }
}
