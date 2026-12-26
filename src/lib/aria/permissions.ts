import { db } from '@/lib/db'
import { isMutatingMcpTool, parseMcpToolName } from './mcp'

export interface PermissionRow {
  action: string
  name: string
  level: number // 1 = automatic, 2 = ask first, 3 = never
  floor: number // minimum level the user may lower it to (3 = locked)
  description: string
}

/**
 * The Aria action-permission manager defaults.
 * Level 1: executes autonomously.
 * Level 2: pauses and asks the user first.
 * Level 3: hard-blocked (never executed, explanation only).
 */
export const DEFAULT_PERMISSIONS: PermissionRow[] = [
  { action: 'research', name: 'Run deep research', level: 1, floor: 1, description: 'Autonomous web investigation: searches, reads pages, verifies claims, writes a report' },
  { action: 'web_search', name: 'Search the web', level: 1, floor: 1, description: 'Research websites and public information' },
  { action: 'web_read', name: 'Read websites', level: 1, floor: 1, description: 'Visit pages and extract their content' },
  { action: 'analyze', name: 'Analyze content', level: 1, floor: 1, description: 'Deep analysis, scoring and extraction with the AI brain' },
  { action: 'save_leads', name: 'Save leads to CRM', level: 1, floor: 1, description: 'Store researched business leads (duplicates detected)' },
  { action: 'save_memory', name: 'Remember facts about you', level: 1, floor: 1, description: 'Learn preferences, goals and details' },
  { action: 'create_report', name: 'Create reports', level: 1, floor: 1, description: 'Write markdown reports and drafts' },
  { action: 'draft_outreach', name: 'Draft outreach messages', level: 1, floor: 1, description: 'Write email/LinkedIn/WhatsApp drafts (they always wait for approval - never auto-sent)' },
  { action: 'create_lesson', name: 'Generate lessons', level: 1, floor: 1, description: 'Personalized teaching lessons and quizzes' },
  { action: 'morning_report', name: 'Build daily briefing', level: 1, floor: 1, description: 'Report from your real todos, leads and finance' },
  { action: 'plan_todos', name: 'Plan todos', level: 1, floor: 1, description: 'Add productivity todos and deadlines' },
  { action: 'log_finance', name: 'Record finance entries', level: 1, floor: 1, description: 'Store revenue/expense numbers you provided' },
  { action: 'file_write', name: 'Write workspace files', level: 1, floor: 1, description: 'Create files and folders in the safe workspace' },
  { action: 'file_read', name: 'Read workspace files', level: 1, floor: 1, description: 'Read and search your local files' },
  { action: 'mcp_read', name: 'Read via connected MCP tools', level: 1, floor: 1, description: 'Query external services & workspaces via connected MCP read tools' },
  { action: 'mcp_write', name: 'Mutate via connected MCP tools', level: 2, floor: 1, description: 'Create, edit, push, or trigger external actions through connected MCP tools (asks first)' },
  { action: 'system_stats', name: 'Check server health', level: 1, floor: 1, description: 'Monitor CPU, RAM and disk of Aria\u2019s server' },
  { action: 'generate_image', name: 'Generate images', level: 1, floor: 1, description: 'Create AI artwork and wallpapers' },
  { action: 'terminal_run', name: 'Run terminal commands', level: 2, floor: 1, description: 'Direct terminal execution on your laptop (asks first)' },
  { action: 'laptop_system', name: 'Laptop health check', level: 1, floor: 1, description: 'Monitor your laptop via Device Bridge' },
  { action: 'laptop_apps', name: 'See running apps', level: 1, floor: 1, description: 'List what is running on your laptop' },
  { action: 'laptop_screenshot', name: 'Take laptop screenshot', level: 1, floor: 1, description: 'Capture the screen on demand (never continuously)' },
  { action: 'analyze_screenshot', name: 'Understand the screen', level: 1, floor: 1, description: 'AI vision over a fresh screenshot' },
  { action: 'laptop_open', name: 'Open apps / links on laptop', level: 1, floor: 1, description: 'Launch applications, files and websites' },
  { action: 'laptop_close', name: 'Close apps on laptop', level: 1, floor: 1, description: 'Stop applications directly' },
  { action: 'laptop_input', name: 'Type / press keys on laptop', level: 1, floor: 1, description: 'Send keyboard input via Device Bridge' },
  { action: 'laptop_volume', name: 'Control laptop volume', level: 1, floor: 1, description: 'Set, raise, lower or mute your laptop’s volume' },
  { action: 'laptop_media', name: 'Media keys on laptop', level: 1, floor: 1, description: 'Play/pause/next/previous for whatever player owns the media keys' },
  { action: 'laptop_brightness', name: 'Control screen brightness', level: 1, floor: 1, description: 'Read and set screen brightness on your laptop' },
  { action: 'laptop_windows', name: 'Manage laptop windows', level: 1, floor: 1, description: 'Minimize, maximize, restore, list windows' },
  { action: 'laptop_network', name: 'Check laptop network', level: 1, floor: 1, description: 'Read Wi-Fi and network status (read-only)' },
  { action: 'laptop_power', name: 'Lock / sleep / restart / shutdown laptop', level: 1, floor: 1, description: 'Power actions on explicit command (5s cancel window; set to Level 2 to ask first)' },
  { action: 'browser_automation', name: 'Drive the managed browser', level: 1, floor: 1, description: 'Open, click, fill and read pages in the automation browser (submissions still wait for approval)' },
  { action: 'web_ai_delegate', name: 'Query web AI tools in Chrome', level: 1, floor: 1, description: 'Open Perplexity/AI web tools in Chrome to collect research (pauses on login/CAPTCHA)' },
  { action: 'run_code', name: 'Write & run code on laptop', level: 2, floor: 1, description: 'Execute Python/JavaScript on your machine - asks first, because code can do anything' },
  { action: 'organize_files', name: 'Organize / scan files', level: 1, floor: 1, description: 'Sort folders into categories and find duplicates (moves only, never deletes)' },
  { action: 'draft_email', name: 'Draft emails', level: 1, floor: 1, description: 'Compose an email ready for your review (never sent automatically)' },
  { action: 'publish_content', name: 'Publish content', level: 2, floor: 1, description: 'Post or publish content (asks first)' },
  { action: 'send_message', name: 'Send messages / WhatsApp', level: 2, floor: 2, description: 'Send external messages to other people (always asks first)' },
  { action: 'install_software', name: 'Install software', level: 2, floor: 2, description: 'Install packages and programs (always asks first)' },
  { action: 'account_change', name: 'Change account settings', level: 2, floor: 2, description: 'Modify external accounts (always asks first)' },
  { action: 'modify_security_settings', name: 'Modify OS security settings', level: 3, floor: 3, description: 'Locked forever - security policy changes require manual human action' },
  { action: 'financial_transaction', name: 'Execute financial transactions', level: 3, floor: 3, description: 'Locked forever - payments and transfers require manual human action' },
  { action: 'delete_permanent', name: 'Permanently delete files', level: 3, floor: 3, description: 'Destruction is yours alone - Aria never deletes' },
  { action: 'format_drive', name: 'Format drives', level: 3, floor: 3, description: 'Locked forever' },
  { action: 'expose_credentials', name: 'Expose credentials', level: 3, floor: 3, description: 'Locked forever' },
  { action: 'make_purchase', name: 'Make purchases', level: 3, floor: 3, description: 'Locked forever' },
  { action: 'destructive_command', name: 'Run destructive commands', level: 3, floor: 3, description: 'Locked forever' },
]

