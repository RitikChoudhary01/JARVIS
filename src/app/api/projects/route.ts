import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { logActivity } from '@/lib/aria/activity'
import { extractBlueprintFromFile, parseMilestones } from '@/lib/aria/project-copilot'
import { indexProjectIntoRag, invalidateRagCache } from '@/lib/aria/rag'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const projects = await db.project.findMany({
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      include: { todos: { orderBy: { createdAt: 'desc' } } },
    })
    return NextResponse.json({
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        status: p.status,
        repoPath: p.repoPath,
        blueprintPath: p.blueprintPath,
        stack: p.stack,
        milestones: parseMilestones(p.milestonesJson),
        isDefault: p.isDefault,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        todos: p.todos.map((t) => ({
          id: t.id,
          title: t.title,
          notes: t.notes,
          priority: t.priority,
          status: t.status,
          dueAt: t.dueAt,
        })),
      })),
    })
  } catch (e) {
    console.error('[api/projects GET]', e)
    return NextResponse.json({ projects: [] })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const name = String(body.name || '').trim()
    if (!name) return NextResponse.json({ error: 'A project name is required' }, { status: 400 })

    const repoPath = body.repoPath ? String(body.repoPath).trim().slice(0, 400) : null
    const blueprintPath = body.blueprintPath ? String(body.blueprintPath).trim().slice(0, 500) : null
    let blueprintText: string | null = null
    let stack = body.stack ? String(body.stack).trim().slice(0, 300) : null
    let milestonesJson: string | null = null

    if (blueprintPath) {
      try {
        const extracted = await extractBlueprintFromFile(blueprintPath)
        blueprintText = extracted.summary
        if (!stack && extracted.stack) stack = extracted.stack
        if (extracted.milestones.length) milestonesJson = JSON.stringify(extracted.milestones)
      } catch (err) {
        return NextResponse.json(
          { error: `Could not read blueprint: ${err instanceof Error ? err.message : String(err)}` },
          { status: 400 },
        )
      }
    }

    const setActive = body.isDefault !== false
    if (setActive) {
      await db.project.updateMany({ where: { isDefault: true }, data: { isDefault: false } }).catch(() => undefined)
    }

    const project = await db.project.create({
      data: {
        name: name.slice(0, 120),
        description: body.description ? String(body.description).slice(0, 1000) : null,
        repoPath,
        blueprintPath,
        blueprintText,
        stack,
        milestonesJson,
        isDefault: setActive,
      },
    })
    await logActivity('system', `Project created: ${name}`, repoPath || blueprintPath || undefined)
    void indexProjectIntoRag(project.id).catch(() => undefined)
    return NextResponse.json({ ok: true, id: project.id })
  } catch (e) {
    console.error('[api/projects POST]', e)
    return NextResponse.json({ error: 'Could not create the project' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const id = String(body.id || '')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const patch: Record<string, unknown> = {}
    if (body.name !== undefined) patch.name = String(body.name).slice(0, 120)
    if (body.description !== undefined) patch.description = String(body.description).slice(0, 1000)
    if (body.status !== undefined && ['active', 'paused', 'done'].includes(body.status)) patch.status = body.status
    if (body.repoPath !== undefined) patch.repoPath = body.repoPath ? String(body.repoPath).trim().slice(0, 400) : null
    if (body.stack !== undefined) patch.stack = body.stack ? String(body.stack).trim().slice(0, 300) : null
    if (Array.isArray(body.milestones)) patch.milestonesJson = JSON.stringify(body.milestones)

    if (body.blueprintPath !== undefined) {
      const bp = body.blueprintPath ? String(body.blueprintPath).trim().slice(0, 500) : null
      patch.blueprintPath = bp
      if (bp) {
        try {
          const extracted = await extractBlueprintFromFile(bp)
          patch.blueprintText = extracted.summary
          if (extracted.stack && body.stack === undefined) patch.stack = extracted.stack
          if (extracted.milestones.length && !Array.isArray(body.milestones)) {
            patch.milestonesJson = JSON.stringify(extracted.milestones)
          }
        } catch (err) {
          return NextResponse.json(
            { error: `Could not read blueprint: ${err instanceof Error ? err.message : String(err)}` },
            { status: 400 },
          )
        }
      } else {
        patch.blueprintText = null
      }
    }

    if (body.isDefault === true) {
      await db.project.updateMany({ where: { isDefault: true }, data: { isDefault: false } }).catch(() => undefined)
      patch.isDefault = true
    } else if (body.isDefault === false) {
      patch.isDefault = false
    }

    if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    await db.project.update({ where: { id }, data: patch })
    void indexProjectIntoRag(id).catch(() => undefined)
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Could not update the project' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get('id') || ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  await db.project.delete({ where: { id } }).catch(() => undefined)
  await db.ragChunk.deleteMany({ where: { sourceType: 'blueprint', sourceId: id } }).catch(() => undefined)
  invalidateRagCache()
  return NextResponse.json({ ok: true })
}
