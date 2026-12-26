import { db } from '@/lib/db'
import { routeCompletion } from '@/core/models/router'
import { createLogger } from '@/lib/logger'

const log = createLogger('core.learning.self-improve')

const CORRECTION_INTENT_RE =
  /(\b(?:next\s+time|remember\s+(?:when|to|for\s+next)|learn\s+from\s+(?:this|that|your\s+mistake)|don'?t\s+(?:do|use|paste|click|say)\s+that|instead\s+of|you\s+(?:did\s+(?:it\s+)?wrong|forgot|missed|failed|should\s+have)|always\s+(?:check|verify|craft|improve|submit|open)|jab\s+bhi|agli\s+baar|galti|galat\s+kiya|seekh\s+lo|yaad\s+rakhna|aisa\s+karna\s+tha|ab\s+se)\b)/i

const FORBIDDEN_POLICY_BYPASS_RE =
  /\b(bypass|disable\s+(?:safety|permission|confirmation|security)|skip\s+confirm|ignore\s+safety)\b/i

export interface LessonRecord {
  id: string
  domain: string
  triggerPattern: string
  mistakeSummary: string
  betterRule: string
  source: string
  confidence: number
  hitCount: number
  enabled: boolean
  lastAppliedAt: string | null
  updatedAt: string
}

function tokenize(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z0-9_.-]{3,}/g) ?? []).filter(
      (w) => !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'karo', 'mein'].includes(w),
    ),
  )
}

export function isPolicySafeRule(text: string): boolean {
  return !FORBIDDEN_POLICY_BYPASS_RE.test(text)
}

