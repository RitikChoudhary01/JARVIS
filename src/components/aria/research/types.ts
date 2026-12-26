/* The research lab - shared client-side types, vocabularies and small pure
 * helpers. Everything here mirrors what the /api/research endpoints actually
 * return; the components stay declarative and honest on top of it. */

export type ResearchMode =
  | 'quick'
  | 'deep'
  | 'expert'
  | 'market'
  | 'company'
  | 'technical'
  | 'competitive'
  | 'leads'

export type ResearchDepth = 'fast' | 'standard' | 'thorough'

export type ResearchStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export type ResearchStage =
  | 'understand'
  | 'plan'
  | 'search'
  | 'investigate'
  | 'verify'
  | 'analyze'
  | 'report'
  | 'done'
  | 'cancelled'

export const STAGE_ORDER: ResearchStage[] = [
  'understand',
  'plan',
  'search',
  'investigate',
  'verify',
  'analyze',
  'report',
  'done',
]

export const LIVE_STATUSES: ResearchStatus[] = ['queued', 'running']
export const TERMINAL_STATUSES: ResearchStatus[] = ['completed', 'failed', 'cancelled']

export const RESEARCH_MODES: { key: ResearchMode; label: string; blurb: string }[] = [
  { key: 'quick', label: 'Quick', blurb: 'A fast, focused answer with citations.' },
  { key: 'deep', label: 'Deep', blurb: 'A full multi-step investigation.' },
  { key: 'expert', label: 'Expert', blurb: 'Professional-grade research with primary sources, analysis and recommendations.' },
  { key: 'market', label: 'Market', blurb: 'Expert-grade market research: size, growth, players, pricing.' },
  { key: 'company', label: 'Company', blurb: 'Expert-grade intelligence on named companies.' },
  { key: 'technical', label: 'Technical', blurb: 'Expert-grade technical research - docs-first, GitHub, benchmarks, pricing.' },
  { key: 'competitive', label: 'Competitive', blurb: 'Expert-grade head-to-head comparison with sources.' },
  { key: 'leads', label: 'Leads', blurb: 'Find real businesses, qualify them with evidence, save to CRM.' },
]

/* the three research modes she offers - Quick for simple questions, Deep for
 * full investigations, Expert for professional/industry/technical research */
export const PRIMARY_MODES: { key: 'quick' | 'deep' | 'expert'; label: string; blurb: string }[] = [
  {
    key: 'quick',
    label: 'Quick',
    blurb: 'A concise but complete answer, with citations. For simple questions.',
  },
  {
    key: 'deep',
    label: 'Deep',
    blurb: 'The full investigation: plans the questions, searches, opens and reads pages, cross-checks key claims, files a comprehensive report.',
  },
  {
    key: 'expert',
    label: 'Expert',
    blurb: 'Professional-grade research: primary-source investigation, industry and competitive analysis, the numbers that actually exist, strategic implications and recommendations.',
  },
]

/** expert focus lenses - all run at expert grade, each with its own eye */
export const EXPERT_FOCUS: { key: ResearchMode; label: string; blurb: string }[] = [
  { key: 'expert', label: 'General', blurb: 'Professional-grade research with primary sources, analysis and recommendations.' },
  { key: 'market', label: 'Market', blurb: 'Expert-grade market research: size, growth, players, pricing.' },
  { key: 'company', label: 'Company', blurb: 'Expert-grade intelligence on named companies.' },
  { key: 'technical', label: 'Technical', blurb: 'Expert-grade technical research - docs-first, GitHub, benchmarks, pricing.' },
  { key: 'competitive', label: 'Competitive', blurb: 'Expert-grade head-to-head comparison with sources.' },
  { key: 'leads', label: 'Find businesses', blurb: 'Find real businesses, qualify them with evidence, save to CRM.' },
]

export const EXPERT_FAMILY: ResearchMode[] = ['expert', 'market', 'company', 'technical', 'competitive', 'leads']

export const RESEARCH_DEPTHS: { key: ResearchDepth; label: string; blurb: string }[] = [
  { key: 'fast', label: 'Fast', blurb: 'One pass through the web - a quick answer.' },
  { key: 'standard', label: 'Standard', blurb: 'Her usual depth - a couple of investigation rounds.' },
  { key: 'thorough', label: 'Thorough', blurb: 'She keeps digging until it holds together.' },
]

export const EXAMPLE_OBJECTIVES: string[] = [
  'Research the current AI industry in India in detail',
  'Compare OpenAI, Google Gemini and Anthropic Claude',
  'AI applications in electric vehicle battery management systems',
  'Find 20 AI automation companies in India',
]

/* ------------------------------- records ------------------------------- */

/** one row of the history list (GET /api/research) */
export interface ResearchJobSummary {
  id: string
  title: string
  objective: string
  mode: ResearchMode
  depth: ResearchDepth
  status: ResearchStatus
  stage: string
  summary: string | null
  error: string | null
  createdAt: string
  startedAt: string | null
  endedAt: string | null
  sources: number
  findings: number
  hasReport: boolean
  stats: Record<string, number>
}

