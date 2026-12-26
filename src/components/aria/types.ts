export interface ConversationSummary {
  id: string
  title: string
  updatedAt: string
  messageCount: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  kind: 'text' | 'task'
  content: string
  createdAt: string
}

export type TaskStatus =
  | 'running'
  | 'awaiting_confirmation'
  | 'pausing'
  | 'paused'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface TaskStepState {
  id: string
  index: number
  description: string
  tool: string | null
  status: string
  output: string | null
  level: number
  dependsOn?: string | null
  attempt?: number
  startedAt?: string | null
  finishedAt?: string | null
}

export interface TaskState {
  id: string
  title: string
  goal: string
  status: TaskStatus
  summary: string | null
  error: string | null
  priority?: number
  conversationId?: string | null
  createdAt: string
  startedAt?: string | null
  endedAt?: string | null
  pausedAt?: string | null
  live?: boolean
  progress?: number
  stepCounts?: { total: number; done: number; failed: number; running: number }
  steps: TaskStepState[]
}

export type VoiceLanguage = 'en' | 'hi' | 'hinglish'
export type VadSensitivityLevel = 'low' | 'medium' | 'high'

export interface VoicePreferences {
  speed: number
  language: VoiceLanguage
  vadSensitivity: VadSensitivityLevel
  /** Mapped energy/speech probability threshold for VAD (0.5..0.95) */
  vadThreshold: number
  pushToTalk: boolean
}

export const VOICE_PREFS_STORAGE_KEY = 'aria.voice.preferences'

export const VAD_LEVEL_THRESHOLD: Record<VadSensitivityLevel, { label: string; threshold: number; db: string }> = {
  low: { label: 'Low', threshold: 0.85, db: '-35 dBFS' },
  medium: { label: 'Medium', threshold: 0.72, db: '-45 dBFS' },
  high: { label: 'High', threshold: 0.55, db: '-55 dBFS' },
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  speed: 1,
  language: 'en',
  vadSensitivity: 'medium',
  vadThreshold: 0.72,
  pushToTalk: false,
}

export interface SettingsState {
  userName: string
  voiceEnabled: boolean
  autoSpeak: boolean
  voice: string
  speechRate: number
  bridgeUrl: string
  bridgeToken: string
  voiceLanguage?: VoiceLanguage
  vadSensitivity?: VadSensitivityLevel
  pushToTalk?: boolean
}

/* ------------------------------- CRM ------------------------------- */

export interface LeadRecord {
  id: string
  name: string
  website: string | null
  domain: string | null
  industry: string | null
  location: string | null
  contactPerson: string | null
  email: string | null
  phone: string | null
  linkedin: string | null
  bookingMethod: string | null
  businessProblem: string | null
  automationOpportunity: string | null
  evidence: string | null
  sourceUrl: string | null
  score: number
  reason: string | null
  status: string
  notes: string | null
  value: number | null
  source: string
  createdAt: string
  updatedAt: string
}

export interface LeadsResponse {
  leads: LeadRecord[]
  total: number
  counts: Record<string, number>
  statuses: string[]
}

/* ----------------------------- Outreach ----------------------------- */

export interface OutreachDraftItem {
  id: string
  leadId: string | null
  leadName: string | null
  channel: string
  subject: string | null
  body: string
  status: string
  sequenceStep: number
  createdAt: string
}

/* ----------------------------- Projects ----------------------------- */

export interface TodoItem {
  id: string
  projectId: string | null
  projectName?: string | null
  title: string
  notes: string | null
  priority: string
  status: string
  dueAt: string | null
  createdAt: string
}

export interface ProjectMilestoneItem {
  id: string
  title: string
  status: 'todo' | 'in_progress' | 'done'
  notes?: string
}

export interface ProjectItem {
  id: string
  name: string
  description: string | null
  status: string
  repoPath?: string | null
  blueprintPath?: string | null
  stack?: string | null
  milestones?: ProjectMilestoneItem[]
  isDefault?: boolean
  createdAt: string
  updatedAt: string
  todos: TodoItem[]
}

/* ----------------------------- Learning ----------------------------- */

export interface QuizQuestion {
  question: string
  choices: string[]
  answerIndex: number
}

export interface LessonItem {
  id: string
  index: number
  title: string
  content: string
  quiz: string | null
  score: number | null
}

export interface LearningTopicItem {
  id: string
  subject: string
  level: string
  status: string
  createdAt: string
  lessons: LessonItem[]
}

/* ---------------------------- Integrations ---------------------------- */

export interface IntegrationItem {
  app: string
  name: string
  category: string
  status: 'connected' | 'not_connected' | 'error'
  capabilities: string[]
  lastSync: string | null
  note: string
}

/* ---------------------------- Automations ---------------------------- */

export interface AutomationItem {
  id: string
  key: string
  name: string
  description: string
  schedule: string
  cron: string | null
  enabled: boolean
  lastRunAt: string | null
}

export interface JobRunItem {
  id: string
  jobKey: string
  name: string
  status: 'running' | 'completed' | 'failed'
  summary: string | null
  durationMs: number | null
  startedAt: string
  finishedAt: string | null
}

export interface SchedulerStatus {
  automations: { key: string; name: string; cron: string | null; enabled: boolean; dueNow: boolean; lastRunAt: string | null }[]
  runs: JobRunItem[]
}

/* ---------------------------- Verification ---------------------------- */

export type EvidenceStatus = 'unverified' | 'verified' | 'failed' | 'stale'

