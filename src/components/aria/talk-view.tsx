'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import {
  AudioLines,
  Check,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FolderSearch,
  Globe,
  Laptop,
  ListChecks,
  Mic,
  Music2,
  Pause,
  Pencil,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Sun,
  Telescope,
  User,
  Volume2,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { Composer } from './composer'
import { Orb, type OrbState } from './orb'
import type { Space } from './shell'
import { TaskCard } from './task-card'
import type { RecorderState } from './use-recorder'
import { type ChatMessage, type DashboardData, type SettingsState, type TaskState } from './types'

const STREAM_STOPPED_EVENT = 'aria:stream-stopped'

/* ------------------------------- her greeting ------------------------------- */

function greeting(): string {
  const h = new Date().getHours()
  if (h < 5) return 'You are up late'
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  if (h < 22) return 'Good evening'
  return 'A little late, huh'
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday · ${time}`
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · ${time}`
}

/* ------------------------------ syntax highlighting ----------------------------- */

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'async', 'await', 'return', 'import', 'export', 'from',
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'interface', 'type', 'enum', 'extends', 'implements',
  'typeof', 'instanceof', 'keyof', 'readonly', 'default', 'void', 'true', 'false', 'null',
  'undefined', 'def', 'elif', 'except', 'with', 'as', 'pass', 'yield', 'raise', 'lambda',
  'in', 'is', 'not', 'and', 'or', 'None', 'True', 'False', 'self', 'print',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
  'CREATE', 'TABLE', 'ALTER', 'DROP', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP',
  'BY', 'ORDER', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'NULL',
  'fn', 'pub', 'struct', 'impl', 'match', 'mut', 'use', 'mod', 'package', 'func', 'defer', 'go',
])

const TOKEN_RE =
  /(\/\*[\s\S]*?\*\/|\/\/.*$|#.*$|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b(?=\s*\()|\b[A-Z][A-Za-z0-9_$]*\b|\b[A-Za-z_$][\w$]*\b)/gm

function highlightLine(line: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index))
    }
    const token = match[0]
    let cls: string | null = null

    if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('#')) {
      cls = 'text-zinc-500 italic'
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
      cls = 'text-emerald-300'
    } else if (/^\d/.test(token)) {
      cls = 'text-orange-300'
    } else if (KEYWORDS.has(token)) {
      cls = 'text-amber-300 font-medium'
    } else if (/^[A-Z]/.test(token)) {
      cls = 'text-sky-300'
    } else if (line[match.index + token.length] === '(' || /^\s*\(/.test(line.slice(match.index + token.length))) {
      cls = 'text-sky-200'
    }

    if (cls) {
      nodes.push(
        <span key={`${match.index}-${token.length}`} className={cls}>
          {token}
        </span>,
      )
    } else {
      nodes.push(token)
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex))
  }

  return nodes.length > 0 ? nodes : ['\u00a0']
}

