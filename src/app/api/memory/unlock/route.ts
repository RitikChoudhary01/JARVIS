import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import {
  decryptValue,
  logVaultAudit,
  noteVaultFailure,
  noteVaultSuccess,
  setVaultPassphrase,
  verifyVaultPassphrase,
  vaultHasPassphrase,
  vaultIsCoolingDown,
} from '@/lib/aria/vault'

export const dynamic = 'force-dynamic'

/**
 * POST /api/memory/unlock - the one door into the sealed vault.
 *
 * actions:
 *  - unlock           { id, passphrase }                      -> { id, value } (audited)
 *  - set-passphrase   { passphrase }                          -> first-time seal for the vault
 *  - change-passphrase{ current, next }                        -> rotate it
 *
 * Wrong passphrases are logged in the ledger and throttled.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const action = String(body.action || 'unlock')

    if (vaultIsCoolingDown()) {
      return NextResponse.json(
        { error: 'Too many tries - the vault is cooling down. Give it five minutes.' },
        { status: 429 },
      )
    }

    /* ---------------- first-time: give the vault its passphrase ---------------- */
    if (action === 'set-passphrase') {
      if (await vaultHasPassphrase()) {
        return NextResponse.json({ error: 'The vault already has a passphrase.' }, { status: 409 })
      }
      const passphrase = String(body.passphrase || '')
      if (passphrase.length < 6) {
        return NextResponse.json({ error: 'Make it at least six characters - it guards everything.' }, { status: 400 })
      }
      await setVaultPassphrase(passphrase)
      await logVaultAudit('passphrase_set', null, 'the vault got its seal')
      return NextResponse.json({ ok: true })
    }

    /* ---------------- rotate the passphrase ---------------- */
    if (action === 'change-passphrase') {
      const current = String(body.current || '')
      const next = String(body.next || '')
      if (next.length < 6) {
        return NextResponse.json({ error: 'Make the new one at least six characters.' }, { status: 400 })
      }
      if (!(await verifyVaultPassphrase(current))) {
        noteVaultFailure()
        await logVaultAudit('unlock_failed', null, 'wrong passphrase while changing it')
        return NextResponse.json({ error: "That's not the current one." }, { status: 401 })
      }
      noteVaultSuccess()
      await setVaultPassphrase(next)
      await logVaultAudit('passphrase_changed')
      return NextResponse.json({ ok: true })
    }

    /* ---------------- unlock: reveal exactly one note, once ---------------- */
    const id = String(body.id || '')
    const passphrase = String(body.passphrase || '')
    if (!id || !passphrase) {
      return NextResponse.json({ error: 'Which one, and with what?' }, { status: 400 })
    }
    if (!(await vaultHasPassphrase())) {
      return NextResponse.json(
        { needsSetup: true, error: 'The vault has no passphrase yet - set one first.' },
        { status: 409 },
      )
    }

    const row = await db.memory.findUnique({ where: { id } })
    if (!row) return NextResponse.json({ error: 'That one is already gone.' }, { status: 404 })

    if (!(await verifyVaultPassphrase(passphrase))) {
      noteVaultFailure()
      await logVaultAudit('unlock_failed', row.key.slice(0, 60), 'a wrong passphrase was tried')
      return NextResponse.json({ error: "That passphrase doesn't open it." }, { status: 401 })
    }
    noteVaultSuccess()

    const value = decryptValue(row)
    await db.memory.update({
      where: { id },
      data: { accessCount: { increment: 1 }, lastAccessedAt: new Date() },
    })
    await logVaultAudit('unlocked', row.key.slice(0, 60))

    return NextResponse.json({ id: row.id, value })
  } catch (e) {
    console.error('[api/memory/unlock POST]', e)
    return NextResponse.json({ error: 'Vault unlock failed' }, { status: 500 })
  }
}
