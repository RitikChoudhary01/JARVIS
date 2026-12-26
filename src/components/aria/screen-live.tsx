'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Crosshair, Eye, EyeOff, Lock, Monitor, RefreshCw, X } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ScreenBox {
  id?: string
  label?: string
  source?: string
  x: number
  y: number
  w: number
  h: number
}

interface ScreenMeta {
  active_application?: string
  active_window?: string
  privacy_protected?: boolean
  capture_latency_ms?: number
  backend?: string
  running?: boolean
  latest_seq?: number
  live_perception?: {
    active?: boolean
    watchers?: number
    refreshes?: number
    last_refresh_ms?: number
    snapshot_age_ms?: number | null
  }
  semantic?: {
    source?: string
    elements?: number
    age_ms?: number
    sample_labels?: string[]
    boxes?: ScreenBox[]
  }
}

export interface LiveMarker {
  /** increments on every real action so the overlay re-triggers */
  key: number
  /** 0..1000 monitor-normalized target */
  x: number
  y: number
  label?: string
  ok?: boolean
}

function boxTone(source?: string): string {
  if (source === 'browser_dom') return 'border-emerald-400/75 bg-emerald-400/[0.06]'
  if (source === 'windows_uia') return 'border-amber-300/75 bg-amber-300/[0.06]'
  return 'border-sky-400/65 bg-sky-400/[0.05]'
}

function boxLabelTone(source?: string): string {
  if (source === 'browser_dom') return 'bg-emerald-950/90 text-emerald-100 border-emerald-400/40'
  if (source === 'windows_uia') return 'bg-amber-950/90 text-amber-50 border-amber-300/40'
  return 'bg-sky-950/90 text-sky-50 border-sky-400/40'
}

/**
 * Live laptop screen view — a Skydive-style monitor of what Jarvis sees and controls.
 *
 * Shows the real MJPEG screen stream plus live perception marks (real UIA/DOM/OCR boxes),
 * the real OS cursor, and a ripple over each real click/type target as actions execute.
 * Closing it (or hiding it for privacy-protected apps) stops the stream and lets capture sleep.
 */
