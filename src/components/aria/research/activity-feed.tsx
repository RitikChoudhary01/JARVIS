'use client'

/* The live activity feed - the heart of the lab. Every line is a real event
 * off the stream: her searches, the pages she opens, what she extracts, the
 * verdicts she hands down, the retries she shrugs through. Auto-scrolls while
 * she works; lets go the moment you scroll up to read. */

import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  CircleSlash,
  Globe,
  Info,
  Radar,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  domainOfUrl,
  fmtClock,
  pBool,
  pNum,
  pStr,
  pStrArr,
  type FeedEvent,
} from './types'

interface Props {
  events: FeedEvent[]
  running: boolean
  connected: boolean
}

interface LineData {
  Icon: LucideIcon
  tone: string
  time: string
  main: ReactNode
  sub?: string
  emphasis?: boolean
}

export function ActivityFeed({ events, running, connected }: Props) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)

  useEffect(() => {
    const el = boxRef.current
    if (el && pinned) el.scrollTop = el.scrollHeight
  }, [events.length, pinned])

  const onScroll = () => {
    const el = boxRef.current
    if (!el) return
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < 60)
  }

  const jump = () => {
    const el = boxRef.current
    if (el) el.scrollTop = el.scrollHeight
    setPinned(true)
  }

  return (
    <section className="relative overflow-hidden rounded-2xl border border-border/50 bg-card/40" aria-label="Her moves">
      <header className="flex items-center justify-between gap-3 border-b border-border/40 px-4 py-3">
        <p className="aria-overline">{running ? 'what she is doing' : 'what she did'}</p>
        <p className="flex items-center gap-1.5 text-[10.5px] tabular-nums text-muted-foreground/70">
          {running ? (
            connected ? (
              <>
                <span className="aria-presence" aria-hidden />
                <span>streaming</span>
              </>
            ) : (
              <span className="text-amber-500/80">reconnecting…</span>
            )
          ) : (
            <span>
              {events.length} move{events.length === 1 ? '' : 's'} on record
            </span>
          )}
        </p>
      </header>
      <div
        ref={boxRef}
        onScroll={onScroll}
        className="aria-scroll max-h-[440px] min-h-[120px] overflow-y-auto px-4 py-3 font-mono text-[11.5px] leading-relaxed"
      >
        {events.length === 0 ? (
          <p className="py-8 text-center font-sans text-[12px] text-muted-foreground">
            {running ? 'Her first moves will land here any moment.' : 'Nothing recorded for this run.'}
          </p>
        ) : (
          events.map((ev) => <FeedLine key={ev.seq} ev={ev} />)
        )}
      </div>
      {running && !pinned && (
        <button
          type="button"
          onClick={jump}
          className="aria-action absolute bottom-3 right-3 min-h-9 gap-1.5 px-3 text-[11px]"
        >
          <ArrowDown className="h-3 w-3" aria-hidden />
          latest moves
        </button>
      )}
    </section>
  )
}

const FeedLine = memo(function FeedLine({ ev }: { ev: FeedEvent }) {
  const line = describe(ev)
  if (!line) return null
  return (
    <div className={cn('flex items-start gap-2 py-[3px]', line.emphasis && 'mt-2')}>
      <line.Icon className={cn('mt-[3px] h-3 w-3 shrink-0', line.tone)} aria-hidden />
      <span className="mt-px shrink-0 tabular-nums text-muted-foreground/40">{line.time}</span>
      <span className={cn('min-w-0 flex-1 break-words', line.tone)}>
        {line.main}
        {line.sub && (
          <span className="mt-0.5 block break-words text-muted-foreground/55">{line.sub}</span>
        )}
      </span>
    </div>
  )
})

/* ------------------------------ line describing ------------------------------ */

function describe(ev: FeedEvent): LineData | null {
  const p = ev.payload ?? {}
  const time = fmtClock(ev.at)

  switch (ev.type) {
    case 'stage':
      return stageLine(p, time)
    case 'op':
      return opLine(p, time)
    case 'source':
      return sourceLine(p, time)
    case 'findings':
      return findingsLine(p, time)
    case 'finding':
      return findingLine(p, time)
    case 'verification':
      return verificationLine(p, time)
    case 'coverage':
      return coverageLine(p, time)
    case 'retry':
      return retryLine(p, time)
    case 'error':
      return errorLine(p, time)
    case 'stats':
      return statsLine(p, time)
    case 'done':
      return doneLine(p, time)
    case 'cancelled':
      return cancelledLine(p, time)
    default:
      return { Icon: CircleDot, tone: 'text-muted-foreground/45', time, main: ev.type }
  }
}

