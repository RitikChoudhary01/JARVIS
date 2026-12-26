/* The research planner: understands the objective, designs the query plan,
 * and judges coverage after every investigation round (dynamic depth). */

import { db } from '@/lib/db'
import { engineLLMJson } from './providers'
import {
  coverageSystem,
  coverageUser,
  planSystem,
  planUser,
  understandSystem,
  understandUser,
} from './prompts'
import type { Coverage, EngineCtx, PlannedQuery, ResearchMode, ResearchPlan, Understanding } from './types'
import { getResearchInterests } from './interests'

function buildTargetedSubquestions(objective: string, mode: ResearchMode, existing: string[] = []): string[] {
  const cleanObjective = objective.replace(/\s+/g, ' ').trim().slice(0, 180)
  const seen = new Set<string>()
  const out: string[] = []
  const add = (q: string) => {
    const trimmed = q.trim().slice(0, 220)
    if (!trimmed) return
    const key = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }

  for (const q of existing) add(q)

  const templates: string[] =
    mode === 'competitive'
      ? [
          `Who are the primary players, offerings, and positioning in ${cleanObjective}?`,
          `How do pricing, features, and technical capabilities compare across options for ${cleanObjective}?`,
          `What are the measurable strengths, weaknesses, and customer adoption signals for ${cleanObjective}?`,
          `What recent moves, releases, or strategic shifts affect ${cleanObjective}?`,
        ]
      : mode === 'market' || mode === 'leads'
        ? [
            `What is the current market landscape, size, and growth trajectory for ${cleanObjective}?`,
            `Who are the key businesses, segments, and pricing models in ${cleanObjective}?`,
            `What concrete customer pain points, gaps, or adoption drivers exist in ${cleanObjective}?`,
            `What regulatory, operational, or competitive risks shape ${cleanObjective}?`,
          ]
        : mode === 'technical'
          ? [
              `What is the core architecture, specification, and implementation approach for ${cleanObjective}?`,
              `What benchmarks, performance metrics, and constraints are documented for ${cleanObjective}?`,
              `What production trade-offs, failure modes, and limitations exist in ${cleanObjective}?`,
              `What recent releases, versions, or ecosystem updates apply to ${cleanObjective}?`,
            ]
          : [
              `What is the current state, scope, and core landscape of ${cleanObjective}?`,
              `What quantitative data, metrics, and primary evidence exist for ${cleanObjective}?`,
              `Who are the main organizations, technologies, or stakeholders involved in ${cleanObjective}?`,
              `What recent developments, trends, or changes have occurred in ${cleanObjective}?`,
              `What key risks, limitations, or open questions remain around ${cleanObjective}?`,
            ]

  for (const t of templates) {
    if (out.length >= 5) break
    add(t)
  }
  return out.slice(0, 7)
}

export async function understand(
  ctx: EngineCtx,
  objective: string,
  mode: ResearchMode,
): Promise<Understanding> {
  ctx.check()
  await ctx.emit('op', { kind: 'plan', status: 'start', label: 'Decomposing objective into targeted subquestions' })
  const interests = await getResearchInterests()
  const parsed = await engineLLMJson<Understanding>(ctx, {
    system: understandSystem(mode),
    user: understandUser(objective, interests),
    tag: 'understand',
    timeoutMs: 90_000,
  })
  if (parsed && parsed.questions?.length) {
    const rawQuestions = parsed.questions.map((q) => String(q).trim()).filter(Boolean)
    const questions =
      rawQuestions.length >= 3
        ? rawQuestions.slice(0, 7)
        : buildTargetedSubquestions(objective, mode, rawQuestions)
    await ctx.emit('op', {
      kind: 'plan',
      status: 'done',
      label: `Identified ${questions.length} targeted subquestions`,
    })
    return {
      objective: String(parsed.objective || objective).slice(0, 400),
      scope: String(parsed.scope || '').slice(0, 400),
      questions,
      entities: (parsed.entities ?? []).slice(0, 12).map((e) => String(e).slice(0, 80)),
      timeframe: (['current', 'recent', 'historical', 'any'] as const).includes(parsed.timeframe)
        ? parsed.timeframe
        : 'current',
      language: String(parsed.language || 'en').slice(0, 20),
    }
  }
  // honest fallback: generate 3-5 targeted subquestions even if LLM parsing fails
  const fallbackQuestions = buildTargetedSubquestions(objective, mode)
  await ctx.emit('op', {
    kind: 'plan',
    status: 'done',
    label: `Prepared ${fallbackQuestions.length} fallback subquestions`,
  })
  return {
    objective,
    scope: '',
    questions: fallbackQuestions,
    entities: [],
    timeframe: 'current',
    language: 'en',
  }
}

