/* The autonomous research engine - shared types, modes and budgets. */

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

export const RESEARCH_MODES: ResearchMode[] = [
  'quick',
  'deep',
  'expert',
  'market',
  'company',
  'technical',
  'competitive',
  'leads',
]

export const RESEARCH_DEPTHS: ResearchDepth[] = ['fast', 'standard', 'thorough']

export interface ModeBudget {
  /** investigation rounds (search -> read -> coverage check) */
  maxRounds: number
  /** search queries generated for round 1 */
  firstRoundQueries: number
  /** follow-up queries per extra round */
  followUpQueries: number
  /** pages opened and read per round */
  pagesPerRound: number
  /** hard cap on discovered sources for the whole job */
  maxSources: number
  /** how many key claims get cross-verified */
  verifyClaims: number
  /** LLM extraction chunks per page */
  chunksPerPage: number
  /** wall-clock cap for the whole investigation */
  timeCapMs: number
  /** report shape: quick answer / full deep report / expert consulting report */
  report: 'quick' | 'full' | 'expert'
}

/** mode-specific budgets. The counts are CEILINGS for safety, not targets -
 * the coverage judge decides whether another round is justified, and the wall-
 * clock cap is the real governor. Deep and expert run until the evidence holds
 * together, within these bounds. */
const QUICK: Record<ResearchDepth, ModeBudget> = {
  fast: { maxRounds: 1, firstRoundQueries: 4, followUpQueries: 0, pagesPerRound: 4, maxSources: 14, verifyClaims: 2, chunksPerPage: 1, timeCapMs: 4 * 60_000, report: 'quick' },
  standard: { maxRounds: 1, firstRoundQueries: 6, followUpQueries: 0, pagesPerRound: 6, maxSources: 20, verifyClaims: 3, chunksPerPage: 1, timeCapMs: 5 * 60_000, report: 'quick' },
  thorough: { maxRounds: 2, firstRoundQueries: 6, followUpQueries: 4, pagesPerRound: 8, maxSources: 26, verifyClaims: 4, chunksPerPage: 2, timeCapMs: 7 * 60_000, report: 'quick' },
}

const DEEP: Record<ResearchDepth, ModeBudget> = {
  fast: { maxRounds: 3, firstRoundQueries: 6, followUpQueries: 5, pagesPerRound: 6, maxSources: 40, verifyClaims: 6, chunksPerPage: 2, timeCapMs: 10 * 60_000, report: 'full' },
  standard: { maxRounds: 5, firstRoundQueries: 8, followUpQueries: 6, pagesPerRound: 8, maxSources: 60, verifyClaims: 10, chunksPerPage: 3, timeCapMs: 15 * 60_000, report: 'full' },
  thorough: { maxRounds: 8, firstRoundQueries: 10, followUpQueries: 8, pagesPerRound: 10, maxSources: 90, verifyClaims: 14, chunksPerPage: 3, timeCapMs: 24 * 60_000, report: 'full' },
}

/** expert: professional market / technical / business / industry research - the heaviest engine setting */
const EXPERT: Record<ResearchDepth, ModeBudget> = {
  fast: { maxRounds: 4, firstRoundQueries: 8, followUpQueries: 6, pagesPerRound: 8, maxSources: 52, verifyClaims: 10, chunksPerPage: 3, timeCapMs: 14 * 60_000, report: 'expert' },
  standard: { maxRounds: 7, firstRoundQueries: 10, followUpQueries: 8, pagesPerRound: 10, maxSources: 80, verifyClaims: 14, chunksPerPage: 3, timeCapMs: 22 * 60_000, report: 'expert' },
  thorough: { maxRounds: 12, firstRoundQueries: 12, followUpQueries: 10, pagesPerRound: 12, maxSources: 120, verifyClaims: 22, chunksPerPage: 4, timeCapMs: 35 * 60_000, report: 'expert' },
}

