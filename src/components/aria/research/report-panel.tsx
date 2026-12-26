'use client'

/* The report: what she wrote once the run completed. Rendered from her actual
 * markdown, exportable as markdown / a Word doc / print-to-PDF, and open for
 * follow-up questions she answers from what the run actually read. */

import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  ArrowRight,
  ArrowUp,
  Download,
  FileText,
  Loader2,
  MessageCircle,
  Printer,
  RefreshCw,
  Users,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/hooks/use-toast'
import { slugTitle, type ResearchJob, type ResearchNote, type ResearchSource } from './types'

interface Props {
  job: ResearchJob
  sources: ResearchSource[]
  notes: ResearchNote[]
  noteBusy: boolean
  onAskFollowUp: (question: string) => void
  onAsk: (text: string) => void
  onNavigate: (view: string) => void
  onContinue: (objective: string) => void
}

export function ReportPanel({ job, sources, notes, noteBusy, onAskFollowUp, onAsk, onNavigate, onContinue }: Props) {
  const { toast } = useToast()
  const [question, setQuestion] = useState('')
  const title = job.title || 'aria-research'

  /* Perplexity-style inline citations: [S3] / [S1, S2] markers become
   * superscript links to the actual source, with the title + domain as the
   * hover preview. Built from the real numbered source list, so a marker
   * only links when the source truly exists. */
  const citationMarkdown = linkifyCitations(job.reportMd ?? '', sources)

  const downloadMd = () => {
    const ok = downloadBlob(job.reportMd ?? '', 'text/markdown;charset=utf-8', `${slugTitle(title)}.md`)
    reportDownload(ok, 'markdown')
  }

  const downloadDoc = () => {
    const body = markdownToBasicHtml(job.reportMd ?? '')
    const html =
      '<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" ' +
      'xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8">' +
      `<title>${escapeHtml(title)}</title></head>` +
      '<body style="font-family:Georgia,\'Times New Roman\',serif;line-height:1.55;color:#111;">' +
      body +
      '</body></html>'
    const ok = downloadBlob('\ufeff' + html, 'application/msword', `${slugTitle(title)}.doc`)
    reportDownload(ok, 'Word')
  }

  const reportDownload = (ok: boolean, kind: string) => {
    if (ok) {
      toast({ title: 'Report downloaded', description: `${kind} file saved from what she actually wrote.` })
    } else {
      toast({
        title: 'Download failed',
        description: 'Your browser blocked the file download.',
        variant: 'destructive',
      })
    }
  }

  return (
    <section aria-label="The report">
      <style media="print">{PRINT_CSS}</style>

      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="aria-overline">the report</p>
          <p className="mt-1.5 max-w-lg text-[12px] leading-relaxed text-muted-foreground">
            {job.summary ?? 'Written by her, from what the run actually read.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={downloadMd}
            className="h-11 gap-1.5 rounded-xl px-3.5 text-[12px] sm:h-9"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            .md
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={downloadDoc}
            className="h-11 gap-1.5 rounded-xl px-3.5 text-[12px] sm:h-9"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden />
            .doc
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => window.print()}
            className="h-11 gap-1.5 rounded-xl px-3.5 text-[12px] sm:h-9"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden />
            Print / PDF
          </Button>
        </div>
      </div>

      <div
        id="aria-report-print"
        className="aria-md mt-4 rounded-2xl border border-border/50 bg-card/30 px-5 py-5 text-[13px] leading-relaxed sm:px-6"
      >
        <ReactMarkdown
          components={{
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ),
          }}
        >
          {citationMarkdown}
        </ReactMarkdown>
      </div>

      {job.mode === 'leads' && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.05] px-4 py-3">
          <Users className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <p className="min-w-40 flex-1 text-[12.5px] leading-snug text-muted-foreground">
            This was a leads run — the businesses she found and qualified are filed in your CRM.
          </p>
          <Button
            size="sm"
            className="h-11 gap-1.5 rounded-xl bg-gradient-to-r from-primary to-[var(--chart-2)] px-4 text-white sm:h-9"
            onClick={() => onNavigate('work')}
          >
            <Users className="h-3.5 w-3.5" aria-hidden />
            See the leads she saved
          </Button>
        </div>
      )}

      <button
        type="button"
        onClick={() => onContinue(job.objective)}
        className="mt-4 inline-flex min-h-9 items-center gap-1.5 text-[11.5px] font-medium text-primary/85 transition-colors hover:text-primary"
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden />
        Continue this research — send it around again, deeper
      </button>

      <button
        type="button"
        onClick={() => onAsk(`Walk me through what your research on "${job.title}" actually found`) }
        className="mt-3 inline-flex min-h-9 items-center gap-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
      >
        Want the human version? Ask her about it in conversation
        <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </button>

      {/* ---------------- the follow-up thread ---------------- */}
      <div className="mt-8">
        <p className="aria-overline">ask her about this report</p>
        <div className="aria-rule mt-3" />

        {notes.length > 0 && (
          <div className="mt-4 space-y-3">
            {notes.map((n) =>
              n.role === 'user' ? (
                <div key={n.id} className="flex justify-end">
                  <p className="max-w-[85%] rounded-2xl rounded-br-md border border-primary/25 bg-primary/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed">
                    {n.content}
                  </p>
                </div>
              ) : (
                <div key={n.id} className="flex justify-start">
                  <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-border/60 bg-card/70 px-3.5 py-2.5">
                    <p className="aria-overline mb-1">aria</p>
                    <div className="aria-md text-[12.5px] leading-relaxed">
                      <ReactMarkdown
                        components={{
                          a: ({ href, children }) => (
                            <a href={href} target="_blank" rel="noreferrer noopener">
                              {children}
                            </a>
                          ),
                        }}
                      >
                        {n.content}
                      </ReactMarkdown>
                    </div>
                  </div>
                </div>
              ),
            )}
          </div>
        )}

        {noteBusy && (
          <p className="mt-3 flex items-center gap-2 text-[11.5px] text-muted-foreground">
            <span className="aria-dots" aria-label="She is answering">
              <span />
              <span />
              <span />
            </span>
            reading it back…
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            const q = question.trim()
            if (!q || noteBusy) return
            setQuestion('')
            onAskFollowUp(q)
          }}
          className="mt-4 flex items-center gap-2 rounded-2xl border border-border/70 bg-card/70 p-1.5 pl-4 transition focus-within:border-primary/40"
        >
          <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground/70" aria-hidden />
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={2000}
            placeholder="Ask her about this report — she answers from the sources she read"
            aria-label="Ask her about this report"
            className="h-11 min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground/60"
          />
          <Button
            type="submit"
            disabled={!question.trim() || noteBusy}
            aria-label="Send the question"
            className="h-11 shrink-0 rounded-xl bg-gradient-to-r from-primary to-[var(--chart-2)] text-white sm:px-5"
          >
            {noteBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
          </Button>
        </form>
      </div>
    </section>
  )
}