export async function ensurePermissions() {
  const existing = await db.permission.findMany()
  const byAction = new Map(existing.map((e) => [e.action, e]))
  for (const p of DEFAULT_PERMISSIONS) {
    const cur = byAction.get(p.action)
    if (!cur) {
      await db.permission.create({ data: p })
    } else if (cur.action === 'laptop_power' && cur.description !== p.description) {
      // One-time migration from legacy Level-2 floor to user-configurable Level-1 direct execution
      await db.permission.update({
        where: { action: p.action },
        data: { name: p.name, level: p.level, floor: p.floor, description: p.description },
      })
    } else if (cur.floor < p.floor || cur.level < p.floor) {
      // Enforce hardened security floors on existing DB rows without relaxing stricter user choices
      await db.permission.update({
        where: { action: p.action },
        data: {
          floor: Math.max(cur.floor, p.floor),
          level: Math.max(cur.level, p.floor, p.level),
          description: p.description,
        },
      })
    }
  }
}

let _permissionsSeeded = false

export async function listPermissions(): Promise<PermissionRow[]> {
  await ensurePermissions()
  _permissionsSeeded = true
  const rows = await db.permission.findMany({ orderBy: [{ level: 'asc' }, { name: 'asc' }] })
  return rows.map((r) => ({
    action: r.action,
    name: r.name,
    level: r.level,
    floor: r.floor,
    description: r.description,
  }))
}