function stageLine(p: Record<string, unknown>, time: string): LineData | null {
  const key = pStr(p, 'key')
  if (!key) return null
  const status = pStr(p, 'status')
  if (status === 'start') {
    const detail = pStr(p, 'detail')
    const round = pNum(p, 'round')
    return {
      Icon: ChevronRight,
      tone: 'text-primary/90',
      time,
      emphasis: true,
      main: (
        <>
          {key}
          {round ? ` (round ${round})` : ''}
          {detail ? <span className="text-muted-foreground/60"> — {detail}</span> : null}
        </>
      ),
    }
  }
  const extras: string[] = []
  const questions = pNum(p, 'questions')
  if (questions !== undefined) extras.push(`${questions} questions`)
  const entities = pNum(p, 'entities')
  if (entities !== undefined) extras.push(`${entities} entities`)
  const subtopics = pNum(p, 'subtopics')
  if (subtopics !== undefined) extras.push(`${subtopics} subtopics`)
  const queries = pNum(p, 'queries')
  if (queries !== undefined) extras.push(`${queries} queries`)
  const discovered = pNum(p, 'discovered')
  if (discovered !== undefined) extras.push(`${discovered} new sources`)
  const failures = pNum(p, 'failures')
  if (failures) extras.push(`${failures} search failures`)
  const read = pNum(p, 'read')
  if (read !== undefined) extras.push(`${read} pages read`)
  const failedPages = pNum(p, 'failed')
  if (failedPages) extras.push(`${failedPages} unreadable`)
  const skipped = pNum(p, 'skipped')
  if (skipped) extras.push(`${skipped} skipped`)
  const findings = pNum(p, 'findings')
  if (findings !== undefined) extras.push(`${findings} findings`)
  const verified = pNum(p, 'verified')
  if (verified !== undefined) extras.push(`${verified} verified`)
  const unverified = pNum(p, 'unverified')
  if (unverified !== undefined) extras.push(`${unverified} unverified`)
  const conflicted = pNum(p, 'conflicted')
  if (conflicted) extras.push(`${conflicted} conflicted`)
  const insights = pNum(p, 'insights')
  if (insights !== undefined) extras.push(`${insights} insights`)
  const opportunities = pNum(p, 'opportunities')
  if (opportunities !== undefined) extras.push(`${opportunities} opportunities`)
  const risks = pNum(p, 'risks')
  if (risks !== undefined) extras.push(`${risks} risks`)
  const confidence = pStr(p, 'confidence')
  if (confidence) extras.push(`confidence ${confidence}`)
  return {
    Icon: Check,
    tone: 'text-foreground/75',
    time,
    main: (
      <>
        {key} done
        {extras.length > 0 && <span className="text-muted-foreground/55"> · {extras.join(' · ')}</span>}
      </>
    ),
  }
}

