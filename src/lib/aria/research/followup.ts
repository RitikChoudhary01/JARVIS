/* Follow-up questions about a completed research report - answered strictly
 * from what the research actually found. */

import { db } from '@/lib/db'
import { routerChat } from '../router'
import { followUpSystem, followUpUser } from './prompts'

export async function answerFollowUp(jobId: string, question: string): Promise<string> {
  const job = await db.researchJob.findUnique({ where: { id: jobId } })
  if (!job) return "That research run is gone - I can't answer follow-ups about it anymore."
  if (job.status !== 'completed' || !job.reportMd) {
    return "This run hasn't finished yet - ask me again once the report is ready."
  }

  const [findings, sources] = await Promise.all([
    db.researchFinding.findMany({
      where: { jobId },
      orderBy: { confidence: 'desc' },
      take: 60,
      include: { source: true },
    }),
    db.researchSource.findMany({
      where: { jobId, status: 'read' },
      orderBy: [{ reliabilityScore: 'desc' }, { relevance: 'desc' }],
      take: 30,
    }),
  ])
  const sourceIndex = new Map(sources.map((s, idx) => [s.id, idx + 1]))
  const digest = [
    ...findings.map((f) => {
      const sNum = f.sourceId ? sourceIndex.get(f.sourceId) : undefined
      return `- [${f.kind}] ${f.content}${sNum ? ` [S${sNum}]` : ''}${f.source?.url ? ` (${f.source.url})` : ''}`
    }),
    '',
    'SOURCES:',
    ...sources.map((s, idx) => `S${idx + 1}. ${s.title} — ${s.url}`),
  ].join('\n')

  try {
    const answer = await routerChat(
      followUpSystem(),
      followUpUser(question, job.reportMd.slice(0, 14000), digest.slice(0, 6000)),
      { taskKind: 'summarize', maxTokens: 1400, tag: 'research-followup' },
    )
    return answer.trim() || 'I went quiet on that one for a second - ask me again.'
  } catch {
    return 'I lost my thread on that follow-up - give me one more try.'
  }
}
