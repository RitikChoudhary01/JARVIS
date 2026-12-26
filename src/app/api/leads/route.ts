import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { saveLeadBatch, LEAD_STATUSES, normalizeLead } from '@/lib/aria/crm'
import { logActivity } from '@/lib/aria/activity'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams
    const q = (sp.get('q') || '').trim().toLowerCase()
    const status = sp.get('status') || ''
    const minScore = Number(sp.get('minScore') || 0) || 0
    const industry = (sp.get('industry') || '').trim().toLowerCase()
    const location = (sp.get('location') || '').trim().toLowerCase()
    const sort = sp.get('sort') || 'score'

    const leads = await db.lead.findMany({ where: { status: { not: '' } }, orderBy: { createdAt: 'desc' }, take: 1000 })
    let filtered = leads
    if (q) {
      filtered = filtered.filter((l) =>
        [l.name, l.website, l.industry, l.location, l.email, l.phone, l.contactPerson, l.notes, l.businessProblem]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    }
    if (status) filtered = filtered.filter((l) => l.status === status)
    if (minScore > 0) filtered = filtered.filter((l) => l.score >= minScore)
    if (industry) filtered = filtered.filter((l) => (l.industry ?? '').toLowerCase().includes(industry))
    if (location) filtered = filtered.filter((l) => (l.location ?? '').toLowerCase().includes(location))
    if (sort === 'recent') filtered.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    else if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name))

    const counts: Record<string, number> = {}
    for (const s of LEAD_STATUSES) counts[s] = 0
    for (const l of leads) counts[l.status] = (counts[l.status] ?? 0) + 1

    return NextResponse.json({
      leads: filtered.slice(0, 400).map((l) => ({
        id: l.id,
        name: l.name,
        website: l.website,
        domain: l.domain,
        industry: l.industry,
        location: l.location,
        contactPerson: l.contactPerson,
        email: l.email,
        phone: l.phone,
        linkedin: l.linkedin,
        bookingMethod: l.bookingMethod,
        businessProblem: l.businessProblem,
        automationOpportunity: l.automationOpportunity,
        evidence: l.evidence,
        sourceUrl: l.sourceUrl,
        score: l.score,
        reason: l.reason,
        status: l.status,
        notes: l.notes,
        value: l.value,
        source: l.source,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
      })),
      total: leads.length,
      counts,
      statuses: LEAD_STATUSES,
    })
  } catch (e) {
    console.error('[api/leads GET]', e)
    return NextResponse.json({ leads: [], total: 0, counts: {}, statuses: LEAD_STATUSES })
  }
}

/** Create a lead manually, or batch-add (duplicates detected). */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const records = (Array.isArray(body.leads) ? body.leads : [body.lead ?? body]) as Record<string, unknown>[]
    if (records.length === 0 || !String(records[0]?.name ?? '').trim()) {
      return NextResponse.json({ error: 'A company name is required' }, { status: 400 })
    }
    const res = await saveLeadBatch(records, { source: 'manual' })
    return NextResponse.json({ ok: true, ...res })
  } catch (e) {
    console.error('[api/leads POST]', e)
    return NextResponse.json({ error: 'Could not save that lead' }, { status: 500 })
  }
}

/** Update a lead (manual edits are preserved - research never overwrites them). */
export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const id = String(body.id || '')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const lead = await db.lead.findUnique({ where: { id } })
    if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 })

    const fields = [
      'name', 'website', 'industry', 'location', 'contactPerson', 'email', 'phone', 'linkedin',
      'bookingMethod', 'businessProblem', 'automationOpportunity', 'evidence', 'sourceUrl',
      'notes', 'status', 'reason',
    ]
    const patch: Record<string, unknown> = {}
    for (const f of fields) {
      if (body[f] !== undefined) patch[f] = body[f] === '' ? null : String(body[f]).slice(0, 2000)
    }
    if (body.score !== undefined) patch.score = Math.max(0, Math.min(100, Math.round(Number(body.score) || 0)))
    if (body.value !== undefined) patch.value = body.value === null ? null : Number(body.value) || 0
    if (Object.keys(patch).length === 0) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    if (patch.status && !LEAD_STATUSES.includes(patch.status as never)) delete patch.status

    await db.lead.update({ where: { id }, data: patch })
    if (patch.status && patch.status !== lead.status) {
      await logActivity('crm', `Lead status: ${lead.name} -> ${patch.status}`, undefined, undefined, id)
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/leads PATCH]', e)
    return NextResponse.json({ error: 'Could not update that lead' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get('id') || ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  await db.lead.delete({ where: { id } }).catch(() => undefined)
  await logActivity('crm', 'Lead deleted from CRM', undefined, undefined, id)
  return NextResponse.json({ ok: true })
}
