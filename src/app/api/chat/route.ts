import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { think } from '@/lib/aria/brain'
import { startTask } from '@/lib/aria/orchestrator'
import { getSettings } from '@/lib/aria/settings'
import { isBridgeConnected } from '@/lib/aria/bridge'
import { logActivity } from '@/lib/aria/activity'
import { readMemories, writeMemory } from '@/lib/aria/vault'
import { loadEnabledSkills } from '@/lib/aria/skills'
import { getActiveProject } from '@/lib/aria/project-copilot'

export const maxDuration = 300

/**
 * POST /api/chat - the main entry into Aria's brain.
 * Classifies intent, saves learned memories, replies directly or launches
 * an autonomous task that streams progress into the conversation.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const message = String(body.message ?? '').trim()
    if (!message) return NextResponse.json({ error: 'Message is required' }, { status: 400 })
    if (message.length > 8000) return NextResponse.json({ error: 'That message is too long.' }, { status: 400 })

    let conversationId = body.conversationId ? String(body.conversationId) : ''
    let conversation = conversationId
      ? await db.conversation.findUnique({ where: { id: conversationId } })
      : null
    if (!conversation) {
      conversation = await db.conversation.create({ data: {} })
      conversationId = conversation.id
    }

    const prior = await db.message.findMany({
      where: { conversationId, kind: { not: 'task' } },
      orderBy: { createdAt: 'desc' },
      take: 28,
    })
    prior.reverse()
    const history = prior.map((m) => ({ role: m.role, content: m.content, kind: m.kind }))
    const isFirst = history.length === 0

    await db.message.create({ data: { conversationId, role: 'user', content: message } })

    const [settings, skills, bridgeConnected, activeProj] = await Promise.all([
      getSettings(),
      loadEnabledSkills(),
      isBridgeConnected(),
      getActiveProject(),
    ])
    const memories = settings.memoryEnabled ? await readMemories({ orderBy: 'recent', take: 24 }) : []

    const nextM = activeProj?.milestones.find((m) => m.status !== 'done')
    const brain = await think({
      message,
      history,
      memories: memories.map((m) => ({ category: m.category, key: m.key, value: m.value })),
      settings,
      bridgeConnected,
      isFirst,
      skills,
      conversationId,
      currentTitle: conversation.title,
      activeProject: activeProj
        ? {
            id: activeProj.id,
            name: activeProj.name,
            repoPath: activeProj.repoPath,
            stack: activeProj.stack,
            nextMilestone: nextM ? `${nextM.id} (${nextM.title})` : null,
          }
        : null,
    })

    if (req.signal.aborted) {
      return NextResponse.json({ error: 'Request cancelled', conversationId }, { status: 499 })
    }

    // persist anything she learned - always sealed. With memory off nothing is
    // written; with auto-save off she only writes when they asked her to.
    const askedToRemember = /\b(remember|yaad\s*rakh|note\s*this|save\s*this|keep\s*this|don'?t forget)\b/i.test(message)
    if (settings.memoryEnabled && (settings.memoryAutoSave || askedToRemember)) {
      for (const m of brain.memories) {
        await writeMemory({
          category: m.category,
          key: m.key,
          value: m.value,
          source: 'conversation',
          confidence: 85,
        })
      }
    }

    if (brain.title && conversation.title === 'New conversation') {
      await db.conversation.update({ where: { id: conversationId }, data: { title: brain.title } })
    }

    // autonomous task branch
    if (brain.intent === 'task' && brain.plan.length > 0) {
      const task = await db.task.create({
        data: {
          conversationId,
          title: brain.title || message.slice(0, 80),
          goal: message,
          status: 'running',
          steps: {
            create: brain.plan.map((s, i) => ({
              index: i,
              description:
                s.description && s.description !== s.step ? `${s.step} - ${s.description}` : s.step,
              tool: s.tool,
              params: s.params as Prisma.InputJsonValue,
              dependsOn: JSON.stringify(s.dependsOn ?? []),
              status: 'pending',
            })),
          },
        },
      })
      const intro = await db.message.create({
        data: { conversationId, role: 'assistant', kind: 'text', content: brain.reply },
      })
      await db.message.create({
        data: { conversationId, role: 'assistant', kind: 'task', content: task.id },
      })
      await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } })
      await logActivity('task', `Task started: ${task.title}`, brain.reply.slice(0, 200), task.id)
      startTask(task.id)
      return NextResponse.json({
        type: 'task',
        conversationId,
        taskId: task.id,
        messages: [
          {
            id: intro.id,
            role: 'assistant',
            kind: 'text',
            content: intro.content,
            createdAt: intro.createdAt,
          },
        ],
      })
    }

    // plain conversation branch
    const msg = await db.message.create({
      data: { conversationId, role: 'assistant', kind: 'text', content: brain.reply },
    })
    await db.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } })
    await logActivity('chat', 'Chat reply', message.slice(0, 120))
    return NextResponse.json({
      type: 'chat',
      conversationId,
      messages: [
        { id: msg.id, role: 'assistant', kind: 'text', content: msg.content, createdAt: msg.createdAt },
      ],
    })
  } catch (e) {
    console.error('[api/chat]', e)
    return NextResponse.json(
      { error: 'Aria hit a snag thinking that through - try sending it again.' },
      { status: 500 }
    )
  }
}
