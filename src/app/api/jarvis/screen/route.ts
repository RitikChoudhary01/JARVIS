import { NextRequest } from 'next/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const CORE_URL = process.env.JARVIS_CORE_URL || 'http://127.0.0.1:8844'

/**
 * GET /api/jarvis/screen — live MJPEG proxy of the laptop screen from jarvis_core (:8844/stream).
 * Viewing wakes the task-scoped WGC capture + live perception; closing the stream puts them back to sleep.
 */
export async function GET(req: NextRequest) {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  req.signal.addEventListener('abort', onAbort, { once: true })

  try {
    const upstream = await fetch(`${CORE_URL}/stream`, {
      headers: { Accept: 'multipart/x-mixed-replace' },
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!upstream.ok || !upstream.body) {
      req.signal.removeEventListener('abort', onAbort)
      return new Response(
        JSON.stringify({ ok: false, error: `Screen stream unavailable (core ${upstream.status})` }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response(upstream.body, {
      headers: {
        'content-type': 'multipart/x-mixed-replace; boundary=frame',
        'cache-control': 'no-store, no-cache, must-revalidate',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  } catch (e) {
    req.signal.removeEventListener('abort', onAbort)
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : 'JARVIS Core offline' }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    )
  }
}
