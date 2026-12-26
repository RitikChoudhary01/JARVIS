'use client'

/* ------------------------------------------------------------------------
   THE MUSIC PLAYER - real YouTube playback inside Aria.

   Search happens server-side (honest web search, no API key); playback
   happens through YouTube's own IFrame Player API - play, pause, next,
   previous, seek, volume, mute, fullscreen, playlists. Her voice and
   chat commands arrive through the music bus and land here.
------------------------------------------------------------------------- */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { emitMusicCommand, onMusicCommand, type MusicCommand, type Track } from '@/lib/music/bus'
import { cn } from '@/lib/utils'

/* ---------------------- the YouTube IFrame API surface --------------------- */

interface YTPlayer {
  playVideo: () => void
  pauseVideo: () => void
  stopVideo: () => void
  loadVideoById: (id: string) => void
  loadPlaylist: (opts: { list: string; listType: 'playlist'; index?: number }) => void
  nextVideo: () => void
  previousVideo: () => void
  seekTo: (seconds: number, allowSeekAhead: boolean) => void
  setVolume: (v: number) => void
  getVolume: () => number
  mute: () => void
  unMute: () => void
  isMuted: () => boolean
  getPlayerState: () => number
  getCurrentTime: () => number
  getDuration: () => number
  destroy: () => void
}

declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, opts: unknown) => YTPlayer; loaded: number }
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiPromise: Promise<void> | null = null

function loadYouTubeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'))
  if (window.YT?.Player) return Promise.resolve()
  if (apiPromise) return apiPromise
  apiPromise = new Promise<void>((resolve, reject) => {
    const giveUp = (err: Error) => {
      clearTimeout(timeout)
      apiPromise = null // allow a retry instead of caching the failure forever
      reject(err)
    }
    const timeout = setTimeout(() => giveUp(new Error('YouTube API timed out')), 12000)
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout)
      resolve()
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => giveUp(new Error('YouTube API failed to load'))
    document.head.appendChild(script)
  })
  return apiPromise
}

/* -------------------------------- the player ------------------------------ */

type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

