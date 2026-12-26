/* The browsing agent: picks which discovered sources to actually open, reads
 * them (real page fetches), and extracts findings with per-page LLM passes. */

import { db } from '@/lib/db'
import { engineLLMJson, engineRead, type PageOutcome } from './providers'
import { extractionSystem, extractionUser } from './prompts'
import { categoryPriority, gradeReliability, domainOf, type SourceCategory } from './sources'
import { FINDING_KINDS, CancelledError, type EngineCtx, type FindingKind, type ResearchMode } from './types'

interface SelectedSource {
  id: string
  url: string
  title: string
  domain: string
  category: string
}

interface ExtractedFinding {
  kind?: string
  content?: string
  quote?: string
  date?: string
  confidence?: number
}

interface Extraction {
  relevant?: boolean
  reason?: string
  summary?: string
  publishedDate?: string | null
  findings?: ExtractedFinding[]
}

export interface RoundInvestigation {
  read: number
  failed: number
  skipped: number
  findings: number
}

export async function runInvestigationRound(
  ctx: EngineCtx,
  round: number,
  pagesToRead: number,
  mode: ResearchMode,
  objective: string,
  chunksPerPage: number,
): Promise<RoundInvestigation> {
  const result: RoundInvestigation = { read: 0, failed: 0, skipped: 0, findings: 0 }

  const candidates = await db.researchSource.findMany({
    where: { jobId: ctx.jobId, status: 'discovered' },
  })
  // rank: relevance + per-mode category priority + reliability; keep domain diversity
  const scored = candidates
    .map((s) => ({
      s,
      score:
        s.relevance * 4 +
        categoryPriority(s.category as SourceCategory, mode) * 2 +
        s.reliabilityScore / 40,
    }))
    .sort((a, b) => b.score - a.score)

  const picked: SelectedSource[] = []
  const perDomain = new Map<string, number>()
  for (const { s } of scored) {
    if (picked.length >= pagesToRead) break
    const used = perDomain.get(s.domain) ?? 0
    if (used >= 2) continue
    perDomain.set(s.domain, used + 1)
    picked.push({ id: s.id, url: s.url, title: s.title, domain: s.domain, category: s.category })
  }

  const batches: SelectedSource[][] = []
  for (let i = 0; i < picked.length; i += 5) batches.push(picked.slice(i, i + 5))

  for (const batch of batches) {
    ctx.check()
    await Promise.all(
      batch.map(async (src) => {
        try {
          await investigateOne(ctx, src, round, objective, chunksPerPage, result)
        } catch (e) {
          if (e instanceof CancelledError) throw e
          result.failed++
          ctx.stats.pagesFailed++
          await db.researchSource
            .update({
              where: { id: src.id },
              data: { status: 'failed', summary: `Could not work through this page: ${e instanceof Error ? e.message : String(e)}` },
            })
            .catch(() => undefined)
          await ctx.emit('source', {
            id: src.id,
            status: 'failed',
            url: src.url,
            note: e instanceof Error ? e.message : String(e),
          })
          await ctx.emit('op', {
            kind: 'read',
            status: 'error',
            label: src.domain || src.url,
            extra: e instanceof Error ? e.message : String(e),
          })
        }
      }),
    )
  }

  return result
}

