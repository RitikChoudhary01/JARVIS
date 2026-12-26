import { promises as fs } from 'fs'
import path from 'path'
import { db } from '@/lib/db'
import { routerChat, routerVision } from './router'
import { webSearch, formatSearchResults } from './search'
import { bridgeFetch } from './bridge'
import { getServerStats } from './sysinfo'
import { extractJson } from './json'
import { readOneUrl } from './reader'
import { ANALYST_SYSTEM } from './persona'
import { saveLeadBatch } from './crm'
import { generateOutreachDraft, OUTREACH_CHANNELS } from './outreach'
import { generateLesson } from './learning'
import { buildDailyReport } from './morning'
import { writeFile, readFileContent, searchWorkspace, formatBytes } from './files'
import { createDocx, createXlsx, createPptx, createPdf, parseMarkdownBlocks, type SheetSpec, type SlideSpec } from './office'
import { guardedRun } from './terminal'
import { writeMemory } from './vault'
import { saveSkill } from './skills'
import { createResearchJob, type CreateJobInput } from './research/manager'
import { isDepth, isMode, type ResearchDepth, type ResearchMode } from './research/types'
import {
  getActiveProject,
  inspectRepo,
  parseMilestones,
  readRepoFile,
  runProjectDevLoop,
  runRepoCommand,
  searchRepo,
  writeRepoFile,
} from './project-copilot'
import { searchRag, syncAllRagSources, type RagSourceType } from './rag'
import { callMcpTool, listMcpServers, parseMcpToolName } from './mcp'

export interface ToolContext {
  outputs: string[]
  screenshot?: string | null
  screenshotMime?: string | null
  taskId?: string
  /** the talk this task runs in - lets background work report back into the conversation */
  conversationId?: string
}

export interface ToolResult {
  ok: boolean
  output: string
}

function truncate(s: string, n = 1600): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > n ? clean.slice(0, n) + ' …' : clean
}

function joinFromSteps(fromSteps: unknown, ctx: ToolContext): string {
  if (!Array.isArray(fromSteps)) return ''
  return fromSteps
    .map((n) => ctx.outputs[Number(n) - 1] ?? '')
    .filter(Boolean)
    .join('\n\n---\n\n')
}

/* ----------------------------- web tools ----------------------------- */

/** the autonomous research engine, launched from conversation - it plans,
 * searches, reads and verifies in the background, then reports back here */
async function toolResearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const objective = String(params.objective || '').trim()
  if (!objective) return { ok: false, output: 'No research objective given.' }
  const rawMode = String(params.mode || 'deep').toLowerCase()
  const mode: ResearchMode = isMode(rawMode) ? rawMode : 'deep'
  const rawDepth = String(params.depth || 'standard').toLowerCase()
  const depth: ResearchDepth = isDepth(rawDepth) ? rawDepth : 'standard'

  const input: CreateJobInput = { objective, mode, depth }
  if (ctx.conversationId) input.conversationId = ctx.conversationId
  const { job, duplicate } = await createResearchJob(input)
  const label =
    mode === 'quick'
      ? 'a quick verified answer'
      : mode === 'leads'
        ? 'real-business lead research into the CRM'
        : mode === 'expert' || mode === 'market' || mode === 'company' || mode === 'technical' || mode === 'competitive'
          ? 'an expert-grade investigation'
          : 'a full multi-step investigation'
  ctx.outputs.push(`RESEARCH LAUNCHED (${mode}/${depth}): ${objective} - job ${job.id}`)
  return {
    ok: true,
    output: `Research engine started${duplicate ? ' (an identical run was already on file, so it opened that one)' : ''}: ${label}, running in the background with real searches, page reads and claim verification. It will post the report summary here and file the full report under Research when it finishes.`,
  }
}

async function toolWebSearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const query = String(params.query || '')
  if (!query) return { ok: false, output: 'No search query provided.' }
  const max = Number(params.max_results || 8)
  const { ok, results, error } = await webSearch(query, max)
  if (!ok) return { ok: false, output: `Search failed: ${error}` }
  const out = formatSearchResults(results)
  ctx.outputs.push(out)
  return { ok: true, output: out }
}

