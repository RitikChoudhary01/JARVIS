import { NextRequest, NextResponse } from 'next/server'
import { classifyCommand, guardedRun } from '@/lib/aria/terminal'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * POST /api/terminal - the guarded terminal console.
 * First pass (no confirm) returns the verdict; the UI shows what the command
 * will do, the user confirms, then the second pass executes.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const command = String(body.command || '').trim()
    if (!command) return NextResponse.json({ error: 'Type a command first' }, { status: 400 })
    if (command.length > 500) return NextResponse.json({ error: 'That command is too long' }, { status: 400 })

    const { verdict, reason } = classifyCommand(command)
    if (verdict === 'blocked') {
      return NextResponse.json({ verdict, blocked: true, reason })
    }
    if (verdict === 'confirm' && !body.confirm) {
      return NextResponse.json({ verdict, needsConfirmation: true, reason })
    }
    const res = await guardedRun(command, true)
    return NextResponse.json({
      verdict: res.verdict ?? verdict,
      ok: res.ok,
      output: res.output,
    })
  } catch (e) {
    console.error('[api/terminal]', e)
    return NextResponse.json({ error: 'Terminal failed' }, { status: 500 })
  }
}
