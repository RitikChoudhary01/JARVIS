/* The analysis agent: synthesizes verified findings into evidence-backed
 * analytical conclusions, and persists them as first-class findings. */

import { db } from '@/lib/db'
import { engineLLMJson } from './providers'
import { analysisSystem, analysisUser } from './prompts'
import { citedSources } from './investigator'
import { type EngineCtx, type ResearchMode, type Understanding, type FindingKind } from './types'

export interface AnalysisOutcome {
  insights: number
  opportunities: number
  risks: number
  confidence: string
  gaps: string[]
}

interface CitedItem {
  content: string
  sourceIds?: string[]
  strength?: string
}

interface AnalysisShape {
  patterns?: string[]
  insights?: CitedItem[]
  opportunities?: CitedItem[]
  risks?: CitedItem[]
  competitors?: {
    name?: string
    strengths?: string
    weaknesses?: string
    pricing?: string
    positioning?: string
    sourceIds?: string[]
  }[]
  marketFigures?: { label?: string; value?: string; sourceIds?: string[] }[]
  confidence?: { level?: string; statement?: string }
  gaps?: string[]
}

export async function runAnalysis(
  ctx: EngineCtx,
  u: Understanding,
  mode: ResearchMode,
): Promise<{ outcome: AnalysisOutcome; raw: AnalysisShape }> {
  ctx.check()
  await ctx.emit('op', { kind: 'analyze', status: 'start', label: 'Synthesizing findings with source attribution' })

  const sources = await citedSources(ctx.jobId)
  const sourceByTag = new Map(sources.map((s) => [`S${s.n}`, s]))
  const findings = await db.researchFinding.findMany({
    where: { jobId: ctx.jobId, kind: { in: ['fact', 'statistic', 'quote', 'entity', 'contradiction'] } },
    include: { source: true },
    orderBy: { confidence: 'desc' },
    take: 90,
  })
  const byId = new Map(sources.map((s) => [s.id, s.n]))
  const numbered = findings.map((f, i) => ({
    n: i + 1,
    kind: f.kind,
    content: f.content.slice(0, 240),
    verification: f.verification,
    source: f.source?.title ?? '',
    sourceN: f.sourceId ? byId.get(f.sourceId) ?? 0 : 0,
    date: f.dateAttributed ?? '',
  }))

  const raw = await engineLLMJson<AnalysisShape>(ctx, {
    system: analysisSystem(mode),
    user: analysisUser({
      objective: u.objective,
      questions: u.questions,
      findings: numbered,
      sources: sources.map((s) => ({
        n: s.n,
        title: s.title.slice(0, 100),
        domain: s.domain,
        category: s.category,
        reliability: s.reliability,
        publishedDate: s.publishedDate ?? '',
      })),
    }),
    deep: true,
    tag: 'analysis',
    timeoutMs: 180_000,
  })

  ctx.check()
  const outcome: AnalysisOutcome = { insights: 0, opportunities: 0, risks: 0, confidence: 'medium', gaps: [] }

  const normalizeSourceTags = (rawIds: unknown, content: string): string[] => {
    const out: string[] = []
    const seen = new Set<string>()
    const add = (val: string) => {
      const m = val.trim().toUpperCase().match(/S?(\d+)/)
      if (!m) return
      const tag = `S${m[1]}`
      if (sourceByTag.has(tag) && !seen.has(tag)) {
        seen.add(tag)
        out.push(tag)
      }
    }
    if (Array.isArray(rawIds)) {
      for (const id of rawIds) add(String(id))
    }
    // Also pick up inline [S#] citations inside the item's text
    for (const match of content.matchAll(/\[?S(\d+)\]?/gi)) {
      add(`S${match[1]}`)
    }
    return out.slice(0, 6)
  }

  const persist = async (kind: FindingKind, item: CitedItem) => {
    const content = String(item.content || '').slice(0, 500)
    if (!content) return
    const citedTags = normalizeSourceTags(item.sourceIds, content)
    const citedSourcesList = citedTags
      .map((tag) => ({ tag, src: sourceByTag.get(tag)! }))
      .filter((x) => Boolean(x.src))

    const primarySourceId = citedSourcesList[0]?.src.id ?? null
    const attributionNote = citedSourcesList.length
      ? `Sources: ${citedSourcesList.map((x) => `[${x.tag}] ${x.src.domain} (${x.src.url})`).join('; ')}`.slice(0, 500)
      : 'Attribution: synthesized across collected dossier findings'

    const row = await db.researchFinding.create({
      data: {
        jobId: ctx.jobId,
        sourceId: primarySourceId,
        kind,
        content,
        confidence: item.strength === 'high' ? 85 : item.strength === 'low' ? 55 : 70,
        verification: citedSourcesList.length >= 2 ? 'verified' : 'pending',
        note: attributionNote,
      },
    })
    ctx.stats.findings++
    await ctx.emit('finding', {
      id: row.id,
      kind,
      content,
      confidence: row.confidence,
      note: row.note,
      sources: citedSourcesList.map((x) => ({ n: x.src.n, domain: x.src.domain, url: x.src.url })),
    })
    return row
  }

  for (const item of (raw?.insights ?? []).slice(0, 8)) {
    await persist('insight', item)
    outcome.insights++
  }
  for (const item of (raw?.opportunities ?? []).slice(0, 8)) {
    await persist('opportunity', item)
    outcome.opportunities++
  }
  for (const item of (raw?.risks ?? []).slice(0, 8)) {
    await persist('risk', item)
    outcome.risks++
  }
  if (raw?.confidence?.level) {
    outcome.confidence = String(raw.confidence.level).slice(0, 20)
    await db.researchJob.update({
      where: { id: ctx.jobId },
      data: { summary: String(raw.confidence.statement || '').slice(0, 300) || undefined },
    })
  }
  outcome.gaps = (raw?.gaps ?? []).slice(0, 6).map((g) => String(g).slice(0, 200))

  await ctx.emit('op', {
    kind: 'analyze',
    status: 'done',
    label: `Synthesized ${outcome.insights} insights, ${outcome.opportunities} opportunities, ${outcome.risks} risks`,
  })

  return { outcome, raw: raw ?? {} }
}

/** re-fetch the persisted analysis-level findings for the report stage */
export async function analysisFindings(jobId: string) {
  const rows = await db.researchFinding.findMany({
    where: { jobId, kind: { in: ['insight', 'opportunity', 'risk'] } },
    orderBy: { createdAt: 'asc' },
  })
  return rows.map((r) => ({ kind: r.kind, content: r.content, note: r.note }))
}