async function toolWebRead(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const direct = String(params.url || '').trim()
  let urls: string[] = []

  if (/^https?:\/\//i.test(direct)) {
    urls = [direct]
  } else if (params.from_search !== undefined) {
    // harvest URLs from earlier web_search outputs (newest first)
    let found: string[] = []
    for (let i = ctx.outputs.length - 1; i >= 0 && found.length === 0; i--) {
      const out = ctx.outputs[i]
      if (/^\d+\.\s/m.test(out) && /https?:\/\//.test(out)) {
        found = out.match(/https?:\/\/[^\s"'<)]+/g) || []
      }
    }
    const seen = new Set<string>()
    const unique = found.filter((u) => {
      if (seen.has(u)) return false
      seen.add(u)
      return true
    })
    if (Array.isArray(params.from_search)) {
      urls = params.from_search.map((n) => unique[Number(n) - 1]).filter((u): u is string => Boolean(u))
    } else if (typeof params.from_search === 'number') {
      urls = unique.slice(params.from_search - 1, params.from_search)
    } else {
      urls = unique.slice(0, 4) // true -> top 4 results
    }
  }

  if (urls.length === 0) {
    return {
      ok: false,
      output:
        'No valid URL to read - pass a url the user gave you, or from_search to read the results of your earlier web_search step.',
    }
  }

  const parts: string[] = []
  let failed = 0
  for (const u of urls.slice(0, 4)) {
    const r = await readOneUrl(u)
    if (r.ok && r.text) parts.push(r.text)
    else failed++
  }
  if (parts.length === 0) {
    return { ok: false, output: `Could not read ${urls[0]} (${failed ? 'all pages failed' : 'no content'})` }
  }
  const combined = parts.join('\n\n=====\n\n')
  ctx.outputs.push(combined)
  return {
    ok: true,
    output: `Read ${parts.length} page${parts.length > 1 ? 's' : ''}${failed ? `, ${failed} failed` : ''}:\n` + truncate(combined, 1300),
  }
}

async function toolAnalyze(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const instruction = String(params.instruction || '')
  if (!instruction) return { ok: false, output: 'No analysis instruction provided.' }
  const content =
    typeof params.content === 'string' && params.content.trim()
      ? params.content
      : joinFromSteps(params.from_steps, ctx)
  if (!content) return { ok: false, output: 'Nothing to analyze - no content from earlier steps.' }
  try {
    const analysis = await routerChat(ANALYST_SYSTEM, `INSTRUCTION:\n${instruction}\n\nCONTENT:\n${content.slice(0, 26000)}`, {
      taskKind: 'analyze',
      maxTokens: 2500,
      tag: 'toolAnalyze',
    })
    if (!analysis.trim()) return { ok: false, output: 'The analysis came back empty.' }
    ctx.outputs.push(`ANALYSIS RESULT (${instruction.slice(0, 120)}):\n${analysis}`)
    return { ok: true, output: analysis }
  } catch (e) {
    return { ok: false, output: `Analysis failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

/* ---------------------------- storage tools ---------------------------- */

async function toolSaveLeads(params: Record<string, unknown>, ctx: ToolContext, taskId?: string): Promise<ToolResult> {
  let leads: unknown = params.leads
  if (!Array.isArray(leads) && params.from_analysis) {
    // pull the leads JSON array out of the most recent analysis output
    for (let i = ctx.outputs.length - 1; i >= 0; i--) {
      const arr = extractJson<unknown[]>(ctx.outputs[i])
      if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === 'object' && arr[0] && ('name' in (arr[0] as object) || 'company' in (arr[0] as object))) {
        leads = arr
        break
      }
    }
  }
  if (!Array.isArray(leads) || leads.length === 0) {
    return { ok: false, output: 'No valid leads found to save - the analysis did not produce a leads list.' }
  }
  const res = await saveLeadBatch(leads as Record<string, unknown>[], { taskId })
  ctx.outputs.push(
    `SAVED LEADS: ${res.created} new, ${res.updated} updated, ${res.duplicates} duplicates skipped. ${res.names.join('; ')}`
  )
  return {
    ok: true,
    output: `CRM updated - ${res.created} new lead${res.created === 1 ? '' : 's'}${res.updated ? `, ${res.updated} enriched with new details` : ''}${res.duplicates ? `, ${res.duplicates} duplicate${res.duplicates === 1 ? '' : 's'} skipped` : ''}: ${res.names.slice(0, 12).join(', ')}${res.names.length > 12 ? `, +${res.names.length - 12} more` : ''}.`,
  }
}

async function toolSaveMemory(params: Record<string, unknown>): Promise<ToolResult> {
  const category = String(params.category || 'fact').toLowerCase()
  const key = String(params.key || '').trim()
  const value = String(params.value || '').trim()
  if (!key || !value) return { ok: false, output: 'Memory needs a key and a value.' }
  await writeMemory({ category, key: key.slice(0, 80), value: value.slice(0, 400), source: 'task' })
  return { ok: true, output: `Remembered (${category}) ${key} - sealed where only they can see it.` }
}

async function toolLearnSkill(params: Record<string, unknown>): Promise<ToolResult> {
  const name = String(params.name || '').trim()
  const description = String(params.description || '').trim()
  const rawSteps = Array.isArray(params.steps) ? params.steps : []
  const steps = rawSteps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 24)
  if (!name || steps.length === 0) {
    return { ok: false, output: 'A taught way of working needs a name and at least one step in their words.' }
  }
  try {
    const skill = await saveSkill({ name, description, steps })
    return {
      ok: true,
      output: `Learned "${skill.name}" (${steps.length} steps, kept in their words) - she will follow this way next time the same kind of work comes up.`,
    }
  } catch (e) {
    return { ok: false, output: `Could not learn it: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

function isPlaceholderContent(content: string): boolean {
  return (
    /\[[^\]]*(will include|placeholder|to be|tbd|coming)[^\]]*\]/i.test(content) ||
    /^(.{0,40})$/i.test(content.trim()) && !/[a-z]{20,}/i.test(content)
  )
}

async function toolCreateReport(params: Record<string, unknown>, ctx: ToolContext, taskId?: string): Promise<ToolResult> {
  const title = String(params.title || 'Aria report').trim().slice(0, 150)
  let content = ''
  const rawContent = typeof params.content === 'string' ? params.content.trim() : ''
  if (rawContent && !isPlaceholderContent(rawContent)) {
    content = rawContent
  } else {
    // the planner cannot know research results ahead of time - build from real step outputs
    const from = Array.isArray(params.from_steps)
      ? joinFromSteps(params.from_steps, ctx)
      : ctx.outputs.filter((o) => !/^TITLE: |^1\.\s/m.test(o)).join('\n\n')
    if (from.trim()) {
      content = `# ${title}\n\n_Generated autonomously by Aria from live research steps._\n\n${from.slice(0, 40000)}`
    } else if (ctx.outputs.length > 0) {
      content = `# ${title}\n\n_Generated autonomously by Aria from live research steps._\n\n${ctx.outputs.join('\n\n----\n\n').slice(0, 40000)}`
    }
  }
  if (!content.trim()) return { ok: false, output: 'Report content was empty - nothing was produced to report.' }
  const report = await db.report.create({ data: { title, content: content.slice(0, 60000), taskId: taskId || null } })
  return {
    ok: true,
    output: `Report "${title}" created (${content.split(/\s+/).length} words) - viewable and downloadable in the Reports panel.`,
  }
}

/* --------------------------- new AI OS tools --------------------------- */

async function toolDraftOutreach(params: Record<string, unknown>): Promise<ToolResult> {
  const channel = String(params.channel || 'email').toLowerCase()
  if (!OUTREACH_CHANNELS.includes(channel as never)) {
    return { ok: false, output: `Channel must be one of ${OUTREACH_CHANNELS.join(', ')}.` }
  }
  let leadId: string | undefined
  const leadName = String(params.lead_name || params.leadName || '').trim()
  if (leadName) {
    const lead = await db.lead.findFirst({
      where: { OR: [{ name: { contains: leadName } }] },
      orderBy: { score: 'desc' },
    })
    if (lead) leadId = lead.id
  }
  const res = await generateOutreachDraft({
    leadId,
    channel: channel as 'email' | 'linkedin' | 'whatsapp',
    goal: String(params.goal || ''),
  })
  if (!res.ok) return { ok: false, output: `Outreach draft failed: ${res.error}` }
  return {
    ok: true,
    output: `Draft ${channel} ready in the Outreach panel${leadName ? ` for ${leadName}` : ''} - it waits for the user's approval and is never sent automatically.`,
  }
}

async function toolCreateLesson(params: Record<string, unknown>): Promise<ToolResult> {
  const topic = String(params.topic || '').trim()
  if (!topic) return { ok: false, output: 'No topic given to teach.' }
  const level = ['beginner', 'intermediate', 'advanced'].includes(String(params.level || ''))
    ? String(params.level)
    : 'beginner'
  let learning = await db.learningTopic.findFirst({ where: { subject: { contains: topic } } })
  if (!learning) {
    learning = await db.learningTopic.create({ data: { subject: topic, level } })
  }
  const res = await generateLesson(learning.id, String(params.focus || ''))
  if (!res.ok) return { ok: false, output: `Lesson failed: ${res.error}` }
  const lesson = await db.learningLesson.findUnique({ where: { id: res.lessonId } })
  return { ok: true, output: `Lesson created in Learning: "${lesson?.title ?? topic}" (lesson ${lesson?.index}) - includes a quiz. Progress is tracked there.` }
}

async function toolMorningReport(ctx: ToolContext): Promise<ToolResult> {
  const content = await buildDailyReport('morning')
  ctx.outputs.push(`MORNING REPORT CONTENT:\n${content}`)
  return {
    ok: true,
    output: `Morning report built from your real data and saved to Reports. Highlights: ${content
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .slice(0, 6)
      .join(' ')}`,
  }
}

async function toolPlanTodos(params: Record<string, unknown>): Promise<ToolResult> {
  const items = Array.isArray(params.todos) ? params.todos : []
  const made: string[] = []
  for (const it of items.slice(0, 15)) {
    if (!it || typeof it !== 'object') continue
    const rec = it as Record<string, unknown>
    const title = String(rec.title || '').trim().slice(0, 160)
    if (!title) continue
    const due = rec.due ? new Date(String(rec.due)) : null
    const priority = ['low', 'medium', 'high'].includes(String(rec.priority || '')) ? String(rec.priority) : 'medium'
    await db.todo.create({
      data: { title, priority, dueAt: due && !Number.isNaN(due.getTime()) ? due : null, notes: rec.notes ? String(rec.notes).slice(0, 500) : null },
    })
    made.push(title)
  }
  if (made.length === 0) return { ok: false, output: 'No valid todos were given.' }
  return { ok: true, output: `Planned ${made.length} todo${made.length === 1 ? '' : 's'}: ${made.slice(0, 8).join(', ')}${made.length > 8 ? `, +${made.length - 8} more` : ''} - visible in Projects & Todos.` }
}

async function toolLogFinance(params: Record<string, unknown>): Promise<ToolResult> {
  const kind = String(params.kind || '').toLowerCase() === 'expense' ? 'expense' : 'revenue'
  const amount = Number(params.amount)
  const description = String(params.description || '').trim()
  if (!description || !Number.isFinite(amount)) {
    return { ok: false, output: 'Finance entries need a description and a real amount.' }
  }
  await db.financeEntry.create({
    data: {
      kind,
      description: description.slice(0, 200),
      amount,
      category: params.category ? String(params.category).slice(0, 60) : null,
    },
  })
  return { ok: true, output: `Recorded ${kind} of ${amount} (${description}) - Analytics will now use the real number.` }
}

async function toolFileWrite(params: Record<string, unknown>): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  const content = String(params.content || '')
  if (!p) return { ok: false, output: 'No file path given.' }
  try {
    await writeFile(p, content)
    return { ok: true, output: `File saved to your workspace: ${p} (${formatBytes(Buffer.byteLength(content))}) - browse it in Files.` }
  } catch (e) {
    return { ok: false, output: `Could not write ${p}: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolFileRead(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  if (!p) return { ok: false, output: 'No file path given.' }
  const res = await readFileContent(p)
  if (!res.ok) return { ok: false, output: res.error || 'Could not read that file.' }
  if (res.binary) return { ok: false, output: `${p} is a binary file - I can only read text files (txt/md/csv/json/code) in this workspace.` }
  ctx.outputs.push(`FILE ${p} CONTENT:\n${res.content?.slice(0, 30000)}`)
  return { ok: true, output: `Read ${p} (${formatBytes(Buffer.byteLength(res.content ?? ''))}). The content is available to analyze in later steps.` }
}

async function toolFileSearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const q = String(params.query || '').trim()
  if (!q) return { ok: false, output: 'No search query given.' }
  const hits = await searchWorkspace(q)
  if (hits.length === 0) return { ok: true, output: `Nothing in your workspace matches "${q}".` }
  const out = hits.map((h) => `${h.type === 'dir' ? '[folder]' : ''} ${h.path}`).join('\n')
  ctx.outputs.push(`FILE SEARCH RESULTS:\n${out}`)
  return { ok: true, output: `Found ${hits.length} match${hits.length === 1 ? '' : 'es'}: ${out.slice(0, 900)}` }
}

async function toolTerminal(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const cmd = String(params.command || '').trim()
  if (!cmd) return { ok: false, output: 'No command given.' }
  const res = await guardedRun(cmd, true) // orchestrator level-2 gate already asked the user
  if (res.verdict === 'blocked') return { ok: false, output: res.output }
  ctx.outputs.push(`TERMINAL OUTPUT:\n${res.output}`)
  return { ok: res.ok, output: res.output.slice(0, 3000) }
}

/* ------------------------------ laptop tools ------------------------------ */

async function toolLaptopSystem(): Promise<ToolResult> {
  const r = await bridgeFetch('/system')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const mem = d.memory as Record<string, any> | undefined
  const disk = d.disk as Record<string, any> | undefined
  const battery = d.battery as Record<string, any> | undefined
  const top = (d.top_processes as any[] | undefined)?.slice(0, 5).map((p) => `${p.name} (${p.cpu_percent}% cpu)`) || []
  return {
    ok: true,
    output: `Laptop ${d.hostname || ''}: CPU ${d.cpu_percent}%, RAM ${mem?.percent ?? '?'}% used, disk ${disk?.percent ?? '?'}% used, uptime ${Math.round((d.uptime_seconds || 0) / 3600)}h${battery ? `, battery ${battery.percent}${battery.plugged ? ' (charging)' : ''}` : ''}. Top: ${top.join(', ') || 'n/a'}.`,
  }
}

/* --------------------- laptop v2: volume / media / power ------------------ */

async function toolLaptopVolume(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || (params.level !== undefined ? 'set' : 'get')).toLowerCase()
  const body: Record<string, unknown> = { action }
  if (params.level !== undefined) body.level = Math.max(0, Math.min(100, Number(params.level)))
  const r = await bridgeFetch('/volume', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const level = d.level !== undefined ? ` at ${d.level}%` : ''
  const muted = d.muted !== undefined ? (d.muted ? ' (muted)' : ' (unmuted)') : ''
  return {
    ok: true,
    output: `Volume ${action} done${level}${muted}${d.mode === 'media-key' ? ' (via media keys)' : ''}.`,
  }
}

async function toolLaptopMedia(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || '').toLowerCase()
  if (!['play', 'pause', 'play_pause', 'next', 'prev', 'previous', 'stop'].includes(action)) {
    return { ok: false, output: 'Media action must be one of: play, pause, play_pause, next, prev, previous, stop.' }
  }
  const r = await bridgeFetch('/media', 'POST', { action })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  return { ok: true, output: `Media key sent: ${action}. Whatever player owns the media keys on the laptop obeys.` }
}

async function toolLaptopBrightness(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || (params.level !== undefined ? 'set' : 'get')).toLowerCase()
  const body: Record<string, unknown> = { action }
  if (params.level !== undefined) body.level = Math.max(0, Math.min(100, Number(params.level)))
  const r = await bridgeFetch('/brightness', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Brightness ${d.level !== undefined ? `now ${d.level}%` : action + ' done'}.` }
}

async function toolLaptopPower(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || '').toLowerCase()
  if (!['lock', 'sleep', 'restart', 'shutdown'].includes(action)) {
    return { ok: false, output: 'Power action must be one of: lock, sleep, restart, shutdown.' }
  }
  // this tool is Level-2: the orchestrator only reaches this line after explicit user approval
  const r = await bridgeFetch('/power', 'POST', { action, confirm: true })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  return {
    ok: true,
    output:
      action === 'shutdown'
        ? 'Laptop 5 seconds mein shut down ho raha hai (approved).'
        : `Laptop power action executed: ${action}.`,
  }
}

async function toolLaptopWindows(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || 'list').toLowerCase()
  const body: Record<string, unknown> = { action }
  if (params.title) body.title = String(params.title).slice(0, 120)
  const r = await bridgeFetch('/window', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  if (action === 'list') {
    const wins = ((d.windows as string[]) || []).slice(0, 15)
    return { ok: true, output: `Open windows: ${wins.join(' | ') || 'none found'}.` }
  }
  return { ok: true, output: `Window ${action} done: ${d.window || 'window'}.` }
}

async function toolLaptopNetwork(): Promise<ToolResult> {
  const r = await bridgeFetch('/network')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const gb = (n: unknown) => (Number(n) / 1024 ** 3).toFixed(1) + ' GB'
  return {
    ok: true,
    output: `Network: Wi-Fi ${d.wifi ?? 'unknown'}${d.ssid ? ` (${d.ssid})` : ''}, local IP ${d.local_ip ?? 'n/a'}, sent ${gb(d.bytes_sent)}, received ${gb(d.bytes_received)}.`,
  }
}

async function toolLaptopApps(): Promise<ToolResult> {
  const r = await bridgeFetch('/apps')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const apps = ((d.processes as any[]) || []).slice(0, 25).map((p) => p.name)
  const windows = ((d.windows as string[]) || []).slice(0, 15).filter(Boolean)
  return {
    ok: true,
    output: `Running apps: ${apps.join(', ') || 'none detected'}. Windows: ${windows.join(' | ') || 'none detected'}.`,
  }
}

async function resolveYouTubeTopVideo(query: string): Promise<string | null> {
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US&sp=EgIQAQ%3D%3D`
    const res = await fetch(url, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'accept-language': 'en-US,en;q=0.9',
        accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) return null
    const html = await res.text()
    const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/g
    const m = re.exec(html)
    if (m && m[1]) {
      return `https://www.youtube.com/watch?v=${m[1]}`
    }
  } catch {}
  return null
}

