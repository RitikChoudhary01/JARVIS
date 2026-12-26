/* The report agent: writes the professional report from the real dossier,
 * validates citations, appends the authoritative source list, and (leads mode)
 * saves qualified businesses into the CRM. Long reports are generated with a
 * generous token budget and stitched from continuations if the model's output
 * is cut off mid-stream - so deep and expert runs never land as a stub. */

import { db } from '@/lib/db'
import { engineLLM, engineLLMJson } from './providers'
import { leadsSystem, reportSystem, reportUser } from './prompts'
import { citedSources } from './investigator'
import { saveLeadBatch } from '../crm'
import { type EngineCtx, type ResearchMode, type Understanding } from './types'

export interface ReportOutcome {
  reportMd: string
  title: string
  summary: string
  leadsSaved: { created: number; updated: number; duplicates: number } | null
}

/** token budget per report shape - thinking mode consumes completion tokens too,
 * so the cap must leave generous room for a full report body */
function reportTokenBudget(shape: 'quick' | 'full' | 'expert'): number {
  if (shape === 'quick') return 4000
  if (shape === 'expert') return 16000
  return 12000
}

/** rough minimum words a complete report of this shape should carry */
function reportMinWords(shape: 'quick' | 'full' | 'expert'): number {
  if (shape === 'quick') return 280
  if (shape === 'expert') return 1200
  return 900
}