export async function plan(ctx: EngineCtx, u: Understanding, mode: ResearchMode, queryCount: number): Promise<ResearchPlan> {
  ctx.check()
  const targetCount = Math.max(queryCount, Math.min(u.questions.length, 7), 3)
  const parsed = await engineLLMJson<ResearchPlan>(ctx, {
    system: planSystem(mode),
    user: planUser({
      objective: u.objective,
      questions: u.questions,
      entities: u.entities,
      timeframe: u.timeframe,
      queryCount: targetCount,
    }),
    tag: 'plan',
    timeoutMs: 90_000,
  })
  const queries = normalizeQueries(parsed?.queries, targetCount)
  // Ensure at least 3 targeted queries by backfilling from subquestions if LLM returned too few
  if (queries.length < 3) {
    const seen = new Set(queries.map((q) => q.text.toLowerCase()))
    for (const q of u.questions) {
      if (queries.length >= targetCount) break
      const text = q.slice(0, 160)
      if (!seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase())
        queries.push({ text, category: 'general', intent: 'answer targeted subquestion' })
      }
    }
  }
  if (queries.length > 0) {
    return {
      subtopics: (parsed?.subtopics ?? u.questions).slice(0, 10).map((s) => String(s).slice(0, 140)),
      sourceCategories: (parsed?.sourceCategories ?? ['official', 'news', 'docs']).slice(0, 8).map((s) => String(s).slice(0, 30)),
      queries,
    }
  }
  // deterministic fallback so the investigation still runs
  return {
    subtopics: u.questions,
    sourceCategories: ['official', 'news', 'docs'],
    queries: u.questions.slice(0, targetCount).map((q) => ({
      text: q.slice(0, 160),
      category: 'general',
      intent: 'answer the research question directly',
    })),
  }
}

export async function coverage(
  ctx: EngineCtx,
  u: Understanding,
  round: number,
  maxRounds: number,
  queryCount: number,
): Promise<Coverage> {
  const findings = await db.researchFinding.findMany({
    where: { jobId: ctx.jobId },
    orderBy: { createdAt: 'desc' },
    take: 60,
    select: { kind: true, content: true, verification: true, note: true },
  })
  const sources = await db.researchSource.findMany({
    where: { jobId: ctx.jobId, status: 'read' },
    orderBy: { reliabilityScore: 'desc' },
    take: 30,
    select: { title: true, domain: true, category: true },
  })
  // unresolved discrepancies the next round should attack head-on
  const contradictions = findings
    .filter((f) => f.kind === 'contradiction' || f.verification === 'conflicted')
    .slice(0, 6)
    .map((f) => f.content.slice(0, 200))
  const parsed = await engineLLMJson<Coverage>(ctx, {
    system: coverageSystem(),
    user: coverageUser({
      objective: u.objective,
      questions: u.questions,
      findings: findings.map((f) => ({ kind: f.kind, content: f.content.slice(0, 200) })),
      sources: sources.map((s) => ({ title: s.title.slice(0, 100), domain: s.domain, category: s.category })),
      round,
      maxRounds,
      contradictions,
    }),
    tag: 'coverage',
    timeoutMs: 75_000,
  })
  const sufficient = Boolean(parsed?.sufficient)
  const gaps = (parsed?.gaps ?? []).slice(0, 6).map((g) => String(g).slice(0, 200))
  let newQueries = normalizeQueries(parsed?.newQueries, queryCount)
  if (round >= maxRounds) newQueries = [] // last round: the caller stops regardless
  return { sufficient, gaps, newQueries }
}

function normalizeQueries(raw: unknown, cap: number): PlannedQuery[] {
  const list: PlannedQuery[] = []
  if (Array.isArray(raw)) {
    for (const q of raw) {
      if (typeof q === 'string') {
        if (q.trim()) list.push({ text: q.trim().slice(0, 180), category: 'general', intent: '' })
      } else if (q && typeof q === 'object') {
        const text = String((q as Record<string, unknown>).text || (q as Record<string, unknown>).query || '').trim()
        if (text) {
          list.push({
            text: text.slice(0, 180),
            category: String((q as Record<string, unknown>).category || 'general').slice(0, 20),
            intent: String((q as Record<string, unknown>).intent || '').slice(0, 140),
          })
        }
      }
      if (list.length >= cap) break
    }
  }
  return list
}
