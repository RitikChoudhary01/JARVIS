'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { MessageBubble, StreamingBubble, TypingIndicator } from './message-bubble'
import { TaskCard } from './task-card'
import type { ChatMessage, TaskState } from './types'

interface Props {
  messages: ChatMessage[]
  tasks: Record<string, TaskState>
  thinking: boolean
  /** text of the reply currently streaming in (empty = none) */
  streamingText?: string
  /** abort the active SSE stream while preserving partial output */
  onStop?: () => void
  onConfirm: (taskId: string, approve: boolean) => void
  onSpeak: (text: string) => void
  onEdit?: (message: ChatMessage) => void
  onRegenerate?: () => void
  canRegenerate?: boolean
}

export const STREAM_STOPPED_EVENT = 'aria:stream-stopped'

/** The thread itself - just the two of you talking. Task cards stay
 *  controllable right here: pause, resume, cancel while she works. */
export function ChatView({
  messages,
  tasks,
  thinking,
  streamingText,
  onStop,
  onConfirm,
  onSpeak,
  onEdit,
  onRegenerate,
  canRegenerate,
}: Props) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const [controlBusy, setControlBusy] = useState<string | null>(null)
  const [stoppedIds, setStoppedIds] = useState<Set<string>>(() => new Set())
  const [stoppedContents, setStoppedContents] = useState<Set<string>>(() => new Set())

  const pendingStopRef = useRef(false)
  const latestStreamingRef = useRef('')
  const prevMsgCountRef = useRef(messages.length)
  const prevThinkingRef = useRef(thinking)

  latestStreamingRef.current = streamingText ?? ''

  const control = useCallback(async (taskId: string, action: 'pause' | 'resume' | 'cancel') => {
    setControlBusy(taskId)
    try {
      await fetch(`/api/tasks/${taskId}/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      }).catch(() => undefined)
    } finally {
      setControlBusy(null)
    }
  }, [])

  // Listen for stop actions triggered either from ChatView or Composer
  useEffect(() => {
    const onStreamStopped = () => {
      pendingStopRef.current = true
      const partial = latestStreamingRef.current.trim()
      if (partial) {
        setStoppedContents((prev) => {
          const next = new Set(prev)
          next.add(partial)
          return next
        })
      }
    }
    window.addEventListener(STREAM_STOPPED_EVENT, onStreamStopped)
    return () => window.removeEventListener(STREAM_STOPPED_EVENT, onStreamStopped)
  }, [])

  // Tag the partial assistant message when streaming stops
  useEffect(() => {
    const newMessageArrived = messages.length > prevMsgCountRef.current
    const streamingEnded = prevThinkingRef.current && !thinking

    if (pendingStopRef.current && (newMessageArrived || streamingEnded)) {
      const lastAssistant = [...messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.kind === 'text')
      if (lastAssistant) {
        setStoppedIds((prev) => {
          const next = new Set(prev)
          next.add(lastAssistant.id)
          return next
        })
        if (lastAssistant.content.trim()) {
          setStoppedContents((prev) => {
            const next = new Set(prev)
            next.add(lastAssistant.content.trim())
            return next
          })
        }
      }
      if (streamingEnded) {
        pendingStopRef.current = false
      }
    }

    prevMsgCountRef.current = messages.length
    prevThinkingRef.current = thinking
  }, [messages, thinking])

  const handleStopClick = useCallback(() => {
    pendingStopRef.current = true
    window.dispatchEvent(new CustomEvent(STREAM_STOPPED_EVENT))
    onStop?.()
  }, [onStop])

  // Smooth scroll on message/state changes, instant scroll during token stream to avoid jitter
  const taskStatuses = Object.values(tasks)
    .map((t) => t.status)
    .join(',')
  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: streamingText ? 'auto' : 'smooth',
      block: 'end',
    })
  }, [messages.length, thinking, streamingText, taskStatuses])

  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant' && m.kind === 'text')?.id
  const isStreaming = Boolean(streamingText) || thinking

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="mx-auto w-full max-w-3xl space-y-4 px-3 py-6 sm:px-6 sm:py-8">
          {messages.map((m) => {
            const isStopped =
              m.role === 'assistant' &&
              m.kind === 'text' &&
              (stoppedIds.has(m.id) || stoppedContents.has(m.content.trim()))
            return (
              <div key={m.id} className="aria-msg-in">
                {m.kind === 'task' && m.role === 'assistant' ? (
                  tasks[m.content] ? (
                    <TaskCard
                      task={tasks[m.content]}
                      onConfirm={(approve) => onConfirm(m.content, approve)}
                      onControl={(action) => void control(m.content, action)}
                      controlBusy={controlBusy === m.content}
                    />
                  ) : (
                    <div className="flex items-center gap-2 pl-1 text-xs text-muted-foreground">
                      <span className="aria-dots" aria-hidden />
                      <span>on it…</span>
                    </div>
                  )
                ) : (
                  <MessageBubble
                    message={m}
                    stopped={isStopped}
                    onSpeak={m.role === 'assistant' ? onSpeak : undefined}
                    onEdit={m.role === 'user' ? onEdit : undefined}
                    onRegenerate={onRegenerate}
                    canRegenerate={canRegenerate && m.id === lastAssistantId}
                  />
                )}
              </div>
            )
          })}
          {streamingText ? <StreamingBubble text={streamingText} /> : thinking ? <TypingIndicator /> : null}
          {isStreaming && onStop && (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleStopClick}
                aria-label="Stop generating"
                className="h-8 gap-1.5 rounded-full border-border/70 bg-background/85 px-3.5 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-sm transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-400"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop generating</span>
              </Button>
            </div>
          )}
          <div ref={bottomRef} className="h-1" />
        </div>
      </ScrollArea>
    </div>
  )
}
