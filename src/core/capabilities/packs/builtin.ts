import { z } from 'zod'
import { bridgeFetch, engineExecute } from '@/lib/aria/bridge'
import { getServerStats } from '@/lib/aria/sysinfo'
import { readFileContent, searchWorkspace, writeFile } from '@/lib/aria/files'
import { getJarvisWsClient } from '@/core/bridge/ws-client'
import { registerCapability } from '../registry'

let registered = false

async function callRuntimeAction(
  action: string,
  params: Record<string, unknown>,
  confirmed = false,
): Promise<Record<string, unknown>> {
  const ws = getJarvisWsClient()
  if (await ws.connect()) {
    try {
      const wsRes = await ws.rpc('fast.exec', { action, params, confirm: confirmed }, 45_000)
      if (wsRes?.success === false || wsRes?.ok === false) {
        throw new Error(String(wsRes?.error || wsRes?.message || `${action} failed`))
      }
      return wsRes
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      // Only fall back to HTTP if the WS RPC transport failed, not on explicit action errors
      if (!/websocket|timeout|closed|unknown ws rpc/i.test(msg)) {
        throw err
      }
    }
  }
  const res = await engineExecute(action, params, { confirm: confirmed, timeoutMs: 45_000 })
  if (res.status >= 400 || res.data?.success === false || res.data?.ok === false) {
    throw new Error(String(res.data?.error || res.data?.message || `${action} failed (HTTP ${res.status})`))
  }
  return res.data
}

