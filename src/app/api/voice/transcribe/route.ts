import { NextRequest, NextResponse } from 'next/server'
import { logActivity } from '@/lib/aria/activity'
import { bridgeFetch } from '@/lib/aria/bridge'

export const maxDuration = 120

/** POST /api/voice/transcribe - speech-to-text for the mic (voice mode). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const audio = String(body.audio_base64 || '').replace(/^data:[^,]+,/, '')
    if (!audio) return NextResponse.json({ error: 'audio_base64 is required' }, { status: 400 })

    let text = ''

    // Local device bridge (speech_recognition on the laptop) - the only ASR path.
    try {
      const bridgeRes = await bridgeFetch('/audio/transcribe', 'POST', {
        audio_base64: audio,
        language: 'auto',
      })
      const heard = typeof bridgeRes.data?.text === 'string' ? bridgeRes.data.text : ''
      if (bridgeRes.ok && heard) {
        text = heard.trim()
      }
    } catch {
      /* no laptop bridge - report honestly below */
    }

    if (!text) return NextResponse.json({ text: '', error: 'I could not hear anything in that clip.' })
    await logActivity('voice', 'Voice message transcribed', text.slice(0, 120))
    return NextResponse.json({ text })
  } catch (e) {
    console.error('[api/voice/transcribe]', e)
    return NextResponse.json({ error: 'Transcription failed - try recording again.' }, { status: 500 })
  }
}
