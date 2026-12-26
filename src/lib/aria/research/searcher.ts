/* The search agent: runs the round's queries in parallel batches, dedupes,
 * classifies and registers every discovered source as a real DB record. */

import { db } from '@/lib/db'
import { engineSearch } from './providers'
import {
  canonicalUrl,
  classify,
  domainOf,
  gradeReliability,
  lexicalRelevance,
  looksLikeJunk,
  type SourceCategory,
} from './sources'
import type { EngineCtx, PlannedQuery, ResearchMode } from './types'

const CATEGORY_BY_QUERY: Record<string, SourceCategory> = {
  general: 'web',
  news: 'news',
  official: 'company',
  docs: 'docs',
  academic: 'academic',
  community: 'community',
  data: 'database',
  github: 'docs',
}

export interface RoundSearchResult {
  created: number
  failures: number
}

export async function runSearchRound(
  ctx: EngineCtx,
  queries: { text: string; category: string; intent: string }[],
  round: number,
  mode: ResearchMode,
  maxSources: number,
): Promise<RoundSearchResult> {
  let created = 0
  let failures = 0

  // known URLs and per-domain caps for this job
  const known = new Set<string>()
  const domainCount = new Map<string, number>()
  const existing = await db.researchSource.findMany({
    where: { jobId: ctx.jobId },
    select: { url: true, domain: true },
  })
  for (const s of existing) {
    known.add(canonicalUrl(s.url))
    domainCount.set(s.domain, (domainCount.get(s.domain) ?? 0) + 1)
  }

  const batches: PlannedQuery[][] = []
  for (let i = 0; i < queries.length; i += 4) batches.push(queries.slice(i, i + 4))

  for (const batch of batches) {
    ctx.check()
    for (const q of batch) {
      await ctx.emit('op', { kind: 'search', status: 'start', label: q.text })
    }
    const outcomes = await Promise.all(
      batch.map(async (q) => ({ q, out: await engineSearch(ctx, q.text, 8) })),
    )
    ctx.check()

    for (const { q, out } of outcomes) {
      if (!out.ok) {
        failures++
        await ctx.emit('error', {
          where: `search: ${q.text.slice(0, 80)}`,
          message: out.error || 'search failed',
        })
        continue
      }
      let newForQuery = 0
      for (const r of out.results) {
        if (created + existing.length >= maxSources) break
        if (looksLikeJunk(r.url)) continue
        const url = canonicalUrl(r.url)
        if (known.has(url)) continue
        let domain = domainOf(url) || 'web'
        if (domain.includes('google.com') && r.title.includes(' - ')) {
          const parts = r.title.split(' - ')
          const pub = parts[parts.length - 1].trim().toLowerCase().replace(/[^a-z0-9]/g, '')
          if (pub && pub.length >= 3) domain = `${pub}.com`
        }
        if (!domain) continue
        if ((domainCount.get(domain) ?? 0) >= 4) continue // don't let one outlet own the research
        known.add(url)
        domainCount.set(domain, (domainCount.get(domain) ?? 0) + 1)

        const category = CATEGORY_BY_QUERY[q.category] ?? classify(url)
        const grade = gradeReliability(category, r.date)
        const relevance = lexicalRelevance(q.text, r.title, r.snippet)
        const source = await db.researchSource.create({
          data: {
            jobId: ctx.jobId,
            title: r.title || domain,
            url: r.url,
            domain,
            category,
            publishedDate: r.date,
            reliability: grade.letter,
            reliabilityScore: grade.score,
            relevance,
            status: 'discovered',
            origin: 'search',
            round,
            summary: r.snippet || r.title || null,
          },
        })
        created++
        newForQuery++
        ctx.stats.sources++
        await ctx.emit('source', {
          id: source.id,
          title: source.title,
          url: source.url,
          domain: source.domain,
          category: source.category,
          status: source.status,
          reliability: source.reliability,
          publishedDate: source.publishedDate,
          relevance: source.relevance,
          origin: source.origin,
          query: q.text,
        })
      }
      await ctx.emit('op', {
        kind: 'search',
        status: 'done',
        label: q.text,
        found: newForQuery,
        engine: out.engine,
      })
    }
  }
  return { created, failures }
}