export function ScreenLive({
  active = false,
  activity,
  overlay = false,
  marker = null,
}: {
  /** true while Jarvis is actively controlling the laptop — auto-opens the view */
  active?: boolean
  /** current Jarvis activity line, e.g. "clicking Downloads…" */
  activity?: string
  /** render above the full-screen live voice stage */
  overlay?: boolean
  /** latest real action target streamed from the Skydive event pipeline */
  marker?: LiveMarker | null
}) {
  const [open, setOpen] = useState(false)
  const [meta, setMeta] = useState<ScreenMeta | null>(null)
  const [online, setOnline] = useState(true)
  const [streamKey, setStreamKey] = useState(0)
  const [showMarks, setShowMarks] = useState(true)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [ripple, setRipple] = useState<LiveMarker | null>(null)
  const dismissedRef = useRef(false)
  const wasActiveRef = useRef(false)
  const autoOpenedRef = useRef(false)
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Auto-open while Jarvis is actively controlling the laptop, then auto-close when idle
  // so WGC capture/OCR/polling sleep at 0% CPU during normal voice calls.
  useEffect(() => {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current)
      autoCloseTimerRef.current = null
    }
    if (active) {
      if (!wasActiveRef.current && !dismissedRef.current) {
        setOpen((prev) => {
          if (!prev) autoOpenedRef.current = true
          return true
        })
      }
      wasActiveRef.current = true
    } else {
      wasActiveRef.current = false
      dismissedRef.current = false
      if (autoOpenedRef.current) {
        autoCloseTimerRef.current = setTimeout(() => {
          autoCloseTimerRef.current = null
          if (autoOpenedRef.current) {
            autoOpenedRef.current = false
            setOpen(false)
          }
        }, 1200)
      }
    }
    return () => {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current)
        autoCloseTimerRef.current = null
      }
    }
  }, [active])

  // Real action ripple (click/type marker from live Skydive events)
  useEffect(() => {
    if (!marker || typeof marker.x !== 'number' || typeof marker.y !== 'number') return
    setRipple(marker)
    const t = window.setTimeout(() => setRipple(null), 1450)
    return () => window.clearTimeout(t)
  }, [marker])

  useEffect(() => {
    if (!open) {
      setCursor(null)
      return
    }
    let cancelled = false
    const tick = async () => {
      const res = await fetch('/api/jarvis/screen-state', { cache: 'no-store' }).catch(() => null)
      if (cancelled) return
      if (!res || !res.ok) {
        setOnline(false)
        return
      }
      const data = (await res.json().catch(() => null)) as ScreenMeta | null
      if (data && !cancelled) {
        setMeta(data)
        setOnline(true)
      }
    }
    void tick()
    const iv = setInterval(() => void tick(), 1200)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [open])

  const privacy = Boolean(meta?.privacy_protected)
  const watching = Boolean(meta?.live_perception?.active)

  // Live OS cursor overlay (thin localhost poll; paused while hidden or on protected apps)
  useEffect(() => {
    if (!open || privacy) {
      setCursor(null)
      return
    }
    let cancelled = false
    const tick = async () => {
      const res = await fetch('/api/jarvis/cursor', { cache: 'no-store' }).catch(() => null)
      if (cancelled || !res || !res.ok) return
      const data = (await res.json().catch(() => null)) as { ok?: boolean; x?: number; y?: number; inside?: boolean } | null
      if (cancelled) return
      if (data?.ok && data.inside && typeof data.x === 'number' && typeof data.y === 'number') {
        setCursor({ x: data.x, y: data.y })
      } else {
        setCursor(null)
      }
    }
    void tick()
    const iv = setInterval(() => void tick(), 110)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [open, privacy])

  const close = useCallback(() => {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current)
      autoCloseTimerRef.current = null
    }
    autoOpenedRef.current = false
    dismissedRef.current = true
    setOpen(false)
  }, [])

  const toggle = useCallback(() => {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current)
      autoCloseTimerRef.current = null
    }
    autoOpenedRef.current = false
    setOpen((prev) => {
      if (prev) dismissedRef.current = true
      return !prev
    })
  }, [])

  const reconnect = useCallback(() => {
    setOnline(true)
    setStreamKey((k) => k + 1)
  }, [])

  const app = String(meta?.active_application || '')
  const win = String(meta?.active_window || '')
  const live = Boolean(meta?.running) || watching
  const latency = meta?.capture_latency_ms ? `${Math.round(Number(meta.capture_latency_ms))}ms` : ''
  const semantic = meta?.semantic
  const boxes = semantic?.boxes || []

  return (
    <div
      className={cn(
        'pointer-events-none fixed right-4 flex flex-col items-end gap-2 sm:right-6',
        overlay ? 'z-[85] bottom-24 sm:bottom-28' : 'z-[60] bottom-24 sm:bottom-6',
      )}
    >
      <AnimatePresence>
        {open && (
          <motion.div
            key="screen-live-panel"
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.97 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-auto w-[min(92vw,540px)] overflow-hidden rounded-2xl border border-white/10 bg-[#0c0c0f]/95 shadow-[0_24px_70px_-20px_rgba(0,0,0,0.85)] backdrop-blur-xl"
            role="region"
            aria-label="Live laptop screen"
          >
            {/* header */}
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Monitor className="h-3.5 w-3.5 shrink-0 text-amber-300/85" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#f2e7de]">
                  Live Screen
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium',
                    live
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                      : 'border-white/10 bg-white/[0.04] text-zinc-400',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      live ? 'animate-pulse bg-emerald-400' : 'bg-zinc-500',
                    )}
                    aria-hidden
                  />
                  {watching ? 'WATCHING' : live ? 'LIVE' : 'IDLE'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowMarks((v) => !v)}
                  className={cn(
                    'rounded-lg p-1 transition-colors',
                    showMarks
                      ? 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'text-[#d9c2b4]/60 hover:bg-white/10 hover:text-[#fff3e9]',
                  )}
                  aria-label={showMarks ? 'Hide vision marks' : 'Show vision marks'}
                  aria-pressed={showMarks}
                  title={showMarks ? 'Hide vision marks' : 'Show vision marks'}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={reconnect}
                  className="rounded-lg p-1 text-[#d9c2b4]/60 transition-colors hover:bg-white/10 hover:text-[#fff3e9]"
                  aria-label="Reconnect screen stream"
                  title="Reconnect"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={close}
                  className="rounded-lg p-1 text-[#d9c2b4]/60 transition-colors hover:bg-white/10 hover:text-[#fff3e9]"
                  aria-label="Close live screen"
                  title="Hide screen view"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* screen */}
            <div className="relative aspect-video w-full overflow-hidden bg-black">
              {privacy ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[#09090c] px-6 text-center">
                  <Lock className="h-5 w-5 text-amber-300/80" />
                  <p className="text-[12px] font-medium text-[#f2e7de]">Protected app — screen hidden</p>
                  <p className="text-[10.5px] text-muted-foreground">
                    Password / vault apps stay private. Jarvis pauses too.
                  </p>
                </div>
              ) : (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    key={streamKey}
                    src="/api/jarvis/screen"
                    alt="Live laptop screen"
                    className="h-full w-full object-contain"
                    onError={() => setOnline(false)}
                  />

                  {/* real perception boxes (UIA / browser DOM / WinRT OCR) */}
                  {showMarks && online && boxes.length > 0 && (
                    <div className="pointer-events-none absolute inset-0" aria-hidden>
                      {boxes.slice(0, 20).map((b, i) => (
                        <div
                          key={`${b.id || 'box'}-${i}`}
                          className={cn(
                            'absolute rounded-[2px] border transition-all duration-200 ease-linear',
                            boxTone(b.source),
                          )}
                          style={{
                            left: `${b.x / 10}%`,
                            top: `${b.y / 10}%`,
                            width: `${b.w / 10}%`,
                            height: `${b.h / 10}%`,
                          }}
                        >
                          {b.label && b.w > 26 && (
                            <span
                              className={cn(
                                'absolute -top-[13px] left-0 max-w-[160px] truncate rounded-sm border px-1 py-px text-[8px] font-medium leading-none',
                                boxLabelTone(b.source),
                              )}
                            >
                              {b.label}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* real action ripple at the click/type target */}
                  <AnimatePresence>
                    {ripple && online && (
                      <div
                        key={ripple.key}
                        className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2"
                        style={{ left: `${ripple.x / 10}%`, top: `${ripple.y / 10}%` }}
                      >
                        <motion.span
                          initial={{ opacity: 0.95, scale: 0.3 }}
                          animate={{ opacity: 0, scale: 2.7 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.95, ease: 'easeOut' }}
                          className={cn(
                            'block h-9 w-9 rounded-full border-2',
                            ripple.ok === false ? 'border-rose-400' : 'border-amber-300',
                          )}
                        />
                        <span
                          className={cn(
                            'absolute left-0 top-0 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-[0_0_10px_rgba(251,191,36,0.9)]',
                            ripple.ok === false ? 'bg-rose-400' : 'bg-amber-300',
                          )}
                        />
                        {ripple.label && (
                          <span className="absolute left-5 top-3 max-w-[180px] truncate whitespace-nowrap rounded-md border border-white/10 bg-black/80 px-1.5 py-0.5 text-[9px] text-amber-100 backdrop-blur-sm">
                            {ripple.label}
                          </span>
                        )}
                      </div>
                    )}
                  </AnimatePresence>

                  {/* real OS cursor (the stream itself has no cursor pixels) */}
                  {cursor && online && (
                    <div
                      className="pointer-events-none absolute z-20 transition-[left,top] duration-100 ease-linear"
                      style={{ left: `${cursor.x / 10}%`, top: `${cursor.y / 10}%` }}
                      aria-hidden
                    >
                      <svg
                        viewBox="0 0 24 24"
                        className="h-4 w-4 -translate-x-[3px] -translate-y-[2px] drop-shadow-[0_0_5px_rgba(251,191,36,0.85)]"
                      >
                        <path d="M4 2 L20 11 L12.5 13 L9.5 21 Z" fill="#fef3c7" stroke="#1c1917" strokeWidth="1.6" strokeLinejoin="round" />
                      </svg>
                    </div>
                  )}

                  {!online && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/85 px-6 text-center">
                      <p className="text-[12px] font-medium text-[#f2e7de]">Screen stream offline</p>
                      <p className="text-[10.5px] text-muted-foreground">
                        Start JARVIS Core (:8844) or tap reconnect.
                      </p>
                    </div>
                  )}
                </>
              )}
              {app && !privacy && (
                <div className="pointer-events-none absolute left-2 top-2 max-w-[70%] truncate rounded-md border border-white/10 bg-black/65 px-2 py-0.5 text-[10px] text-zinc-200 backdrop-blur-sm">
                  {app}
                  {win ? ` · ${win}` : ''}
                </div>
              )}
              {activity && !privacy && (
                <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center gap-1.5 rounded-lg border border-amber-400/20 bg-black/70 px-2 py-1 backdrop-blur-sm">
                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-300" aria-hidden />
                  <span className="truncate text-[10.5px] text-[#f6eadf]">
                    <span className="text-amber-300/90">Jarvis</span> {activity}
                  </span>
                </div>
              )}
            </div>

            {/* footer */}
            <div className="space-y-1 px-3 py-2">
              <p className="truncate text-[11px] text-[#f0ded2]">
                {watching
                  ? 'Jarvis is watching the screen live.'
                  : 'Jarvis sees the screen while working — nothing runs in the background.'}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-muted-foreground">
                {meta?.backend && <span>capture: {meta.backend}</span>}
                {latency && <span>· frame {latency}</span>}
                {semantic?.source && (
                  <span>
                    · vision: {semantic.source} ({semantic.elements ?? 0} controls
                    {showMarks && boxes.length > 0 ? ` · ${boxes.length} marks` : ''})
                  </span>
                )}
                {typeof meta?.live_perception?.last_refresh_ms === 'number' &&
                  meta.live_perception.last_refresh_ms > 0 && (
                    <span>· perceive {Math.round(meta.live_perception.last_refresh_ms)}ms</span>
                  )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        type="button"
        onClick={toggle}
        className={cn(
          'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-2 text-[11px] font-medium shadow-lg backdrop-blur-xl transition-all duration-200 active:scale-95',
          open
            ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
            : 'border-white/10 bg-[#0d0d10]/90 text-[#e9d9cc] hover:border-amber-400/35 hover:bg-[#141418]',
        )}
        aria-label={open ? 'Hide live screen' : 'Show live screen'}
        aria-pressed={open}
        title={open ? 'Hide live screen' : 'See what Jarvis sees'}
      >
        {open ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        <span className="hidden sm:inline">Live Screen</span>
        {active && !open && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" aria-hidden />}
      </button>
    </div>
  )
}
