'use client'

import { memo, useMemo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { Check, Copy, Pencil, RefreshCw, Volume2 } from 'lucide-react'
import { Orb } from './orb'
import { cn } from '@/lib/utils'
import type { ChatMessage } from './types'

interface Props {
  message: ChatMessage & { stopped?: boolean }
  stopped?: boolean
  onSpeak?: (text: string) => void
  onEdit?: (message: ChatMessage) => void
  onRegenerate?: () => void
  canRegenerate?: boolean
}

function extractCodeText(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractCodeText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode; className?: string } }).props
    return extractCodeText(props?.children)
  }
  return ''
}

function extractLanguage(node: ReactNode): string {
  if (node && typeof node === 'object' && 'props' in node) {
    const cls = (node as { props?: { className?: string } }).props?.className ?? ''
    const match = /language-([a-z0-9_+-]+)/i.exec(cls)
    if (match) return match[1]
  }
  return ''
}

/** Code block with stable container layout & copy button so incremental
 *  streaming lines never cause horizontal or vertical jumps. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const lang = extractLanguage(children)

  const copyCode = async () => {
    const raw = extractCodeText(children).replace(/\n$/, '')
    try {
      await navigator.clipboard.writeText(raw)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      /* clipboard denied */
    }
  }

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-border/60 bg-muted/55">
      <div className="flex h-8 items-center justify-between border-b border-border/50 bg-muted/70 px-3 text-[11px] text-muted-foreground">
        <span className="font-mono uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => void copyCode()}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
          aria-label="Copy code block"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'copied' : 'copy'}</span>
        </button>
      </div>
      <pre className="m-0 overflow-x-auto p-3 font-mono text-[13px] leading-relaxed">{children}</pre>
    </div>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children, ...rest }) => {
    const isBlock = Boolean(className && /language-/.test(className))
    if (isBlock) {
      return (
        <code className={cn('font-mono text-[13px]', className)} {...rest}>
          {children}
        </code>
      )
    }
    return (
      <code className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[0.875em]" {...rest}>
        {children}
      </code>
    )
  },
}

/**
 * Auto-closes any open fenced code block while streaming so ReactMarkdown
 * renders incremental code inside <pre><code> immediately instead of
 * snapping from plain text to a code block when the closing fence arrives.
 */
