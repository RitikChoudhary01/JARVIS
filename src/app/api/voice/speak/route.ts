import { NextRequest, NextResponse } from 'next/server'
import { getSettings } from '@/lib/aria/settings'
import path from 'node:path'
import fs from 'node:fs'

export const maxDuration = 60

/** strip markdown so speech sounds natural */
function speakable(raw: string): string {
  return String(raw || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/#{1,6}\s*/g, '')
    .replace(/`+/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/[_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function getBridgeToken(): string {
  try {
    const tokenFile = path.resolve(process.cwd(), 'device-agent/aria_token.txt')
    if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim()
  } catch {}
  return process.env.ARIA_TOKEN || ''
}

/**
 * POST /api/voice/speak - JARVIS spoken voice.
 * Default: British male neural voice (en-GB-RyanNeural with deep -6Hz pitch).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const settings = await getSettings()
    const voice = typeof body.voice === 'string' && body.voice ? body.voice : (settings.voice || 'jarvis')
    const speed = Math.min(2, Math.max(0.5, Number(body.speed ?? settings.speechRate) || 1))
    const text = speakable(body.text)
    if (!text) return NextResponse.json({ error: 'text is required' }, { status: 400 })

    // 1. Try Voice Service (port 3001)
    try {
      const res = await fetch('http://127.0.0.1:3001/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 1200), voice, speed }),
        signal: AbortSignal.timeout(15_000),
      })
      if (res.ok) {
        const data = (await res.json()) as { audio?: string; mime?: string; voice?: string }
        if (data.audio) {
          return NextResponse.json({ audio: data.audio, mime: data.mime || 'audio/mp3', voice: data.voice })
        }
      }
    } catch {
      /* voice service unavailable - try bridge */
    }

    // 2. Direct device bridge fallback (port 8844 with edge-tts neural voice)
    try {
      const token = getBridgeToken()
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (token) headers['X-Aria-Token'] = token

      const res = await fetch('http://127.0.0.1:8844/audio/speak', {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: text.slice(0, 1200), voice, rate: speed }),
        signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const body = (await res.json()) as { data?: { audio_base64?: string; mime?: string; voice?: string } }
        if (body.data?.audio_base64) {
          return NextResponse.json({
            audio: body.data.audio_base64,
            mime: body.data.mime || 'audio/mp3',
            voice: body.data.voice || voice,
          })
        }
      }
    } catch (e) {
      console.warn('[api/voice/speak] bridge fallback failed:', e)
    }

    return NextResponse.json({ error: 'Voice synthesis currently unavailable' }, { status: 503 })
  } catch (e) {
    console.error('[api/voice/speak]', e)
    return NextResponse.json({ error: 'Voice synthesis failed' }, { status: 500 })
  }
}
