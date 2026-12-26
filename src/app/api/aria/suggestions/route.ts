import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getSettings } from '@/lib/aria/settings'
import { llmChat } from '@/lib/aria/azure'
import { extractJson } from '@/lib/aria/json'

export const dynamic = 'force-dynamic'

/** in-memory cache so her ideas don't recompute on every visit */
let cached: { at: number; lines: string[] } | null = null
const CACHE_MS = 8 * 60 * 1000

const FALLBACK = [
  'Kya chal raha hai? Bas baat kar lete hain',
  'Need help finding new leads today?',
  'Koi kaam atka hai kya? Saath mein nipta dete hain',
  'Tell me what is on your mind right now',
]

export async function GET() {
  try {
    if (cached && Date.now() - cached.at < CACHE_MS) {
      return NextResponse.json({ suggestions: cached.lines })
    }

    const settings = await getSettings()

    const [leadCount, openTodos, draftsWaiting, runningTasks, activeProj] = await Promise.all([
      db.lead.count().catch(() => 0),
      db.todo.count({ where: { status: { not: 'done' } } }).catch(() => 0),
      db.outreachDraft.count({ where: { status: 'awaiting_approval' } }).catch(() => 0),
      db.task.count({ where: { status: { in: ['running', 'awaiting_confirmation'] } } }).catch(() => 0),
      db.project.findFirst({ where: { isDefault: true }, select: { name: true, stack: true } }).catch(() => null),
    ])

    const name = settings.userName || 'Sir'

    const system = `You are Aria — a calm, razor-sharp JARVIS-style personal intelligence addressing ${name}.
Write 4 concise, crisp conversation/action starters (5-14 words each):
- poised, observant, slightly witty or strategically curious
- grounded in real non-zero context below when useful
- never mention time of day, lunch/dinner, wrap-ups, AI plumbing, or emoji
Return ONLY a JSON array of 4 strings.`

    const user = `Real context: ${activeProj ? `active project "${activeProj.name}" (${activeProj.stack || 'software'}), ` : ''}${leadCount} saved leads, ${openTodos} open todos, ${draftsWaiting} drafts pending, ${runningTasks} running tasks.
Write 4 sharp starters now.`

    const raw = await llmChat(system, user, { maxTokens: 500, temperature: 0.72, presencePenalty: 0.35 })
    const parsed = extractJson<string[]>(raw)
    const lines = (Array.isArray(parsed) ? parsed : [])
      .map((s) => String(s).trim())
      .filter((s) => s.length > 8 && s.length < 140 && !/wrap[\s-]?up/i.test(s))
      .slice(0, 4)

    const finalLines = lines.length >= 3 ? lines : FALLBACK
    cached = { at: Date.now(), lines: finalLines }
    return NextResponse.json({ suggestions: finalLines })
  } catch (e) {
    console.error('[api/aria/suggestions]', e)
    return NextResponse.json({ suggestions: FALLBACK })
  }
}
