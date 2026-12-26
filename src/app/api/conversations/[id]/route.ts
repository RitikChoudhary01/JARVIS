import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

/**
 * GET /api/conversations/[id] - full conversation state in one shot:
 * messages plus the live task objects (with steps) referenced inside them.
 * This is the single polling endpoint the chat UI uses while a task runs.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const conversation = await db.conversation.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' }, take: 300 } },
    })
    if (!conversation) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    const tasks = await db.task.findMany({
      where: { conversationId: id },
      orderBy: { createdAt: 'desc' },
      include: { steps: { orderBy: { index: 'asc' } } },
    })
    return NextResponse.json({
      conversation: { id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt },
      messages: conversation.messages.map((m) => ({
        id: m.id,
        role: m.role,
        kind: m.kind,
        content: m.content,
        createdAt: m.createdAt,
      })),
      tasks: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        goal: t.goal,
        status: t.status,
        summary: t.summary,
        error: t.error,
        createdAt: t.createdAt,
        steps: t.steps.map((s) => ({
          id: s.id,
          index: s.index,
          description: s.description,
          tool: s.tool,
          status: s.status,
          output: s.output,
          level: s.level,
        })),
      })),
    })
  } catch (e) {
    console.error('[api/conversations/[id]]', e)
    return NextResponse.json({ error: 'Failed to load conversation' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  await db.conversation.delete({ where: { id } }).catch(() => undefined)
  return NextResponse.json({ ok: true })
}