/* ------------------------------ file exports ------------------------------ */

/** turn [S3] and [S1, S2] citation markers into markdown links against the
 *  real source list (S# numbering matches the sources panel and the appended
 *  references section) */
export function linkifyCitations(md: string, sources: ResearchSource[]): string {
  if (!md) return ''
  // map this report's citation numbering: read sources in the same order the
  // backend numbers them (reliability desc) - we match by the [S#] appendix list
  const byNumber = new Map<number, ResearchSource>()
  const appendix = /\*\*\[S(\d+)\]\*\*\s+(.+?)\n/g
  const urlByTitle = new Map<string, string>()
  for (const s of sources) urlByTitle.set(s.title.trim().toLowerCase(), s.url)
  let m: RegExpExecArray | null
  while ((m = appendix.exec(md)) !== null) {
    const n = Number(m[1])
    const line = m[2]
    const urlMatch = line.match(/https?:\/\/\S+\s*$/)
    if (urlMatch) byNumber.set(n, {
      id: `S${n}`,
      title: line.replace(/\s*—\s*https?:\/\/\S+\s*$/, '').slice(0, 160),
      url: urlMatch[0].trim(),
      domain: '',
      category: '',
      publishedDate: null,
      accessedAt: '',
      reliability: '',
      reliabilityScore: 0,
      relevance: 0,
      status: 'read',
      summary: null,
      saved: false,
      origin: '',
      round: 0,
    })
  }
  // inline markers -> links (skip the appendix lines themselves, handled above)
  return md.replace(/\[S(\d+(?:,\s*S\d+)*)\](?!\*)/g, (full, nums: string) => {
    const parts = nums.split(',').map((p) => Number(p.replace(/\D/g, '')))
    if (parts.some((n) => !byNumber.has(n))) return full
    const first = byNumber.get(parts[0])
    if (!first) return full
    if (parts.length === 1) {
      return `[S${parts[0]}](${first.url} "${first.title.slice(0, 120)}")`
    }
    // multi-citation: link each number to its own source inside one bracket
    const inner = parts
      .map((n) => {
        const s = byNumber.get(n)
        return s ? `[S${n}](${s.url} "${s.title.slice(0, 120)}")` : `S${n}`
      })
      .join(', ')
    return `[${inner}]`
  })
}

