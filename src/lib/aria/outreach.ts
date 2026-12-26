import { db } from '@/lib/db'
import { llmChat } from './azure'
import { extractJson } from './json'
import { logActivity } from './activity'
import { LEAD_STATUSES } from './crm'
import { decryptRows } from './vault'

export const OUTREACH_CHANNELS = ['email', 'linkedin', 'whatsapp'] as const
export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number]

const DRAFT_SYSTEM = `You are Aria writing ONE personalized outreach message for your close friend's business. Rules:
- Ground every claim in the LEAD DATA provided (their business, their problem, the automation opportunity). Never invent facts about the lead.
- Short, specific, human. Reference something concrete from their business. No "I hope this finds you well", no corporate filler.
- 90-140 words. End with ONE low-friction question.
- Sign from the sender using the name given (or no name if none).
Output STRICT JSON only:
{"subject": "...", "body": "..."}`

/** Generate an outreach draft for a lead (or a generic target) - never sends. */
export async function generateOutreachDraft(opts: {
  leadId?: string
  channel: OutreachChannel
  goal?: string
  senderName?: string
  tone?: string
}): Promise<{ ok: boolean; draftId?: string; error?: string }> {
  const lead = opts.leadId ? await db.lead.findUnique({ where: { id: opts.leadId } }) : null
  if (opts.leadId && !lead) return { ok: false, error: 'Lead not found' }

  const leadBlock = lead
    ? `LEAD DATA (from the CRM - the only truth):
- Company: ${lead.name}
- Website: ${lead.website ?? 'unknown'}
- Industry: ${lead.industry ?? 'unknown'}
- Location: ${lead.location ?? 'unknown'}
- Contact person: ${lead.contactPerson ?? 'unknown'}
- Their booking method today: ${lead.bookingMethod ?? 'unknown'}
- Business problem spotted: ${lead.businessProblem ?? lead.reason ?? 'unknown'}
- Automation opportunity: ${lead.automationOpportunity ?? 'unknown'}
- Evidence from research: ${lead.evidence ?? 'none recorded'}`
    : 'LEAD DATA: none - this is a generic prospect, keep it adaptable with [placeholders] where personalization belongs.'

  const senderRow = await db.memory.findFirst({ where: { category: 'identity', key: { contains: 'name' } } })
  const servicesRow = await db.memory.findFirst({ where: { category: 'fact', key: { contains: 'service' } } })
  const sender = senderRow ? decryptRows([senderRow])[0] : null
  const services = servicesRow ? decryptRows([servicesRow])[0] : null
  const senderName = opts.senderName || sender?.value || ''

  try {
    const raw = await llmChat(
      DRAFT_SYSTEM,
      `${leadBlock}

CHANNEL: ${opts.channel === 'email' ? 'cold email' : opts.channel === 'linkedin' ? 'LinkedIn connection message' : 'WhatsApp message (even shorter, 60-90 words)'}
SENDER NAME: ${senderName || '(not set - sign off without a name)'}
${services ? `WHAT THE SENDER OFFERS: ${services.value}` : ''}
GOAL: ${opts.goal || 'book a short intro call about automating their workflow'}
TONE: ${opts.tone || 'warm, direct, expert'}

Write the message now.`,
      { maxTokens: 800 }
    )
    const parsed = extractJson<{ subject?: string; body?: string }>(raw)
    if (!parsed?.body) return { ok: false, error: 'The draft came back empty - try again' }
    const draft = await db.outreachDraft.create({
      data: {
        leadId: lead?.id ?? null,
        channel: opts.channel,
        subject: opts.channel === 'email' ? String(parsed.subject || 'Quick idea for ' + (lead?.name ?? 'your team')).slice(0, 200) : null,
        body: String(parsed.body).slice(0, 4000),
        status: 'awaiting_approval',
      },
    })
    await logActivity('outreach', `Drafted ${opts.channel} for ${lead?.name ?? 'generic target'}`, undefined, undefined, lead?.id)
    return { ok: true, draftId: draft.id }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Draft generation failed' }
  }
}

export async function markDraftStatus(id: string, status: string): Promise<{ ok: boolean; error?: string }> {
  const allowed = ['awaiting_approval', 'approved', 'sent', 'dismissed']
  if (!allowed.includes(status)) return { ok: false, error: 'Invalid status' }
  const draft = await db.outreachDraft.findUnique({ where: { id } })
  if (!draft) return { ok: false, error: 'Draft not found' }
  await db.outreachDraft.update({ where: { id }, data: { status } })
  if (draft.leadId) {
    // keep CRM in step with reality
    const next =
      status === 'sent' ? (draft.channel === 'email' ? 'Contacted' : 'Contacted') : status === 'approved' ? 'Contacted' : draft.status === 'sent' ? 'Contacted' : undefined
    if (next) await db.lead.update({ where: { id: draft.leadId }, data: { status: next } }).catch(() => undefined)
    await logActivity('crm', `Lead status: ${draft.leadId} -> ${status}`, undefined, undefined, draft.leadId)
  }
  return { ok: true }
}

export { LEAD_STATUSES }
