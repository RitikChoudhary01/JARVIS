import { NextRequest, NextResponse } from 'next/server'
import {
  getTelegramStatus,
  notifyTelegram,
  pollTelegramOnce,
  saveTelegramConfig,
} from '@/lib/aria/telegram'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const status = await getTelegramStatus()
    return NextResponse.json({ telegram: status })
  } catch (e) {
    console.error('[api/telegram GET]', e)
    return NextResponse.json({ error: 'Failed to load Telegram status' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))

    if (body.action === 'poll_once') {
      const res = await pollTelegramOnce(0)
      return NextResponse.json({ ok: true, ...res, telegram: await getTelegramStatus() })
    }

    if (body.action === 'test_send') {
      const sent = await notifyTelegram(String(body.text || 'Aria is connected and ready.'))
      return NextResponse.json({ ok: sent, telegram: await getTelegramStatus() }, { status: sent ? 200 : 400 })
    }

    const status = await saveTelegramConfig({
      botToken: typeof body.botToken === 'string' ? body.botToken : undefined,
      allowedChatId: typeof body.allowedChatId === 'string' ? body.allowedChatId : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      apiBase: typeof body.apiBase === 'string' ? body.apiBase : undefined,
    })
    return NextResponse.json({ ok: true, telegram: status })
  } catch (e) {
    console.error('[api/telegram POST]', e)
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'Telegram setup failed' },
      { status: 400 },
    )
  }
}