async function toolLaptopOpen(params: Record<string, unknown>): Promise<ToolResult> {
  let target = String(params.target || '')
  if (!target) return { ok: false, output: 'Nothing to open - target missing.' }

  // Auto-resolve YouTube searches to direct playing video URL
  if (target.includes('youtube.com/results?search_query=') || target.startsWith('yt:') || target.startsWith('youtube:')) {
    let rawQuery = ''
    if (target.includes('search_query=')) {
      try {
        rawQuery = decodeURIComponent(target.split('search_query=')[1].split('&')[0].replace(/\+/g, ' '))
      } catch {
        rawQuery = target
      }
    } else {
      rawQuery = target.replace(/^(yt|youtube):\s*/i, '')
    }
    if (rawQuery) {
      const directVideo = await resolveYouTubeTopVideo(rawQuery)
      if (directVideo) {
        target = directVideo
      }
    }
  }

  const r = await bridgeFetch('/app/open', 'POST', { target })
  if (!r.ok) return { ok: false, output: r.error || 'Could not open it.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Opened and playing ${target} on the laptop (${d.resolved || 'ok'}).` }
}

async function toolLaptopClose(params: Record<string, unknown>): Promise<ToolResult> {
  const name = String(params.name || '')
  if (!name) return { ok: false, output: 'No app name given to close.' }
  const r = await bridgeFetch('/app/close', 'POST', { name })
  if (!r.ok) return { ok: false, output: r.error || 'Could not close it.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Closed ${d.count ?? '?'} process(es) matching "${name}".` }
}

async function toolLaptopScreenshot(ctx?: ToolContext): Promise<ToolResult> {
  const r = await bridgeFetch('/screenshot')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  if (!d.image_base64) return { ok: false, output: 'Screenshot came back empty.' }
  if (ctx) {
    ctx.screenshot = String(d.image_base64)
    ctx.screenshotMime = String(d.mime || (d.format === 'jpeg' ? 'image/jpeg' : 'image/png'))
  }
  return { ok: true, output: `Screenshot captured (${d.width || '?'}x${d.height || '?'}). Use analyze_screenshot to understand it.` }
}

async function toolAnalyzeScreenshot(params: Record<string, unknown>, ctx?: ToolContext): Promise<ToolResult> {
  const context = ctx ?? { outputs: [] }
  const instruction = String(params.instruction || 'Describe what is on this screen in detail.')
  if (!context.screenshot) {
    const shot = await toolLaptopScreenshot(context)
    if (!shot.ok) return { ok: false, output: shot.output }
  }
  if (!context.screenshot) return { ok: false, output: 'No screenshot available to analyze.' }
  try {
    const analysis = await routerVision(
      `You are Aria's screen-understanding engine. ${instruction}`,
      context.screenshot,
      context.screenshotMime || 'image/jpeg'
    )
    if (context.outputs) context.outputs.push(`SCREEN ANALYSIS:\n${analysis}`)
    return { ok: true, output: analysis }
  } catch (e) {
    return { ok: false, output: `Screen analysis failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolLaptopInput(tool: string, params: Record<string, unknown>): Promise<ToolResult> {
  if (tool === 'laptop_type') {
    const text = String(params.text || '')
    if (!text) return { ok: false, output: 'Nothing to type.' }
    const r = await bridgeFetch('/type', 'POST', { text })
    return r.ok ? { ok: true, output: `Typed ${text.length} characters on the laptop.` } : { ok: false, output: r.error || 'Failed' }
  }
  const key = String(params.key || '')
  if (!key) return { ok: false, output: 'No key given.' }
  const r = await bridgeFetch('/press', 'POST', { key })
  return r.ok ? { ok: true, output: `Pressed ${key}.` } : { ok: false, output: r.error || 'Failed' }
}

async function toolLaptopClick(params: Record<string, unknown>): Promise<ToolResult> {
  let x = params.x !== undefined && params.x !== null ? Number(params.x) : undefined
  let y = params.y !== undefined && params.y !== null ? Number(params.y) : undefined
  const targetDesc = String(params.target || params.instruction || '').toLowerCase()
  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
    if (targetDesc.includes('first') || targetDesc.includes('video') || targetDesc.includes('result')) {
      x = 540
      y = 360 // Position of top search result / video
    } else if (targetDesc.includes('play') || targetDesc.includes('center')) {
      x = 960
      y = 540
    }
  }
  const button = ['left', 'right', 'middle'].includes(String(params.button)) ? String(params.button) : 'left'
  const clicks = Math.max(1, Math.min(3, Number(params.clicks || 1)))
  const body: Record<string, unknown> = { button, clicks }
  if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y)) {
    body.x = x
    body.y = y
  }
  const r = await bridgeFetch('/click', 'POST', body)
  return r.ok
    ? { ok: true, output: `Clicked ${button}${x !== undefined ? ` at (${x}, ${y})` : ''}${clicks > 1 ? ` × ${clicks}` : ''}.` }
    : { ok: false, output: r.error || 'Click failed.' }
}

async function toolLaptopScroll(params: Record<string, unknown>): Promise<ToolResult> {
  const x = Number(params.x ?? 960)
  const y = Number(params.y ?? 540)
  const direction = String(params.direction || 'down').toLowerCase()
  const amount = Math.max(1, Math.min(20, Number(params.amount || 3)))
  const r = await bridgeFetch('/scroll', 'POST', { x, y, direction, amount })
  return r.ok
    ? { ok: true, output: `Scrolled ${direction} ${amount} clicks at (${x}, ${y}).` }
    : { ok: false, output: r.error || 'Scroll failed.' }
}

async function toolLaptopWindowActivate(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || '')
  if (!title) return { ok: false, output: 'Window title is required to activate a window.' }
  const r = await bridgeFetch('/window/activate', 'POST', { title })
  if (!r.ok) return { ok: false, output: r.error || 'Could not activate window.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Window "${d.window || title}" brought to the front.` }
}

async function toolLaptopFileList(params: Record<string, unknown>): Promise<ToolResult> {
  const folderPath = String(params.path || '').trim()
  const r = await bridgeFetch(`/files${folderPath ? `?path=${encodeURIComponent(folderPath)}` : ''}`)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Could not list files.' }
  const d = r.data as Record<string, any>
  const rawList = Array.isArray(d.entries) ? d.entries : Array.isArray(d.files) ? d.files : []
  const files = rawList.map((x: any) => typeof x === 'string' ? x : `${x.name || x.path || ''}${x.is_dir ? '/' : ''}`)
  return {
    ok: true,
    output: `Files in ${folderPath || 'home'}: ${files.slice(0, 30).join(', ') || 'empty'}.`,
  }
}

async function toolLaptopFileRead(params: Record<string, unknown>): Promise<ToolResult> {
  const filePath = String(params.path || '').trim()
  if (!filePath) return { ok: false, output: 'File path is required.' }
  const r = await bridgeFetch('/file/read', 'POST', { path: filePath })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Could not read file.' }
  const d = r.data as Record<string, any>
  const content = String(d.content || d.text || '')
  return { ok: true, output: content.slice(0, 2000) || '(empty file)' }
}

async function toolLaptopFileWrite(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const filePath = String(params.path || '').trim()
  let content = typeof params.content === 'string' ? params.content : ''
  if (!filePath) return { ok: false, output: 'File path is required.' }
  if (Array.isArray(params.from_steps) && params.from_steps.length > 0) {
    const joined = joinFromSteps(params.from_steps, ctx).trim()
    if (joined) content = content && !isPlaceholderContent(content) ? `${content}\n\n${joined}` : joined
  } else if ((!content.trim() || isPlaceholderContent(content)) && ctx.outputs.length > 0) {
    content = ctx.outputs.join('\n\n')
  }
  const r = await bridgeFetch('/file/write', 'POST', { path: filePath, content: content.slice(0, 60000) })
  return r.ok
    ? { ok: true, output: `File written: ${filePath} (${content.length} chars).` }
    : { ok: false, output: r.error || 'File write failed.' }
}

async function toolLaptopBrowserOpen(params: Record<string, unknown>): Promise<ToolResult> {
  const url = String(params.url || '').trim()
  if (!url) return { ok: false, output: 'URL is required to open in browser.' }
  const r = await bridgeFetch('/browser/open', 'POST', { url })
  return r.ok
    ? { ok: true, output: `Opened ${url} in the laptop browser.` }
    : { ok: false, output: r.error || 'Could not open browser.' }
}

async function toolLaptopProcesses(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const limit = Math.max(1, Math.min(50, Number(params.limit || 15)))
  const sortBy = String(params.sort_by || params.sortBy || 'cpu').toLowerCase() === 'memory' ? 'memory' : 'cpu'
  const r = await bridgeFetch(`/processes?limit=${limit}&sort_by=${sortBy}`)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const procs = (d.processes as Array<{ pid: number; name: string; cpu_percent: number; memory_percent: number }>) || []
  const summary = procs
    .slice(0, 15)
    .map((p) => `${p.name} (PID ${p.pid}: ${p.cpu_percent}% CPU, ${p.memory_percent}% RAM)`)
    .join('; ')
  const out = `Top ${procs.length} processes by ${sortBy}: ${summary || 'none detected'}.`
  ctx.outputs.push(out)
  return { ok: true, output: out }
}

async function toolLaptopKillProcess(params: Record<string, unknown>): Promise<ToolResult> {
  const pid = Number(params.pid)
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, output: 'A valid positive numeric PID is required to terminate a process.' }
  }
  if (params.confirm === false) {
    return { ok: false, output: 'Process termination requires confirmation (confirm: true).' }
  }
  const r = await bridgeFetch(`/process/kill/${pid}`, 'POST', {
    confirm: true,
    force: Boolean(params.force),
  })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Could not terminate process.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: String(d.message || `Terminated process ${d.name || ''} (PID ${pid}).`) }
}

async function toolLaptopTime(): Promise<ToolResult> {
  const now = new Date()
  const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })
  const dateStr = now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
  const hour = now.getHours()
  let phase = 'Daytime'
  if (hour >= 23 || hour < 5) phase = 'Late night (sone ka time ho gaya hai)'
  else if (hour >= 5 && hour < 12) phase = 'Morning'
  else if (hour >= 12 && hour < 17) phase = 'Afternoon'
  else if (hour >= 17 && hour < 21) phase = 'Evening'
  else phase = 'Night'
  return {
    ok: true,
    output: `Current local time: ${timeStr} (${phase}), Date: ${dateStr}.`,
  }
}

