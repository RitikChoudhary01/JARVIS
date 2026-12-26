import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { sanitizeCategory } from '@/lib/aria/persona'
import { getSettings } from '@/lib/aria/settings'
import {
  encryptValue,
  ensureVaultMigrated,
  logVaultAudit,
  sealMeta,
  verifyVaultPassphrase,
  vaultHasPassphrase,
  vaultIsCoolingDown,
  noteVaultFailure,
  noteVaultSuccess,
  writeMemory,
} from '@/lib/aria/vault'

export const dynamic = 'force-dynamic'

/**
 * GET /api/memory - NOTHING personal, by design.
 * Only the two switches, the vault's seal state and a bare count. The page
 * shows no titles, no categories, no values, no activity - those live behind
 * the passphrase ("Manage Memory") and the sealed vault itself.
 */
export async function GET() {
  try {
    await ensureVaultMigrated()
    const [count, passphraseSet, settings] = await Promise.all([
      db.memory.count().catch(() => 0),
      vaultHasPassphrase(),
      getSettings(),
    ])
    return NextResponse.json({
      memory: {
        enabled: settings.memoryEnabled,
        autoSave: settings.memoryAutoSave,
      },
      vault: { passphraseSet, sealed: true },
      count,
    })
  } catch (e) {
    console.error('[api/memory GET]', e)
    return NextResponse.json({ error: 'Failed to read memory status' }, { status: 500 })
  }
}

/**
 * POST - the one door the Manage Memory panel uses (beyond per-item unlock).
 * body { passphrase } -> the sealed INDEX (labels + metadata only, never
 * values) once the passphrase has been proven. Wrong passphrase is throttled.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const passphrase = String(body.passphrase || '')
    if (!passphrase) {
      return NextResponse.json({ error: 'The vault opens only for its passphrase.' }, { status: 400 })
    }
    if (vaultIsCoolingDown()) {
      return NextResponse.json(
        { error: 'Too many tries - the vault is cooling down. Give it five minutes.' },
        { status: 429 },
      )
    }
    if (!(await vaultHasPassphrase())) {
      return NextResponse.json(
        { needsSetup: true, error: 'The vault has no passphrase yet - set one first.' },
        { status: 409 },
      )
    }
    if (!(await verifyVaultPassphrase(passphrase))) {
      noteVaultFailure()
      await logVaultAudit('unlock_failed', null, 'wrong passphrase while opening the vault view')
      return NextResponse.json({ error: "That passphrase doesn't open the vault." }, { status: 401 })
    }
    noteVaultSuccess()

    const [rows, audit] = await Promise.all([
      db.memory.findMany({ orderBy: [{ category: 'asc' }, { key: 'asc' }] }),
      db.memoryAudit.findMany({ orderBy: { createdAt: 'desc' }, take: 8 }),
    ])
    return NextResponse.json({ memories: rows.map(sealMeta), audit })
  } catch (e) {
    console.error('[api/memory POST]', e)
    return NextResponse.json({ error: 'Failed to open vault index' }, { status: 500 })
  }
}

/** PUT - she (or you) writes something down; it goes in sealed either way. */
export async function PUT(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const category = sanitizeCategory(body.category)
    const value = String(body.value || '').trim()
    if (!value) return NextResponse.json({ error: 'Key and value are required' }, { status: 400 })
    // the label is only ever what the caller chose to name it -
    // never words lifted from the content itself, which must stay sealed
    let key = String(body.key || '').trim().slice(0, 80)
    if (!key) key = `quiet note ${Date.now().toString(36).slice(-5)}`
    await writeMemory({
      category,
      key,
      value,
      source: 'manual',
      confidence: 95,
    })
    await logVaultAudit('created', key.slice(0, 60), 'written down, sealed')
    const row = await db.memory.findUnique({ where: { category_key: { category, key } } })
    return NextResponse.json({ memory: row ? sealMeta(row) : null })
  } catch (e) {
    console.error('[api/memory PUT]', e)
    return NextResponse.json({ error: 'Failed to save memory' }, { status: 500 })
  }
}

/** PATCH - correcting a note only opens for the vault passphrase. */
export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const id = String(body.id || '')
    const passphrase = String(body.passphrase || '')
    const value = String(body.value || '').trim()
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    if (!value) return NextResponse.json({ error: 'Say what it should say' }, { status: 400 })

    if (vaultIsCoolingDown()) {
      return NextResponse.json({ error: 'Too many tries - the vault is cooling down. Give it five minutes.' }, { status: 429 })
    }
    if (!(await verifyVaultPassphrase(passphrase))) {
      noteVaultFailure()
      await logVaultAudit('unlock_failed', null, 'wrong passphrase while correcting')
      return NextResponse.json({ error: "That passphrase doesn't open the vault." }, { status: 401 })
    }
    noteVaultSuccess()

    const sealed = encryptValue(value.slice(0, 400))
    const row = await db.memory
      .update({ where: { id }, data: { ...sealed, value: '', updatedAt: new Date() } })
      .catch(() => null)
    if (!row) return NextResponse.json({ error: 'Memory not found' }, { status: 404 })
    await logVaultAudit('corrected', row.key.slice(0, 60))
    return NextResponse.json({ memory: sealMeta(row) })
  } catch (e) {
    console.error('[api/memory PATCH]', e)
    return NextResponse.json({ error: 'Failed to update memory' }, { status: 500 })
  }
}

/** DELETE - forgetting is permanent, so it only opens for the vault passphrase. */
export async function DELETE(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const id = String(body.id || new URL(req.url).searchParams.get('id') || '')
    const passphrase = String(body.passphrase || '')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    if (vaultIsCoolingDown()) {
      return NextResponse.json({ error: 'Too many tries - the vault is cooling down. Give it five minutes.' }, { status: 429 })
    }
    if (!(await verifyVaultPassphrase(passphrase))) {
      noteVaultFailure()
      await logVaultAudit('unlock_failed', null, 'wrong passphrase while forgetting')
      return NextResponse.json({ error: "That passphrase doesn't open the vault." }, { status: 401 })
    }
    noteVaultSuccess()

    const row = await db.memory.findUnique({ where: { id } })
    await db.memory.delete({ where: { id } }).catch(() => undefined)
    await logVaultAudit('forgotten', row?.key.slice(0, 60) ?? null)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/memory DELETE]', e)
    return NextResponse.json({ error: 'Failed to delete memory' }, { status: 500 })
  }
}