/** does the text stop mid-flight? (cut off mid-sentence, mid-list or mid-table) */
function looksTruncated(text: string): boolean {
  const t = text.trimEnd()
  if (!t) return true
  // ends mid-word / mid-sentence (no terminal punctuation, no heading, no table row end)
  if (/[a-z0-9,;:]$/.test(t) && !/[.]$/.test(t)) {
    // a heading or complete table row or list item can legitimately end this way only with punctuation
    const lastLine = t.split('\n').pop() ?? ''
    if (/^#{1,6}\s/.test(lastLine.trim())) return false
    if (/\|$/.test(lastLine.trim())) return true // cut inside a table
    return true
  }
  return false
}

export async function buildReport(
  ctx: EngineCtx,
  u: Understanding,
  mode: ResearchMode,
  analysis: Record<string, unknown>,
  methodology: string,
  reportShape: 'quick' | 'full' | 'expert',
): Promise<ReportOutcome> {
  const job = await db.researchJob.findUnique({ where: { id: ctx.jobId } })
  const title = job?.title ?? u.objective.slice(0, 90)

  const sources = await citedSources(ctx.jobId)
  const sourceN = new Map(sources.map((s) => [s.id, s.n]))
  const findings = await db.researchFinding.findMany({
    where: { jobId: ctx.jobId },
    include: { source: true },
    orderBy: [{ kind: 'asc' }, { confidence: 'desc' }],
    take: 150,
  })
  const numbered = findings.map((f) => ({
    n: 0,
    kind: f.kind,
    content: f.content.slice(0, 300),
    quote: f.quote ?? '',
    verification: f.verification,
    note: f.note ?? '',
    sourceN: f.sourceId ? sourceN.get(f.sourceId) ?? 0 : 0,
    date: f.dateAttributed ?? '',
  }))

  const system = reportSystem(mode, reportShape)
  const user = reportUser({
    objective: u.objective,
    questions: u.questions,
    sources: sources.map((s) => ({
      n: s.n,
      title: s.title.slice(0, 120),
      url: s.url,
      domain: s.domain,
      category: s.category,
      reliability: s.reliability,
      publishedDate: s.publishedDate ?? '',
    })),
    findings: numbered,
    analysis,
    methodology,
  })

  await ctx.emit('op', { kind: 'report', status: 'start', label: 'Drafting structured report with citations' })

  let lastProgressAt = 0
  const emitStreamProgress = async (accumulated: string, passLabel = 'Drafting report') => {
    const now = Date.now()
    if (now - lastProgressAt < 1500) return
    lastProgressAt = now
    const words = accumulated.trim() ? accumulated.trim().split(/\s+/).length : 0
    if (words > 0) {
      await ctx.emit('op', {
        kind: 'report',
        status: 'start',
        label: `${passLabel} (${words} words)…`,
      })
    }
  }

  let body = await engineLLM(ctx, {
    system,
    user,
    deep: true,
    stream: true,
    onToken: async (_tok, full) => {
      await emitStreamProgress(full)
    },
    tag: 'report',
    timeoutMs: 360_000,
    maxTokens: reportTokenBudget(reportShape),
  })

  // continuations: if the output was cut off mid-stream (or is clearly short of
  // the shape's substance), pick up exactly where it stopped and keep writing
  const minWords = reportMinWords(reportShape)
  const continuations = reportShape === 'quick' ? 1 : 3
  for (let i = 0; i < continuations; i++) {
    ctx.check()
    const words = body.trim().split(/\s+/).length
    const cut = looksTruncated(body)
    if (!cut && words >= minWords) break
    if (body.trim().length === 0) break
    await ctx.emit('op', {
      kind: 'report',
      status: 'start',
      label: cut ? `continuing the report (pass ${i + 2})` : `deepening the report (pass ${i + 2})`,
    })
    const more = await engineLLM(ctx, {
      system,
      user:
        `${user}\n\n--- CONTINUATION ---\n` +
        `You already wrote the following portion of the report. ${
          cut
            ? 'It was cut off mid-stream. Continue EXACTLY where it stopped (complete the interrupted sentence naturally, then keep going with the remaining sections).'
            : `It is too short for the required depth (currently ${words} words; the substance requires more). Continue it: expand the thin sections with the dossier's findings - more detail, more evidence, the tables the structure calls for. Never repeat what is already written.`
        }\nReturn ONLY the continuation text - no preamble, no re-summary, do not restart the report.\n\nPORTION WRITTEN SO FAR:\n${body.slice(-9000)}`,
      deep: true,
      stream: true,
      onToken: async (_tok, full) => {
        await emitStreamProgress(full, `Continuing report (pass ${i + 2})`)
      },
      tag: `report:continue-${i + 1}`,
      timeoutMs: 360_000,
      maxTokens: reportTokenBudget(reportShape),
    })
    const piece = more.trim()
    if (!piece) break
    body = body.trimEnd() + (body.trimEnd().endsWith('\n') ? '' : '\n\n') + piece
  }

  ctx.check()

  // validate citation markers ([S1] and [S1, S2]) against the real source list,
  // strip any duplicate LLM-written Sources section, then append the authoritative
  // Sources & References section with full URLs (built from the DB, not the LLM)
  let text = body || ''
  text = text.replace(/\n##\s+Sources(?:\s+and\s+References)?[\s\S]*$/i, '').trim()
  const validNs = new Set(sources.map((s) => s.n))
  text = text.replace(/\[S(\d+(?:,\s*S\d+)*)\]/g, (_full, nums: string) => {
    const kept = nums
      .split(',')
      .map((p) => Number(p.replace(/\D/g, '')))
      .filter((n) => validNs.has(n))
    return kept.length > 0 ? `[${kept.map((n) => `S${n}`).join(', ')}]` : ''
  })
  text = text.replace(/\n{3,}/g, '\n\n').trim()

  const sourcesSection = buildSourcesSection(sources)
  const reportMd = `${text}\n\n${sourcesSection}`

  // leads mode: turn findings into CRM records (with dedup, never invented)
  let leadsSaved: ReportOutcome['leadsSaved'] = null
  if (mode === 'leads') {
    ctx.check()
    const leads = await engineLLMJson<{ leads: Record<string, unknown>[] }>(ctx, {
      system: leadsSystem(),
      user: `FINDINGS:\n${findings.map((f) => `- ${f.content}`).join('\n')}\n\nSOURCES:\n${sources.map((s) => `S${s.n}. ${s.title} ${s.url}`).join('\n')}\n\nReturn the JSON leads list now.`,
      tag: 'leads',
      timeoutMs: 120_000,
    })
    if (Array.isArray(leads?.leads) && leads.leads.length > 0) {
      leadsSaved = await saveLeadBatch(leads.leads, { source: 'research' })
    }
  }

  await ctx.emit('op', {
    kind: 'report',
    status: 'done',
    label: `Report completed with ${sources.length} cited source${sources.length === 1 ? '' : 's'}`,
  })

  const summary = deriveSummary(text, mode, leadsSaved)
  return { reportMd, title, summary, leadsSaved }
}

function buildSourcesSection(
  sources: { n: number; title: string; url: string; domain: string; category: string; reliability: string; publishedDate: string | null }[],
): string {
  if (sources.length === 0) return '## Sources and References\n\nNo readable sources were captured for this run.'
  const accessed = new Date().toISOString().slice(0, 10)
  const lines = sources.map(
    (s) =>
      `- **[S${s.n}]** ${s.title} — ${s.domain} (${s.category}${s.publishedDate ? `, published ${s.publishedDate}` : ', publication date not stated'}; reliability ${s.reliability}; accessed ${accessed}) — ${s.url}`,
  )
  return `## Sources and References\n\n${lines.join('\n')}\n`
}

function deriveSummary(body: string, mode: ResearchMode, leads: ReportOutcome['leadsSaved']): string {
  const firstPara = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith('#'))
  const base = firstPara ? firstPara.replace(/[#*\-]/g, '').slice(0, 240) : 'Research completed.'
  if (mode === 'leads' && leads) {
    return `${base} — ${leads.created} new businesses saved to the CRM${leads.duplicates ? `, ${leads.duplicates} duplicates skipped` : ''}.`
  }
  return base
}