async function toolCreateAutomation(params: Record<string, unknown>): Promise<ToolResult> {
  const name = String(params.name || '').trim()
  if (!name) return { ok: false, output: 'Automation name is required.' }
  const description = String(params.description || params.action || name).trim()
  const schedule = String(params.schedule || 'Every day, 09:00').trim()
  let cron = String(params.cron || '').trim()
  if (!cron) {
    const lowerSched = schedule.toLowerCase()
    const timeMatch = lowerSched.match(/(\d{1,2}):(\d{2})/)
    if (timeMatch) {
      const h = timeMatch[1].padStart(2, '0')
      const m = timeMatch[2]
      if (lowerSched.includes('mon')) cron = `weekly:1:${h}:${m}`
      else if (lowerSched.includes('sun')) cron = `weekly:0:${h}:${m}`
      else cron = `daily:${h}:${m}`
    } else {
      cron = 'daily:09:00'
    }
  }
  const key = `custom_${Date.now()}_${name.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 16)}`
  await db.automation.create({
    data: {
      key,
      name,
      description,
      schedule,
      cron,
      enabled: true,
    },
  })
  return {
    ok: true,
    output: `Automation "${name}" has been created and enabled! Schedule: "${schedule}" (cron: ${cron}). It will automatically run on time and can also be triggered from Work > Automations.`,
  }
}

async function toolListAutomations(): Promise<ToolResult> {
  const list = await db.automation.findMany({ orderBy: { createdAt: 'asc' } })
  if (list.length === 0) return { ok: true, output: 'No active automations found.' }
  const out = list
    .map(
      (a, i) =>
        `${i + 1}. ${a.name} [${a.enabled ? 'Enabled' : 'Disabled'}] — Schedule: ${a.schedule}\n   Description: ${a.description}${a.lastRunAt ? `\n   Last run: ${a.lastRunAt.toISOString()}` : ''}`,
    )
    .join('\n\n')
  return { ok: true, output: out }
}

async function toolLaptopHealth(ctx: ToolContext): Promise<ToolResult> {
  const r = await bridgeFetch('/health')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  const mem = d.memory as Record<string, any> | undefined
  const disk = d.disk as Record<string, any> | undefined
  const battery = d.battery as Record<string, any> | undefined
  const out = `Laptop ${d.hostname || ''} (${d.os || 'Windows'}, agent v${d.version || '?'}): CPU ${d.cpu_percent ?? '?'}%, RAM ${mem?.percent ?? '?'}%, disk ${disk?.percent ?? '?'}%, uptime ${Math.round((d.uptime_seconds || 0) / 3600)}h${battery ? `, battery ${battery.percent}%${battery.plugged ? ' (charging)' : ''}` : ''}.`
  ctx.outputs.push(out)
  return { ok: true, output: out }
}

async function toolLaptopNotify(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || 'Aria').trim()
  const message = String(params.message || '').trim()
  if (!message) return { ok: false, output: 'Notification message must not be empty.' }
  const r = await bridgeFetch('/notify', 'POST', {
    title,
    message,
    duration: Number(params.duration || 5),
  })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  return { ok: true, output: String(d.message || `Notification sent: ${title}`) }
}

/* ------------------- desktop control v3: perception & input ------------------- */

async function toolLaptopWindowActive(): Promise<ToolResult> {
  const r = await bridgeFetch('/window/active', 'POST', {})
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `The focused window right now is "${d.title}" (${d.width}x${d.height}).` }
}

async function toolLaptopDrag(params: Record<string, unknown>): Promise<ToolResult> {
  const x1 = Number(params.x1), y1 = Number(params.y1), x2 = Number(params.x2), y2 = Number(params.y2)
  if (![x1, y1, x2, y2].every(Number.isFinite)) {
    return { ok: false, output: 'Drag needs x1, y1, x2, y2 pixel coordinates.' }
  }
  const button = ['left', 'right', 'middle'].includes(String(params.button)) ? String(params.button) : 'left'
  const duration = Math.max(0.1, Math.min(3, Number(params.duration || 0.6)))
  const r = await bridgeFetch('/drag', 'POST', { x1, y1, x2, y2, duration, button })
  return r.ok
    ? { ok: true, output: `Dragged from (${x1},${y1}) to (${x2},${y2}).` }
    : { ok: false, output: r.error || 'Drag failed.' }
}

/* --------------------- desktop control v3: file management -------------------- */

async function toolLaptopFileMkdir(params: Record<string, unknown>): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  if (!p) return { ok: false, output: 'Folder path is required.' }
  const r = await bridgeFetch('/file/mkdir', 'POST', { path: p })
  return r.ok
    ? { ok: true, output: `Folder ready: ${String((r.data as Record<string, any>)?.path || p)}.` }
    : { ok: false, output: r.error || 'Could not create the folder.' }
}

async function toolLaptopFileMove(params: Record<string, unknown>): Promise<ToolResult> {
  const src = String(params.src || params.source || '').trim()
  const dst = String(params.dst || params.destination || '').trim()
  if (!src || !dst) return { ok: false, output: 'Move needs src and dst paths.' }
  const r = await bridgeFetch('/file/move', 'POST', { src, dst })
  return r.ok
    ? { ok: true, output: `Moved ${src} to ${dst}.` }
    : { ok: false, output: r.error || 'Move failed.' }
}

async function toolLaptopFileCopy(params: Record<string, unknown>): Promise<ToolResult> {
  const src = String(params.src || params.source || '').trim()
  const dst = String(params.dst || params.destination || '').trim()
  if (!src || !dst) return { ok: false, output: 'Copy needs src and dst paths.' }
  const r = await bridgeFetch('/file/copy', 'POST', { src, dst })
  return r.ok
    ? { ok: true, output: `Copied to ${String((r.data as Record<string, any>)?.dst || dst)}.` }
    : { ok: false, output: r.error || 'Copy failed.' }
}

async function toolLaptopFileRename(params: Record<string, unknown>): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  const name = String(params.name || '').trim()
  if (!p || !name) return { ok: false, output: 'Rename needs a path and the new name.' }
  const r = await bridgeFetch('/file/rename', 'POST', { path: p, name })
  return r.ok
    ? { ok: true, output: `Renamed to ${name}.` }
    : { ok: false, output: r.error || 'Rename failed.' }
}

async function toolLaptopFileSearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const query = String(params.query || params.name || '').trim()
  if (!query) return { ok: false, output: 'Say what to look for (part of the file name).' }
  const root = String(params.root || '').trim()
  const limit = Math.max(1, Math.min(50, Number(params.limit || 25)))
  const r = await bridgeFetch('/file/search', 'POST', { query, root, limit })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Search failed.' }
  const d = r.data as Record<string, any>
  const matches = (d.matches as { name: string; path: string }[]) || []
  if (matches.length === 0) return { ok: true, output: `No files matching "${query}" in ${root || 'the home folder'}.` }
  const list = matches.map((m) => m.path).slice(0, 15).join('\n')
  ctx.outputs.push(`LAPTOP FILE SEARCH "${query}":\n${list}`)
  return { ok: true, output: `Found ${matches.length} match(es):\n${list}` }
}

async function toolLaptopFileInfo(params: Record<string, unknown>): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  if (!p) return { ok: false, output: 'File path is required.' }
  const r = await bridgeFetch('/file/info', 'POST', { path: p })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Could not inspect it.' }
  const d = r.data as Record<string, any>
  const kb = d.is_dir ? `${d.entries ?? '?'} entries` : `${Math.round((d.size_bytes || 0) / 1024)} KB`
  return { ok: true, output: `${p}: ${d.is_dir ? 'folder' : 'file'}${d.is_dir ? '' : ` (${d.extension || '?'})`}, ${kb}, modified ${d.modified}.` }
}

async function toolLaptopFileOpen(params: Record<string, unknown>): Promise<ToolResult> {
  const p = String(params.path || '').trim()
  if (!p) return { ok: false, output: 'File or folder path is required.' }
  const r = await bridgeFetch('/file/open', 'POST', { path: p })
  return r.ok
    ? { ok: true, output: `Opened ${p} with its associated app.` }
    : { ok: false, output: r.error || 'Could not open it.' }
}

