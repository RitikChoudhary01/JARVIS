import { db } from '@/lib/db'
import { logActivity } from './activity'

export const LEAD_STATUSES = [
  'New',
  'Researching',
  'Qualified',
  'Contacted',
  'Replied',
  'Interested',
  'Meeting Scheduled',
  'Proposal Sent',
  'Won',
  'Lost',
] as const

export type LeadStatus = (typeof LEAD_STATUSES)[number]

export const LEAD_CSV_COLUMNS = [
  'Date Found',
  'Company Name',
  'Website',
  'Domain',
  'Industry',
  'Location',
  'Contact Person',
  'Email',
  'Phone',
  'LinkedIn',
  'Booking Method',
  'Business Problem',
  'Automation Opportunity',
  'Evidence',
  'Source URL',
  'Lead Score',
  'Status',
  'Notes',
] as const

/** A fully normalized lead record - null means "not known", never fabricated. */
export interface NormalizedLead {
  name: string
  website: string | null
  domain: string | null
  industry: string | null
  location: string | null
  contactPerson: string | null
  email: string | null
  phone: string | null
  linkedin: string | null
  bookingMethod: string | null
  businessProblem: string | null
  automationOpportunity: string | null
  evidence: string | null
  sourceUrl: string | null
  score: number
  reason: string | null
  contact: string | null
  status: string
  notes: string | null
  value: number | null
}

const s = (v: unknown, max = 300): string | null => {
  if (v === null || v === undefined) return null
  const t = String(v).trim()
  return t ? t.slice(0, max) : null
}

export function domainFromUrl(url?: string | null): string | null {
  if (!url) return null
  const m = String(url).trim().toLowerCase().match(/^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(\.[a-z0-9-]+)+)/)
  return m ? m[1] : null
}

function normalizeEmail(e: unknown): string | null {
  if (!e) return null
  const t = String(e).trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : null
}

function normName(n: string): string {
  return n.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,'’`-]+/g, '')
}

/** Full-field lead normalization (everything optional except name). */
export function normalizeLead(rec: Record<string, unknown>): NormalizedLead | null {
  const name = s(rec.name, 160)
  if (!name) return null
  const website = s(rec.website, 400)
  const status = s(rec.status, 40) ?? 'New'
  return {
    name,
    website,
    domain: s(rec.domain, 200) ?? domainFromUrl(website),
    industry: s(rec.industry, 120),
    location: s(rec.location, 160),
    contactPerson: s(rec.contactPerson, 160),
    email: normalizeEmail(rec.email),
    phone: s(rec.phone, 60),
    linkedin: s(rec.linkedin, 300),
    bookingMethod: s(rec.bookingMethod, 300),
    businessProblem: s(rec.businessProblem ?? rec.problem, 600),
    automationOpportunity: s(rec.automationOpportunity ?? rec.opportunity, 600),
    evidence: s(rec.evidence, 900),
    sourceUrl: s(rec.sourceUrl, 500),
    score: Math.max(0, Math.min(100, Math.round(Number(rec.score ?? rec.leadScore) || 0))),
    reason: s(rec.reason, 600),
    contact: s(rec.contact, 250),
    status: LEAD_STATUSES.includes(status as never) ? status : 'New',
    notes: s(rec.notes, 2000),
    value: rec.value === undefined || rec.value === null || rec.value === '' ? null : Number(rec.value) || null,
  }
}

/**
 * Insert or merge a lead. Existing records keep manually maintained data -
 * research only fills fields that are still empty. Dedupe keys: domain, then
 * email, then normalized company name.
 */
export async function upsertLead(
  input: NormalizedLead,
  meta: { taskId?: string; source?: string } = {}
): Promise<'created' | 'updated' | 'duplicate'> {
  const domain = input.domain ?? domainFromUrl(input.website)

  let existing = domain
    ? await db.lead.findFirst({ where: { OR: [{ domain }, { website: input.website ?? undefined }] } })
    : null
  if (!existing && input.email) existing = await db.lead.findFirst({ where: { email: input.email } })
  if (!existing) existing = await db.lead.findFirst({ where: { name: input.name } })

  if (existing) {
    // merge: only fill empty fields, keep manual data
    const patch: Record<string, unknown> = {}
    for (const key of [
      'website', 'domain', 'industry', 'location', 'contactPerson', 'email', 'phone', 'linkedin',
      'bookingMethod', 'businessProblem', 'automationOpportunity', 'evidence', 'sourceUrl', 'reason', 'contact', 'notes',
    ] as const) {
      const val = (input as unknown as Record<string, unknown>)[key]
      if (val && !(existing as unknown as Record<string, unknown>)[key]) patch[key] = val
    }
    const betterScore = input.score && input.score > existing.score ? { score: input.score } : {}
    if (Object.keys(patch).length > 0 || Object.keys(betterScore).length > 0) {
      await db.lead.update({ where: { id: existing.id }, data: { ...patch, ...betterScore } })
      return 'updated'
    }
    return 'duplicate'
  }

  await db.lead.create({
    data: {
      name: input.name,
      website: input.website,
      domain,
      industry: input.industry,
      location: input.location,
      contactPerson: input.contactPerson,
      email: input.email,
      phone: input.phone,
      linkedin: input.linkedin,
      bookingMethod: input.bookingMethod,
      businessProblem: input.businessProblem,
      automationOpportunity: input.automationOpportunity,
      evidence: input.evidence,
      sourceUrl: input.sourceUrl,
      score: input.score ?? 0,
      reason: input.reason,
      contact: input.contact,
      status: input.status ?? 'New',
      notes: input.notes,
      value: input.value ?? null,
      source: meta.source ?? 'research',
      taskId: meta.taskId ?? null,
    },
  })
  return 'created'
}

