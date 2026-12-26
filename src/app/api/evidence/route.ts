import { NextRequest, NextResponse } from 'next/server'
import { getEvidenceOverview, verifyEvidenceBatch, markStaleEvidence, backfillReceipts } from '@/lib/aria/evidence'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** GET - the verification overview: stats, run receipts, evidence rows. */
export async function GET() {
  try {
    const overview = await getEvidenceOverview()
    return NextResponse.json({
      stats: overview.stats,
      receipts: overview.receipts.map((r) => ({
        id: r.id,
        taskId: r.taskId,
        taskTitle: r.taskTitle,
        status: r.status,
        stepsDone: r.stepsDone,
        stepsFailed: r.stepsFailed,
        evidenceTotal: r.evidenceTotal,
        verifiedCount: r.verifiedCount,
        unverifiedCount: r.unverifiedCount,
        failedCount: r.failedCount,
        avgConfidence: r.avgConfidence,
        durationMs: r.durationMs,
        checks: r.checks,
        builtAt: r.builtAt,
      })),
      evidence: overview.evidence.map((e) => ({
        id: e.id,
        taskId: e.taskId,
        leadId: e.leadId,
        kind: e.kind,
        label: e.label,
        content: e.content,
        url: e.url,
        status: e.status,
        confidence: e.confidence,
        checkNote: e.checkNote,
        checkedAt: e.checkedAt,
        createdAt: e.createdAt,
      })),
    })
  } catch (e) {
    console.error('[api/evidence GET]', e)
    return NextResponse.json({ stats: null, receipts: [], evidence: [] })
  }
}

/** POST - verify evidence: specific ids, or a scope (unverified | stale | failed | all). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 50) : undefined
    const scope = ['unverified', 'stale', 'failed', 'all'].includes(body.scope) ? body.scope : undefined
    if (body.markStale) {
      const stale = await markStaleEvidence()
      return NextResponse.json({ ok: true, markedStale: stale })
    }
    if (body.backfill) {
      const res = await backfillReceipts()
      return NextResponse.json({ ok: true, tasks: res.tasks })
    }
    if (!ids && !scope) {
      return NextResponse.json({ error: 'Provide ids or a scope (unverified, stale, failed, all)' }, { status: 400 })
    }
    const res = await verifyEvidenceBatch({ ids, scope: scope as 'unverified' | 'stale' | 'failed' | 'all' | undefined })
    return NextResponse.json({ ok: true, ...res })
  } catch (e) {
    console.error('[api/evidence POST]', e)
    return NextResponse.json({ error: 'Verification pass failed' }, { status: 500 })
  }
}
