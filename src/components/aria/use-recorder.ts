'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type RecorderState = 'idle' | 'recording' | 'transcribing' | 'denied'

/** Encode Float32 mono samples as a 16-bit PCM WAV file. */
function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeStr(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let o = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    o += 2
  }
  return buffer
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Decode any recorded audio blob to 16 kHz mono WAV base64. */
async function blobToWavBase64(blob: Blob): Promise<string> {
  const arr = await blob.arrayBuffer()
  const Ctx =
    (window.AudioContext as unknown as { new (opts?: { sampleRate: number }): AudioContext }) ||
    ((window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext as unknown as {
      new (opts?: { sampleRate: number }): AudioContext
    })
  const ctx = new Ctx({ sampleRate: 16000 })
  try {
    const decoded = await ctx.decodeAudioData(arr.slice(0))
    const channels = decoded.numberOfChannels
    let mono: Float32Array
    if (channels === 1) {
      mono = decoded.getChannelData(0)
    } else {
      const a = decoded.getChannelData(0)
      const b = decoded.getChannelData(1)
      mono = new Float32Array(a.length)
      for (let i = 0; i < a.length; i++) mono[i] = (a[i] + b[i]) / 2
    }
    const wav = encodeWav(mono, 16000)
    return bytesToBase64(new Uint8Array(wav))
  } finally {
    void ctx.close().catch(() => undefined)
  }
}

/**
 * Microphone hook for JARVIS Chat mode: records, encodes WAV,
 * transcribes via /api/voice/transcribe, and hands the text back.
 */
export function useRecorder(onTranscribed: (text: string) => void) {
  const [state, setState] = useState<RecorderState>('idle')
  const [elapsed, setElapsed] = useState(0)
  const mediaRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const onTranscribedRef = useRef(onTranscribed)
  useEffect(() => {
    onTranscribedRef.current = onTranscribed
  }, [onTranscribed])

  const cleanup = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    mediaRef.current = null
    chunksRef.current = []
  }, [])

  const start = useCallback(async () => {
    if (state !== 'idle') return

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : ''
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      mediaRef.current = rec
      chunksRef.current = []
      rec.ondataavailable = (e: BlobEvent) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      rec.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' })
        cleanup()
        if (blob.size === 0) {
          setState('idle')
          return
        }
        setState('transcribing')
        try {
          const wav = await blobToWavBase64(blob)
          const res = await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ audio_base64: wav }),
          })
          const data = await res.json().catch(() => ({}))
          const text = String(data.text || '').trim()
          if (text) onTranscribedRef.current(text)
          setState('idle')
        } catch {
          setState('idle')
        }
      }
      rec.start()
      setElapsed(0)
      timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000)
      setState('recording')
    } catch {
      setState('denied')
      cleanup()
      setTimeout(() => setState('idle'), 3500)
    }
  }, [state, cleanup])

  const stop = useCallback(() => {
    if (mediaRef.current && mediaRef.current.state !== 'inactive') mediaRef.current.stop()
  }, [])

  const cancel = useCallback(() => {
    if (mediaRef.current) {
      mediaRef.current.onstop = null
      if (mediaRef.current.state !== 'inactive') mediaRef.current.stop()
    }
    cleanup()
    setState('idle')
  }, [cleanup])

  // safety: stop recording after 60 seconds
  useEffect(() => {
    if (state === 'recording' && elapsed >= 60) stop()
  }, [state, elapsed, stop])

  return { state, elapsed, start, stop, cancel }
}
