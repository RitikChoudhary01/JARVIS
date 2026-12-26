import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { db } from '../db'
import { decryptValue, encryptValue, type Sealed } from './vault'

export interface McpToolSchema {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string; description: string; enum?: string[] }>
    required?: string[]
  }
}

export interface McpServerPublic {
  id: string
  name: string
  label: string
  transport: 'stdio' | 'http'
  command: string | null
  args: string[]
  envKeys: string[]
  url: string | null
  headerKeys: string[]
  enabled: boolean
  status: 'connected' | 'disconnected' | 'error'
  lastError: string | null
  tools: McpToolSchema[]
  lastConnectedAt: string | null
  updatedAt: string
}

export interface McpTemplate {
  id: string
  name: string
  label: string
  description: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  envPlaceholders?: string[]
  url?: string
}

export const MCP_TEMPLATES: McpTemplate[] = [
  {
    id: 'filesystem',
    name: 'filesystem',
    label: 'Filesystem MCP',
    description: 'Read, search, and manage files in a chosen local folder using the official MCP server.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', process.cwd()],
  },
  {
    id: 'github',
    name: 'github',
    label: 'GitHub MCP',
    description: 'Search code, inspect issues/PRs, read repos, and create PRs via GitHub MCP.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    envPlaceholders: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
  },
  {
    id: 'fetch',
    name: 'fetch',
    label: 'Web Fetch MCP',
    description: 'Cleanly fetch & convert web pages to markdown for technical reading.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
  },
  {
    id: 'postgres',
    name: 'postgres',
    label: 'PostgreSQL MCP',
    description: 'Inspect schemas and run read queries against Postgres/Supabase databases.',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres'],
    envPlaceholders: ['POSTGRES_CONNECTION_STRING'],
  },
]

interface LiveMcpConnection {
  serverId: string
  serverName: string
  client: Client
  close: () => Promise<void>
  connectedAt: number
}

const globalForMcp = globalThis as unknown as {
  __ariaMcpPool?: Map<string, LiveMcpConnection>
}

const pool: Map<string, LiveMcpConnection> =
  globalForMcp.__ariaMcpPool ?? (globalForMcp.__ariaMcpPool = new Map())

const CONNECT_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 25_000

export function sanitizeMcpSlug(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'mcp_server'
}

function sealSecretRecord(rec?: Record<string, string> | null): { encrypted: string | null; keys: string[] } {
  if (!rec || typeof rec !== 'object') return { encrypted: null, keys: [] }
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(rec)) {
    const key = k.trim()
    const val = String(v ?? '')
    if (key && val) clean[key] = val
  }
  const keys = Object.keys(clean)
  if (keys.length === 0) return { encrypted: null, keys: [] }
  const sealed = encryptValue(JSON.stringify(clean))
  return { encrypted: JSON.stringify(sealed), keys }
}