/** the full job record inside a snapshot (GET /api/research/{id}) */
export interface ResearchJob {
  id: string
  title: string
  objective: string
  mode: ResearchMode
  depth: ResearchDepth
  status: ResearchStatus
  stage: string
  plan: unknown
  summary: string | null
  reportMd: string | null
  error: string | null
  createdAt: string
  startedAt: string | null
  endedAt: string | null
  stats: Record<string, number>
  live: boolean
}

export interface ResearchSource {
  id: string
  title: string
  url: string
  domain: string
  category: string
  publishedDate: string | null
  accessedAt: string
  reliability: string
  reliabilityScore: number
  relevance: number
  status: string
  summary: string | null
  saved: boolean
  origin: string
  round: number
}

export interface ResearchFinding {
  id: string
  sourceId: string | null
  kind: string
  content: string
  quote: string | null
  dateAttributed: string | null
  confidence: number
  verification: string
  note: string | null
  round: number
  createdAt: string
}

export interface ResearchNote {
  id: string
  role: 'user' | 'aria'
  content: string
  createdAt: string
}

/** one real execution event off the wire */
export interface FeedEvent {
  seq: number
  type: string
  payload: Record<string, unknown>
  at: string
}

export interface ResearchSnapshot {
  job: ResearchJob
  sources: ResearchSource[]
  findings: ResearchFinding[]
  notes: ResearchNote[]
  events: FeedEvent[]
}

/** the client-side picture of one run, kept in step with the events */
export interface RunModel {
  job: ResearchJob
  sources: ResearchSource[]
  findings: ResearchFinding[]
  notes: ResearchNote[]
}

/* ------------------------- payload accessors ------------------------- */

export function pStr(p: Record<string, unknown>, k: string): string | undefined {
  const v = p[k]
  return typeof v === 'string' && v ? v : undefined
}

export function pNum(p: Record<string, unknown>, k: string): number | undefined {
  const v = p[k]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

export function pBool(p: Record<string, unknown>, k: string): boolean | undefined {
  const v = p[k]
  return typeof v === 'boolean' ? v : undefined
}

export function pStrArr(p: Record<string, unknown>, k: string): string[] | undefined {
  const v = p[k]
  if (!Array.isArray(v)) return undefined
  const out = v.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
  return out.length ? out : undefined
}

/* ------------------------------ formatting ------------------------------ */

export function relTime(iso: string | null): string {
  if (!iso) return 'not yet'
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function fmtDate(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.length <= 16 ? iso : ''
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(
    undefined,
    sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
  )
}

export function fmtClock(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? '--:--:--'
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '-'
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rs = s % 60
  if (m < 60) return `${m}m ${rs.toString().padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}h ${(m % 60).toString().padStart(2, '0')}m`
}

export function slugTitle(s: string): string {
  return (
    s
      .replace(/[^\w-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'aria-research'
  )
}

export function domainOfUrl(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

/* ------------------------------- the plan ------------------------------- */

export interface PlanBrief {
  questions: string[]
  entities: string[]
  subtopics: string[]
  sourceCategories: string[]
  timeframe: string | null
}

/** the JSON blob stored on the job as `plan`, read defensively */
export function parseBrief(plan: unknown): PlanBrief | null {
  if (!plan || typeof plan !== 'object') return null
  const p = plan as Record<string, unknown>
  const u = p.understanding && typeof p.understanding === 'object' ? (p.understanding as Record<string, unknown>) : {}
  const brief: PlanBrief = {
    questions: arrOfStrings(u.questions),
    entities: arrOfStrings(u.entities),
    subtopics: arrOfStrings(p.subtopics),
    sourceCategories: arrOfStrings(p.sourceCategories),
    timeframe: typeof u.timeframe === 'string' ? u.timeframe : null,
  }
  const empty =
    !brief.questions.length &&
    !brief.entities.length &&
    !brief.subtopics.length &&
    !brief.sourceCategories.length
  return empty ? null : brief
}

function arrOfStrings(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 14)
}

/* ---------------------------- color vocabularies ---------------------------- */

export const RELIABILITY_COLORS: Record<string, string> = {
  A: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  B: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  C: 'bg-muted text-muted-foreground',
  D: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
}

export const VERIFICATION_COLORS: Record<string, string> = {
  verified: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  unverified: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  conflicted: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  pending: 'bg-muted text-muted-foreground',
}

export const FINDING_KIND_COLORS: Record<string, string> = {
  fact: 'bg-muted text-muted-foreground',
  statistic: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  insight: 'bg-primary/15 text-primary',
  risk: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  opportunity: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  contradiction: 'bg-orange-500/15 text-orange-600 dark:text-orange-400',
  quote: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  entity: 'bg-muted text-muted-foreground',
}

export const JOB_STATUS_DOT: Record<string, string> = {
  queued: 'bg-primary/60',
  running: 'bg-primary',
  completed: 'bg-emerald-500',
  failed: 'bg-rose-500',
  cancelled: 'bg-muted-foreground/40',
}

export const SOURCE_STATUS_LABEL: Record<string, string> = {
  discovered: 'found',
  reading: 'reading',
  read: 'read',
  failed: 'unreadable',
  skipped: 'skipped',
}