/** Save a batch of researched leads with dedupe. Returns honest counts. */
export async function saveLeadBatch(
  records: Record<string, unknown>[],
  meta: { taskId?: string; source?: string } = {}
): Promise<{ created: number; updated: number; duplicates: number; names: string[] }> {
  let created = 0
  let updated = 0
  let duplicates = 0
  const names: string[] = []
  const seenLocal = new Set<string>()
  for (const rec of records) {
    const lead = normalizeLead(rec)
    if (!lead) continue
    const localKey = lead.domain ?? normName(lead.name)
    if (seenLocal.has(localKey)) {
      duplicates++
      continue
    }
    seenLocal.add(localKey)
    const res = await upsertLead(lead, meta)
    if (res === 'created') {
      created++
      names.push(lead.name)
    } else if (res === 'updated') updated++
    else duplicates++
  }
  if (created > 0) await logActivity('crm', `${created} lead${created > 1 ? 's' : ''} added to CRM`, names.slice(0, 6).join(', '), meta.taskId)
  return { created, updated, duplicates, names }
}

/* ------------------------------- CSV helpers ------------------------------- */

function csvCell(v: unknown): string {
  const t = v === null || v === undefined ? '' : String(v)
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}

export function leadsToCsv(leads: Record<string, unknown>[]): string {
  const header = LEAD_CSV_COLUMNS.join(',')
  const rows = leads.map((l) =>
    [
      l.createdAt instanceof Date ? l.createdAt.toISOString().slice(0, 10) : String(l.createdAt ?? ''),
      l.name, l.website, l.domain, l.industry, l.location, l.contactPerson, l.email, l.phone,
      l.linkedin, l.bookingMethod, l.businessProblem, l.automationOpportunity, l.evidence, l.sourceUrl,
      l.score, l.status, l.notes,
    ]
      .map(csvCell)
      .join(',')
  )
  return [header, ...rows].join('\r\n')
}

export function parseCsv(text: string): Record<string, unknown>[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  const src = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else inQuotes = false
      } else cell += c
    } else if (c === '"') inQuotes = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ''))
  if (nonEmpty.length < 2) return []
  const header = nonEmpty[0].map((h) => h.trim())
  return nonEmpty.slice(1).map((r) => {
    const rec: Record<string, unknown> = {}
    header.forEach((h, i) => {
      rec[h] = r[i] !== undefined ? r[i].trim() : ''
    })
    return rec
  })
}

/** Map a CSV row (header keys per LEAD_CSV_COLUMNS or generic keys) to a lead input. */
export function csvRowToLeadInput(rec: Record<string, unknown>): Record<string, unknown> {
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const hit = Object.keys(rec).find((rk) => rk.toLowerCase().replace(/[^a-z ]/g, ' ').trim() === k.toLowerCase())
      if (hit && String(rec[hit] ?? '').trim() !== '') return rec[hit]
    }
    return undefined
  }
  return {
    name: get('Company Name', 'Name', 'Company', 'company name'),
    website: get('Website', 'Site'),
    industry: get('Industry'),
    location: get('Location', 'City'),
    contactPerson: get('Contact Person', 'Contact'),
    email: get('Email'),
    phone: get('Phone', 'Phone Number'),
    linkedin: get('LinkedIn'),
    bookingMethod: get('Booking Method'),
    businessProblem: get('Business Problem'),
    automationOpportunity: get('Automation Opportunity'),
    evidence: get('Evidence'),
    sourceUrl: get('Source URL', 'Source'),
    score: Number(get('Lead Score', 'Score') ?? 0) || 0,
    status: get('Status') ?? 'New',
    notes: get('Notes'),
  }
}