function extractCodeText(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractCodeText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props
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

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const lang = extractLanguage(children)
  const rawCode = useMemo(() => extractCodeText(children).replace(/\n$/, ''), [children])
  const lines = useMemo(() => rawCode.split('\n'), [rawCode])

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(rawCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard denied */
    }
  }

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-white/[0.09] bg-[#070709] shadow-sm">
      <div className="flex h-8 items-center justify-between border-b border-white/[0.07] bg-[#0e0e12] px-3 text-[11px]">
        <div className="flex items-center gap-2">
          <span className="font-mono font-semibold uppercase tracking-wider text-sky-300">
            {lang || 'code'}
          </span>
          <span className="font-mono text-[10px] text-muted-foreground/70">
            {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void copyCode()}
          className="flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-white/[0.03] px-2 py-0.5 text-[11px] text-muted-foreground transition-colors duration-200 hover:border-amber-500/35 hover:text-[#f5f2eb]"
          aria-label="Copy code block"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="aria-scroll m-0 overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-[#ece8df]">
        <code>
          {lines.map((line, i) => (
            <span key={i} className="block">
              {highlightLine(line)}
            </span>
          ))}
        </code>
      </pre>
    </div>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  h1: ({ children }) => (
    <h1 className="mt-4 mb-2 border-b border-white/[0.08] pb-1.5 text-[17.5px] font-semibold tracking-tight text-[#ffffff]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-4 mb-2 border-b border-white/[0.07] pb-1 text-[16px] font-semibold tracking-tight text-amber-100">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-3.5 mb-1.5 text-[15px] font-semibold text-amber-200">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-3 mb-1 text-[14px] font-semibold text-[#f5f2eb]">
      {children}
    </h4>
  ),
  p: ({ children }) => (
    <p className="my-2 text-[14.5px] leading-[1.68] text-[#eae5dc]">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="my-2.5 list-disc space-y-1.5 pl-5 text-[14.5px] leading-[1.65] marker:text-amber-400/90">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2.5 list-decimal space-y-1.5 pl-5 text-[14.5px] leading-[1.65] marker:font-mono marker:text-amber-300">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-1 text-[#eae5dc]">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-[#ffffff]">{children}</strong>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 rounded-r-xl border-l-2 border-amber-400/70 bg-amber-500/[0.06] py-2 pl-3.5 pr-3 text-[13.5px] text-[#ded7cb]">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-t border-white/[0.09]" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-xl border border-white/[0.1]">
      <table className="w-full border-collapse text-left text-[13.5px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b border-white/[0.1] bg-white/[0.05] px-3 py-2 font-semibold text-amber-100">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-white/[0.06] px-3 py-2 text-[#e6e0d5]">
      {children}
    </td>
  ),
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-sky-300 underline underline-offset-2 hover:text-sky-200">
      {children}
    </a>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children, ...rest }) => {
    const isBlock = Boolean(className && /language-/.test(className))
    if (isBlock) {
      return (
        <code className={cn('font-mono text-[12.5px]', className)} {...rest}>
          {children}
        </code>
      )
    }
    return (
      <code className="rounded-md border border-white/[0.07] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[0.86em] text-amber-200" {...rest}>
        {children}
      </code>
    )
  },
}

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
    } else if (
      marker === openFence[0] &&
      match[1].length >= openFence.length &&
      trimmed.slice(match[1].length).trim() === ''
    ) {
      openFence = null
    }
  }
  return openFence ? `${text}\n${openFence}` : text
}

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
      } else if (
        marker === openFence[0] &&
        fence[1].length >= openFence.length &&
        trimmed.slice(fence[1].length).trim() === ''
      ) {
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

const TalkMessageBubble = memo(function TalkMessageBubble({
  message,
  stopped,
  onSpeak,
  onEdit,
  onRegenerate,
  canRegenerate,
}: {
  message: ChatMessage & { stopped?: boolean }
  stopped?: boolean
  onSpeak?: (text: string) => void
  onEdit?: (message: ChatMessage) => void
  onRegenerate?: () => void
  canRegenerate?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const isStopped = Boolean(stopped ?? message.stopped)
  const timestamp = formatTimestamp(message.createdAt)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      /* clipboard denied */
    }
  }

  if (message.role === 'user') {
    return (
      <div className="flex items-start justify-end gap-2.5">
        <div className="group flex max-w-[85%] flex-col items-end sm:max-w-[75%]">
          <div className="rounded-2xl rounded-br-sm border border-amber-500/25 bg-amber-500/[0.09] px-4 py-2.5 text-[14.5px] leading-relaxed text-[#f5f2eb] shadow-sm backdrop-blur-sm transition-colors duration-200">
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          </div>
          <div className="mt-1 flex items-center gap-2.5 px-1">
            {timestamp && (
              <time
                dateTime={message.createdAt}
                title={new Date(message.createdAt).toLocaleString()}
                className="text-[10.5px] text-muted-foreground/65"
              >
                {timestamp}
              </time>
            )}
            <div className="flex items-center gap-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
              {onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(message)}
                  className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
                  aria-label="Edit this message and rerun"
                >
                  <Pencil className="h-3 w-3" />
                  <span>edit</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void copy()}
                className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
                aria-label="Copy this message"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copied ? 'copied' : 'copy'}</span>
              </button>
            </div>
          </div>
        </div>
        <div
          className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-muted-foreground"
          aria-hidden
        >
          <User className="h-3.5 w-3.5" />
        </div>
      </div>
    )
  }

  return (
    <div className="flex items-start gap-3">
      <div
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-500/30 bg-[#111114] shadow-[0_0_16px_-6px_rgba(245,158,11,0.45)]"
        aria-hidden
      >
        <Orb size={22} state="idle" />
      </div>
      <div className="group min-w-0 max-w-[94%] flex-1 sm:max-w-[88%]">
        <div className="mb-1 flex items-center gap-2 px-0.5">
          <span className="text-[11.5px] font-medium text-amber-300/90">JARVIS</span>
          {timestamp && (
            <time
              dateTime={message.createdAt}
              title={new Date(message.createdAt).toLocaleString()}
              className="text-[10.5px] text-muted-foreground/65"
            >
              {timestamp}
            </time>
          )}
          {isStopped && (
            <span className="rounded-full border border-white/10 bg-white/[0.05] px-1.5 py-0.2 text-[10px] text-muted-foreground">
              stopped
            </span>
          )}
        </div>
        <div className="rounded-2xl rounded-tl-sm border border-white/[0.08] bg-[#111114]/90 px-5 py-4 text-[14.5px] leading-relaxed text-[#f5f2eb] shadow-sm backdrop-blur-md">
          <div className="aria-md break-words">
            <ReactMarkdown components={MARKDOWN_COMPONENTS}>{message.content}</ReactMarkdown>
          </div>
        </div>
        <div className="mt-1.5 flex gap-3 px-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
          {onSpeak && (
            <button
              type="button"
              onClick={() => onSpeak(message.content)}
              className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-amber-300"
              aria-label="Read reply aloud"
            >
              <Volume2 className="h-3 w-3" />
              <span>hear it</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void copy()}
            className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
            aria-label="Copy this reply"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? 'copied' : 'copy'}</span>
          </button>
          {canRegenerate && onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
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

const TalkStreamingBubble = memo(function TalkStreamingBubble({ text }: { text: string }) {
  const normalized = useMemo(() => normalizeStreamingMarkdown(text), [text])
  const { stable, active } = useMemo(() => splitMarkdownBlocks(normalized), [normalized])

  return (
    <div className="flex items-start gap-3">
      <div
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-500/40 bg-[#111114] shadow-[0_0_20px_-6px_rgba(245,158,11,0.55)]"
        aria-hidden
      >
        <Orb size={22} state="speaking" />
      </div>
      <div className="min-w-0 max-w-[94%] flex-1 sm:max-w-[88%]">
        <div className="mb-1 flex items-center gap-2 px-0.5">
          <span className="text-[11.5px] font-medium text-amber-300">JARVIS</span>
          <span className="text-[10.5px] text-sky-300/80">writing…</span>
        </div>
        <div className="rounded-2xl rounded-tl-sm border border-amber-500/20 bg-[#111114]/90 px-5 py-4 text-[14.5px] leading-relaxed text-[#f5f2eb] shadow-sm backdrop-blur-md">
          <div className="aria-md break-words">
            {stable.map((block, idx) => (
              <MarkdownBlock key={idx} content={block} />
            ))}
            {active && <ReactMarkdown components={MARKDOWN_COMPONENTS}>{active}</ReactMarkdown>}
            <span className="aria-caret" aria-hidden />
          </div>
        </div>
      </div>
    </div>
  )
})

function TalkTypingIndicator() {
  return (
    <div className="flex items-start gap-3">
      <div
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-500/35 bg-[#111114]"
        aria-hidden
      >
        <Orb size={22} state="thinking" />
      </div>
      <div className="flex h-10 items-center rounded-2xl rounded-tl-sm border border-white/[0.08] bg-[#111114]/90 px-4">
        <span className="aria-dots" role="status" aria-label="JARVIS is thinking">
          <span />
          <span />
          <span />
        </span>
      </div>
    </div>
  )
}

/* ------------------------------ what she offers ----------------------------- */

interface QuickAction {
  icon: LucideIcon
  label: string
  run: () => void
}

const FALLBACK_IDEAS = [
  'What does my day look like?',
  'Research something for me',
  'What do you remember about me?',
]

function contextLine(d: DashboardData): { text: string; go: Space } | null {
  const running = d.runningTasks[0]
  if (running) return { text: `working on ${running.title.toLowerCase()}`, go: 'work' }
  const waiting = d.today.draftsAwaiting
  if (waiting > 0)
    return {
      text:
        waiting === 1
          ? 'a drafted letter waiting on your OK'
          : `${waiting} drafted letters waiting on your OK`,
      go: 'work',
    }
  const finished = d.recentTasks.find((t) => t.status === 'completed')
  if (finished) return { text: `finished ${finished.title.toLowerCase()} while you were away`, go: 'work' }
  return null
}

interface Props {
  orbState: OrbState
  statusText: string
  deviceConnected: boolean
  messages: ChatMessage[]
  tasks: Record<string, TaskState>
  thinking: boolean
  /** reply text currently streaming in (empty string = none) */
  streamingText?: string
  settings: SettingsState | null
  onSend: (text: string) => void
  onStop?: () => void
  onEditMessage?: (m: ChatMessage) => void
  onRegenerate?: () => void
  onConfirm: (taskId: string, approve: boolean) => void
  onSpeak: (text: string) => void
  onNewTalk: () => void
  onGo: (space: Space) => void
  onLive: () => void
  onExport?: () => void
  recorderState: RecorderState
  recorderElapsed: number
  onMicToggle: () => void
  onMicCancel: () => void
}

/** Talk - her, front and center. Rich non-voice chat with syntax-highlighted code blocks,
 *  copy buttons, timestamps, Aria avatar, and live streaming cancellation. */
export function TalkView({
  orbState,
  statusText,
  deviceConnected,
  messages,
  tasks,
  thinking,
  streamingText,
  settings,
  onSend,
  onStop,
  onEditMessage,
  onRegenerate,
  onConfirm,
  onSpeak,
  onNewTalk,
  onGo,
  onLive,
  onExport,
  recorderState,
  recorderElapsed,
  onMicToggle,
  onMicCancel,
}: Props) {
  const [dash, setDash] = useState<DashboardData | null>(null)
  const [ideas, setIdeas] = useState<string[] | null>(null)
  const [composerText, setComposerText] = useState('')
  const [focusTick, setFocusTick] = useState(0)
  const [laptopHint, setLaptopHint] = useState(false)
  const [controlBusy, setControlBusy] = useState<string | null>(null)
  const [desktopPaused, setDesktopPaused] = useState(false)
  const [liveFeedOpen, setLiveFeedOpen] = useState(false)
  const [stoppedIds, setStoppedIds] = useState<Set<string>>(() => new Set())
  const [stoppedContents, setStoppedContents] = useState<Set<string>>(() => new Set())

  const bottomRef = useRef<HTMLDivElement>(null)
  const pendingStopRef = useRef(false)
  const latestStreamingRef = useRef('')
  const prevMsgCountRef = useRef(messages.length)
  const prevThinkingRef = useRef(thinking)

  latestStreamingRef.current = streamingText ?? ''

  /* the shape of her day - one fetch, refreshed quietly */
  const loadDash = useCallback(async () => {
    const res = await fetch('/api/dashboard').catch(() => null)
    const body = res ? await res.json().catch(() => null) : null
    if (body) setDash(body as DashboardData)
  }, [])

  useEffect(() => {
    void loadDash()
    const iv = setInterval(() => void loadDash(), 60000)
    return () => clearInterval(iv)
  }, [loadDash])

  /* what's on her mind - her own openers */
  useEffect(() => {
    if (messages.length > 0) return
    let cancelled = false
    let loaded = false
    void fetch('/api/aria/suggestions')
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && Array.isArray(d.suggestions)) {
          loaded = true
          setIdeas(d.suggestions.slice(0, 3))
        }
      })
      .catch(() => undefined)
    const t = setTimeout(() => {
      if (!cancelled && !loaded) setIdeas(FALLBACK_IDEAS)
    }, 6000)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [messages.length])

  // Sync stop events with Composer / thread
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
      if (streamingEnded) pendingStopRef.current = false
    }

    prevMsgCountRef.current = messages.length
    prevThinkingRef.current = thinking
  }, [messages, thinking])

  const taskStatuses = Object.values(tasks)
    .map((t) => t.status)
    .join(',')
  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: streamingText ? 'auto' : 'smooth',
      block: 'end',
    })
  }, [messages.length, thinking, streamingText, taskStatuses])

  const controlTask = useCallback(async (taskId: string, action: 'pause' | 'resume' | 'cancel') => {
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

  const handleStopClick = useCallback(() => {
    pendingStopRef.current = true
    window.dispatchEvent(new CustomEvent(STREAM_STOPPED_EVENT))
    onStop?.()
  }, [onStop])

  const toggleDesktopPause = useCallback(async () => {
    const nextAction = desktopPaused ? 'resume' : 'pause'
    setDesktopPaused(!desktopPaused)
    await fetch('/api/jarvis/control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: nextAction }),
    }).catch(() => undefined)
  }, [desktopPaused])

  /* ---------------- what she can do for you, one touch away ---------------- */

  const plant = useCallback((opening: string) => {
    setComposerText(opening)
    setFocusTick((t) => t + 1)
  }, [])

  const quickActions = useMemo<QuickAction[]>(
    () => [
      { icon: Telescope, label: 'Research anything', run: () => plant('Research ') },
      { icon: Globe, label: 'Search the web', run: () => plant('Search the web for ') },
      { icon: PenLine, label: 'Write something', run: () => plant('Write me ') },
      {
        icon: Sun,
        label: 'What\u2019s my day?',
        run: () => onSend('What does my day look like?'),
      },
      { icon: FolderSearch, label: 'Find a file', run: () => plant('Find the file ') },
      {
        icon: Laptop,
        label: 'Control my laptop',
        run: () =>
          deviceConnected
            ? plant('On my laptop, ')
            : setLaptopHint(true),
      },
      { icon: ListChecks, label: 'Manage my tasks', run: () => onGo('work') },
      { icon: Zap, label: 'Create automation', run: () => plant('Set up an automation that ') },
    ],
    [deviceConnected, onGo, onSend, plant],
  )

  const empty = messages.length === 0
  const name = settings?.userName?.trim()
  const context = dash ? contextLine(dash) : null
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant' && m.kind === 'text')?.id
  const isStreaming = Boolean(streamingText) || thinking

  const sendFromComposer = useCallback(
    (text: string) => {
      setComposerText('')
      onSend(text)
    },
    [onSend],
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* ---------------- the thread header: persistent presence & live controls ---------------- */}
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-white/[0.08] bg-[#0a0a0a]/75 px-4 backdrop-blur-md sm:px-6">
        <Orb size={20} state={orbState} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground">{statusText}</span>
        <span className="hidden items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 sm:inline-flex">
          <Cpu className="h-2.5 w-2.5" />
          JARVIS · Fast + LangGraph
        </span>
        {deviceConnected && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLiveFeedOpen((v) => !v)}
              className={cn(
                'h-8 gap-1.5 rounded-full border px-2.5 text-[11.5px] transition-colors',
                liveFeedOpen
                  ? 'border-sky-500/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                  : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:text-[#f5f2eb]',
              )}
              title={liveFeedOpen ? 'Hide continuous desktop video stream' : 'Watch JARVIS live continuous screen perception'}
            >
              {liveFeedOpen ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              <span className="hidden sm:inline">{liveFeedOpen ? 'Hide Vision' : 'Live Vision'}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void toggleDesktopPause()}
              className={cn(
                'h-8 gap-1.5 rounded-full border px-2.5 text-[11.5px] transition-colors',
                desktopPaused
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                  : 'border-white/10 bg-white/[0.03] text-muted-foreground hover:text-[#f5f2eb]',
              )}
              title={desktopPaused ? 'Resume JARVIS desktop automation from updated screen state' : 'Pause JARVIS desktop automation (manual takeover)'}
            >
              {desktopPaused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              <span className="hidden sm:inline">{desktopPaused ? 'Resume Agent' : 'Pause Agent'}</span>
            </Button>
          </>
        )}
        <Button
          size="sm"
          className="h-8 gap-2 rounded-full border border-amber-500/35 bg-gradient-to-r from-amber-500/20 to-orange-500/15 px-3 text-[12px] font-medium text-amber-200 shadow-sm transition-all hover:scale-105 hover:border-amber-400/60 hover:from-amber-500/30 active:scale-95"
          onClick={onLive}
          aria-label="Switch to live voice"
          title="Start live voice conversation with JARVIS"
        >
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-500" />
          </span>
          <AudioLines className="h-3.5 w-3.5 text-amber-300" strokeWidth={2.2} />
          <span className="hidden sm:inline">Live Voice</span>
        </Button>
        {!empty && onExport && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 rounded-xl px-2.5 text-[12px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
            onClick={onExport}
            aria-label="Export this talk as markdown"
            title="Export this talk"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Export</span>
          </Button>
        )}
        {!empty && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 rounded-xl px-2.5 text-[12px] text-muted-foreground transition-colors hover:text-[#f5f2eb]"
            onClick={onNewTalk}
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Fresh talk</span>
          </Button>
        )}
      </div>

      {/* ---------------- continuous live video perception monitor ---------------- */}
      {liveFeedOpen && deviceConnected && (
        <div className="absolute right-4 top-14 z-30 w-72 overflow-hidden rounded-2xl border border-sky-500/30 bg-[#0b0b0e]/95 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-white/[0.08] px-3 py-1.5">
            <span className="flex items-center gap-1.5 font-mono text-[10.5px] text-sky-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              LIVE VISION STREAM
            </span>
            <button
              type="button"
              onClick={() => setLiveFeedOpen(false)}
              className="text-[11px] text-muted-foreground hover:text-[#f5f2eb]"
              aria-label="Close live vision feed"
            >
              Close
            </button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/api/jarvis/stream"
            alt="JARVIS live desktop video stream"
            className="aspect-video w-full bg-black object-contain"
          />
        </div>
      )}

      {/* ---------------- her, front and center ---------------- */}
      {empty ? (
        <div className="aria-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-2xl flex-col items-center px-4 pb-12 pt-2 text-center sm:px-6 sm:pt-4">
            {/* the presence — centered with full clearance so the background circles are 100% visible and unclipped */}
            <div className="relative flex h-[320px] w-full items-center justify-center select-none">
              <Orb size={120} state={orbState} hero />
            </div>

            {/* the greeting */}
            <h1
              className="aria-masthead -mt-1 text-[2.3rem] leading-[1.08] text-[#f5f2eb] sm:text-[2.75rem]"
              suppressHydrationWarning
            >
              {greeting()}
              {name ? `, ${name}` : ''}.
            </h1>

            {/* her status + active model */}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <div className="aria-status border-amber-500/20 bg-amber-500/[0.06] px-3.5 py-1.5 text-[12px] text-muted-foreground">
                <span className="aria-presence" aria-hidden />
                <span className="capitalize text-[#f5f2eb]">{statusText}</span>
                {deviceConnected && (
                  <>
                    <span aria-hidden>·</span>
                    <span className="text-sky-300">laptop linked</span>
                  </>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-500/10 px-3 py-1.5 font-mono text-[11px] text-sky-300">
                <Cpu className="h-3 w-3" />
                JARVIS · Fast + LangGraph
              </span>
            </div>

            <p className="mt-5 max-w-md text-[14.5px] leading-relaxed text-muted-foreground">
              Online and ready. Ask anything, delegate desktop or Chrome research tasks,
              or switch to Builder Mode to inspect and extend my architecture.
            </p>

            {/* what she's carrying right now */}
            {dash === null ? (
              <Skeleton className="mt-5 h-5 w-52 rounded-full bg-white/[0.05]" />
            ) : (
              context && (
                <button
                  type="button"
                  onClick={() => onGo(context.go)}
                  className="aria-suggest-in mt-5 inline-flex max-w-full items-center gap-2 text-[12px] text-muted-foreground/90 transition-colors hover:text-[#f5f2eb]"
                >
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden />
                  <span className="truncate">{context.text}</span>
                  <span className="shrink-0 text-amber-400">· open Work</span>
                </button>
              )
            )}

            {/* what she can do */}
            <div className="mt-10 w-full max-w-2xl">
              <p className="aria-overline">quick capabilities</p>
              <div className="mt-3.5 flex flex-wrap justify-center gap-2">
                {quickActions.map((a, i) => (
                  <button
                    key={a.label}
                    type="button"
                    onClick={a.run}
                    style={{ animationDelay: `${i * 45}ms` }}
                    className="aria-action aria-suggest-in px-3.5 py-2 text-[12.5px] font-medium"
                  >
                    <a.icon className="h-3.5 w-3.5 text-amber-400/85" strokeWidth={1.9} aria-hidden />
                    {a.label}
                  </button>
                ))}
              </div>
              {laptopHint && (
                <p className="aria-suggest-in mt-3 text-[11.5px] leading-relaxed text-muted-foreground/80">
                  Desktop &amp; Chrome control requires the local JARVIS runtime bridge —{' '}
                  <button
                    type="button"
                    onClick={() => onGo('you')}
                    className="text-amber-300 underline decoration-dotted underline-offset-2"
                  >
                    check Settings
                  </button>
                  .
                </p>
              )}
            </div>

            {/* suggested prompts */}
            <div className="mt-8 w-full max-w-2xl">
              <p className="aria-overline">suggested next</p>
              <div className="mt-3.5 grid gap-1.5 text-left">
                {ideas === null ? (
                  <>
                    <Skeleton className="h-9 w-full rounded-full bg-white/[0.05]" />
                    <Skeleton className="h-9 w-4/5 rounded-full bg-white/[0.05]" />
                    <Skeleton className="h-9 w-3/5 rounded-full bg-white/[0.05]" />
                  </>
                ) : (
                  ideas.map((idea, i) => (
                    <button
                      key={idea}
                      type="button"
                      onClick={() => onSend(idea)}
                      style={{ animationDelay: `${i * 60}ms` }}
                      className="aria-action aria-suggest-in w-full justify-start px-4 py-2.5 text-[13px] leading-snug"
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-gradient-to-br from-amber-400 to-sky-400"
                        aria-hidden
                      />
                      <span className="min-w-0">{idea}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* Subtle Ambient Cosmic Glow & Rings watermark so the chat is never a dead void */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden select-none">
            <div className="absolute h-[520px] w-[520px] rounded-full bg-gradient-to-br from-amber-500/[0.04] to-sky-500/[0.02] blur-3xl" />
            <div className="relative flex h-[380px] w-[380px] items-center justify-center opacity-[0.06]">
              <div className="absolute inset-0 rounded-full border border-amber-400/40 animate-[spin_60s_linear_infinite]" />
              <div className="absolute inset-[20%] rounded-full border border-sky-400/30 animate-[spin_40s_linear_infinite_reverse]" />
              <div className="absolute inset-[40%] rounded-full border border-amber-300/30 animate-[spin_24s_linear_infinite]" />
              <div className="h-16 w-16 rounded-full bg-gradient-to-br from-amber-400/30 to-amber-600/10 blur-md" />
            </div>
          </div>

          <ScrollArea className="aria-scroll min-h-0 flex-1">
            <div className="mx-auto w-full max-w-3xl space-y-5 px-3 py-6 sm:px-6 sm:py-8">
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
                          onControl={(action) => void controlTask(m.content, action)}
                          controlBusy={controlBusy === m.content}
                        />
                      ) : (
                        <div className="flex items-center gap-2 pl-1 text-xs text-muted-foreground">
                          <span className="aria-dots" aria-hidden />
                          <span>on it…</span>
                        </div>
                      )
                    ) : (
                      <TalkMessageBubble
                        message={m}
                        stopped={isStopped}
                        onSpeak={m.role === 'assistant' ? onSpeak : undefined}
                        onEdit={m.role === 'user' ? onEditMessage : undefined}
                        onRegenerate={onRegenerate}
                        canRegenerate={messages.length > 0 && !thinking && m.id === lastAssistantId}
                      />
                    )}
                  </div>
                )
              })}

              {/* ---------------- chat messages ---------------- */}

              {streamingText ? <TalkStreamingBubble text={streamingText} /> : thinking ? <TalkTypingIndicator /> : null}
              {isStreaming && onStop && (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleStopClick}
                    aria-label="Stop generating"
                    className="h-8 gap-1.5 rounded-full border-white/10 bg-[#111114]/90 px-3.5 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-sm transition-colors duration-200 hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300"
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
      )}

      {/* ---------------- the way you talk to her ---------------- */}
      <Composer
        value={composerText}
        onChange={setComposerText}
        onSend={sendFromComposer}
        disabled={thinking && !streamingText}
        onStop={streamingText ? onStop : undefined}
        streaming={Boolean(streamingText)}
        recorderState={recorderState}
        recorderElapsed={recorderElapsed}
        onMicToggle={onMicToggle}
        onMicCancel={onMicCancel}
        onLive={onLive}
        focusTick={focusTick}
      />
    </div>
  )
}