function opLine(p: Record<string, unknown>, time: string): LineData | null {
  const kind = pStr(p, 'kind')
  if (!kind) return null
  const label = pStr(p, 'label') ?? ''
  const status = pStr(p, 'status') ?? 'done'
  const extra = pStr(p, 'extra')

  if (kind === 'note' || kind === 'queue') {
    return { Icon: kind === 'note' ? Info : CircleDot, tone: 'text-muted-foreground', time, main: label }
  }

  if (kind === 'search') {
    if (status === 'start') {
      return { Icon: Search, tone: 'text-primary/70', time, main: <>searching “{label.slice(0, 80)}”…</> }
    }
    const found = pNum(p, 'found')
    const engine = pStr(p, 'engine')
    return {
      Icon: Search,
      tone: 'text-primary/85',
      time,
      main: (
        <>
          “{label.slice(0, 90)}”
          {found !== undefined ? ` — ${found} new` : ''}
          {engine && <span className="text-muted-foreground/55"> · {engine}</span>}
        </>
      ),
    }
  }

  if (kind === 'read') {
    if (status === 'start') {
      return { Icon: BookOpen, tone: 'text-muted-foreground/70', time, main: <>opening {label}…</> }
    }
    if (status === 'error') {
      return {
        Icon: BookOpen,
        tone: 'text-rose-500/80',
        time,
        main: (
          <>
            couldn’t read {label}
            {extra && <span className="text-muted-foreground/55"> — {extra}</span>}
          </>
        ),
      }
    }
    return {
      Icon: BookOpen,
      tone: 'text-foreground/85',
      time,
      main: (
        <>
          read {label}
          {extra && <span className="text-muted-foreground/55"> · {extra}</span>}
        </>
      ),
    }
  }

  if (kind === 'verify') {
    if (status === 'start') {
      return {
        Icon: ShieldCheck,
        tone: 'text-muted-foreground/70',
        time,
        main: <>checking “{label.slice(0, 80)}”…</>,
      }
    }
    return {
      Icon: ShieldCheck,
      tone: verdictTone(extra),
      time,
      main: (
        <>
          checked · {extra}
          {label && <span className="text-muted-foreground/55"> — “{label.slice(0, 80)}”</span>}
        </>
      ),
    }
  }

  return null
}

function sourceLine(p: Record<string, unknown>, time: string): LineData | null {
  const status = pStr(p, 'status')
  const origin = pStr(p, 'origin')
  /* status changes (reading/read/failed/skipped) are covered by the read ops;
   * only the discoveries and her cross-check pages get their own line */
  if (status !== 'discovered' && origin !== 'verification') return null
  const domain = pStr(p, 'domain') ?? domainOfUrl(pStr(p, 'url') ?? '') ?? 'somewhere'
  if (origin === 'verification') {
    return {
      Icon: Globe,
      tone: 'text-muted-foreground/70',
      time,
      main: <>cross-check page — {domain}</>,
    }
  }
  const category = pStr(p, 'category')
  const reliability = pStr(p, 'reliability')
  const query = pStr(p, 'query')
  return {
    Icon: Globe,
    tone: 'text-muted-foreground/70',
    time,
    main: (
      <>
        {domain}
        {category && <span className="text-muted-foreground/45"> · {category}</span>}
        {reliability && <span className="text-muted-foreground/45"> · grade {reliability}</span>}
        {query && <span className="text-muted-foreground/40"> · via “{query}”</span>}
      </>
    ),
  }
}

function findingsLine(p: Record<string, unknown>, time: string): LineData | null {
  const rows = Array.isArray(p.findings) ? p.findings : []
  if (rows.length === 0) return null
  const kinds: Record<string, number> = {}
  for (const r of rows) {
    if (r && typeof r === 'object') {
      const k = pStr(r as Record<string, unknown>, 'kind') ?? 'fact'
      kinds[k] = (kinds[k] ?? 0) + 1
    }
  }
  const kindText = Object.entries(kinds)
    .map(([k, n]) => (n > 1 ? `${n} ${k}s` : `${n} ${k}`))
    .join(', ')
  const domain = rows[0] && typeof rows[0] === 'object'
    ? pStr(rows[0] as Record<string, unknown>, 'sourceDomain')
    : undefined
  return {
    Icon: Sparkles,
    tone: 'text-primary/90',
    time,
    main: (
      <>
        +{rows.length} finding{rows.length === 1 ? '' : 's'}
        {domain && <span className="text-muted-foreground/55"> · {domain}</span>}
      </>
    ),
    sub: kindText,
  }
}

function findingLine(p: Record<string, unknown>, time: string): LineData | null {
  const kind = pStr(p, 'kind') ?? 'finding'
  const content = pStr(p, 'content')
  if (!content) return null
  return {
    Icon: Sparkles,
    tone: 'text-primary/90',
    time,
    main: (
      <>
        {kind}: {content.slice(0, 110)}
        {content.length > 110 ? '…' : ''}
      </>
    ),
  }
}

function verificationLine(p: Record<string, unknown>, time: string): LineData | null {
  const verdict = pStr(p, 'verdict') ?? 'unverified'
  const content = pStr(p, 'content') ?? ''
  const note = pStr(p, 'note')
  const url = pStr(p, 'url')
  const verdictWord =
    verdict === 'verified' ? 'verified' : verdict === 'conflicted' ? 'conflicted' : 'not independently confirmed'
  return {
    Icon: ShieldCheck,
    tone: verdictTone(verdict),
    time,
    main: (
      <>
        {verdictWord} — “{content.slice(0, 90)}
        {content.length > 90 ? '…' : ''}”
      </>
    ),
    sub: note ? `${note}${url ? ` (against ${domainOfUrl(url) ?? url})` : ''}` : undefined,
  }
}