function downloadBlob(content: string, type: string, filename: string): boolean {
  try {
    const blob = new Blob([content], { type })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    return true
  } catch {
    return false
  }
}

/* a small, honest markdown -> HTML pass for the Word export (headings,
 * lists, links, bold/italic/code, blockquotes, hr, pipe tables) */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function inlineMd(s: string): string {
  let out = escapeHtml(s)
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  return out
}

export function markdownToBasicHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let list: 'ul' | 'ol' | null = null
  let code = false
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`)
      list = null
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t.startsWith('```')) {
      if (code) {
        out.push('</pre>')
        code = false
      } else {
        closeList()
        out.push('<pre>')
        code = true
      }
      continue
    }
    if (code) {
      out.push(escapeHtml(raw))
      continue
    }
    if (!t) {
      closeList()
      continue
    }
    if (/^(---|\*\*\*|___)$/.test(t)) {
      closeList()
      out.push('<hr>')
      continue
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(t)
    if (h) {
      closeList()
      const level = h[1].length
      out.push(`<h${level}>${inlineMd(h[2])}</h${level}>`)
      continue
    }
    if (t.startsWith('>')) {
      closeList()
      out.push(`<blockquote>${inlineMd(t.replace(/^>\s?/, ''))}</blockquote>`)
      continue
    }
    const ul = /^[-*+]\s+(.*)$/.exec(t)
    if (ul) {
      if (list !== 'ul') {
        closeList()
        out.push('<ul>')
        list = 'ul'
      }
      out.push(`<li>${inlineMd(ul[1])}</li>`)
      continue
    }
    const ol = /^\d+[.)]\s+(.*)$/.exec(t)
    if (ol) {
      if (list !== 'ol') {
        closeList()
        out.push('<ol>')
        list = 'ol'
      }
      out.push(`<li>${inlineMd(ol[1])}</li>`)
      continue
    }
    if (t.startsWith('|') && t.endsWith('|')) {
      closeList()
      const rows: string[][] = []
      let j = i
      while (j < lines.length) {
        const rt = lines[j].trim()
        if (!(rt.startsWith('|') && rt.endsWith('|'))) break
        if (/^\|[\s:|-]+\|$/.test(rt)) {
          j++
          continue
        }
        rows.push(rt.slice(1, -1).split('|').map((c) => c.trim()))
        j++
      }
      if (rows.length > 0) {
        out.push('<table border="1" cellpadding="4" cellspacing="0">')
        out.push(`<thead><tr>${rows[0].map((c) => `<th>${inlineMd(c)}</th>`).join('')}</tr></thead>`)
        out.push(
          `<tbody>${rows
            .slice(1)
            .map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody>`,
        )
        out.push('</table>')
        i = j - 1
        continue
      }
    }
    closeList()
    out.push(`<p>${inlineMd(t)}</p>`)
  }
  closeList()
  if (code) out.push('</pre>')
  return out.join('\n')
}

/* print only the report container - everything else folds away */
const PRINT_CSS = `
@media print {
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
  body * { visibility: hidden !important; }
  #aria-report-print, #aria-report-print * { visibility: visible !important; }
  #aria-report-print {
    position: absolute !important;
    left: 0 !important;
    top: 0 !important;
    width: 100% !important;
    max-height: none !important;
    overflow: visible !important;
    border: none !important;
    background: #fff !important;
    padding: 0 !important;
  }
  #aria-report-print, #aria-report-print * { color: #000 !important; }
  .aria-scroll, [data-radix-scroll-area-viewport] { max-height: none !important; overflow: visible !important; }
  @page { margin: 16mm 14mm; }
}
`