export interface EvidenceItem {
  id: string
  taskId: string | null
  leadId: string | null
  kind: string
  label: string
  content: string
  url: string | null
  status: EvidenceStatus
  confidence: number
  checkNote: string | null
  checkedAt: string | null
  createdAt: string
}

export interface ReceiptCheck {
  name: string
  ok: boolean
  detail: string
}

export interface ReceiptItem {
  id: string
  taskId: string
  taskTitle: string
  status: string
  stepsDone: number
  stepsFailed: number
  evidenceTotal: number
  verifiedCount: number
  unverifiedCount: number
  failedCount: number
  avgConfidence: number
  durationMs: number | null
  checks: ReceiptCheck[] | null
  builtAt: string
}

export interface EvidenceOverview {
  stats: {
    total: number
    verified: number
    unverified: number
    failed: number
    stale: number
    avgConfidence: number
  } | null
  receipts: ReceiptItem[]
  evidence: EvidenceItem[]
}

/* ------------------------------- Nudges ------------------------------- */

export interface NudgeItem {
  id: string
  kind: string
  severity: 'info' | 'attention' | 'urgent'
  title: string
  detail: string | null
  actionView: string | null
  actionLabel: string | null
  leadId: string | null
  taskId: string | null
  createdAt: string
  read: boolean
}

/* ------------------------------- Files ------------------------------- */

export interface FileEntryItem {
  name: string
  path: string
  type: 'file' | 'dir'
  size: number
  modifiedAt: string
  ext: string
}

/* ------------------------------ Analytics ------------------------------ */

export interface AnalyticsData {
  kpis: {
    totalLeads: number
    qualified: number
    won: number
    wonValue: number
    avgScore: number
    openTodos: number
    doneTodos: number
    tasksCompleted: number
    tasksFailed: number
    lessonsCompleted: number
    draftsAwaiting: number
    monthRevenue: number
    monthExpenses: number
    profitThisMonth: number
  }
  pipeline: { status: string; count: number; value: number }[]
  scoreBuckets: { range: string; count: number }[]
  leadsPerDay: { date: string; count: number }[]
  revenueByMonth: { month: string; total: number }[]
  expensesByMonth: { month: string; total: number }[]
  hasData: boolean
}

/* ------------------------------ Dashboard ------------------------------ */

export interface DashboardBriefing {
  latest: {
    id: string
    title: string
    createdAt: string
    kind: 'morning' | 'weekly'
    bullets: string[]
    ariaNote: string | null
  } | null
  builtToday: boolean
  dueNow: boolean
}

export interface DashboardData {
  userName: string
  briefing: DashboardBriefing
  runningTasks: { id: string; title: string; status: string; createdAt: string }[]
  today: {
    dueTodos: { id: string; title: string; dueAt: string | null; priority: string; projectName: string | null }[]
    overdueCount: number
    overdue: { id: string; title: string; dueAt: string | null }[]
    tasksToday: number
    draftsAwaiting: number
    drafts: { id: string; channel: string; leadName: string | null; subject: string | null }[]
  }
  pipeline: { counts: Record<string, number>; total: number; won: number }
  recentLeads: { id: string; name: string; score: number; status: string; industry: string | null }[]
  recentTasks: { id: string; title: string; status: string; summary: string | null; createdAt: string; stepCount: number; doneSteps: number }[]
  recentActivity: { id: string; kind: string; title: string; detail?: string | null; createdAt: string }[]
  recentReports: { id: string; title: string; createdAt: string }[]
  projects: { id: string; name: string; status: string }[]
  lessons: { id: string; title: string; createdAt: string }[]
  monthRevenue: number
}

/* ------------------------------- Memory ------------------------------- */

/** A memory as the client is ever allowed to see it listed: no value, ever.
 *  `value` only appears transiently after an unlock, and it reseals itself. */
export interface MemoryItem {
  id: string
  category: string
  key: string
  value?: string | null
  confidence: number
  source: string
  accessCount: number
  lastAccessedAt: string | null
  updatedAt: string
}

export interface MemoryAuditItem {
  id: string
  action: string
  key: string | null
  detail: string | null
  createdAt: string
}

export interface MemoryListResponse {
  memories: MemoryItem[]
  vault: { passphraseSet: boolean; sealed: boolean }
  audit: MemoryAuditItem[]
}

export interface ReportItem {
  id: string
  title: string
  content: string
  createdAt: string
}

export interface PermissionItem {
  action: string
  name: string
  level: number
  floor: number
  description: string
}

export interface ActivityItem {
  id: string
  kind: string
  title: string
  detail: string | null
  createdAt: string
}

/* ------------------------------- Views ------------------------------- */

export type View =
  | 'home'
  | 'chat'
  | 'work'
  | 'research'
  | 'crm'
  | 'outreach'
  | 'projects'
  | 'learning'
  | 'knowledge'
  | 'tasks'
  | 'files'
  | 'automations'
  | 'verification'
  | 'integrations'
  | 'analytics'
  | 'settings'

export const TERMINAL_TASK_STATUSES: TaskStatus[] = ['completed', 'failed', 'cancelled']

export const LEAD_STATUS_COLORS: Record<string, string> = {
  New: 'bg-muted text-muted-foreground',
  Researching: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  Qualified: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  Contacted: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  Replied: 'bg-rose-500/25 text-rose-600 dark:text-rose-300',
  Interested: 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400',
  'Meeting Scheduled': 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
  'Proposal Sent': 'bg-orange-500/15 text-orange-600 dark:text-orange-400',
  Won: 'bg-emerald-500/25 text-emerald-700 dark:text-emerald-300',
  Lost: 'bg-muted text-muted-foreground/70',
}
