import { NextRequest, NextResponse } from 'next/server'
import { listPermissions, setPermissionLevel } from '@/lib/aria/permissions'
import { logActivity } from '@/lib/aria/activity'

export const dynamic = 'force-dynamic'

export async function GET() {
  const permissions = await listPermissions()
  return NextResponse.json({ permissions })
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const action = String(body.action || '')
    const level = Number(body.level)
    if (!action || !Number.isFinite(level)) {
      return NextResponse.json({ error: 'action and level are required' }, { status: 400 })
    }
    const updated = await setPermissionLevel(action, level)
    if (!updated) return NextResponse.json({ error: 'Unknown action' }, { status: 404 })
    await logActivity('permission', `Permission changed: ${updated.name} -> level ${updated.level}`)
    return NextResponse.json({ permission: updated })
  } catch (e) {
    console.error('[api/permissions]', e)
    return NextResponse.json({ error: 'Failed to update permission' }, { status: 500 })
  }
}
