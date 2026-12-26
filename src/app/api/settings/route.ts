import { NextRequest, NextResponse } from 'next/server'
import { getSettings, setSettings } from '@/lib/aria/settings'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const s = await getSettings()
    return NextResponse.json({ settings: { ...s, bridgeToken: s.bridgeToken } })
  } catch (e) {
    console.error('[api/settings GET]', e)
    return NextResponse.json({ error: 'Failed to load settings' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const patch: Record<string, string> = {}
    for (const key of ['userName', 'voiceEnabled', 'autoSpeak', 'voice', 'speechRate', 'bridgeUrl', 'bridgeToken', 'memoryEnabled', 'memoryAutoSave']) {
      if (body[key] !== undefined) patch[key] = String(body[key])
    }
    await setSettings(patch)
    const s = await getSettings()
    return NextResponse.json({ settings: s })
  } catch (e) {
    console.error('[api/settings]', e)
    return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 })
  }
}