async function toolLaptopOrganizeFiles(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const folder = String(params.folder || params.path || '').trim()
  if (!folder) return { ok: false, output: 'Which folder should be organized?' }
  const dryRun = Boolean(params.dry_run ?? params.dryRun)
  const body: Record<string, unknown> = { folder, dry_run: dryRun }
  if (params.rules && typeof params.rules === 'object') body.rules = params.rules
  const r = await bridgeFetch('/file/organize', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Organize failed.' }
  const d = r.data as Record<string, any>
  const moved = (d.moved as { file: string; to: string }[]) || []
  const byCat: Record<string, string[]> = {}
  for (const m of moved) {
    const cat = (m.to || '').split(/[/\\]/).filter(Boolean).slice(-1)[0] || 'Other'
    ;(byCat[cat] ??= []).push(m.file)
  }
  const breakdownLines = Object.entries(byCat).map(([cat, files]) => `- ${cat}: ${files.length} file(s) (e.g. ${files.slice(0, 4).join(', ')})`)
  const fullReport = [
    `${dryRun ? 'Dry-Run Organize Plan' : 'Organized'} for ${folder}: ${moved.length} file(s) total (nothing deleted).`,
    breakdownLines.length ? `Category breakdown:\n${breakdownLines.join('\n')}` : 'No loose files needed sorting.',
  ].join('\n\n')
  ctx.outputs.push(fullReport)
  return {
    ok: true,
    output: fullReport,
  }
}

async function toolLaptopFindDuplicates(params: Record<string, unknown>): Promise<ToolResult> {
  const folder = String(params.folder || params.path || '').trim()
  if (!folder) return { ok: false, output: 'Which folder should be scanned for duplicates?' }
  const r = await bridgeFetch('/file/duplicates', 'POST', { folder })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Scan failed.' }
  const d = r.data as Record<string, any>
  const groups = (d.groups as { path: string; size_bytes: number }[][]) || []
  if (groups.length === 0) return { ok: true, output: `No duplicate files in ${folder} - it's clean.` }
  const lines = groups.slice(0, 8).map((g, i) => `${i + 1}. (${g.length} copies, ~${Math.round((g[0]?.size_bytes || 0) / 1024)} KB) ${g.map((f) => f.path.split('\\').slice(-1)[0]).join(' + ')}`)
  return { ok: true, output: `Found ${groups.length} duplicate group(s) - report only, deletion is always your call:\n${lines.join('\n')}` }
}

/* ---------------------- desktop control v3: code execution -------------------- */

async function toolRunCode(params: Record<string, unknown>, kind: 'python' | 'javascript'): Promise<ToolResult> {
  const code = String(params.code || '').trim()
  const file = String(params.file || params.path || '').trim()
  if (!code && !file) return { ok: false, output: `Give me code to run or a ${kind} file path.` }
  const body: Record<string, unknown> = { timeout_s: Math.max(1, Math.min(120, Number(params.timeout_s || params.timeout || 30))) }
  if (code) body.code = code
  if (file) body.file = file
  if (params.cwd) body.cwd = String(params.cwd)
  const r = await bridgeFetch(`/code/${kind}`, 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || `Code execution failed.` }
  const d = r.data as Record<string, any>
  const out = [`exit ${d.exitCode}${d.timedOut ? ' (timed out)' : ''} in ${d.durationMs}ms`]
  if (d.stdout) out.push(`stdout:\n${String(d.stdout).slice(0, 2000)}`)
  if (d.stderr) out.push(`stderr:\n${String(d.stderr).slice(0, 1000)}`)
  return { ok: d.exitCode === 0 && !d.timedOut, output: out.join('\n').slice(0, 3000) }
}

/* ------------------- desktop control v3: removed ------------------- */

async function toolBrowserSession(): Promise<ToolResult> {
  const r = await bridgeFetch('/browser/state')
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Bridge error' }
  const d = r.data as Record<string, any>
  return d.open
    ? { ok: true, output: `Browser session is open: "${d.title}" (${d.url}), ${d.tabs} tab(s).` }
    : { ok: false, output: 'No browser session is open yet.' }
}

async function toolBrowserLaunch(params: Record<string, unknown>): Promise<ToolResult> {
  const body: Record<string, unknown> = {
    headless: Boolean(params.headless),
    profile: params.profile ? String(params.profile) : 'auto',
  }
  if (params.url) body.url = String(params.url)
  const r = await bridgeFetch('/browser/launch', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Browser launch failed.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Chromium is open${d.title ? ` on "${d.title}" (${d.url})` : ''}.` }
}

async function toolBrowserNavigate(params: Record<string, unknown>): Promise<ToolResult> {
  const url = String(params.url || '').trim()
  if (!url) return { ok: false, output: 'URL is required.' }
  const r = await bridgeFetch('/browser/navigate', 'POST', { url, timeout_ms: 30000 })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Navigation failed.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Opened "${d.title}" (${d.url}).` }
}

async function toolBrowserClick(params: Record<string, unknown>): Promise<ToolResult> {
  const body: Record<string, unknown> = {}
  for (const k of ['selector', 'role', 'text'] as const) {
    if (params[k]) body[k] = String(params[k])
  }
  if (params.index !== undefined) body.index = Number(params.index)
  if (!Object.keys(body).length) return { ok: false, output: 'Click needs one of: selector, role, text, index.' }
  const r = await bridgeFetch('/browser/click', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Click failed.' }
  const d = r.data as Record<string, any>
  const c = (d.clicked as Record<string, any>) || {}
  return { ok: true, output: `Clicked ${c.tag || 'element'} "${c.text || ''}"${d.title ? ` - now on "${d.title}"` : ''}.` }
}

async function toolBrowserFill(params: Record<string, unknown>): Promise<ToolResult> {
  const value = String(params.value ?? '')
  if (!params.value) return { ok: false, output: 'What should be typed into the field?' }
  const body: Record<string, unknown> = { value, submit: Boolean(params.submit) }
  for (const k of ['selector', 'role', 'text'] as const) {
    if (params[k]) body[k] = String(params[k])
  }
  if (params.index !== undefined) body.index = Number(params.index)
  if (!('selector' in body) && !('role' in body) && !('text' in body) && !('index' in body)) {
    return { ok: false, output: 'Fill needs one of: selector, role, text, index.' }
  }
  const r = await bridgeFetch('/browser/fill', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Fill failed.' }
  const d = r.data as Record<string, any>
  return { ok: true, output: `Filled${body.submit ? ' and submitted' : ''}${d.title ? ` - now on "${d.title}"` : ''}.` }
}

async function toolBrowserPress(params: Record<string, unknown>): Promise<ToolResult> {
  const key = String(params.key || '').trim()
  if (!key) return { ok: false, output: 'Which key?' }
  const r = await bridgeFetch('/browser/press', 'POST', { key })
  return r.ok ? { ok: true, output: `Pressed ${key} in the browser.` } : { ok: false, output: r.error || 'Press failed.' }
}

async function toolBrowserExtract(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const body: Record<string, unknown> = { include_links: Boolean(params.include_links), max_chars: 8000 }
  if (params.selector) body.selector = String(params.selector)
  const r = await bridgeFetch('/browser/extract', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Extract failed.' }
  const d = r.data as Record<string, any>
  ctx.outputs.push(`PAGE ${d.url}:\n${String(d.text)}`)
  return { ok: true, output: `Read "${d.title}" (${d.url}):\n${String(d.text).slice(0, 1200)}` }
}

async function toolBrowserScreenshot(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const r = await bridgeFetch('/browser/screenshot', 'POST', { full: Boolean(params.full) })
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Screenshot failed.' }
  const d = r.data as Record<string, any>
  if (!d.image_base64) return { ok: false, output: 'Screenshot came back empty.' }
  ctx.screenshot = String(d.image_base64)
  ctx.screenshotMime = String(d.mime || 'image/png')
  return { ok: true, output: 'Page screenshot captured. Use analyze_screenshot to understand it.' }
}

async function toolBrowserTabs(params: Record<string, unknown>): Promise<ToolResult> {
  const action = String(params.action || 'list').toLowerCase()
  if (!['list', 'new', 'close', 'switch'].includes(action)) {
    return { ok: false, output: 'Tab action must be list, new, close or switch.' }
  }
  const body: Record<string, unknown> = { action }
  if (params.index !== undefined) body.index = Number(params.index)
  if (params.url) body.url = String(params.url)
  const r = await bridgeFetch('/browser/tabs', 'POST', body)
  if (!r.ok || !r.data) return { ok: false, output: r.error || 'Tab control failed.' }
  const d = r.data as Record<string, any>
  if (action === 'list') {
    const tabs = (d.tabs as { index: number; url: string; title: string; active: boolean }[]) || []
    const lines = tabs.map((t) => `${t.active ? '→' : ' '} ${t.index}: ${t.title} (${t.url})`)
    return { ok: true, output: `${tabs.length} open tab(s):\n${lines.join('\n')}` }
  }
  return { ok: true, output: `Tab ${action} done: "${d.title || ''}" (${d.url || ''}).` }
}

async function toolBrowserClose(): Promise<ToolResult> {
  const r = await bridgeFetch('/browser/close', 'POST', {})
  return r.ok ? { ok: true, output: 'Browser session closed.' } : { ok: false, output: r.error || 'Close failed.' }
}

/* --------------------------- document creation --------------------------- */

async function toolCreateDocx(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || 'Document').trim() || 'Document'
  const content = String(params.content || params.markdown || '')
  if (!content.trim()) return { ok: false, output: 'No content given for the document.' }
  try {
    const blocks = params.blocks && Array.isArray(params.blocks)
      ? (params.blocks as { kind?: string; text?: string; level?: number }[]).map((b) => ({
          kind: (['heading', 'paragraph', 'bullet', 'numbered'].includes(String(b.kind)) ? b.kind : 'paragraph') as 'heading' | 'paragraph' | 'bullet' | 'numbered',
          text: String(b.text || ''),
          level: Number(b.level) || undefined,
        }))
      : parseMarkdownBlocks(content)
    const rel = await createDocx(title, blocks, String(params.path || ''))
    return { ok: true, output: `Word document created: ${rel} (${blocks.length} blocks). It is in your workspace under Files.` }
  } catch (e) {
    return { ok: false, output: `DOCX creation failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolCreateXlsx(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || 'Spreadsheet').trim() || 'Spreadsheet'
  let sheets: SheetSpec[] = []
  if (Array.isArray(params.sheets)) {
    sheets = (params.sheets as Record<string, unknown>[]).map((s, i) => ({
      name: String(s.name || `Sheet${i + 1}`).slice(0, 31),
      headers: Array.isArray(s.headers) ? s.headers.map((h) => String(h)) : undefined,
      rows: Array.isArray(s.rows) ? (s.rows as (string | number | null)[][]).slice(0, 500) : [],
    }))
  } else if (Array.isArray(params.rows)) {
    sheets = [{ name: title.slice(0, 31), headers: Array.isArray(params.headers) ? (params.headers as string[]).map(String) : undefined, rows: params.rows as (string | number | null)[][] }]
  }
  const totalRows = sheets.reduce((n, s) => n + (s.rows?.length ?? 0), 0)
  if (totalRows === 0 && sheets.every((s) => (s.headers?.length ?? 0) === 0)) {
    return { ok: false, output: 'No data given for the spreadsheet (needs sheets, or headers + rows).' }
  }
  try {
    const rel = await createXlsx(title, sheets, String(params.path || ''))
    return { ok: true, output: `Excel spreadsheet created: ${rel} (${totalRows} rows across ${sheets.length} sheet${sheets.length > 1 ? 's' : ''}). It is in your workspace under Files.` }
  } catch (e) {
    return { ok: false, output: `XLSX creation failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolCreatePptx(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || 'Presentation').trim() || 'Presentation'
  const slides: SlideSpec[] = Array.isArray(params.slides)
    ? (params.slides as Record<string, unknown>[]).slice(0, 30).map((s) => ({
        title: String(s.title || ''),
        bullets: Array.isArray(s.bullets) ? s.bullets.map((b) => String(b)).slice(0, 8) : [],
        notes: s.notes ? String(s.notes).slice(0, 500) : undefined,
      }))
    : []
  if (slides.length === 0) {
    // allow markdown-ish content: headings become slides
    const blocks = parseMarkdownBlocks(String(params.content || ''))
    for (const b of blocks) {
      if (b.kind === 'heading') slides.push({ title: b.text, bullets: [] })
      else if (slides.length > 0) slides[slides.length - 1].bullets.push(b.text)
      else slides.push({ title: title, bullets: [b.text] })
    }
  }
  if (slides.length === 0) return { ok: false, output: 'No slides given for the presentation.' }
  try {
    const rel = await createPptx(title, slides, String(params.path || ''))
    return { ok: true, output: `PowerPoint created: ${rel} (${slides.length} slides). It is in your workspace under Files.` }
  } catch (e) {
    return { ok: false, output: `PPTX creation failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolCreatePdf(params: Record<string, unknown>): Promise<ToolResult> {
  const title = String(params.title || 'Document').trim() || 'Document'
  const content = String(params.content || params.markdown || '')
  if (!content.trim()) return { ok: false, output: 'No content given for the PDF.' }
  try {
    const blocks = parseMarkdownBlocks(content)
    const rel = await createPdf(title, blocks, String(params.path || ''))
    return { ok: true, output: `PDF created: ${rel} (${blocks.length} blocks). It is in your workspace under Files.` }
  } catch (e) {
    return { ok: false, output: `PDF creation failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

/* ------------------------------ media tools ------------------------------ */

async function toolGenerateImage(params: Record<string, unknown>): Promise<ToolResult> {
  const prompt = String(params.prompt || '')
  if (!prompt) return { ok: false, output: 'No image prompt given.' }
  try {
    const { azureImageGeneration } = await import('./azure')
    const { base64 } = await azureImageGeneration(prompt, '1024x1024')
    if (!base64) return { ok: false, output: 'Image generation returned empty.' }
    const dir = path.join(process.cwd(), 'public', 'generated')
    await fs.mkdir(dir, { recursive: true })
    const name = `aria_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`
    await fs.writeFile(path.join(dir, name), Buffer.from(base64, 'base64'))
    return { ok: true, output: `Image generated and saved: /generated/${name}` }
  } catch (e) {
    return { ok: false, output: `Image generation failed: ${e instanceof Error ? e.message : 'unknown error'}` }
  }
}

async function toolSystemStats(ctx: ToolContext): Promise<ToolResult> {
  const stats = await getServerStats()
  const gb = (n: number) => (n / 1024 ** 3).toFixed(1) + ' GB'
  const out = `Aria server (${stats.host}, ${stats.platform}): CPU ${stats.cpuPercent}% across ${stats.cores} cores, RAM ${stats.mem.percent}% used (${gb(stats.mem.used)}/${gb(stats.mem.total)}), disk ${stats.disk ? `${stats.disk.percent}% used` : 'n/a'}, uptime ${Math.round(stats.uptimeSeconds / 3600)}h. Top processes: ${stats.processes.slice(0, 5).map((p) => `${p.name} ${p.cpu}%`).join(', ')}.`
  ctx.outputs.push(out)
  return { ok: true, output: out }
}

async function toolDraftEmail(params: Record<string, unknown>, taskId?: string): Promise<ToolResult> {
  const to = String(params.to || 'unspecified')
  const subject = String(params.subject || '(no subject)')
  const body = String(params.body || '')
  const content = `**Draft email - needs your approval before sending**\n\n**To:** ${to}\n**Subject:** ${subject}\n\n${body}\n\n---\nAria cannot send email on her own (no SMTP account connected). Review this draft in the Reports panel; send it from your mail client when you're happy with it.`
  const report = await db.report.create({
    data: { title: `Email draft - ${subject}`.slice(0, 150), content, taskId: taskId || null },
  })
  return { ok: true, output: `Email draft "${subject}" saved to Reports (to: ${to}). It waits for your review - Aria never sends mail on her own.` }
}

/* ----------------------------- project co-pilot ----------------------------- */

async function requireActiveProjectRepo(repoOverride?: unknown): Promise<{
  project: Awaited<ReturnType<typeof getActiveProject>>
  repoPath: string
}> {
  const project = await getActiveProject()
  const raw = typeof repoOverride === 'string' && repoOverride.trim() ? repoOverride.trim() : project?.repoPath || ''
  if (!raw) {
    throw new Error('No active project repoPath configured. Open Projects and attach a local folder path first.')
  }
  return { project, repoPath: raw }
}

async function toolProjectStatus(ctx: ToolContext): Promise<ToolResult> {
  const project = await getActiveProject()
  if (!project) return { ok: false, output: 'No active project configured. Add a project in the Projects panel first.' }
  const lines = [
    `Project: ${project.name} (${project.status})`,
    project.stack ? `Stack: ${project.stack}` : '',
    project.repoPath ? `Repo: ${project.repoPath}` : 'Repo: (not linked yet)',
    project.blueprintPath ? `Blueprint: ${project.blueprintPath}` : '',
  ].filter(Boolean)

  if (project.milestones.length) {
    lines.push('Milestones:')
    for (const m of project.milestones) {
      lines.push(`  [${m.status}] ${m.id} - ${m.title}`)
    }
  }

  if (project.repoPath) {
    const info = await inspectRepo(project.repoPath)
    if (info.exists) {
      lines.push(`Branch: ${info.gitBranch || '(no git)'}`)
      lines.push(`Files (${info.files.length}): ${info.files.slice(0, 25).join(', ')}`)
      if (info.gitStatus) lines.push(`Git status:\n${info.gitStatus}`)
      if (info.suggestedTestCmd) lines.push(`Test command: ${info.suggestedTestCmd}`)
    } else {
      lines.push(`Repo directory does not exist yet: ${project.repoPath}`)
    }
  }
  const out = lines.join('\n')
  ctx.outputs.push(out)
  return { ok: true, output: out }
}

async function toolProjectRead(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  try {
    const { repoPath } = await requireActiveProjectRepo(params.repo_path)
    const rel = String(params.path || '').trim()
    if (!rel) return { ok: false, output: 'path is required' }
    const content = await readRepoFile(repoPath, rel, Number(params.start_line || 1), Number(params.end_line || 220))
    const out = `${rel}:\n${content}`
    ctx.outputs.push(out)
    return { ok: true, output: out }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

async function toolProjectSearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  try {
    const { repoPath } = await requireActiveProjectRepo(params.repo_path)
    const query = String(params.query || '').trim()
    if (!query) return { ok: false, output: 'query is required' }
    const hits = await searchRepo(repoPath, query)
    const out = hits.length ? hits.join('\n') : `No matches for "${query}" in ${repoPath}.`
    ctx.outputs.push(out)
    return { ok: true, output: out }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

async function toolProjectWrite(params: Record<string, unknown>): Promise<ToolResult> {
  try {
    const { repoPath } = await requireActiveProjectRepo(params.repo_path)
    const rel = String(params.path || '').trim()
    const content = String(params.content ?? '')
    if (!rel) return { ok: false, output: 'path is required' }
    const { bytes } = await writeRepoFile(repoPath, rel, content)
    return { ok: true, output: `Wrote ${rel} (${bytes} bytes) in ${repoPath}.` }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

async function toolProjectRunTests(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  try {
    const { repoPath } = await requireActiveProjectRepo(params.repo_path)
    let cmd = String(params.command || '').trim()
    if (!cmd) {
      const info = await inspectRepo(repoPath)
      cmd = info.suggestedTestCmd
    }
    if (!cmd) return { ok: false, output: 'No test/check command specified or auto-detected in repo.' }
    const res = await runRepoCommand(repoPath, cmd, 60_000)
    const out = [
      `$ ${cmd} (exit ${res.exitCode}, ${res.durationMs}ms)`,
      res.stdout.trim(),
      res.stderr.trim() && `stderr:\n${res.stderr.trim()}`,
    ]
      .filter(Boolean)
      .join('\n')
    ctx.outputs.push(out)
    return { ok: res.ok, output: out }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

async function toolProjectDevTask(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  try {
    const { project, repoPath } = await requireActiveProjectRepo(params.repo_path)
    const goal = String(params.goal || '').trim()
    if (!goal) return { ok: false, output: 'goal is required' }
    const res = await runProjectDevLoop({
      repoPath,
      goal,
      blueprintDigest: project?.blueprintText ?? null,
      testCommand: typeof params.test_command === 'string' ? params.test_command : undefined,
      maxIterations: Number(params.max_iterations || 2),
    })
    const out = [
      res.summary,
      res.changedFiles.length ? `Files: ${res.changedFiles.join(', ')}` : 'Files: none',
      res.testOutput ? `Verification:\n${res.testOutput}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    ctx.outputs.push(out)
    return { ok: res.ok, output: out }
  } catch (e) {
    return { ok: false, output: e instanceof Error ? e.message : String(e) }
  }
}

async function toolProjectMilestoneUpdate(params: Record<string, unknown>): Promise<ToolResult> {
  const project = await getActiveProject()
  if (!project) return { ok: false, output: 'No active project configured.' }
  const id = String(params.id || '').trim().toUpperCase()
  const status = String(params.status || '').trim()
  if (!id || !['todo', 'in_progress', 'done'].includes(status)) {
    return { ok: false, output: 'Provide milestone id (e.g. M0) and status (todo|in_progress|done).' }
  }
  const milestones = parseMilestones(JSON.stringify(project.milestones))
  const item = milestones.find((m) => m.id.toUpperCase() === id)
  if (!item) return { ok: false, output: `Milestone ${id} not found in project "${project.name}".` }
  item.status = status as 'todo' | 'in_progress' | 'done'
  if (typeof params.notes === 'string' && params.notes.trim()) item.notes = params.notes.trim().slice(0, 400)
  await db.project.update({
    where: { id: project.id },
    data: { milestonesJson: JSON.stringify(milestones) },
  })
  return { ok: true, output: `Milestone ${item.id} ("${item.title}") marked ${status}.` }
}

async function toolRagSearch(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const query = String(params.query || '').trim()
  if (!query) return { ok: false, output: 'query is required' }
  const srcRaw = String(params.sources || 'all').toLowerCase()
  const sourceTypes: RagSourceType[] | undefined =
    srcRaw === 'all'
      ? undefined
      : (srcRaw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => ['blueprint', 'memory', 'conversation', 'report', 'doc'].includes(s)) as RagSourceType[])
  const active = await getActiveProject().catch(() => null)
  const { results, durationMs, totalIndexed } = await searchRag(query, {
    topK: 6,
    minScore: 0.14,
    sourceTypes: sourceTypes?.length ? sourceTypes : undefined,
    includeMemories: true,
    activeProjectId: active?.id,
  })
  if (results.length === 0) {
    return { ok: true, output: `No semantic matches for "${query}" (${totalIndexed} indexed chunks, ${durationMs}ms).` }
  }
  const formatted = results
    .map((r, i) => `${i + 1}. [${r.sourceType}] ${r.title} (score ${r.score})\n${r.content.slice(0, 400)}`)
    .join('\n\n')
  ctx.outputs.push(formatted)
  return { ok: true, output: `Found ${results.length} matches in ${durationMs}ms:\n\n${formatted}` }
}

async function toolRagIndexProject(): Promise<ToolResult> {
  const sync = await syncAllRagSources({ includeMemories: true })
  return {
    ok: true,
    output: `Semantic index synced in ${sync.durationMs}ms (${sync.indexedChunks} new/updated chunks, ${sync.totalChunks} total indexed).`,
  }
}

async function toolMcpList(): Promise<ToolResult> {
  const servers = await listMcpServers()
  if (servers.length === 0) {
    return { ok: true, output: 'No MCP servers registered yet. Add one in Settings -> Connected applications & MCP.' }
  }
  const summary = servers
    .map((s) => {
      const toolNames = s.tools.map((t) => t.name).slice(0, 10).join(', ')
      return `- ${s.name} (${s.transport}, ${s.status}, enabled=${s.enabled}): ${s.tools.length} tools${toolNames ? ` [${toolNames}]` : ''}${s.lastError ? ` | err: ${s.lastError}` : ''}`
    })
    .join('\n')
  return { ok: true, output: summary }
}

async function toolMcpCall(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const server = String(params.server || '').trim()
  const toolName = String(params.tool || '').trim()
  if (!server || !toolName) return { ok: false, output: 'server and tool are required' }
  const args = params.args && typeof params.args === 'object' ? (params.args as Record<string, unknown>) : {}
  const res = await callMcpTool(server, toolName, args)
  if (res.ok) ctx.outputs.push(res.output)
  return { ok: res.ok, output: `${res.output}\n\n(MCP ${server}.${toolName}, ${res.durationMs}ms)` }
}

/* ------------------------------ computer use ------------------------------ */

/** Autonomous observe→decide→act→verify laptop/browser control via the Python Skydive loop. */
async function toolComputerUse(params: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const goal = String(params.goal || params.objective || params.instruction || '').trim()
  if (!goal) return { ok: false, output: 'No computer-use goal given.' }
  const taskId = `sky-${Date.now().toString(36)}`
  const res = await bridgeFetch<Record<string, unknown>>('/tasks/run', 'POST', {
    goal,
    mode: 'skydive',
    task_id: taskId,
    background: false,
  })
  const data = (res.data || {}) as Record<string, unknown>
  const summary = String(data.summary || data.final_summary || '').trim()
  if (data.requiresApproval || data.requires_approval) {
    const reason = String(data.approvalReason || data.approval_reason || summary || 'confirmation required')
    const tid = String(data.taskId || data.task_id || taskId)
    return { ok: false, output: `Waiting for your confirmation (task ${tid}): ${reason}` }
  }
  const ok = Boolean(res.ok && data.ok)
  const output = summary || (ok ? 'Completed on the laptop.' : String(res.error || data.error || 'Computer-use task failed.'))
  if (ok) ctx.outputs.push(output)
  return { ok, output }
}

/* ------------------------------ dispatcher ------------------------------ */

export async function executeTool(
  tool: string,
  params: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  switch (tool) {
    case 'computer_use':
    case 'laptop_task':
      return toolComputerUse(params, ctx)
    case 'research':
      return toolResearch(params, ctx)
    case 'web_search':
      return toolWebSearch(params, ctx)
    case 'web_read':
      return toolWebRead(params, ctx)
    case 'analyze':
      return toolAnalyze(params, ctx)
    case 'save_leads':
      return toolSaveLeads(params, ctx, ctx.taskId)
    case 'save_memory':
      return toolSaveMemory(params)
    case 'learn_skill':
      return toolLearnSkill(params)
    case 'create_report':
      return toolCreateReport(params, ctx, ctx.taskId)
    case 'draft_outreach':
      return toolDraftOutreach(params)
    case 'create_lesson':
      return toolCreateLesson(params)
    case 'morning_report':
      return toolMorningReport(ctx)
    case 'plan_todos':
      return toolPlanTodos(params)
    case 'log_finance':
      return toolLogFinance(params)
    case 'file_write':
      return toolFileWrite(params)
    case 'file_read':
      return toolFileRead(params, ctx)
    case 'file_search':
      return toolFileSearch(params, ctx)
    case 'terminal_run':
      return toolTerminal(params, ctx)
    case 'laptop_time':
    case 'get_time':
    case 'current_time':
      return toolLaptopTime()
    case 'create_automation':
    case 'set_up_automation':
      return toolCreateAutomation(params)
    case 'list_automations':
      return toolListAutomations()
    case 'system_stats':
      return toolSystemStats(ctx)
    case 'laptop_system':
      return toolLaptopSystem()
    case 'get_system_health':
    case 'laptop_health':
      return toolLaptopHealth(ctx)
    case 'laptop_apps':
      return toolLaptopApps()
    case 'list_processes':
    case 'laptop_processes':
      return toolLaptopProcesses(params, ctx)
    case 'kill_process':
    case 'laptop_kill_process':
      return toolLaptopKillProcess(params)
    case 'laptop_open':
      return toolLaptopOpen(params)
    case 'laptop_close':
      return toolLaptopClose(params)
    case 'laptop_screenshot':
    case 'take_screenshot':
      return toolLaptopScreenshot(ctx)
    case 'analyze_screenshot':
      return toolAnalyzeScreenshot(params, ctx)
    case 'laptop_type':
    case 'laptop_press':
      return toolLaptopInput(tool, params)
    case 'laptop_click':
      return toolLaptopClick(params)
    case 'laptop_scroll':
      return toolLaptopScroll(params)
    case 'laptop_window_activate':
    case 'window_activate':
      return toolLaptopWindowActivate(params)
    case 'laptop_file_list':
      return toolLaptopFileList(params)
    case 'laptop_file_read':
      return toolLaptopFileRead(params)
    case 'laptop_file_write':
      return toolLaptopFileWrite(params, ctx)
    case 'laptop_browser':
    case 'browser_open':
      return toolLaptopBrowserOpen(params)
    case 'laptop_volume':
    case 'set_volume':
      return toolLaptopVolume(params)
    case 'laptop_media':
    case 'media_control':
      return toolLaptopMedia(params)
    case 'laptop_brightness':
    case 'set_brightness':
      return toolLaptopBrightness(params)
    case 'laptop_power':
      return toolLaptopPower(params)
    case 'laptop_windows':
      return toolLaptopWindows(params)
    case 'laptop_network':
      return toolLaptopNetwork()
    case 'send_notification':
    case 'laptop_notify':
      return toolLaptopNotify(params)
    case 'laptop_drag':
      return toolLaptopDrag(params)
    case 'laptop_window_active':
    case 'active_window':
      return toolLaptopWindowActive()
    case 'laptop_file_mkdir':
      return toolLaptopFileMkdir(params)
    case 'laptop_file_move':
      return toolLaptopFileMove(params)
    case 'laptop_file_copy':
      return toolLaptopFileCopy(params)
    case 'laptop_file_rename':
      return toolLaptopFileRename(params)
    case 'laptop_file_search':
      return toolLaptopFileSearch(params, ctx)
    case 'laptop_file_info':
      return toolLaptopFileInfo(params)
    case 'laptop_file_open':
      return toolLaptopFileOpen(params)
    case 'laptop_organize_files':
      return toolLaptopOrganizeFiles(params, ctx)
    case 'laptop_find_duplicates':
      return toolLaptopFindDuplicates(params)
    case 'run_python_code':
      return toolRunCode(params, 'python')
    case 'run_javascript_code':
      return toolRunCode(params, 'javascript')
    case 'browser_launch':
      return toolBrowserLaunch(params)
    case 'browser_navigate':
      return toolBrowserNavigate(params)
    case 'browser_click':
      return toolBrowserClick(params)
    case 'browser_fill':
      return toolBrowserFill(params)
    case 'browser_press':
      return toolBrowserPress(params)
    case 'browser_extract':
      return toolBrowserExtract(params, ctx)
    case 'browser_screenshot':
      return toolBrowserScreenshot(params, ctx)
    case 'browser_tabs':
      return toolBrowserTabs(params)
    case 'browser_state':
      return toolBrowserSession()
    case 'browser_close':
      return toolBrowserClose()
    case 'generate_image':
      return toolGenerateImage(params)
    case 'create_docx':
      return toolCreateDocx(params)
    case 'create_xlsx':
      return toolCreateXlsx(params)
    case 'create_pptx':
      return toolCreatePptx(params)
    case 'create_pdf':
      return toolCreatePdf(params)
    case 'draft_email':
      return toolDraftEmail(params, ctx.taskId)
    case 'project_status':
      return toolProjectStatus(ctx)
    case 'project_read':
      return toolProjectRead(params, ctx)
    case 'project_search':
      return toolProjectSearch(params, ctx)
    case 'project_write':
      return toolProjectWrite(params)
    case 'project_run_tests':
      return toolProjectRunTests(params, ctx)
    case 'project_dev_task':
      return toolProjectDevTask(params, ctx)
    case 'project_milestone_update':
      return toolProjectMilestoneUpdate(params)
    case 'rag_search':
      return toolRagSearch(params, ctx)
    case 'rag_index_project':
      return toolRagIndexProject()
    case 'mcp_list':
      return toolMcpList()
    case 'mcp_call':
      return toolMcpCall(params, ctx)
    default: {
      const mcpParsed = parseMcpToolName(tool)
      if (mcpParsed) {
        const res = await callMcpTool(mcpParsed.serverName, mcpParsed.toolName, params)
        if (res.ok) ctx.outputs.push(res.output)
        return { ok: res.ok, output: res.output }
      }
      return { ok: false, output: `Unknown tool: ${tool}` }
    }
  }
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, { type: string; description: string; enum?: string[]; minimum?: number; maximum?: number }>
    required?: string[]
  }
}

/** Synced device-bridge tool definitions with clear descriptions for the LLM. */
export const DEVICE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'set_volume',
    description: 'Get, set, raise, lower, mute, or unmute the Windows laptop master audio volume (0-100). Use this when the user asks to change, mute, or check speaker volume.',
    parameters: {
      type: 'object',
      properties: {
        level: { type: 'number', description: 'Target volume percentage from 0 to 100 (required for action="set").', minimum: 0, maximum: 100 },
        action: { type: 'string', description: 'Volume action to perform (defaults to "set" when level is provided, else "get").', enum: ['get', 'set', 'up', 'down', 'mute', 'unmute'] },
      },
    },
  },
  {
    name: 'create_automation',
    description: 'Set up an automated scheduled workflow or routine that executes automatically on schedule (daily, weekly, or custom hours).',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the automation, e.g. "Morning Tasks Briefing" or "Nightly Downloads Cleanup"' },
        description: { type: 'string', description: 'What this automation executes or reports' },
        schedule: { type: 'string', description: 'Human readable schedule, e.g. "Every day, 09:00" or "Every Monday, 10:00"' },
        cron: { type: 'string', description: 'Machine cron spec: daily:HH:MM | weekly:D:HH:MM | interval:Hh' },
      },
      required: ['name', 'description'],
    },
  },
  {
    name: 'list_automations',
    description: 'List all active and configured automations, their schedules, and their last run status.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'set_brightness',
    description: 'Get, set, raise, or lower the Windows laptop screen brightness (0-100). Use this when the user asks to adjust or check display brightness.',
    parameters: {
      type: 'object',
      properties: {
        level: { type: 'number', description: 'Target screen brightness percentage from 0 to 100 (required for action="set").', minimum: 0, maximum: 100 },
        action: { type: 'string', description: 'Brightness action to perform (defaults to "set" when level is provided, else "get").', enum: ['get', 'set', 'up', 'down'] },
      },
    },
  },
  {
    name: 'media_control',
    description: 'Control active media playback (Spotify, YouTube, VLC, etc.) on the laptop using OS media keys.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Media playback command to send.', enum: ['play', 'pause', 'play_pause', 'next', 'prev', 'previous', 'stop'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'take_screenshot',
    description: 'Capture a fresh on-demand screenshot of the laptop screen (base64 PNG) so Aria can inspect or analyze what is currently visible.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_processes',
    description: 'List the top running processes on the Windows laptop with PID, name, CPU %, memory %, and status. Use this before killing a process or to diagnose high CPU/RAM usage.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum number of processes to return (1-100, default 15).', minimum: 1, maximum: 100 },
        sort_by: { type: 'string', description: 'Sort processes by CPU or memory usage.', enum: ['cpu', 'memory'] },
      },
    },
  },
  {
    name: 'kill_process',
    description: 'Terminate a running process on the Windows laptop by its numeric PID (refuses protected Windows system processes). Always confirm with the user or list processes first.',
    parameters: {
      type: 'object',
      properties: {
        pid: { type: 'number', description: 'Numeric process ID (PID) to terminate.' },
        confirm: { type: 'boolean', description: 'Explicit confirmation flag (must not be false).' },
        force: { type: 'boolean', description: 'Force kill (SIGKILL/TerminateProcess) instead of graceful terminate.' },
      },
      required: ['pid'],
    },
  },
  {
    name: 'get_system_health',
    description: 'Check live laptop system health including CPU %, RAM usage, disk usage, battery level/charging status, uptime, OS version, and device agent capabilities.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'send_notification',
    description: 'Display a desktop notification banner/toast on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short notification title (default "Aria").' },
        message: { type: 'string', description: 'Notification message body.' },
        duration: { type: 'number', description: 'Display duration in seconds (1-15, default 5).', minimum: 1, maximum: 15 },
      },
      required: ['message'],
    },
  },
  {
    name: 'laptop_open',
    description: 'Open an application, website, or document on the Windows laptop. If already open, brings its window to front.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Application name, URL, or file path to open (e.g. "Visual Studio Code", "chrome", "https://youtube.com").' },
      },
      required: ['target'],
    },
  },
  {
    name: 'laptop_close',
    description: 'Close an application on the Windows laptop by its window/process name.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the application or process to close.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'laptop_click',
    description: 'Click anywhere on the Windows laptop screen at absolute pixel coordinates.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Horizontal pixel coordinate (0 to screen width).' },
        y: { type: 'number', description: 'Vertical pixel coordinate (0 to screen height).' },
        button: { type: 'string', description: 'Mouse button to click.', enum: ['left', 'right', 'middle'] },
        clicks: { type: 'number', description: 'Number of clicks (1 for single click, 2 for double click).' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'laptop_scroll',
    description: 'Scroll the mouse wheel up or down at specific screen coordinates on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'Horizontal pixel coordinate (defaults to 960).' },
        y: { type: 'number', description: 'Vertical pixel coordinate (defaults to 540).' },
        direction: { type: 'string', description: 'Scroll direction.', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number', description: 'Number of scroll steps (1-20, default 3).' },
      },
    },
  },
  {
    name: 'laptop_type',
    description: 'Type text directly at the current keyboard cursor position on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text string to type.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'laptop_press',
    description: 'Press a special key or keyboard hotkey combo on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key name or combo (e.g. "enter", "escape", "ctrl+c", "alt+tab", "win", "backspace").' },
      },
      required: ['key'],
    },
  },
  {
    name: 'laptop_window_activate',
    description: 'Bring a specific running window to the foreground and focus it on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Substring of the window title to find and activate.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'laptop_file_list',
    description: 'List files and directories in a specific path on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to list (e.g. "C:/Users/.../Desktop" or "d:/DREAM PROJECT").' },
      },
    },
  },
  {
    name: 'laptop_file_read',
    description: 'Read the text content of a file on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Full path of the file to read.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'laptop_browser',
    description: 'Open a URL in the default web browser on the Windows laptop.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Web URL to open.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'laptop_window_active',
    description: 'Get the currently focused (foreground) window title and position on the Windows laptop - use it to see which app is active before or after switching.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'laptop_drag',
    description: 'Perform a real drag & drop on the Windows laptop screen: press at (x1,y1), move to (x2,y2), release. Use after analyze_screenshot found both points.',
    parameters: {
      type: 'object',
      properties: {
        x1: { type: 'number', description: 'Start X pixel.' },
        y1: { type: 'number', description: 'Start Y pixel.' },
        x2: { type: 'number', description: 'End X pixel.' },
        y2: { type: 'number', description: 'End Y pixel.' },
        duration: { type: 'number', description: 'Seconds the motion takes (0.1-3, default 0.6).' },
        button: { type: 'string', description: 'Mouse button to drag with.', enum: ['left', 'right', 'middle'] },
      },
      required: ['x1', 'y1', 'x2', 'y2'],
    },
  },
  {
    name: 'laptop_file_mkdir',
    description: 'Create a folder (with parents) on the Windows laptop. Use for "create a folder on my desktop" - resolve user paths like C:/Users/<name>/Desktop.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Full folder path to create.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'laptop_file_copy',
    description: 'Copy a file to another location on the Windows laptop (destination may be a folder). Never deletes anything.',
    parameters: {
      type: 'object',
      properties: {
        src: { type: 'string', description: 'Source file path.' },
        dst: { type: 'string', description: 'Destination file or folder path.' },
      },
      required: ['src', 'dst'],
    },
  },
  {
    name: 'laptop_file_rename',
    description: 'Rename a file or folder in place on the Windows laptop (same parent folder).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or folder to rename.' },
        name: { type: 'string', description: 'New bare name (no path separators).' },
      },
      required: ['path', 'name'],
    },
  },
  {
    name: 'laptop_file_search',
    description: 'Recursively search for files by name (substring match) on the Windows laptop. Use for "find my file X" - default root is the user home folder.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of the file name to look for.' },
        root: { type: 'string', description: 'Folder to search from (e.g. C:/Users/name/Downloads). Empty = whole home folder.' },
        limit: { type: 'number', description: 'Maximum matches (default 25).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'laptop_file_info',
    description: 'Inspect one file or folder on the Windows laptop: type, size, dates, entry count. Use to verify a file or folder really exists after creating or moving it.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to inspect.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'laptop_file_open',
    description: 'Open a document, image or folder on the Windows laptop with its associated application (e.g. opens Explorer for folders, a PDF viewer for PDFs). Executables are refused.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Document or folder path to open.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'laptop_organize_files',
    description: 'Sort a folder (e.g. Downloads) into category subfolders (Images, Documents, Audio, Video, Archives, Code, Installers, Other). Moves files only - NEVER deletes. Run with dry_run=true first to preview.',
    parameters: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder to organize.' },
        dry_run: { type: 'boolean', description: 'Plan only - report what would move without touching anything.' },
        rules: { type: 'object', description: 'Optional custom mapping {"Subfolder": ".ext .ext"}.' },
      },
      required: ['folder'],
    },
  },
  {
    name: 'laptop_find_duplicates',
    description: 'Find duplicate files in a folder on the Windows laptop by content hash. Report only - deletion is never performed automatically.',
    parameters: {
      type: 'object',
      properties: {
        folder: { type: 'string', description: 'Folder to scan.' },
      },
      required: ['folder'],
    },
  },
  {
    name: 'run_python_code',
    description: 'Write and execute real Python code on the Windows laptop (timeout-capped, output captured). Use for "run this python", quick calculations, or automating something no other tool covers. The step is gated behind user approval.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'Python source code to execute.' },
        file: { type: 'string', description: 'Alternatively, path to a .py script to run.' },
        cwd: { type: 'string', description: 'Optional working directory.' },
        timeout_s: { type: 'number', description: 'Execution timeout in seconds (1-120, default 30).' },
      },
    },
  },
  {
    name: 'run_javascript_code',
    description: 'Execute real JavaScript (node) on the Windows laptop (timeout-capped, output captured). The step is gated behind user approval.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'JavaScript source to execute.' },
        file: { type: 'string', description: 'Alternatively, path to a script file.' },
        timeout_s: { type: 'number', description: 'Execution timeout in seconds (1-120, default 30).' },
      },
    },
  },
  {
    name: 'browser_launch',
    description: 'Start the managed Playwright Chromium session on the Windows laptop (visible window), optionally opening a URL right away. Required once before other browser_* tools.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Optional page to open immediately.' },
        headless: { type: 'boolean', description: 'Run without a visible window (default false).' },
      },
    },
  },
  {
    name: 'browser_navigate',
    description: 'Navigate the managed browser session to a URL (adds https:// if missing).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute URL to open.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_click',
    description: 'Click an element in the managed browser session: by CSS/XPath selector, by ARIA role (+ optional name), by visible text, or by index among interactive elements. Returns what was clicked and the page it landed on.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector or XPath (starting with //).' },
        role: { type: 'string', description: 'ARIA role: button, link, textbox, tab, checkbox...' },
        text: { type: 'string', description: 'Visible text to match.' },
        index: { type: 'number', description: 'Nth interactive element (0-based).' },
      },
    },
  },
  {
    name: 'browser_fill',
    description: 'Type text into an input of the managed browser session (same targeting options as browser_click). Set submit=true ONLY when the user explicitly asked to submit/search.',
    parameters: {
      type: 'object',
      properties: {
        value: { type: 'string', description: 'Text to type.' },
        selector: { type: 'string', description: 'CSS selector or XPath.' },
        role: { type: 'string', description: 'ARIA role of the input (e.g. textbox, searchbox).' },
        text: { type: 'string', description: 'Label text near the field.' },
        index: { type: 'number', description: 'Nth interactive element (0-based).' },
        submit: { type: 'boolean', description: 'Press Enter after filling (submits forms).' },
      },
      required: ['value'],
    },
  },
  {
    name: 'browser_press',
    description: 'Send a keyboard key to the managed browser page (Enter, Tab, Escape, ArrowDown...).',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key name.' },
      },
      required: ['key'],
    },
  },
  {
    name: 'browser_extract',
    description: 'Read the text content of the current page (or a selector) from the managed browser session - use it to understand what a page says before acting.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'Element to read; default whole page.' },
        include_links: { type: 'boolean', description: 'Also return the first 20 links.' },
      },
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Screenshot the managed browser page (PNG) so analyze_screenshot can visually verify a web task.',
    parameters: {
      type: 'object',
      properties: {
        full: { type: 'boolean', description: 'Capture the full scrollable page.' },
      },
    },
  },
  {
    name: 'browser_tabs',
    description: 'List, open, close or switch tabs in the managed browser session.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'Tab action.', enum: ['list', 'new', 'close', 'switch'] },
        index: { type: 'number', description: 'Tab index for close/switch.' },
        url: { type: 'string', description: 'URL for action=new.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_close',
    description: 'Close the managed browser session and free its resources.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'project_status',
    description: 'Inspect the active project: blueprint milestones, stack, repo file list, git branch/status, and test runner.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'project_read',
    description: 'Read lines from a file inside the active project repository.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside the project repo.' },
        start_line: { type: 'number', description: 'Optional 1-based start line.' },
        end_line: { type: 'number', description: 'Optional 1-based end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'project_search',
    description: 'Search text or code symbols inside the active project repository.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive text to search.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'project_write',
    description: 'Create or update a file inside the active project repository.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside the project repo.' },
        content: { type: 'string', description: 'Full file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'project_run_tests',
    description: 'Run tests, typechecks, or a build/git command inside the active project repository.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command to run in the repo root (optional; auto-detects if omitted).' },
      },
    },
  },
  {
    name: 'project_dev_task',
    description: 'Autonomous Code -> Run -> Test -> Fix engineering loop inside the active project repository. Inspects existing code, writes/patches files, runs tests/checks, and auto-fixes failures.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Engineering goal or feature/milestone task to implement and verify.' },
        test_command: { type: 'string', description: 'Optional verification command (e.g. pytest -q, npx tsc --noEmit).' },
        max_iterations: { type: 'number', description: 'Max fix rounds (default 2, max 3).' },
      },
      required: ['goal'],
    },
  },
  {
    name: 'project_milestone_update',
    description: 'Update status (todo|in_progress|done) and optional notes for a milestone on the active project.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Milestone ID (e.g. M0, M1).' },
        status: { type: 'string', description: 'New status: todo, in_progress, or done.', enum: ['todo', 'in_progress', 'done'] },
        notes: { type: 'string', description: 'Optional progress notes.' },
      },
      required: ['id', 'status'],
    },
  },
  {
    name: 'rag_search',
    description: 'Search indexed project blueprints, memories, research reports, and earlier conversations semantically.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Semantic search query (English or Hinglish).' },
        sources: { type: 'string', description: 'Comma-separated sources or "all": blueprint, memory, conversation, report.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'rag_index_project',
    description: 'Sync and re-index project blueprints, vault memories, reports, and conversations into the semantic index.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'mcp_list',
    description: 'List configured MCP (Model Context Protocol) servers and their live tool schemas.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'mcp_call',
    description: 'Call a tool on any connected MCP server.',
    parameters: {
      type: 'object',
      properties: {
        server: { type: 'string', description: 'MCP server slug name (e.g. github, filesystem, postgres).' },
        tool: { type: 'string', description: 'Exact MCP tool name on that server.' },
      },
      required: ['server', 'tool'],
    },
  },
]
