import { db } from '@/lib/db'
import { getSettings } from './settings'

export interface IntegrationCard {
  app: string
  name: string
  category: 'device' | 'google' | 'dev' | 'comms' | 'crm'
  status: 'connected' | 'not_connected' | 'error'
  capabilities: string[]
  lastSync: string | null
  note: string
}

/** The honest integration registry - status always reflects reality. */
const REGISTRY: Omit<IntegrationCard, 'status' | 'lastSync'>[] = [
  {
    app: 'device_bridge',
    name: 'Windows Laptop Bridge',
    category: 'device',
    capabilities: ['Open / close / switch apps', 'Type & press keys', 'See the screen on demand', 'Read laptop health', 'Read & organize laptop files'],
    note: 'Download aria_agent.py from the panel, run it on your Windows laptop, paste the tunnel URL - then Aria can really drive the machine.',
  },
  {
    app: 'google_sheets',
    name: 'Google Sheets',
    category: 'google',
    capabilities: ['Read & update spreadsheets', 'Deduplicate rows', 'Append researched leads'],
    note: 'Needs your Google OAuth consent on your deployment - until then, researched leads are saved to the built-in CRM (and CSV export gives you a one-click import into any sheet).',
  },
  {
    app: 'gmail',
    name: 'Gmail',
    category: 'google',
    capabilities: ['Read & summarize mail', 'Search conversations', 'Draft personalized replies'],
    note: 'Drafts are always prepared and approved inside Aria first; sending connects only with your Google OAuth consent.',
  },
  {
    app: 'google_drive',
    name: 'Google Drive',
    category: 'google',
    capabilities: ['Search files', 'Upload reports', 'Organize folders'],
    note: 'Reports also land in your local Files workspace - Drive sync activates with your Google OAuth consent.',
  },
  {
    app: 'google_calendar',
    name: 'Google Calendar',
    category: 'google',
    capabilities: ['Check schedule', 'Create events', 'Set reminders'],
    note: 'Calendar sync activates with your Google OAuth consent; until then use the Projects & Todos planner.',
  },
  {
    app: 'whatsapp',
    name: 'WhatsApp',
    category: 'comms',
    capabilities: ['Draft & approve messages', 'Template follow-ups'],
    note: 'Sending needs a WhatsApp Business API provider you connect; drafts are always approval-gated.',
  },
  {
    app: 'slack',
    name: 'Slack',
    category: 'comms',
    capabilities: ['Send channel updates', 'Daily report digests'],
    note: 'Needs a Slack workspace token to activate.',
  },
  {
    app: 'notion',
    name: 'Notion',
    category: 'work',
    capabilities: ['Save research into databases', 'Create pages'],
    note: 'Needs a Notion integration token to activate.',
  } as never,
  {
    app: 'github',
    name: 'GitHub',
    category: 'dev',
    capabilities: ['Read repos & issues', 'Open pull requests'],
    note: 'Needs your GitHub personal access token to activate.',
  },
  {
    app: 'hubspot',
    name: 'HubSpot',
    category: 'crm',
    capabilities: ['Sync leads', 'Track pipeline'],
    note: 'Needs a HubSpot API key to activate; the built-in CRM keeps working regardless.',
  },
  {
    app: 'airtable',
    name: 'Airtable',
    category: 'crm',
    capabilities: ['Sync leads to bases', 'Update records'],
    note: 'Needs an Airtable personal token to activate.',
  },
]

export async function listIntegrations(): Promise<IntegrationCard[]> {
  const settings = await getSettings()
  for (const r of REGISTRY) {
    await db.integration.upsert({
      where: { app: r.app },
      update: { name: r.name, category: r.category },
      create: { app: r.app, name: r.name, category: r.category, status: 'not_connected' },
    })
  }
  const rows = await db.integration.findMany()
  return rows.map((row) => {
    const meta = REGISTRY.find((r) => r.app === row.app)!
    const connected = row.app === 'device_bridge' ? Boolean(settings.bridgeUrl) : row.status === 'connected'
    return {
      app: row.app,
      name: row.name,
      category: row.category as IntegrationCard['category'],
      status: connected ? 'connected' : row.status === 'error' ? 'error' : 'not_connected',
      capabilities: meta.capabilities,
      lastSync: row.lastSync ? row.lastSync.toISOString() : null,
      note: meta.note,
    }
  })
}