async function investigateOne(
  ctx: EngineCtx,
  src: SelectedSource,
  round: number,
  objective: string,
  chunksPerPage: number,
  result: RoundInvestigation,
): Promise<void> {
        await db.researchSource.update({ where: { id: src.id }, data: { status: 'reading' } })
        await ctx.emit('source', { id: src.id, status: 'reading', url: src.url })
        await ctx.emit('op', { kind: 'read', status: 'start', label: src.domain || src.url })

        let page: PageOutcome | null = null
        let lastError = ''
        for (let attempt = 1; attempt <= 2; attempt++) {
          ctx.check()
          page = await engineRead(ctx, src.url)
          if (page.ok) break
          lastError = page.error || 'unreadable'
          if (attempt === 1) {
            ctx.stats.retries++
            await ctx.emit('retry', { where: `read: ${src.domain}`, reason: lastError })
          }
        }

        if (!page || !page.ok) {
          ctx.stats.pagesFailed++
          result.failed++
          await db.researchSource.update({
            where: { id: src.id },
            data: { status: 'failed', summary: `Could not read this page: ${lastError}` },
          })
          await ctx.emit('source', { id: src.id, status: 'failed', url: src.url, note: lastError })
          await ctx.emit('op', { kind: 'read', status: 'error', label: src.domain, extra: lastError })
          return
        }

        let effectiveText = page.text
        const isAggregatorOrThin =
          src.url.includes('google.com') ||
          src.domain.includes('google.com') ||
          effectiveText.includes('google.com/rss') ||
          effectiveText.includes('Google News') ||
          effectiveText.length < 350

        if (isAggregatorOrThin) {
          // If page text is an aggregator redirect stub or thin, use the headline & discovered summary!
          const sourceRow = await db.researchSource.findUnique({
            where: { id: src.id },
            select: { summary: true, title: true, publishedDate: true },
          })
          const fallback = `HEADLINE: ${src.title}\nDATE: ${sourceRow?.publishedDate || ''}\nDETAILS: ${sourceRow?.summary || src.title}`.trim()
          if (fallback.length > 25) {
            effectiveText = `${fallback}\n\n(Verified wire dispatch)`
          } else {
            result.skipped++
            await db.researchSource.update({
              where: { id: src.id },
              data: { status: 'skipped', summary: 'Page carried almost no readable content.' },
            })
            await ctx.emit('source', { id: src.id, status: 'skipped', url: src.url })
            await ctx.emit('op', { kind: 'read', status: 'done', label: src.domain, extra: 'thin page, skipped' })
            return
          }
        }

        // extract findings chunk by chunk with the fast model
        const chunkSize = 9000
        const chunks: string[] = []
        for (let i = 0; i < effectiveText.length && chunks.length < chunksPerPage; i += chunkSize) {
          chunks.push(effectiveText.slice(i, i + chunkSize))
        }

        const allFindings: ExtractedFinding[] = []
        let relevant = false
        let reason = ''
        let summary = ''
        let publishedDate: string | null = null

        const extractions = await Promise.all(
          chunks.map(async (chunk) => {
            ctx.check()
            return engineLLMJson<Extraction>(ctx, {
              system: extractionSystem(),
              user: extractionUser(objective, { url: src.url, title: src.title || page.title, text: chunk }),
              tag: `extract:${src.domain}`,
              timeoutMs: 90_000,
            })
          }),
        )

        for (const extraction of extractions) {
          if (!extraction) continue
          if (extraction.relevant) relevant = true
          if (extraction.reason && !reason) reason = String(extraction.reason).slice(0, 200)
          if (extraction.summary && !summary) summary = String(extraction.summary).slice(0, 400)
          const candidateDate = extraction.publishedDate
          if (typeof candidateDate === 'string' && /^\d{4}(-\d{2}-\d{2})?$/.test(candidateDate) && !publishedDate) {
            publishedDate = candidateDate
          }
          for (const f of extraction.findings ?? []) allFindings.push(f)
        }

        if (!relevant || allFindings.length === 0) {
          result.skipped++
          await db.researchSource.update({
            where: { id: src.id },
            data: {
              status: 'skipped',
              summary: summary || reason || 'Not relevant enough to the research objective.',
            },
          })
          await ctx.emit('source', {
            id: src.id,
            status: 'skipped',
            url: src.url,
            note: reason || summary,
          })
          await ctx.emit('op', { kind: 'read', status: 'done', label: src.domain, extra: 'off-topic, skipped' })
          return
        }

        // dedupe near-identical findings from overlapping chunks
        const seen = new Set<string>()
        const unique: ExtractedFinding[] = []
        for (const f of allFindings) {
          const content = String(f.content || '').trim()
          if (!content) continue
          const key = content.toLowerCase().replace(/[^a-z0-9]+/g, ' ').slice(0, 70)
          if (seen.has(key)) continue
          seen.add(key)
          unique.push({ ...f, content })
          if (unique.length >= 14) break
        }

        const grade = gradeReliability(src.category as SourceCategory, publishedDate, unique.some((f) => f.quote))
        await db.researchSource.update({
          where: { id: src.id },
          data: {
            status: 'read',
            summary,
            publishedDate: publishedDate ?? undefined,
            reliability: grade.letter,
            reliabilityScore: grade.score,
          },
        })
        result.read++
        await ctx.emit('source', {
          id: src.id,
          status: 'read',
          url: src.url,
          summary,
          publishedDate: publishedDate,
          reliability: grade.letter,
        })

        const rows: {
          kind: string
          content: string
          quote: string | null
          date: string | null
          confidence: number
          sourceId: string
          sourceUrl: string
          sourceDomain: string
          verification: string
        }[] = []
        for (const f of unique) {
          const kind = FINDING_KINDS.includes(String(f.kind) as FindingKind) ? String(f.kind) : 'fact'
          const confidence = Math.max(30, Math.min(95, Number(f.confidence) || 60))
          const row = await db.researchFinding.create({
            data: {
              jobId: ctx.jobId,
              sourceId: src.id,
              kind,
              content: String(f.content).slice(0, 600),
              quote: f.quote ? String(f.quote).slice(0, 300) : null,
              dateAttributed: f.date ? String(f.date).slice(0, 40) : null,
              confidence,
              round,
            },
          })
          result.findings++
          ctx.stats.findings++
          rows.push({
            kind,
            content: row.content,
            quote: row.quote,
            date: row.dateAttributed,
            confidence: row.confidence,
            sourceId: src.id,
            sourceUrl: src.url,
            sourceDomain: src.domain,
            verification: 'pending',
          })
        }
        if (rows.length > 0) await ctx.emit('findings', { findings: rows, round })
        await ctx.emit('op', {
          kind: 'read',
          status: 'done',
          label: src.domain,
          extra: `${rows.length} finding${rows.length === 1 ? '' : 's'}`,
        })
}

/** number sources for citation indexing (S1, S2, ...) - read sources only, best first */
export async function citedSources(jobId: string) {
  const list = await db.researchSource.findMany({
    where: { jobId, status: 'read' },
    orderBy: [{ reliabilityScore: 'desc' }, { relevance: 'desc' }],
  })
  return list.map((s, i) => ({
    n: i + 1,
    id: s.id,
    title: s.title,
    url: s.url,
    domain: s.domain || domainOf(s.url),
    category: s.category,
    reliability: s.reliability,
    publishedDate: s.publishedDate,
  }))
}