function normalizeStreamingMarkdown(text: string): string {
  const lines = text.split('\n')
  let openFence: string | null = null
  for (const line of lines) {
    const trimmed = line.trimStart()
    const match = /^(`{3,}|~{3,})/.exec(trimmed)
    if (!match) continue
    const marker = match[1][0]
    if (!openFence) {
      openFence = match[1]
    } else if (marker === openFence[0] && match[1].length >= openFence.length && trimmed.slice(match[1].length).trim() === '') {
      openFence = null
    }
  }
  if (openFence) {
    return `${text}\n${openFence}`
  }
  return text
}

/**
 * Splits markdown into finalized leading blocks + the active trailing block
 * (never splitting inside a fenced code block) so earlier blocks stay memoized
 * and don't flicker on each incoming token.
 */
function splitMarkdownBlocks(markdown: string): { stable: string[]; active: string } {
  const lines = markdown.split('\n')
  const stable: string[] = []
  let current: string[] = []
  let openFence: string | null = null

  for (const line of lines) {
    const trimmed = line.trimStart()
    const fence = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fence) {
      const marker = fence[1][0]
      if (!openFence) {
        openFence = fence[1]
      } else if (marker === openFence[0] && fence[1].length >= openFence.length && trimmed.slice(fence[1].length).trim() === '') {
        openFence = null
      }
      current.push(line)
      continue
    }

    if (!openFence && line.trim() === '' && current.length > 0) {
      stable.push(current.join('\n'))
      current = []
    } else {
      current.push(line)
    }
  }

  return { stable, active: current.join('\n') }
}

const MarkdownBlock = memo(function MarkdownBlock({ content }: { content: string }) {
  return <ReactMarkdown components={MARKDOWN_COMPONENTS}>{content}</ReactMarkdown>
})

export const MessageBubble = memo(function MessageBubble({
  message,
  stopped,
  onSpeak,
  onEdit,
  onRegenerate,
  canRegenerate,
}: Props) {
  const [copied, setCopied] = useState(false)
  const isStopped = Boolean(stopped ?? message.stopped)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      /* clipboard denied - the button simply does nothing */
    }
  }

  if (message.role === 'user') {
    return (
      <div className="flex flex-col items-end">
        <div className="group max-w-[85%] sm:max-w-[75%]">
          <div className="rounded-2xl rounded-br-md border border-primary/25 bg-primary/[0.08] px-4 py-2.5 text-[15px] leading-relaxed text-foreground shadow-sm backdrop-blur-sm">
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          </div>
          {onEdit && (
            <div className="mt-1 flex justify-end gap-2 opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                onClick={() => onEdit(message)}
                className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                aria-label="Edit this message and rerun"
              >
                <Pencil className="h-3 w-3" />
                <span>edit</span>
              </button>
              <button
                type="button"
                onClick={() => void copy()}
                className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                aria-label="Copy this message"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? 'copied' : 'copy'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex items-start gap-3">
      <Orb size={28} className="mt-1 shrink-0" />
      <div className="group max-w-[92%] sm:max-w-[80%]">
        <div className="aria-panel rounded-2xl rounded-bl-md px-4 py-2.5 text-[15px] leading-relaxed text-card-foreground">
          <div className="aria-md break-words">
            <ReactMarkdown components={MARKDOWN_COMPONENTS}>{message.content}</ReactMarkdown>
            {isStopped && (
              <span className="mt-1.5 inline-block text-[11px] font-medium text-muted-foreground/80">
                (stopped)
              </span>
            )}
          </div>
        </div>
        <div className="mt-1 flex gap-3 opacity-0 transition-opacity group-hover:opacity-100">
          {onSpeak && (
            <button
              type="button"
              onClick={() => onSpeak(message.content)}
              className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Hear her say it"
            >
              <Volume2 className="h-3 w-3" />
              <span>hear it</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void copy()}
            className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Copy this reply"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'copied' : 'copy'}</span>
          </button>
          {canRegenerate && onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Regenerate this reply"
            >
              <RefreshCw className="h-3 w-3" />
              <span>regenerate</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
})

/** A reply still arriving - her words print continuously as she writes
 *  them, with memoized completed blocks so markdown and code blocks
 *  update incrementally without flicker or layout jump. */
export const StreamingBubble = memo(function StreamingBubble({
  text,
  stopped,
}: {
  text: string
  stopped?: boolean
}) {
  const normalized = useMemo(() => normalizeStreamingMarkdown(text), [text])
  const { stable, active } = useMemo(() => splitMarkdownBlocks(normalized), [normalized])

  return (
    <div className="flex items-start gap-3">
      <Orb size={28} state={stopped ? 'idle' : 'speaking'} className="mt-1 shrink-0" />
      <div className="max-w-[92%] sm:max-w-[80%]">
        <div
          className={cn(
            'aria-panel rounded-2xl rounded-bl-md px-4 py-2.5 text-[15px] leading-relaxed text-card-foreground',
          )}
        >
          <div className="aria-md break-words">
            {stable.map((block, idx) => (
              <MarkdownBlock key={idx} content={block} />
            ))}
            {active && <ReactMarkdown components={MARKDOWN_COMPONENTS}>{active}</ReactMarkdown>}
            {stopped ? (
              <span className="mt-1.5 inline-block text-[11px] font-medium text-muted-foreground/80">
                (stopped)
              </span>
            ) : (
              <span className="aria-caret" aria-hidden />
            )}
          </div>
        </div>
        <p className="mt-1 flex items-center gap-1.5 pl-1 text-[11px] text-muted-foreground">
          {stopped ? (
            <span>stopped</span>
          ) : (
            <>
              <span className="aria-dots" aria-hidden />
              <span>writing</span>
            </>
          )}
        </p>
      </div>
    </div>
  )
})

/** She's typing - just dots, like anyone you're texting. */
export function TypingIndicator() {
  return (
    <div className="flex items-start gap-3">
      <Orb size={28} state="thinking" className="mt-1 shrink-0" />
      <div className="aria-panel flex h-9 items-center rounded-2xl rounded-bl-md px-4">
        <span className="aria-dots" role="status" aria-label="Aria is typing">
          <span />
          <span />
          <span />
        </span>
      </div>
    </div>
  )
}
