'use client'

import { useCallback, useRef, useState } from 'react'

/** Clean markdown/code blocks into natural spoken clauses for Chat TTS. */
function cleanForSpeech(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' code block omitted. ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/#{1,6}\s*/g, '')
    .replace(/`+/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Split reply into crisp speakable sentences (first chunk short so playback starts fast). */
function splitSpeakChunks(text: string): string[] {
  const parts = text
    .split(/(?<=[.!?।॥])\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && /[\p{L}\p{N}]/u.test(p))
  if (parts.length <= 1) return text ? [text.slice(0, 900)] : []

  const chunks: string[] = []
  let cur = ''
  for (const p of parts) {
    // Keep chunk 0 short (<=160 chars) for sub-250ms Chat TTS start; combine later chunks up to 340 chars
    const maxLen = chunks.length === 0 ? 160 : 340
    if (cur && cur.length + p.length + 1 > maxLen) {
      chunks.push(cur)
      cur = p
    } else {
      cur = cur ? `${cur} ${p}` : p
    }
    if (chunks.length >= 6) break
  }
  if (cur && chunks.length < 6) chunks.push(cur)
  return chunks
}

/**
 * JARVIS speaking voice for Chat mode.
 * Streams sentence-by-sentence via /api/voice/speak with parallel prefetch so
 * the opening sentence plays immediately without waiting for the entire reply.
 */
export function useVoice() {
  const [speaking, setSpeaking] = useState(false)
  const [loadingVoice, setLoadingVoice] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const epochRef = useRef(0)

  const stop = useCallback(() => {
    epochRef.current += 1
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    if (audioRef.current) {
      audioRef.current.onended = null
      audioRef.current.onerror = null
      audioRef.current.pause()
      audioRef.current.src = ''
      audioRef.current = null
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        /* ignore */
      }
    }
    setSpeaking(false)
    setLoadingVoice(false)
  }, [])

  const speak = useCallback(
    async (text: string, voice?: string, rate?: number) => {
      const clean = cleanForSpeech(text)
      if (!clean) return

      stop()
      const myEpoch = epochRef.current
      const ctrl = new AbortController()
      abortRef.current = ctrl
      const targetVoice = voice || 'jarvis'
      const targetRate = rate || 1

      const fetchChunk = async (chunkText: string) => {
        const res = await fetch('/api/voice/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: chunkText, voice: targetVoice, speed: targetRate }),
          signal: ctrl.signal,
        })
        if (!res.ok) throw new Error('tts failed')
        const data = (await res.json()) as { audio?: string; mime?: string }
        if (!data.audio) throw new Error('empty audio')
        return `data:${data.mime || 'audio/wav'};base64,${data.audio}`
      }

      const chunks = splitSpeakChunks(clean)
      if (chunks.length === 0) return

      try {
        setLoadingVoice(true)
        let nextPromise: Promise<string> | null = fetchChunk(chunks[0])

        for (let i = 0; i < chunks.length; i++) {
          if (epochRef.current !== myEpoch || ctrl.signal.aborted || !nextPromise) break
          const srcUrl = await nextPromise
          if (epochRef.current !== myEpoch || ctrl.signal.aborted) break

          // Prefetch next chunk while playing the current chunk
          nextPromise = i + 1 < chunks.length ? fetchChunk(chunks[i + 1]).catch(() => '') : null

          if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel()
          }

          setLoadingVoice(false)
          setSpeaking(true)

          await new Promise<void>((resolve) => {
            const audio = new Audio(srcUrl)
            audioRef.current = audio
            audio.onended = () => {
              if (audioRef.current === audio) audioRef.current = null
              resolve()
            }
            audio.onerror = () => {
              if (audioRef.current === audio) audioRef.current = null
              resolve()
            }
            audio.play().catch(() => resolve())
          })
        }

        if (epochRef.current === myEpoch) {
          setSpeaking(false)
          setLoadingVoice(false)
        }
      } catch {
        if (epochRef.current !== myEpoch || ctrl.signal.aborted) return
        // Lightweight fallback: browser SpeechSynthesis matching requested voice persona
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          try {
            window.speechSynthesis.cancel()
            const u = new SpeechSynthesisUtterance(clean.slice(0, 600))
            u.rate = targetRate
            const allVoices = window.speechSynthesis.getVoices()
            const req = targetVoice.toLowerCase()
            const wantsFemale = req === 'neerja' || req === 'neerja-expressive' || req === 'swara'
            const matchVoice = wantsFemale
              ? allVoices.find((v) => /neerja|swara|heera|kalpana|zira|aria|female/i.test(v.name)) || allVoices[0]
              : allVoices.find((v) => /ryan|george|alan|thomas|prabhat|madhur|david|en-gb/i.test(`${v.name} ${v.lang}`)) ||
                allVoices.find((v) => /en-in|hi-in|en/i.test(v.lang)) ||
                allVoices[0]

            if (matchVoice) {
              u.voice = matchVoice
              u.onend = () => {
                if (epochRef.current === myEpoch) setSpeaking(false)
              }
              u.onerror = () => {
                if (epochRef.current === myEpoch) setSpeaking(false)
              }
              setSpeaking(true)
              setLoadingVoice(false)
              window.speechSynthesis.speak(u)
              return
            }
          } catch {
            /* ignore */
          }
        }
        setSpeaking(false)
        setLoadingVoice(false)
      }
    },
    [stop],
  )

  return { speaking, loadingVoice, speak, stop }
}