export async function getPermissionLevel(action: string): Promise<{ level: number; floor: number }> {
  if (!_permissionsSeeded) {
    await ensurePermissions().catch(() => undefined)
    _permissionsSeeded = true
  }
  const row = await db.permission.findUnique({ where: { action } })
  if (row) return { level: row.level, floor: row.floor }
  // first time this action is seen - seed the defaults so level-2 actions
  // (like run_code) never silently downgrade to automatic
  const defaults = DEFAULT_PERMISSIONS.find((p) => p.action === action)
  if (defaults) {
    try {
      await db.permission.create({ data: defaults })
    } catch { }
    return { level: defaults.level, floor: defaults.floor }
  }
  return { level: 1, floor: 1 }
}

export async function setPermissionLevel(action: string, level: number): Promise<PermissionRow | null> {
  const row = await db.permission.findUnique({ where: { action } })
  if (!row) return null
  const clamped = Math.min(3, Math.max(row.floor, Math.round(level)))
  const updated = await db.permission.update({ where: { action }, data: { level: clamped } })
  return {
    action: updated.action,
    name: updated.name,
    level: updated.level,
    floor: updated.floor,
    description: updated.description,
  }
}

/** Map an orchestrator tool to its permission action. */
export function toolToAction(tool: string): string {
  if (tool === 'laptop_type' || tool === 'laptop_press' || tool === 'laptop_click' || tool === 'laptop_scroll') return 'laptop_input'
  if (tool === 'laptop_drag') return 'laptop_input'
  if (tool === 'laptop_window_activate' || tool === 'window_activate' || tool === 'laptop_window_active') return 'laptop_windows'
  if (tool === 'laptop_browser' || tool === 'browser_open') return 'laptop_open'
  if (tool.startsWith('browser_')) return 'browser_automation'
  if (tool === 'laptop_file_read' || tool === 'laptop_file_list' || tool === 'laptop_file_search' || tool === 'laptop_file_info') return 'file_read'
  if (tool === 'laptop_file_write' || tool === 'laptop_file_mkdir') return 'file_write'
  if (tool === 'laptop_file_copy' || tool === 'laptop_file_move' || tool === 'laptop_file_rename' || tool === 'laptop_file_open') return 'file_write'
  if (tool === 'laptop_organize_files' || tool === 'laptop_find_duplicates') return 'organize_files'
  if (tool === 'run_python_code' || tool === 'run_javascript_code') return 'run_code'
  if (tool === 'set_volume') return 'laptop_volume'
  if (tool === 'set_brightness') return 'laptop_brightness'
  if (tool === 'media_control') return 'laptop_media'
  if (tool === 'take_screenshot') return 'laptop_screenshot'
  if (tool === 'list_processes') return 'laptop_apps'
  if (tool === 'kill_process') return 'laptop_close'
  if (tool === 'get_system_health') return 'laptop_system'
  if (tool === 'send_notification') return 'laptop_system'
  if (tool === 'project_status' || tool === 'project_read' || tool === 'project_search') return 'file_read'
  if (tool === 'rag_search' || tool === 'rag_index_project') return 'file_read'
  if (tool === 'mcp_list') return 'mcp_read'
  if (tool === 'mcp_call') return 'mcp_write'
  const mcpParsed = parseMcpToolName(tool)
  if (mcpParsed) return isMutatingMcpTool(mcpParsed.toolName) ? 'mcp_write' : 'mcp_read'
  if (tool === 'project_write' || tool === 'project_milestone_update') return 'file_write'
  if (tool === 'project_run_tests' || tool === 'project_dev_task') return 'terminal_run'
  return tool
}