/** mode-specific overrides over the deep base */
export const MODE_BUDGETS: Record<ResearchMode, Record<ResearchDepth, ModeBudget>> = {
  quick: QUICK,
  deep: DEEP,
  expert: EXPERT,
  // professional focus areas run at expert grade with their own lens
  market: {
    fast: { ...EXPERT.fast },
    standard: { ...EXPERT.standard },
    thorough: { ...EXPERT.thorough },
  },
  company: {
    fast: { ...EXPERT.fast, firstRoundQueries: 9 },
    standard: { ...EXPERT.standard, firstRoundQueries: 11 },
    thorough: { ...EXPERT.thorough, firstRoundQueries: 13 },
  },
  technical: {
    fast: { ...EXPERT.fast, firstRoundQueries: 9, pagesPerRound: 9 },
    standard: { ...EXPERT.standard, firstRoundQueries: 11, pagesPerRound: 11 },
    thorough: { ...EXPERT.thorough, firstRoundQueries: 13, pagesPerRound: 13 },
  },
  competitive: {
    fast: { ...EXPERT.fast, firstRoundQueries: 9, verifyClaims: 12 },
    standard: { ...EXPERT.standard, firstRoundQueries: 11, verifyClaims: 16 },
    thorough: { ...EXPERT.thorough, firstRoundQueries: 13, verifyClaims: 22 },
  },
  leads: {
    fast: { ...EXPERT.fast, pagesPerRound: 10, verifyClaims: 0, timeCapMs: 12 * 60_000 },
    standard: { ...EXPERT.standard, firstRoundQueries: 11, pagesPerRound: 12, verifyClaims: 0, timeCapMs: 17 * 60_000 },
    thorough: { ...EXPERT.thorough, firstRoundQueries: 13, pagesPerRound: 14, verifyClaims: 0, timeCapMs: 25 * 60_000 },
  },
}

export function isMode(m: unknown): m is ResearchMode {
  return typeof m === 'string' && (RESEARCH_MODES as string[]).includes(m)
}

export function isDepth(d: unknown): d is ResearchDepth {
  return typeof d === 'string' && (RESEARCH_DEPTHS as string[]).includes(d)
}

/* ---------------- understanding & planning ---------------- */

export interface Understanding {
  objective: string
  scope: string
  questions: string[]
  entities: string[]
  timeframe: 'current' | 'recent' | 'historical' | 'any'
  language: string
}

export interface PlannedQuery {
  text: string
  /** where the engine should look: general | news | official | docs | academic | community | data | github */
  category: string
  intent: string
}

export interface ResearchPlan {
  subtopics: string[]
  sourceCategories: string[]
  queries: PlannedQuery[]
}

export interface Coverage {
  sufficient: boolean
  gaps: string[]
  newQueries: PlannedQuery[]
}

/* ---------------- findings & sources ---------------- */

export type FindingKind =
  | 'fact'
  | 'statistic'
  | 'insight'
  | 'risk'
  | 'opportunity'
  | 'contradiction'
  | 'quote'
  | 'entity'

export const FINDING_KINDS: FindingKind[] = [
  'fact',
  'statistic',
  'insight',
  'risk',
  'opportunity',
  'contradiction',
  'quote',
  'entity',
]

export type Verification = 'pending' | 'verified' | 'unverified' | 'conflicted'

/* ---------------- run context ---------------- */

export class CancelledError extends Error {
  constructor() {
    super('research run cancelled')
    this.name = 'CancelledError'
  }
}

export interface RunStats {
  rounds: number
  searches: number
  pagesRead: number
  pagesFailed: number
  sources: number
  findings: number
  llmCalls: number
  retries: number
  promptTokens: number
  completionTokens: number
  startedAt: number
}

export interface EngineCtx {
  jobId: string
  mode: ResearchMode
  depth: ResearchDepth
  budget: ModeBudget
  signal: AbortSignal
  stats: RunStats
  /** emit a real execution event (persisted + streamed live) */
  emit: (type: string, payload: Record<string, unknown>) => Promise<void>
  /** throws CancelledError when the job was cancelled */
  check: () => void
}

export function freshStats(): RunStats {
  return {
    rounds: 0,
    searches: 0,
    pagesRead: 0,
    pagesFailed: 0,
    sources: 0,
    findings: 0,
    llmCalls: 0,
    retries: 0,
    promptTokens: 0,
    completionTokens: 0,
    startedAt: Date.now(),
  }
}
