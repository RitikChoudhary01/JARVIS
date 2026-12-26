/* The run model: how a snapshot and the live event stream fold into one
 * client-side picture of a research run. Snapshots are authoritative
 * (they replace the model wholesale); live events are applied incrementally
 * so the workspace moves the moment she does. */

import {
  pBool,
  pNum,
  pStr,
  STAGE_ORDER,
  type FeedEvent,
  type ResearchFinding,
  type ResearchSnapshot,
  type ResearchSource,
  type ResearchStage,
  type RunModel,
} from './types'

/** the events that mean a run has ended - the stream closes after them */
export function isTerminalEvent(ev: FeedEvent): boolean {
  if (ev.type === 'done' || ev.type === 'cancelled') return true
  if (ev.type === 'error' && pBool(ev.payload, 'fatal') === true) return true
  return false
}

/** a snapshot is the truth of record - take it wholesale */
export function snapshotToModel(snap: ResearchSnapshot): RunModel {
  return {
    job: snap.job,
    sources: Array.isArray(snap.sources) ? snap.sources : [],
    findings: Array.isArray(snap.findings) ? snap.findings : [],
    notes: Array.isArray(snap.notes) ? snap.notes : [],
  }
}

/** fold one live event into the model (immutably) */
export function applyEvent(model: RunModel, ev: FeedEvent): RunModel {
  const p = ev.payload ?? {}
  switch (ev.type) {
    case 'stage': {
      const key = pStr(p, 'key')
      if (key && pStr(p, 'status') === 'start' && STAGE_ORDER.includes(key as ResearchStage)) {
        return { ...model, job: { ...model.job, stage: key } }
      }
      return model
    }

    case 'source': {
      const id = pStr(p, 'id')
      const url = pStr(p, 'url')
      let touched = false
      const sources = model.sources.map((s) => {
        if (id && s.id === id) {
          touched = true
          return mergeSource(s, p)
        }
        if (!id && url && s.url === url) {
          touched = true
          return mergeSource(s, p)
        }
        return s
      })
      if (!touched) sources.push(sourceFromEvent(p, ev))
      return { ...model, sources }
    }

    case 'findings': {
      const rows = Array.isArray(p.findings) ? p.findings : []
      const round = pNum(p, 'round') ?? 0
      const findings = [...model.findings]
      for (const r of rows) {
        if (!r || typeof r !== 'object') continue
        const o = r as Record<string, unknown>
        findings.push({
          id: `ev-${ev.seq}-${findings.length}`,
          sourceId: typeof o.sourceId === 'string' ? o.sourceId : null,
          kind: typeof o.kind === 'string' ? o.kind : 'fact',
          content: typeof o.content === 'string' ? o.content : '',
          quote: typeof o.quote === 'string' ? o.quote : null,
          dateAttributed: typeof o.date === 'string' ? o.date : null,
          confidence: typeof o.confidence === 'number' ? o.confidence : 60,
          verification: typeof o.verification === 'string' ? o.verification : 'pending',
          note: null,
          round,
          createdAt: ev.at,
        })
      }
      return { ...model, findings }
    }

    case 'finding': {
      const id = pStr(p, 'id')
      const exists = id ? model.findings.some((f) => f.id === id) : false
      const row: ResearchFinding = {
        id: id ?? `ev-${ev.seq}`,
        sourceId: null,
        kind: pStr(p, 'kind') ?? 'fact',
        content: pStr(p, 'content') ?? '',
        quote: null,
        dateAttributed: null,
        confidence: pNum(p, 'confidence') ?? 70,
        verification: 'pending',
        note: pStr(p, 'note') ?? null,
        round: pNum(p, 'round') ?? 0,
        createdAt: ev.at,
      }
      if (!row.content) return model
      if (id && exists) {
        return { ...model, findings: model.findings.map((f) => (f.id === id ? { ...f, ...row } : f)) }
      }
      if (!exists) return { ...model, findings: [...model.findings, row] }
      return model
    }

    case 'verification': {
      const fid = pStr(p, 'findingId')
      const content = pStr(p, 'content')
      const verdict = pStr(p, 'verdict') ?? 'unverified'
      const note = pStr(p, 'note')
      const url = pStr(p, 'url')
      const findings = model.findings.map((f) => {
        const hit = (fid && f.id === fid) || (content !== undefined && f.content === content)
        if (!hit) return f
        const mergedNote = [note, url ? `Verified against: ${url}` : null].filter(Boolean).join(' ')
        return { ...f, verification: verdict, note: mergedNote || f.note }
      })
      return { ...model, findings }
    }

    case 'stats': {
      const stats: Record<string, number> = {}
      for (const [k, v] of Object.entries(p)) {
        if (typeof v === 'number' && Number.isFinite(v)) stats[k] = v
      }
      return { ...model, job: { ...model.job, stats: { ...model.job.stats, ...stats } } }
    }

    case 'done': {
      const status = pStr(p, 'status')
      if (status !== 'completed' && status !== 'failed') return model
      return {
        ...model,
        job: {
          ...model.job,
          status,
          stage: status === 'completed' ? 'done' : model.job.stage,
          endedAt: ev.at,
        },
      }
    }

    case 'cancelled': {
      return {
        ...model,
        job: { ...model.job, status: 'cancelled', stage: 'cancelled', endedAt: ev.at },
      }
    }

    case 'error': {
      if (pBool(p, 'fatal') === true) {
        const message = pStr(p, 'message')
        return { ...model, job: { ...model.job, status: 'failed', error: message ?? model.job.error } }
      }
      return model
    }

    default:
      return model
  }
}

/* ------------------------------ source helpers ------------------------------ */

function mergeSource(s: ResearchSource, p: Record<string, unknown>): ResearchSource {
  const next: ResearchSource = { ...s }
  const status = pStr(p, 'status')
  if (status) next.status = status
  const title = pStr(p, 'title')
  if (title) next.title = title
  const domain = pStr(p, 'domain')
  if (domain) next.domain = domain
  const category = pStr(p, 'category')
  if (category) next.category = category
  const reliability = pStr(p, 'reliability')
  if (reliability) next.reliability = reliability
  const publishedDate = pStr(p, 'publishedDate')
  if (publishedDate) next.publishedDate = publishedDate
  const relevance = pNum(p, 'relevance')
  if (relevance !== undefined) next.relevance = relevance
  const summary = pStr(p, 'summary')
  if (summary) next.summary = summary
  const saved = pBool(p, 'saved')
  if (saved !== undefined) next.saved = saved
  return next
}

function sourceFromEvent(p: Record<string, unknown>, ev: FeedEvent): ResearchSource {
  return {
    id: pStr(p, 'id') ?? `ev-${ev.seq}`,
    title: pStr(p, 'title') ?? pStr(p, 'url') ?? 'untitled page',
    url: pStr(p, 'url') ?? '',
    domain: pStr(p, 'domain') ?? '',
    category: pStr(p, 'category') ?? 'web',
    publishedDate: pStr(p, 'publishedDate') ?? null,
    accessedAt: ev.at,
    reliability: pStr(p, 'reliability') ?? 'C',
    reliabilityScore: 0,
    relevance: pNum(p, 'relevance') ?? 0,
    status: pStr(p, 'status') ?? 'discovered',
    summary: pStr(p, 'summary') ?? null,
    saved: false,
    origin: pStr(p, 'origin') ?? 'search',
    round: pNum(p, 'round') ?? 0,
  }
}
