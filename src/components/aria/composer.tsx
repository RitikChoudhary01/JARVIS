'use client'

import { useEffect, useRef } from 'react'
import { AudioLines, Loader2, Mic, MicOff, Send, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { STREAM_STOPPED_EVENT } from './chat-view'
import type { RecorderState } from './use-recorder'

interface Props {
  value: string
  onChange: (v: string) => void
  onSend: (text: string) => void
  disabled?: boolean
  /** a reply is streaming in right now */
  streaming?: boolean
  /** stop the stream, keep what was said */
  onStop?: () => void
  recorderState: RecorderState
  recorderElapsed: number
  onMicToggle: () => void
  onMicCancel: () => void
  onLive?: () => void
  /** bump this to focus her ear - quick actions use it after planting words */
  focusTick?: number
}

export function Composer({
  value,
  onChange,
  onSend,
  disabled,
  streaming,
  onStop,
  recorderState,
  recorderElapsed,
  onMicToggle,
  onMicCancel,
  onLive,
  focusTick = 0,
}: Props) {
  const ref = useRef<HTMLTextAreaElement>(null)

  /* focus is a DOM concern - sync it when asked */
  useEffect(() => {
    if (focusTick === 0) return
    const el = ref.current
    if (!el) return
    el.focus()
    const n = el.value.length
    el.setSelectionRange(n, n)
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 140) + 'px'
  }, [focusTick])

  const submit = () => {
    const text = value.trim()
    if (!text || disabled) return
    onSend(text)
  }

  const handleStop = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(STREAM_STOPPED_EVENT))
    }
    onStop?.()
  }

  const recording = recorderState === 'recording'
  const transcribing = recorderState === 'transcribing'
  const denied = recorderState === 'denied'

  return (
    <div className="relative border-t border-border/40 bg-gradient-to-b from-background/50 via-background/80 to-background px-3 py-3 backdrop-blur-md sm:px-4 sm:py-4">
      <div className="mx-auto w-full max-w-3xl">
        {(recording || transcribing || denied) && (
          <div className="mb-2 flex items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/[0.07] px-3 py-2 text-sm">
            {recording && (
              <>
                <span className="aria-recording h-2.5 w-2.5 rounded-full bg-primary" />
                <span className="font-medium text-primary">Listening…</span>
                <span className="tabular-nums text-muted-foreground">
                  0:{String(recorderElapsed).padStart(2, '0')}
                </span>
                <span className="aria-eq ml-1 text-primary">
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto h-7 gap-1.5 px-2 text-xs"
                  onClick={onMicCancel}
                >
                  Cancel
                </Button>
              </>
            )}
            {transcribing && (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span className="text-muted-foreground">Transcribing what you said…</span>
              </>
            )}
            {denied && (
              <>
                <MicOff className="h-4 w-4 text-red-500" />
                <span className="text-red-500">Microphone access was blocked - allow it in your browser.</span>
              </>
            )}
          </div>
        )}
        <div className="aria-panel flex items-end gap-2 rounded-2xl p-2 transition-shadow focus-within:shadow-[0_0_0_1px_color-mix(in_oklab,var(--primary)_35%,transparent),0_16px_40px_-20px_color-mix(in_oklab,var(--primary)_40%,transparent)]">
          <Textarea
            ref={ref}
            value={value}
            onChange={(e) => {
              onChange(e.target.value)
              const el = e.target as HTMLTextAreaElement
              el.style.height = 'auto'
              el.style.height = Math.min(el.scrollHeight, 140) + 'px'
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit()
              }
            }}
            placeholder={recording ? 'Speak — JARVIS is listening' : 'Message JARVIS — command, research, or chat…'}
            rows={1}
            className="max-h-[140px] min-h-[44px] flex-1 resize-none border-0 bg-transparent p-2.5 text-[15px] leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent"
            disabled={disabled}
            aria-label="Message JARVIS"
          />
          {onLive && (
            <button
              type="button"
              onClick={onLive}
              disabled={disabled}
              aria-label="Start live voice session"
              title="Live voice mode — speak and listen with JARVIS in real time"
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 text-xs font-medium text-amber-300 transition-all hover:border-amber-400/50 hover:bg-amber-500/20 active:scale-95"
            >
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" />
              </span>
              <AudioLines className="h-4 w-4 text-amber-400" strokeWidth={2.2} />
              <span className="hidden sm:inline font-mono text-[11px] font-semibold tracking-wide">LIVE</span>
            </button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onMicToggle}
            disabled={disabled || recorderState === 'transcribing' || recorderState === 'denied'}
            aria-label={recording ? 'Stop recording — send to JARVIS' : 'Start voice message'}
            title={recording ? 'Tap to stop — JARVIS transcribes and replies' : 'Voice chat — speak and JARVIS replies'}
            className={cn(
              'h-11 w-11 shrink-0 rounded-xl',
              recording
                ? 'bg-primary text-primary-foreground hover:bg-primary'
                : 'text-muted-foreground hover:text-primary',
            )}
          >
            {recording ? <Square className="h-4 w-4" /> : <Mic className="h-5 w-5" />}
          </Button>
          <Button
            type="button"
            size="icon"
            onClick={streaming && onStop ? handleStop : submit}
            disabled={streaming ? !onStop : disabled || !value.trim()}
            aria-label={streaming ? 'Stop reply' : 'Send message'}
            title={streaming ? 'Stop — keeps what is generated so far' : undefined}
            className={cn(
              'h-11 w-11 shrink-0 rounded-xl text-white transition-opacity hover:opacity-90 disabled:opacity-40 disabled:shadow-none',
              streaming
                ? 'bg-red-500/90 shadow-[0_6px_18px_-6px_rgba(239,68,68,0.5)]'
                : 'bg-gradient-to-br from-primary to-[var(--chart-3)] shadow-[0_6px_18px_-6px_color-mix(in_oklab,var(--primary)_60%,transparent)]',
            )}
          >
            {streaming ? <Square className="h-4 w-4 fill-current" /> : <Send className="h-[18px] w-[18px]" />}
          </Button>
        </div>
        <p className="mt-1.5 hidden text-center text-[11px] text-muted-foreground/80 sm:block">
        </p>
      </div>
    </div>
  )
}