function coverageLine(p: Record<string, unknown>, time: string): LineData | null {
  const round = pNum(p, 'round')
  const sufficient = pBool(p, 'sufficient')
  const gaps = pStrArr(p, 'gaps')
  const newQueries = pStrArr(p, 'newQueries')
  const subParts: string[] = []
  if (gaps && gaps.length > 0) subParts.push(`gaps: ${gaps.join('; ')}`)
  if (newQueries && newQueries.length > 0) subParts.push(`${newQueries.length} follow-up queries`)
  return {
    Icon: Radar,
    tone: 'text-foreground/80',
    time,
    main: (
      <>
        coverage{round ? ` (round ${round})` : ''} — {sufficient ? 'enough to answer it' : 'gaps remain'}
      </>
    ),
    sub: subParts.length > 0 ? subParts.join(' · ') : undefined,
  }
}

function retryLine(p: Record<string, unknown>, time: string): LineData | null {
  const where = pStr(p, 'where')
  const reason = pStr(p, 'reason')
  return {
    Icon: RotateCcw,
    tone: 'text-amber-500/85',
    time,
    main: (
      <>
        retrying {where ?? 'a step'}
        {reason && <span className="text-muted-foreground/55"> — {reason}</span>}
      </>
    ),
  }
}

function errorLine(p: Record<string, unknown>, time: string): LineData | null {
  const where = pStr(p, 'where')
  const message = pStr(p, 'message') ?? 'something went wrong'
  const fatal = pBool(p, 'fatal') === true
  return {
    Icon: AlertTriangle,
    tone: fatal ? 'text-rose-500' : 'text-rose-500/75',
    time,
    emphasis: fatal,
    main: (
      <>
        {where ? `${where} — ` : ''}
        {message}
      </>
    ),
  }
}

function statsLine(p: Record<string, unknown>, time: string): LineData | null {
  const searches = pNum(p, 'searches')
  const sources = pNum(p, 'sources')
  const pages = pNum(p, 'pagesRead')
  const findings = pNum(p, 'findings')
  const texts = [
    searches !== undefined ? `${searches} searches` : null,
    sources !== undefined ? `${sources} sources` : null,
    pages !== undefined ? `${pages} pages read` : null,
    findings !== undefined ? `${findings} findings` : null,
  ].filter((x): x is string => x !== null)
  if (texts.length === 0) return null
  return {
    Icon: Activity,
    tone: 'text-muted-foreground/55',
    time,
    main: <span className="text-muted-foreground/55">{texts.join(' · ')}</span>,
  }
}

function doneLine(p: Record<string, unknown>, time: string): LineData | null {
  const status = pStr(p, 'status')
  if (status === 'completed') {
    const title = pStr(p, 'title')
    const reportChars = pNum(p, 'reportChars')
    return {
      Icon: CheckCircle2,
      tone: 'text-emerald-500',
      time,
      emphasis: true,
      main: (
        <>
          run completed — the report is filed
          {title && <span className="text-muted-foreground/60"> · “{title}”</span>}
          {reportChars ? ` (${reportChars.toLocaleString()} chars)` : ''}
        </>
      ),
    }
  }
  return { Icon: XCircle, tone: 'text-rose-500', time, emphasis: true, main: 'run failed' }
}

function cancelledLine(p: Record<string, unknown>, time: string): LineData | null {
  const note = pStr(p, 'note')
  return {
    Icon: CircleSlash,
    tone: 'text-muted-foreground',
    time,
    emphasis: true,
    main: (
      <>
        stopped
        {note && <span className="text-muted-foreground/60"> — {note}</span>}
      </>
    ),
  }
}

function verdictTone(verdict: string | undefined): string {
  if (verdict === 'verified') return 'text-emerald-500'
  if (verdict === 'conflicted') return 'text-rose-500'
  if (verdict === 'unverified') return 'text-amber-500/90'
  return 'text-muted-foreground/70'
}