export function ensureBuiltinCapabilitiesRegistered(): void {
  if (registered) return
  registered = true

  registerCapability({
    id: 'system.health',
    name: 'System Health & Telemetry',
    description: 'Read local CPU, RAM, disk, and runtime status without calling an AI model.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'system_stats',
    riskClass: 'safe',
    inputSchema: z.object({}),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: {} },
    sampleInput: {},
    run: async () => {
      const server = await getServerStats()
      const ws = getJarvisWsClient().getStatus()
      return { ok: true, server, wsBridge: ws, summary: `CPU/RAM telemetry collected (WS connected=${ws.connected})` }
    },
  })

  registerCapability({
    id: 'perception.live',
    name: 'Live Desktop Context',
    description: 'Read active Windows foreground application, window title, and screen-diff state.',
    version: '1.0.0',
    category: 'perception',
    permissionKey: 'laptop_system',
    riskClass: 'safe',
    inputSchema: z.object({}),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: {} },
    sampleInput: {},
    run: async () => {
      const ws = getJarvisWsClient()
      if (await ws.connect()) {
        try {
          return await ws.rpc('perception.live', {}, 5000)
        } catch {}
      }
      const res = await bridgeFetch('/perception/live')
      if (!res.ok) throw new Error(res.error || 'Perception bridge unavailable')
      return res.data ?? {}
    },
  })

  registerCapability({
    id: 'os.app_open',
    name: 'Open Windows Application (Fast Path)',
    description: 'Deterministically launch or focus a Windows application without LLM overhead.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_open',
    riskClass: 'low',
    inputSchema: z.object({ target: z.string().min(1) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
    sampleInput: { target: 'notepad' },
    run: async (input, ctx) => callRuntimeAction('launch_application', { target: input.target }, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'os.window_switch',
    name: 'Switch Active Window (Fast Path)',
    description: 'Focus an open Windows application window by title substring.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_open',
    riskClass: 'safe',
    inputSchema: z.object({ title: z.string().min(1) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    sampleInput: { title: 'Chrome' },
    run: async (input, ctx) => callRuntimeAction('switch_application', { title: input.title }, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'os.scroll',
    name: 'Scroll Screen (Fast Path)',
    description: 'Scroll the active desktop or browser viewport up or down.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_input',
    riskClass: 'safe',
    inputSchema: z.object({ direction: z.enum(['up', 'down']).default('down'), amount: z.number().int().min(1).max(20).default(5) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { direction: { type: 'string' }, amount: { type: 'number' } } },
    sampleInput: { direction: 'down', amount: 5 },
    run: async (input, ctx) => callRuntimeAction('scroll_screen', input, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'uia.click',
    name: 'Windows UIA Click (Fast Path)',
    description: 'Click a native Windows UI element semantically via comtypes UIAutomation.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_input',
    riskClass: 'low',
    inputSchema: z.object({
      title: z.string().default(''),
      name: z.string().min(1),
      control_type: z.string().default(''),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: { title: { type: 'string' }, name: { type: 'string' }, control_type: { type: 'string' } },
      required: ['name'],
    },
    run: async (input, ctx) => callRuntimeAction('click_ui_element', input, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'browser.navigate',
    name: 'Chrome Browser Navigate (Fast Path)',
    description: 'Open or navigate to a URL in Playwright CDP / persistent Chrome.',
    version: '1.0.0',
    category: 'browser',
    permissionKey: 'browser_automation',
    riskClass: 'low',
    inputSchema: z.object({
      url: z.string().url(),
      profile: z.enum(['auto', 'cdp', 'persistent', 'managed']).default('auto'),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: { url: { type: 'string' }, profile: { type: 'string' } },
      required: ['url'],
    },
    sampleInput: { url: 'https://example.com', profile: 'auto' },
    run: async (input, ctx) => callRuntimeAction('browser_navigate', input, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'browser.play_youtube',
    name: 'Play YouTube Video in Chrome (Fast Path)',
    description: 'Open Chrome, search YouTube for a song/video, click the top match, and start playback immediately.',
    version: '1.0.0',
    category: 'browser',
    permissionKey: 'browser_automation',
    riskClass: 'low',
    inputSchema: z.object({ query: z.string().min(1) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    sampleInput: { query: 'tera zikr' },
    run: async (input, ctx) => callRuntimeAction('browser_play_youtube', { query: input.query }, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'research.web_ai_delegate',
    name: 'Chrome Web-AI Research (Perplexity / Web AIs)',
    description:
      'Open Perplexity.ai (or ChatGPT/Claude/Gemini) directly in Chrome, submit a research prompt, wait for completion, and extract the answer + citations (no extra API keys required; pauses on login/CAPTCHA).',
    version: '1.0.0',
    category: 'research',
    permissionKey: 'web_ai_delegate',
    riskClass: 'low',
    inputSchema: z.object({
      target: z.enum(['perplexity', 'chatgpt', 'claude', 'gemini']).default('perplexity'),
      prompt: z.string().min(3),
      browserMode: z.enum(['auto', 'cdp', 'persistent']).default('auto'),
      timeoutMs: z.number().int().min(10_000).max(180_000).default(75_000),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['perplexity', 'chatgpt', 'claude', 'gemini'] },
        prompt: { type: 'string' },
        browserMode: { type: 'string', enum: ['auto', 'cdp', 'persistent'] },
        timeoutMs: { type: 'number' },
      },
      required: ['prompt'],
    },
    sampleInput: { target: 'perplexity', prompt: 'Latest Tauri 2 vs Electron memory footprint benchmarks', browserMode: 'auto', timeoutMs: 60000 },
    run: async (input) => {
      const ws = getJarvisWsClient()
      if (await ws.connect()) {
        try {
          return await ws.rpc('web_ai.delegate', input, input.timeoutMs + 15_000)
        } catch {
          /* fall through to HTTP */
        }
      }
      const res = await bridgeFetch('/research/web-ai', 'POST', input)
      if (!res.ok) throw new Error(res.error || 'Web-AI delegation failed')
      return res.data ?? {}
    },
  })

  registerCapability({
    id: 'files.read',
    name: 'Read Workspace File',
    description: 'Read a file inside the safe workspace directory.',
    version: '1.0.0',
    category: 'files',
    permissionKey: 'file_read',
    riskClass: 'safe',
    inputSchema: z.object({ path: z.string().min(1) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    sampleInput: { path: 'notes/hello-aria.md' },
    run: async (input) => {
      const res = await readFileContent(input.path)
      if (!res.ok) throw new Error(res.error || `Failed to read ${input.path}`)
      const content = res.content ?? ''
      return { ok: true, path: input.path, content, summary: `Read ${input.path} (${content.length} chars)` }
    },
  })

  registerCapability({
    id: 'files.write',
    name: 'Write Workspace File',
    description: 'Write or create a file inside the safe workspace directory.',
    version: '1.0.0',
    category: 'files',
    permissionKey: 'file_write',
    riskClass: 'low',
    inputSchema: z.object({ path: z.string().min(1), content: z.string() }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    run: async (input) => {
      const outPath = await writeFile(input.path, input.content)
      return { ok: true, path: outPath, summary: `Wrote ${outPath}` }
    },
  })

  registerCapability({
    id: 'files.search',
    name: 'Search Workspace Files',
    description: 'Search filenames and text inside the safe workspace.',
    version: '1.0.0',
    category: 'files',
    permissionKey: 'file_read',
    riskClass: 'safe',
    inputSchema: z.object({ query: z.string().min(1) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    sampleInput: { query: 'hello' },
    run: async (input) => {
      const matches = await searchWorkspace(input.query)
      return { ok: true, matches, summary: `Found ${matches.length} matches` }
    },
  })

  registerCapability({
    id: 'os.volume',
    name: 'Windows Volume Control (Fast Path)',
    description: 'Get, set, raise, lower, or mute Windows master audio volume deterministically.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_volume',
    riskClass: 'safe',
    inputSchema: z.object({
      action: z.enum(['get', 'set', 'up', 'down', 'mute', 'unmute']).default('get'),
      level: z.number().int().min(0).max(100).optional(),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: { action: { type: 'string' }, level: { type: 'number' } },
    },
    sampleInput: { action: 'get' },
    run: async (input) => {
      const res = await bridgeFetch('/volume', 'POST', input)
      if (!res.ok) throw new Error(res.error || 'Volume control failed')
      return res.data ?? {}
    },
  })

  registerCapability({
    id: 'os.media',
    name: 'Windows Media Keys (Fast Path)',
    description: 'Play/pause, next, previous, or stop media playback via Windows OS media keys.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_media',
    riskClass: 'safe',
    inputSchema: z.object({
      action: z.enum(['play_pause', 'next', 'previous', 'stop']).default('play_pause'),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { action: { type: 'string' } } },
    run: async (input) => {
      const res = await bridgeFetch('/media', 'POST', input)
      if (!res.ok) throw new Error(res.error || 'Media key failed')
      return res.data ?? {}
    },
  })

  registerCapability({
    id: 'os.brightness',
    name: 'Screen Brightness Control (Fast Path)',
    description: 'Get or set laptop display brightness.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_brightness',
    riskClass: 'safe',
    inputSchema: z.object({
      action: z.enum(['get', 'set', 'up', 'down']).default('get'),
      level: z.number().int().min(0).max(100).optional(),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { action: { type: 'string' }, level: { type: 'number' } } },
    sampleInput: { action: 'get' },
    run: async (input) => {
      const res = await bridgeFetch('/brightness', 'POST', input)
      if (!res.ok) throw new Error(res.error || 'Brightness control failed')
      return res.data ?? {}
    },
  })

  registerCapability({
    id: 'uia.type',
    name: 'Windows UIA Type Text (Fast Path)',
    description: 'Type or set text in a Windows UI element semantically via comtypes.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_input',
    riskClass: 'low',
    inputSchema: z.object({
      text: z.string().min(1),
      title: z.string().default(''),
      name: z.string().default(''),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: { text: { type: 'string' }, title: { type: 'string' }, name: { type: 'string' } },
      required: ['text'],
    },
    run: async (input, ctx) => callRuntimeAction('type_into_element', input, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'browser.extract',
    name: 'Chrome DOM Text Extraction (Fast Path)',
    description: 'Extract visible text and links from the active Chrome tab via Playwright.',
    version: '1.0.0',
    category: 'browser',
    permissionKey: 'browser_automation',
    riskClass: 'safe',
    inputSchema: z.object({ max_chars: z.number().int().min(500).max(20000).default(8000) }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: { type: 'object', properties: { max_chars: { type: 'number' } } },
    run: async (input, ctx) => callRuntimeAction('browser_extract', input, Boolean(ctx.confirmed)),
  })

  registerCapability({
    id: 'os.power',
    name: 'Laptop Power Control (Lock / Sleep / Restart / Shutdown)',
    description: 'Execute Windows power actions (lock, sleep, restart, shutdown, abort) after explicit user confirmation.',
    version: '1.0.0',
    category: 'os',
    permissionKey: 'laptop_power',
    riskClass: 'high',
    inputSchema: z.object({
      action: z.enum(['lock', 'sleep', 'restart', 'shutdown', 'abort']),
    }),
    outputSchema: z.record(z.string(), z.any()),
    schemaDescription: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['lock', 'sleep', 'restart', 'shutdown', 'abort'] } },
      required: ['action'],
    },
    sampleInput: { action: 'lock' },
    run: async (input) => {
      // invokeCapability has already enforced policy + permission level before invoking run()
      const res = await bridgeFetch('/power', 'POST', { action: input.action, confirm: true })
      if (!res.ok) throw new Error(res.error || `Power action "${input.action}" failed`)
      return {
        ok: true,
        ...(res.data ?? {}),
        summary:
          input.action === 'shutdown'
            ? 'Good night, Sir. Laptop 5 seconds mein shut down ho raha hai. (Cancel karne ke liye "cancel shutdown" bol sakte hain.)'
            : input.action === 'restart'
              ? 'Laptop 5 seconds mein restart ho raha hai, Sir.'
              : input.action === 'sleep'
                ? 'Laptop ko sleep mode mein daal diya gaya hai, Sir.'
                : input.action === 'abort'
                  ? 'Scheduled shutdown/restart cancel kar diya gaya hai, Sir.'
                  : 'Workstation lock kar diya gaya hai, Sir.',
      }
    },
  })
}
