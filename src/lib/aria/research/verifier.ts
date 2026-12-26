/* The verification agent: picks the claims worth cross-checking, finds
 * INDEPENDENT evidence, and grades each claim honestly. */

import { db } from '@/lib/db'
import { engineLLMJson, engineSearch, engineRead } from './providers'
import { verifyQuerySystem, verifyVerdictSystem, contradictionSystem } from './prompts'
import { canonicalUrl, classify, domainOf, gradeReliability, lexicalRelevance, looksLikeJunk } from './sources'
import type { EngineCtx, ResearchMode } from './types'

interface Verdict {
  verdict?: string
  note?: string
  quote?: string
}

export interface VerifyRoundResult {
  checked: number
  verified: number
  unverified: number
  conflicted: number
}

export async function runVerificationRound(
  ctx: EngineCtx,
  maxClaims: number,
  mode: ResearchMode,
): Promise<VerifyRoundResult> {
  const result: VerifyRoundResult = { checked: 0, verified: 0, unverified: 0, conflicted: 0 }

  // claims worth checking: statistics first (they travel and mutate), then key facts
  const candidates = await db.researchFinding.findMany({
    where: { jobId: ctx.jobId, kind: { in: ['statistic', 'fact'] } },
    include: { source: true },
    orderBy: [{ kind: 'asc' }, { confidence: 'desc' }],
  })
  const picked = candidates
    .filter((f) => f.verification === 'pending' && f.sourceId)
    .sort((a, b) => (a.kind === b.kind ? b.confidence - a.confidence : a.kind === 'statistic' ? -1 : 1))
    .slice(0, maxClaims)

  const batches: (typeof picked)[] = []
  for (let i = 0; i < picked.length; i += 4) batches.push(picked.slice(i, i + 4))

  for (const batch of batches) {
    ctx.check()
    await Promise.all(
      batch.map(async (claim) => {
        await ctx.emit('op', {
          kind: 'verify',
          status: 'start',
          label: claim.content.slice(0, 90),
        })
        const originalDomain = claim.source?.domain || ''

        // 0) First cross-check against already-read INDEPENDENT sources in this job
        let verdict: Verdict | null = null
        let verdictUrl: string | null = null
        let verdictDomain: string | null = null

        const readSources = await db.researchSource.findMany({
          where: { jobId: ctx.jobId, status: 'read' },
          include: { findings: { take: 12 } },
          orderBy: { reliabilityScore: 'desc' },
        })
        const independentReads = readSources
          .filter((s) => s.domain && s.domain !== originalDomain && s.id !== claim.sourceId)
          .map((s) => {
            const corpus = [s.summary || '', ...s.findings.map((f) => f.content)].join(' ')
            return {
              s,
              corpus,
              rel: lexicalRelevance(claim.content, s.title, corpus),
            }
          })
          .filter((x) => x.rel >= 0.25 && x.corpus.trim().length > 80)
          .sort((a, b) => b.rel - a.rel)

        if (independentReads.length > 0) {
          const topExisting = independentReads[0]
          const existingText = [
            topExisting.s.summary ? `SUMMARY: ${topExisting.s.summary}` : '',
            ...topExisting.s.findings.map((f) => `- [${f.kind}] ${f.content}${f.quote ? ` ("${f.quote}")` : ''}`),
          ]
            .filter(Boolean)
            .join('\n')
          const localVerdict = await engineLLMJson<Verdict>(ctx, {
            system: verifyVerdictSystem(),
            user: `CLAIM:\n"""${claim.content.slice(0, 400)}"""\n\n(Originally published by: ${originalDomain})\n\nINDEPENDENT SOURCE ALREADY READ:\n${topExisting.s.url}\n${topExisting.s.title} (${topExisting.s.domain})\n\n${existingText.slice(0, 8000)}`,
            tag: 'verify-cross-source',
            timeoutMs: 75_000,
          })
          if (localVerdict?.verdict === 'verified' || localVerdict?.verdict === 'conflicted') {
            verdict = localVerdict
            verdictUrl = topExisting.s.url
            verdictDomain = topExisting.s.domain
          }
        }

        // 1) If still unresolved, generate verification queries and search independent web sources
        if (!verdict || (verdict.verdict !== 'verified' && verdict.verdict !== 'conflicted')) {
          const queryPlan = await engineLLMJson<{ queries: { text: string }[] }>(ctx, {
            system: verifyQuerySystem(),
            user: `CLAIM TO VERIFY:\n"""${claim.content.slice(0, 400)}"""\n\nORIGINAL SOURCE: ${claim.source?.domain ?? 'unknown'} (${claim.source?.url ?? ''})`,
            tag: 'verify-queries',
            timeoutMs: 60_000,
          })
          const queries = (queryPlan?.queries ?? [{ text: claim.content.slice(0, 120) }]).slice(0, 2)

          // 2) search for independent evidence
          const known = new Set<string>()
          const existing = await db.researchSource.findMany({
            where: { jobId: ctx.jobId },
            select: { url: true },
          })
          for (const s of existing) known.add(canonicalUrl(s.url))

          const candidatesList: { url: string; text: string; title: string; domain: string; relevance: number }[] = []
          const seenCandidateUrls = new Set<string>()
          for (const q of queries) {
            ctx.check()
            const out = await engineSearch(ctx, q.text, 6)
            if (!out.ok) continue
            for (const r of out.results) {
              if (looksLikeJunk(r.url)) continue
              const url = canonicalUrl(r.url)
              if (known.has(url) || seenCandidateUrls.has(url)) continue
              const domain = domainOf(url)
              if (!domain) continue
              // independence: different publisher than the original source's domain
              if (domain === originalDomain) continue
              const relevance = lexicalRelevance(claim.content, r.title, r.snippet) + (r.date ? 0.1 : 0)
              if (relevance >= 0.2) {
                seenCandidateUrls.add(url)
                candidatesList.push({ url: r.url, text: r.snippet, title: r.title, domain, relevance })
              }
            }
          }
          candidatesList.sort((a, b) => b.relevance - a.relevance)

          // 3) read up to top 2 independent candidate pages and judge the claim
          for (const candidate of candidatesList.slice(0, 2)) {
            ctx.check()
            const page = await engineRead(ctx, candidate.url)
            if (!page.ok || page.text.length <= 400) continue
            const text = page.text.slice(0, 12000)
            verdict = await engineLLMJson<Verdict>(ctx, {
              system: verifyVerdictSystem(),
              user: `CLAIM:\n"""${claim.content.slice(0, 400)}"""\n\n(Originally published by: ${originalDomain})\n\nVERIFICATION PAGE:\n${page.url}\n${page.title}\n\n${text}`,
              tag: 'verify-verdict',
              timeoutMs: 90_000,
            })
            verdictUrl = page.url
            verdictDomain = candidate.domain

            // register the verification source so it appears in the source panel & report
            const category = classify(page.url)
            const grade = gradeReliability(category, null)
            await db.researchSource.create({
              data: {
                jobId: ctx.jobId,
                title: page.title || candidate.title,
                url: page.url,
                domain: candidate.domain,
                category,
                reliability: grade.letter,
                reliabilityScore: grade.score,
                relevance: candidate.relevance,
                status: 'read',
                summary: `Verification source for: "${claim.content.slice(0, 120)}"`,
                origin: 'verification',
              },
            })
            ctx.stats.sources++
            await ctx.emit('source', {
              title: page.title || candidate.title,
              url: page.url,
              domain: candidate.domain,
              category,
              status: 'read',
              reliability: grade.letter,
              origin: 'verification',
              summary: `Cross-check for: ${claim.content.slice(0, 80)}`,
            })
            break
          }
        }

        const finalVerdict =
          verdict?.verdict === 'verified' || verdict?.verdict === 'conflicted' || verdict?.verdict === 'unverified'
            ? verdict.verdict
            : 'unverified'
        const note = String(
          verdict?.note ||
            (verdictUrl
              ? `Cross-checked against independent source (${verdictDomain ?? verdictUrl}).`
              : 'No independent supporting source could be found.'),
        ).slice(0, 400)

        await db.researchFinding.update({
          where: { id: claim.id },
          data: { verification: finalVerdict, note: note + (verdictUrl ? ` Verified against: ${verdictUrl}` : '') },
        })
        result.checked++
        if (finalVerdict === 'verified') result.verified++
        else if (finalVerdict === 'conflicted') result.conflicted++
        else result.unverified++

        await ctx.emit('verification', {
          findingId: claim.id,
          content: claim.content,
          verdict: finalVerdict,
          note,
          url: verdictUrl,
        })
        await ctx.emit('op', { kind: 'verify', status: 'done', label: claim.content.slice(0, 90), extra: finalVerdict })
      }),
    )
  }

  // 4) contradiction detection across the collected statistics
  const stats = await db.researchFinding.findMany({
    where: { jobId: ctx.jobId, kind: 'statistic' },
    include: { source: true },
  })
  if (stats.length >= 2) {
    const numbered = stats.map((f, i) => ({ n: i + 1, content: f.content.slice(0, 200), source: f.source?.domain ?? '' }))
    const contradictions = await engineLLMJson<{ contradictions: { a: number; b: number; note: string }[] }>(ctx, {
      system: contradictionSystem(),
      user: `FINDINGS (numbered):\n${numbered.map((f) => `${f.n}. ${f.content} — from ${f.source}`).join('\n')}\n\nReturn the JSON contradiction assessment now.`,
      tag: 'contradictions',
      timeoutMs: 75_000,
    })
    for (const c of contradictions?.contradictions ?? []) {
      const a = stats[Number(c.a) - 1]
      const b = stats[Number(c.b) - 1]
      if (!a || !b || a.id === b.id) continue
      const note = String(c.note || '').slice(0, 400)
      const row = await db.researchFinding.create({
        data: {
          jobId: ctx.jobId,
          kind: 'contradiction',
          content: `Conflicting figures: ${note}`,
          confidence: 70,
          verification: 'conflicted',
          note: `A: ${a.content.slice(0, 150)} (${a.source?.domain ?? ''}) / B: ${b.content.slice(0, 150)} (${b.source?.domain ?? ''})`,
        },
      })
      ctx.stats.findings++
      await ctx.emit('finding', {
        id: row.id,
        kind: 'contradiction',
        content: row.content,
        verification: 'conflicted',
        note: row.note,
      })
      result.conflicted++
    }
  }

  return result
}
