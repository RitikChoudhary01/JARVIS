import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams
    const projectId = sp.get('projectId') || ''
    const status = sp.get('status') || ''
    const todos = await db.todo.findMany({
      where: projectId ? { projectId } : undefined,
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }, { createdAt: 'desc' }],
      take: 500,
      include: { project: true },
    })
    const filtered = status ? todos.filter((t) => t.status === status) : todos
    return NextResponse.json({
      todos: filtered.map((t) => ({
        id: t.id,
        projectId: t.projectId,
        projectName: t.project?.name ?? null,
        title: t.title,
        notes: t.notes,
        priority: t.priority,
        status: t.status,
        dueAt: t.dueAt,
        createdAt: t.createdAt,
      })),
    })
  } catch (e) {
    console.error('[api/todos GET]', e)
    return NextResponse.json({ todos: [] })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const title = String(body.title || '').trim()
    if (!title) return NextResponse.json({ error: 'A title is required' }, { status: 400 })
    const dueAt = body.dueAt ? new Date(String(body.dueAt)) : null
    const todo = await db.todo.create({
      data: {
        title: title.slice(0, 160),
        notes: body.notes ? String(body.notes).slice(0, 500) : null,
        priority: ['low', 'medium', 'high'].includes(body.priority) ? body.priority : 'medium',
        dueAt: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : null,
        projectId: body.projectId ? String(body.projectId) : null,
      },
    })
    return NextResponse.json({ ok: true, id: todo.id })
  } catch (e) {
    console.error('[api/todos POST]', e)
    return NextResponse.json({ error: 'Could not add that todo' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const id = String(body.id || '')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const patch: Record<string, unknown> = {}
    if (body.title !== undefined) patch.title = String(body.title).slice(0, 160)
    if (body.notes !== undefined) patch.notes = String(body.notes).slice(0, 500)
    if (body.status !== undefined && ['todo', 'doing', 'done'].includes(body.status)) patch.status = body.status
    if (body.priority !== undefined && ['low', 'medium', 'high'].includes(body.priority)) patch.priority = body.priority
    if (body.dueAt !== undefined) {
      const d = body.dueAt ? new Date(String(body.dueAt)) : null
      patch.dueAt = d && !Number.isNaN(d.getTime()) ? d : null
    }
    if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    await db.todo.update({ where: { id }, data: patch })
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Could not update the todo' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get('id') || ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  await db.todo.delete({ where: { id } }).catch(() => undefined)
  return NextResponse.json({ ok: true })
}