function unsealSecretRecord(rawEnc?: string | null): Record<string, string> {
  if (!rawEnc) return {}
  try {
    const sealed = JSON.parse(rawEnc) as Sealed
    const plain = decryptValue(sealed)
    if (!plain) return {}
    const parsed = JSON.parse(plain) as Record<string, string>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function getSecretKeys(rawEnc?: string | null): string[] {
  return Object.keys(unsealSecretRecord(rawEnc))
}

function parseJsonArray<T>(raw?: string | null): T[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function validateStdioCommand(cmd: string): string {
  const clean = cmd.trim()
  if (!clean) throw new Error('Command is required for stdio MCP server')
  if (/[;&|`$<>]/.test(clean)) {
    throw new Error('Invalid characters in MCP command (provide executable name or path only)')
  }
  return clean
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
    promise
      .then((v) => {
        clearTimeout(timer)
        resolve(v)
      })
      .catch((e) => {
        clearTimeout(timer)
        reject(e)
      })
  })
}

export function serializeMcpServer(row: Awaited<ReturnType<typeof db.mcpServer.findMany>>[number]): McpServerPublic {
  return {
    id: row.id,
    name: row.name,
    label: row.label,
    transport: row.transport === 'http' ? 'http' : 'stdio',
    command: row.command,
    args: parseJsonArray<string>(row.argsJson),
    envKeys: getSecretKeys(row.envEnc),
    url: row.url,
    headerKeys: getSecretKeys(row.headersEnc),
    enabled: row.enabled,
    status: (row.status === 'connected' || row.status === 'error' ? row.status : 'disconnected') as McpServerPublic['status'],
    lastError: row.lastError,
    tools: parseJsonArray<McpToolSchema>(row.toolsJson),
    lastConnectedAt: row.lastConnectedAt ? row.lastConnectedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listMcpServers(): Promise<McpServerPublic[]> {
  const rows = await db.mcpServer.findMany({ orderBy: [{ enabled: 'desc' }, { createdAt: 'desc' }] })
  return rows.map(serializeMcpServer)
}

export async function upsertMcpServer(input: {
  id?: string
  name: string
  label?: string
  transport: 'stdio' | 'http'
  command?: string | null
  args?: string[]
  env?: Record<string, string>
  url?: string | null
  headers?: Record<string, string>
  enabled?: boolean
}): Promise<McpServerPublic> {
  const slug = sanitizeMcpSlug(input.name)
  const label = (input.label || input.name || slug).trim().slice(0, 80)
  const transport = input.transport === 'http' ? 'http' : 'stdio'

  let command: string | null = null
  let argsJson: string | null = null
  let url: string | null = null

  if (transport === 'stdio') {
    command = validateStdioCommand(String(input.command || ''))
    const args = Array.isArray(input.args) ? input.args.map((a) => String(a)) : []
    argsJson = JSON.stringify(args)
  } else {
    const rawUrl = String(input.url || '').trim()
    const parsed = new URL(rawUrl)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('HTTP MCP URL must use http:// or https://')
    }
    url = parsed.toString()
  }

  const { encrypted: envEnc } = sealSecretRecord(input.env)
  const { encrypted: headersEnc } = sealSecretRecord(input.headers)

  if (input.id) {
    await disconnectMcpClient(input.id).catch(() => undefined)
    const updated = await db.mcpServer.update({
      where: { id: input.id },
      data: {
        name: slug,
        label,
        transport,
        command,
        argsJson,
        ...(input.env !== undefined ? { envEnc } : {}),
        url,
        ...(input.headers !== undefined ? { headersEnc } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      },
    })
    return serializeMcpServer(updated)
  }

  const created = await db.mcpServer.upsert({
    where: { name: slug },
    create: {
      name: slug,
      label,
      transport,
      command,
      argsJson,
      envEnc,
      url,
      headersEnc,
      enabled: input.enabled ?? true,
      status: 'disconnected',
    },
    update: {
      label,
      transport,
      command,
      argsJson,
      ...(input.env !== undefined ? { envEnc } : {}),
      url,
      ...(input.headers !== undefined ? { headersEnc } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      status: 'disconnected',
      lastError: null,
    },
  })
  await disconnectMcpClient(created.id).catch(() => undefined)
  return serializeMcpServer(created)
}

export async function deleteMcpServer(id: string): Promise<void> {
  await disconnectMcpClient(id).catch(() => undefined)
  await db.mcpServer.delete({ where: { id } })
}

export async function disconnectMcpClient(serverId: string): Promise<void> {
  const conn = pool.get(serverId)
  if (!conn) return
  pool.delete(serverId)
  await conn.close().catch(() => undefined)
}

async function openMcpClient(row: Awaited<ReturnType<typeof db.mcpServer.findUniqueOrThrow>>): Promise<LiveMcpConnection> {
  const existing = pool.get(row.id)
  if (existing) return existing

  const client = new Client({ name: 'aria-assistant', version: '2.0.0' }, { capabilities: {} })

  if (row.transport === 'stdio') {
    const cmd = validateStdioCommand(row.command || '')
    const args = parseJsonArray<string>(row.argsJson)
    const extraEnv = unsealSecretRecord(row.envEnc)
    // Filter current env cleanly into Record<string, string>
    const baseEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') baseEnv[k] = v
    }
    const transport = new StdioClientTransport({
      command: cmd,
      args,
      env: { ...baseEnv, ...extraEnv },
      stderr: 'pipe',
    })
    let stderrTail = ''
    transport.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail = `${stderrTail}${chunk.toString()}`.slice(-400)
    })
    try {
      await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `MCP connect (${row.name})`)
    } catch (e) {
      await transport.close().catch(() => undefined)
      const base = e instanceof Error ? e.message : String(e)
      throw new Error(stderrTail.trim() ? `${base} — ${stderrTail.trim()}` : base)
    }
    const conn: LiveMcpConnection = {
      serverId: row.id,
      serverName: row.name,
      client,
      connectedAt: Date.now(),
      close: async () => {
        await client.close().catch(() => undefined)
        await transport.close().catch(() => undefined)
      },
    }
    pool.set(row.id, conn)
    return conn
  }

  // HTTP: try StreamableHTTP first, fall back to SSE
  const targetUrl = new URL(String(row.url || ''))
  const headers = unsealSecretRecord(row.headersEnc)
  const requestInit: RequestInit | undefined =
    Object.keys(headers).length > 0 ? { headers } : undefined

  try {
    const transport = new StreamableHTTPClientTransport(targetUrl, { requestInit })
    await withTimeout(client.connect(transport), CONNECT_TIMEOUT_MS, `MCP HTTP connect (${row.name})`)
    const conn: LiveMcpConnection = {
      serverId: row.id,
      serverName: row.name,
      client,
      connectedAt: Date.now(),
      close: async () => {
        await client.close().catch(() => undefined)
        await transport.close().catch(() => undefined)
      },
    }
    pool.set(row.id, conn)
    return conn
  } catch {
    const sseClient = new Client({ name: 'aria-assistant', version: '2.0.0' }, { capabilities: {} })
    const sseTransport = new SSEClientTransport(targetUrl, { requestInit })
    await withTimeout(sseClient.connect(sseTransport), CONNECT_TIMEOUT_MS, `MCP SSE connect (${row.name})`)
    const conn: LiveMcpConnection = {
      serverId: row.id,
      serverName: row.name,
      client: sseClient,
      connectedAt: Date.now(),
      close: async () => {
        await sseClient.close().catch(() => undefined)
        await sseTransport.close().catch(() => undefined)
      },
    }
    pool.set(row.id, conn)
    return conn
  }
}

/** Connect fresh to an MCP server, discover its tools, and persist schema + health to DB. */
export async function testAndSyncMcpServer(id: string): Promise<{
  ok: boolean
  server: McpServerPublic
  tools: McpToolSchema[]
  durationMs: number
  error?: string
}> {
  const start = Date.now()
  await disconnectMcpClient(id)
  const row = await db.mcpServer.findUnique({ where: { id } })
  if (!row) throw new Error('MCP server not found')

  try {
    const conn = await openMcpClient(row)
    const listed = await withTimeout(conn.client.listTools(), CONNECT_TIMEOUT_MS, `MCP listTools (${row.name})`)
    const tools: McpToolSchema[] = (listed.tools ?? []).map((t) => {
      const schema = (t.inputSchema ?? {}) as Record<string, unknown>
      const rawProps = (schema.properties ?? {}) as Record<string, Record<string, unknown>>
      const props: McpToolSchema['inputSchema']['properties'] = {}
      for (const [k, v] of Object.entries(rawProps)) {
        props[k] = {
          type: typeof v?.type === 'string' ? v.type : 'string',
          description: typeof v?.description === 'string' ? v.description : k,
          ...(Array.isArray(v?.enum) ? { enum: v.enum.map(String) } : {}),
        }
      }
      return {
        name: String(t.name),
        description: String(t.description || t.name).slice(0, 300),
        inputSchema: {
          type: 'object',
          properties: props,
          required: Array.isArray(schema.required) ? schema.required.map(String) : undefined,
        },
      }
    })

    const updated = await db.mcpServer.update({
      where: { id },
      data: {
        status: 'connected',
        lastError: null,
        toolsJson: JSON.stringify(tools),
        lastConnectedAt: new Date(),
      },
    })
    return { ok: true, server: serializeMcpServer(updated), tools, durationMs: Date.now() - start }
  } catch (e) {
    await disconnectMcpClient(id)
    const errMsg = e instanceof Error ? e.message : 'MCP connection failed'
    const updated = await db.mcpServer.update({
      where: { id },
      data: { status: 'error', lastError: errMsg.slice(0, 400) },
    })
    return {
      ok: false,
      server: serializeMcpServer(updated),
      tools: [],
      durationMs: Date.now() - start,
      error: errMsg,
    }
  }
}

export function buildMcpFullToolName(serverName: string, toolName: string): string {
  return `mcp__${sanitizeMcpSlug(serverName)}__${toolName}`
}

export function parseMcpToolName(fullToolName: string): { serverName: string; toolName: string } | null {
  if (!fullToolName.startsWith('mcp__')) return null
  const rest = fullToolName.slice(5)
  const sep = rest.indexOf('__')
  if (sep <= 0) return null
  const serverName = rest.slice(0, sep)
  const toolName = rest.slice(sep + 2)
  if (!serverName || !toolName) return null
  return { serverName, toolName }
}

export function isMutatingMcpTool(toolName: string): boolean {
  return /\b(create|write|edit|update|patch|delete|remove|drop|push|send|post|exec|run|execute|commit|merge|deploy)\b/i.test(
    toolName.replace(/[_-]+/g, ' '),
  )
}

/** Invoke a tool on any configured & enabled MCP server. */
export async function callMcpTool(
  serverName: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ ok: boolean; output: string; durationMs: number }> {
  const start = Date.now()
  const slug = sanitizeMcpSlug(serverName)
  const row = await db.mcpServer.findUnique({ where: { name: slug } })
  if (!row) {
    return { ok: false, output: `MCP server "${serverName}" is not configured.`, durationMs: Date.now() - start }
  }
  if (!row.enabled) {
    return { ok: false, output: `MCP server "${row.name}" is disabled.`, durationMs: Date.now() - start }
  }

  try {
    const conn = await openMcpClient(row)
    const res = await withTimeout(
      conn.client.callTool({ name: toolName, arguments: args }),
      CALL_TIMEOUT_MS,
      `MCP call ${row.name}.${toolName}`,
    )

    const blocks = Array.isArray(res.content) ? res.content : []
    const textParts: string[] = []
    for (const block of blocks) {
      if (block && typeof block === 'object') {
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string') textParts.push(b.text)
        else textParts.push(JSON.stringify(b))
      }
    }
    const output = (textParts.join('\n').trim() || JSON.stringify(res.structuredContent ?? res)).slice(0, 12000)

    if (row.status !== 'connected') {
      await db.mcpServer
        .update({ where: { id: row.id }, data: { status: 'connected', lastError: null, lastConnectedAt: new Date() } })
        .catch(() => undefined)
    }
    return { ok: !res.isError, output: output || '(empty MCP result)', durationMs: Date.now() - start }
  } catch (e) {
    await disconnectMcpClient(row.id)
    const errMsg = e instanceof Error ? e.message : 'MCP tool call failed'
    await db.mcpServer
      .update({ where: { id: row.id }, data: { status: 'error', lastError: errMsg.slice(0, 400) } })
      .catch(() => undefined)
    return { ok: false, output: `MCP error (${row.name}.${toolName}): ${errMsg}`, durationMs: Date.now() - start }
  }
}

/** Compact dynamic MCP tool summary for persona/brain prompt (cached DB read, <1ms). */
export async function getMcpPromptCatalog(): Promise<string> {
  const rows = await db.mcpServer.findMany({
    where: { enabled: true },
    select: { name: true, status: true, toolsJson: true },
    take: 12,
  })
  const lines: string[] = []
  for (const r of rows) {
    const tools = parseJsonArray<McpToolSchema>(r.toolsJson)
    if (tools.length === 0) continue
    for (const t of tools.slice(0, 12)) {
      const full = buildMcpFullToolName(r.name, t.name)
      const req = t.inputSchema?.required?.length ? t.inputSchema.required.join(', ') : '...'
      lines.push(`${full} | {${req}} - [MCP:${r.name}] ${t.description.slice(0, 110)}`)
    }
  }
  return lines.join('\n')
}