export function MusicPlayer() {
  const [state, setState] = useState<PlayerState>('idle')
  const [queue, setQueue] = useState<Track[]>([])
  const [index, setIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(80)
  const [notice, setNotice] = useState<string | null>(null)

  const playerRef = useRef<YTPlayer | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const queueRef = useRef<Track[]>([])
  const indexRef = useRef(0)
  const readyRef = useRef(false)

  // refs mirror state for the imperative player callbacks (effects, not render)
  useEffect(() => {
    queueRef.current = queue
  }, [queue])
  useEffect(() => {
    indexRef.current = index
  }, [index])

  const say = useCallback((msg: string) => {
    setNotice(msg)
    setTimeout(() => setNotice((n) => (n === msg ? null : n)), 3200)
  }, [])

  /* ---- create the player once the API is around ---- */
  const ensurePlayer = useCallback(async (): Promise<YTPlayer | null> => {
    if (playerRef.current) return playerRef.current
    if (!hostRef.current) return null
    try {
      await loadYouTubeApi()
    } catch {
      say('YouTube would not load - check the connection.')
      return null
    }
    const yt = window.YT
    if (!yt?.Player) {
      say('YouTube would not load - check the connection.')
      return null
    }
    return await new Promise<YTPlayer>((resolve) => {
      const p = new yt.Player(hostRef.current!, {
        height: '100%',
        width: '100%',
        playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: () => {
            readyRef.current = true
            playerRef.current = p
            p.setVolume(volume)
            resolve(p)
          },
          onStateChange: (e: { data: number }) => {
            // 1 playing, 2 paused, 0 ended, 3 buffering
            if (e.data === 1) setState('playing')
            else if (e.data === 2) setState('paused')
            else if (e.data === 0) {
              // the track ended: advance the queue ourselves for video queues
              const q = queueRef.current
              if (q.length > 1 && indexRef.current < q.length - 1) {
                const nextIdx = indexRef.current + 1
                setIndex(nextIdx)
                p.loadVideoById(q[nextIdx].id)
              }
            }
          },
          onError: (e: { data: number }) => {
            // surface the honest reason for anyone debugging
            if (typeof window !== 'undefined') {
              ;(window as unknown as { __ariaYTError?: number }).__ariaYTError = e.data
            }
            // a dead video is skipped, never fatal
            const q = queueRef.current
            if (q.length > 1 && indexRef.current < q.length - 1) {
              const nextIdx = indexRef.current + 1
              setIndex(nextIdx)
              p.loadVideoById(q[nextIdx].id)
            } else {
              setState('error')
              const embedBlocked = e.data === 101 || e.data === 150
              say(
                embedBlocked
                  ? 'That video does not allow embedding - opening it on YouTube instead.'
                  : e.data === 100
                    ? 'That video is gone from YouTube.'
                    : 'That video would not play.',
              )
              const track = queueRef.current[indexRef.current]
              if (track && embedBlocked) {
                try {
                  window.open(`https://www.youtube.com/watch?v=${track.id}`, '_blank', 'noopener')
                } catch {
                  /* popups blocked - the notice already told the truth */
                }
              }
            }
          },
        },
      })
    })
  }, [say, volume])

  /* ---- search + play ---- */
  const playSearch = useCallback(
    async (query: string) => {
      setState('loading')
      say(`finding ${query}…`)
      try {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 15000)
        let res: Response
        try {
          res = await fetch(`/api/music/search?q=${encodeURIComponent(query)}`, { signal: ctrl.signal })
        } finally {
          clearTimeout(timer)
        }
        const data = (await res.json()) as { tracks?: Track[]; error?: string }
        const tracks = data.tracks ?? []
        if (tracks.length === 0) {
          setState('idle')
          say(data.error ?? `could not find ${query}`)
          return
        }
        const player = await ensurePlayer()
        if (!player) {
          setState('idle')
          return
        }
        setQueue(tracks)
        setIndex(0)
        queueRef.current = tracks
        indexRef.current = 0
        const first = tracks[0]
        if (first.kind === 'playlist' && tracks.filter((t) => t.kind === 'video').length === 0) {
          player.loadPlaylist({ list: first.id, listType: 'playlist' })
        } else {
          player.loadVideoById(first.id)
        }
        player.playVideo()
        setState('playing')
        say(`playing: ${first.title}`)
      } catch {
        setState('idle')
        say('the search did not come back')
      }
    },
    [ensurePlayer, say],
  )

  /* ---- every command she can give ---- */
  const execute = useCallback(
    async (cmd: MusicCommand) => {
      const p = playerRef.current
      switch (cmd.command) {
        case 'play_search':
          if (cmd.query) await playSearch(cmd.query)
          break
        case 'pause':
          p?.pauseVideo()
          say('paused')
          break
        case 'resume':
          if (p) {
            p.playVideo()
            setState('playing')
          } else {
            await playSearch('best songs playlist')
          }
          break
        case 'toggle':
          if (!p) {
            await playSearch('best songs playlist')
          } else if (p.getPlayerState() === 1) {
            p.pauseVideo()
          } else {
            p.playVideo()
          }
          break
        case 'next': {
          if (!p) return
          const q = queueRef.current
          if (q.length > 1 && indexRef.current < q.length - 1) {
            const nextIdx = indexRef.current + 1
            setIndex(nextIdx)
            p.loadVideoById(q[nextIdx].id)
            p.playVideo()
          } else {
            p.nextVideo()
          }
          break
        }
        case 'previous': {
          if (!p) return
          const q = queueRef.current
          if (q.length > 1 && indexRef.current > 0) {
            const prevIdx = indexRef.current - 1
            setIndex(prevIdx)
            p.loadVideoById(q[prevIdx].id)
            p.playVideo()
          } else {
            p.previousVideo()
          }
          break
        }
        case 'stop':
          p?.stopVideo()
          setState('idle')
          setQueue([])
          queueRef.current = []
          say('stopped')
          break
        case 'volume_up': {
          const v = Math.min(100, (p?.getVolume() ?? volume) + 15)
          p?.setVolume(v)
          setVolume(v)
          say(`volume ${v}`)
          break
        }
        case 'volume_down': {
          const v = Math.max(0, (p?.getVolume() ?? volume) - 15)
          p?.setVolume(v)
          setVolume(v)
          say(`volume ${v}`)
          break
        }
        case 'volume_set': {
          const v = Math.max(0, Math.min(100, cmd.volume ?? 50))
          p?.setVolume(v)
          setVolume(v)
          say(`volume ${v}`)
          break
        }
        case 'mute':
          p?.mute()
          setMuted(true)
          say('muted')
          break
        case 'unmute':
          p?.unMute()
          setMuted(false)
          say('unmuted')
          break
        case 'seek_forward':
          if (p) p.seekTo(p.getCurrentTime() + 10, true)
          say('forward 10s')
          break
        case 'seek_back':
          if (p) p.seekTo(Math.max(0, p.getCurrentTime() - 10), true)
          say('back 10s')
          break
        case 'status': {
          const current = queueRef.current[indexRef.current]
          say(current ? `playing: ${current.title}` : 'nothing is playing')
          break
        }
      }
    },
    [playSearch, say, volume],
  )

  /* ---- hear the bus (voice + chat quick path) ---- */
  useEffect(() => {
    return onMusicCommand((cmd) => void execute(cmd))
  }, [execute])

  const active = state !== 'idle'
  const current = queue[index]

  return (
    <div
      className={cn(
        'fixed z-50 select-none transition-opacity',
        active || notice ? 'opacity-100' : 'pointer-events-none opacity-0',
      )}
      style={{ right: 'max(1rem, env(safe-area-inset-right))', bottom: 'max(1rem, env(safe-area-inset-bottom))' }}
      role="complementary"
      aria-label="Music player"
      aria-hidden={!active && !notice}
    >
      {/* the player card - hidden but mounted when idle, so the YouTube
          host div survives and playback never dies mid-song */}
      <div className="w-[min(92vw,380px)] overflow-hidden rounded-2xl border border-border/70 bg-card/95 shadow-2xl backdrop-blur-xl">
        {/* the video itself (kept mounted so playback survives collapsing) */}
        <div
          className={cn(
            'relative bg-black transition-[height] duration-300',
            expanded ? 'h-[214px]' : 'h-0',
          )}
          aria-hidden={!expanded}
        >
          <div ref={hostRef} className="absolute inset-0 h-full w-full" />
        </div>

        {/* the bar */}
        <div className="flex items-center gap-2 px-3 py-2.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-primary transition-colors hover:bg-primary/10"
            aria-label={expanded ? 'Collapse the video' : 'Show the video'}
          >
            {expanded ? <ChevronDown className="h-4 w-4" /> : <Music2 className="h-4 w-4" />}
          </button>

          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium leading-tight">
              {state === 'loading' ? 'finding it…' : current?.title ?? 'nothing playing'}
            </p>
            <p className="truncate text-[10.5px] text-muted-foreground">
              {notice ??
                (state === 'playing'
                  ? 'playing'
                  : state === 'paused'
                    ? 'paused'
                    : state === 'error'
                      ? 'would not play'
                      : 'youtube')}
            </p>
          </div>

          {/* controls */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => void execute({ command: 'previous' })}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="Previous track"
            >
              <SkipBack className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void execute({ command: 'toggle' })}
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-[var(--chart-3)] text-white shadow-md transition-transform hover:scale-105"
              aria-label={state === 'playing' ? 'Pause' : 'Play'}
            >
              {state === 'playing' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void execute({ command: 'next' })}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="Next track"
            >
              <SkipForward className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void execute({ command: muted ? 'unmute' : 'mute' })}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label={muted ? 'Unmute' : 'Mute'}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void execute({ command: 'stop' })}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
              aria-label="Stop and close the player"
            >
              <Square className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* queue preview */}
        {queue.length > 1 && expanded && (
          <div className="max-h-32 overflow-y-auto border-t border-border/50 px-2 py-1.5">
            {queue.map((t, i) => (
              <button
                key={`${t.id}-${i}`}
                type="button"
                onClick={() => {
                  if (i === index) return
                  setIndex(i)
                  const p = playerRef.current
                  if (p) {
                    p.loadVideoById(t.id)
                    p.playVideo()
                  }
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                  i === index ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent/60',
                )}
              >
                <span className="font-mono text-[10px] opacity-60">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-[11.5px]">{t.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** anywhere in the app can start music with one call */
export { emitMusicCommand }
