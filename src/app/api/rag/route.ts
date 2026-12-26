import { NextRequest, NextResponse } from 'next/server'
import { getRagStats, searchRag, syncAllRagSources, type RagSourceType } from '@/lib/aria/rag'
import { getActiveProject } from '@/lib/aria/project-copilot'

export const dynamic = 'force-dynamic'

/**
 * GET /api/rag
 * - ?q=... searches semantic RAG across blueprints, reports, and past conversations
 *   (sealed vault memories are intentionally excluded from unauthenticated HTTP GET responses).
 * - without ?q, returns current indexed chunk statistics.
 */
export async function GET(req: NextRequest) {
  try {
    const q = (req.nextUrl.searchParams.get('q') || '').trim()
    const typesRaw = (req.nextUrl.searchParams.get('types') || '').trim()
    const requestedTypes = typesRaw
      ? (typesRaw
          .split(',')
          .map((t) => t.trim())
          .filter((t) => ['blueprint', 'report', 'conversation', 'doc'].includes(t)) as RagSourceType[])
      : (['blueprint', 'report', 'conversation', 'doc'] as RagSourceType[])

    const stats = await getRagStats()
    if (!q) {
      return NextResponse.json({ stats, results: [] })
    }

    const active = await getActiveProject().catch(() => null)
    const { results, durationMs, totalIndexed } = await searchRag(q, {
      topK: 8,
      minScore: 0.14,
      sourceTypes: requestedTypes.length > 0 ? requestedTypes : ['blueprint', 'report', 'conversation', 'doc'],
      includeMemories: false,
      activeProjectId: active?.id,
    })

    return NextResponse.json({ stats, results, durationMs, totalIndexed })
  } catch (e) {
    console.error('[api/rag GET]', e)
    return NextResponse.json({ error: 'RAG search failed' }, { status: 500 })
  }
}

/** POST /api/rag - force an incremental sync of blueprints, memories, reports & conversations. */
export async function POST() {
  try {
    const sync = await syncAllRagSources({ includeMemories: true })
    const stats = await getRagStats()
    return NextResponse.json({ ok: true, ...sync, stats })
  } catch (e) {
    console.error('[api/rag POST]', e)
    return NextResponse.json({ error: 'RAG sync failed' }, { status: 500 })
  }
}
