import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/conversations           - the recent list
 * GET /api/conversations?q=words   - search titles AND message content
 */
export async function GET(req: NextRequest) {
  try {
    const q = (req.nextUrl.searchParams.get('q') ?? '').trim().toLowerCase()

    if (q) {
      // search inside the words of every talk - title or any message
      const matches = await db.message.findMany({
        where: {
          OR: [{ content: { contains: q } }, { conversation: { title: { contains: q } } }],
        },
        orderBy: { createdAt: 'desc' },
        take: 60,
        include: { conversation: { include: { _count: { select: { messages: true } } } } },
      })
      const seen = new Map<string, { id: string; title: string; updatedAt: string; messageCount: number; excerpt: string }>()
      for (const m of matches) {
        if (seen.has(m.conversationId)) continue
        const content = m.content.replace(/\s+/g, ' ').trim()
        const at = content.toLowerCase().indexOf(q)
        const excerpt =
          at >= 0
            ? (at > 30 ? '…' : '') + content.slice(Math.max(0, at - 30), at + 90) + (content.length > at + 90 ? '…' : '')
            : content.slice(0, 100)
        seen.set(m.conversationId, {
          id: m.conversationId,
          title: m.conversation.title,
          updatedAt: m.conversation.updatedAt.toISOString(),
          messageCount: m.conversation._count.messages,
          excerpt,
        })
      }
      return NextResponse.json({ conversations: [...seen.values()].slice(0, 25) })
    }

    const conversations = await db.conversation.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 50,
      include: { _count: { select: { messages: true } } },
    })
    return NextResponse.json({
      conversations: conversations.map((c) => ({
        id: c.id,
        title: c.title,
        updatedAt: c.updatedAt,
        messageCount: c._count.messages,
      })),
    })
  } catch (e) {
    console.error('[api/conversations]', e)
    return NextResponse.json({ conversations: [] })
  }
}

export async function POST() {
  const conversation = await db.conversation.create({ data: {} })
  return NextResponse.json({ conversation })
}