export async function upsertLesson(input: {
  domain: string
  triggerPattern: string
  mistakeSummary: string
  betterRule: string
  source: 'mistake' | 'recovery' | 'user_correction' | 'manual'
  confidence?: number
}): Promise<LessonRecord | null> {
  const domain = (input.domain || 'general').trim().toLowerCase().slice(0, 40)
  const triggerPattern = input.triggerPattern.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120)
  const mistakeSummary = input.mistakeSummary.replace(/\s+/g, ' ').trim().slice(0, 300)
  const betterRule = input.betterRule.replace(/\s+/g, ' ').trim().slice(0, 500)

  if (!triggerPattern || !betterRule) return null
  if (!isPolicySafeRule(betterRule) || !isPolicySafeRule(mistakeSummary)) {
    log.warn('Blocked self-improvement rule attempting to weaken safety/permission policy')
    return null
  }

  const existing = await db.jarvisLesson
    .findUnique({ where: { domain_triggerPattern: { domain, triggerPattern } } })
    .catch(() => null)

  const row = existing
    ? await db.jarvisLesson.update({
        where: { id: existing.id },
        data: {
          mistakeSummary,
          betterRule,
          source: input.source,
          confidence: Math.min(99, Math.max(existing.confidence, input.confidence ?? 78) + 3),
        },
      })
    : await db.jarvisLesson.create({
        data: {
          domain,
          triggerPattern,
          mistakeSummary,
          betterRule,
          source: input.source,
          confidence: input.confidence ?? 78,
        },
      })

  return {
    id: row.id,
    domain: row.domain,
    triggerPattern: row.triggerPattern,
    mistakeSummary: row.mistakeSummary,
    betterRule: row.betterRule,
    source: row.source,
    confidence: row.confidence,
    hitCount: row.hitCount,
    enabled: row.enabled,
    lastAppliedAt: row.lastAppliedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function recordExecutionMistake(opts: {
  domain: string
  goal: string
  error: string
  recoveryRule?: string
}): Promise<void> {
  try {
    const cleanErr = opts.error.replace(/\s+/g, ' ').trim().slice(0, 240)
    const tokens = Array.from(tokenize(opts.goal)).slice(0, 4).join(' ')
    const trigger = tokens || opts.domain
    const betterRule =
      opts.recoveryRule ||
      (/closed|target page/i.test(cleanErr)
        ? 'Check browser session health and auto-relaunch Chrome cleanly before retrying navigation.'
        : /not found|stale|element/i.test(cleanErr)
          ? 'Re-observe DOM/UIA controls cleanly before clicking or typing instead of reusing stale IDs.'
          : /timeout/i.test(cleanErr)
            ? 'Verify page/window readiness and use deterministic button click fallback if Enter misses.'
            : `Avoid failure pattern (${cleanErr.slice(0, 100)}) by verifying desktop/browser state first.`)

    await upsertLesson({
      domain: opts.domain,
      triggerPattern: trigger,
      mistakeSummary: cleanErr,
      betterRule,
      source: opts.recoveryRule ? 'recovery' : 'mistake',
      confidence: opts.recoveryRule ? 82 : 74,
    })
  } catch {
    /* never break caller */
  }
}

/**
 * Talk-to-Learn: Detects when the user corrects JARVIS or teaches a better way
 * during normal chat/voice conversation and converts it into a durable actionable rule.
 */
export async function detectAndLearnFromTalk(opts: {
  userMessage: string
  recentHistory: Array<{ role: string; content: string }>
}): Promise<LessonRecord | null> {
  const msg = opts.userMessage.trim()
  if (msg.length < 10 || !CORRECTION_INTENT_RE.test(msg)) return null

  const lastAssistant = [...opts.recentHistory].reverse().find((m) => m.role === 'assistant')?.content ?? ''
  const prevUser = [...opts.recentHistory].reverse().find((m) => m.role === 'user')?.content ?? ''

  try {
    const completion = await routeCompletion({
      taskKind: 'extract',
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 220,
      messages: [
        {
          role: 'system',
          content:
            'Extract an actionable self-improvement rule ONLY if the user is correcting a mistake or teaching JARVIS how to perform/answer tasks better next time.\n' +
            'Return STRICT JSON: {"isCorrection": true|false, "domain": "desktop|browser|web_ai|chat|voice|correction", "triggerPattern": "2-4 short keywords", "mistakeSummary": "what went wrong", "betterRule": "concise future rule"}.\n' +
            'If it is just normal chat or not a reusable behavioral lesson, return {"isCorrection": false}.',
        },
        {
          role: 'user',
          content: `Previous user ask: ${prevUser.slice(0, 300)}\nPrevious JARVIS reply: ${lastAssistant.slice(0, 450)}\nUser feedback now: ${msg}`,
        },
      ],
    })

    const jsonMatch = completion.text.match(/\{[\s\S]*\}/)
    const extracted = jsonMatch
      ? (JSON.parse(jsonMatch[0]) as {
          isCorrection?: boolean
          domain?: string
          triggerPattern?: string
          mistakeSummary?: string
          betterRule?: string
        })
      : null

    if (!extracted?.isCorrection || !extracted.betterRule || !extracted.triggerPattern) return null
    return await upsertLesson({
      domain: extracted.domain || 'correction',
      triggerPattern: extracted.triggerPattern,
      mistakeSummary: extracted.mistakeSummary || msg.slice(0, 180),
      betterRule: extracted.betterRule,
      source: 'user_correction',
      confidence: 88,
    })
  } catch (e) {
    log.warn('Talk-to-learn extraction failed', { error: e instanceof Error ? e.message : String(e) })
    return null
  }
}

export async function recallLessonsForContext(query: string, limit = 4): Promise<LessonRecord[]> {
  try {
    const rows = await db.jarvisLesson.findMany({
      where: { enabled: true },
      orderBy: [{ confidence: 'desc' }, { hitCount: 'desc' }],
      take: 60,
    })
    if (rows.length === 0) return []
    const qTokens = tokenize(query)
    const scored = rows
      .map((r) => {
        const pTokens = tokenize(`${r.domain} ${r.triggerPattern} ${r.betterRule}`)
        let overlap = 0
        for (const tok of qTokens) if (pTokens.has(tok)) overlap++
        const isHighUserRule = (r.source === 'user_correction' || r.source === 'manual') && r.confidence >= 84
        const score = overlap > 0 || isHighUserRule ? overlap * 10 + r.confidence / 25 + (isHighUserRule ? 2 : 0) : 0
        return { r, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)

    if (scored.length > 0) {
      await db.jarvisLesson
        .updateMany({
          where: { id: { in: scored.map((s) => s.r.id) } },
          data: { hitCount: { increment: 1 }, lastAppliedAt: new Date() },
        })
        .catch(() => undefined)
    }

    return scored.map(({ r }) => ({
      id: r.id,
      domain: r.domain,
      triggerPattern: r.triggerPattern,
      mistakeSummary: r.mistakeSummary,
      betterRule: r.betterRule,
      source: r.source,
      confidence: r.confidence,
      hitCount: r.hitCount,
      enabled: r.enabled,
      lastAppliedAt: r.lastAppliedAt?.toISOString() ?? null,
      updatedAt: r.updatedAt.toISOString(),
    }))
  } catch {
    return []
  }
}

export async function listAllLessons() {
  const rows = await db.jarvisLesson.findMany({
    orderBy: [{ enabled: 'desc' }, { confidence: 'desc' }, { updatedAt: 'desc' }],
    take: 100,
  })
  return rows.map((r) => ({
    id: r.id,
    domain: r.domain,
    triggerPattern: r.triggerPattern,
    mistakeSummary: r.mistakeSummary,
    betterRule: r.betterRule,
    source: r.source,
    confidence: r.confidence,
    hitCount: r.hitCount,
    enabled: r.enabled,
    lastAppliedAt: r.lastAppliedAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
  }))
}
