import { NextRequest, NextResponse } from 'next/server'
import {
  deleteMcpServer,
  listMcpServers,
  MCP_TEMPLATES,
  testAndSyncMcpServer,
  upsertMcpServer,
} from '@/lib/aria/mcp'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const servers = await listMcpServers()
    return NextResponse.json({ servers, templates: MCP_TEMPLATES })
  } catch (e) {
    console.error('[api/mcp GET]', e)
    return NextResponse.json({ error: 'Failed to load MCP servers' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const name = String(body.name || '').trim()
    if (!name) return NextResponse.json({ error: 'Server name is required' }, { status: 400 })

    const transport = body.transport === 'http' ? 'http' : 'stdio'
    const server = await upsertMcpServer({
      name,
      label: body.label ? String(body.label) : undefined,
      transport,
      command: body.command ? String(body.command) : undefined,
      args: Array.isArray(body.args) ? body.args.map(String) : undefined,
      env: body.env && typeof body.env === 'object' ? body.env : undefined,
      url: body.url ? String(body.url) : undefined,
      headers: body.headers && typeof body.headers === 'object' ? body.headers : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
    })

    if (body.connectNow !== false && server.enabled) {
      const tested = await testAndSyncMcpServer(server.id)
      return NextResponse.json({ server: tested.server, test: tested })
    }
    return NextResponse.json({ server })
  } catch (e) {
    console.error('[api/mcp POST]', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Failed to create MCP server' },
      { status: 400 },
    )
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const id = String(body.id || '').trim()
    if (!id) return NextResponse.json({ error: 'MCP server id required' }, { status: 400 })

    const server = await upsertMcpServer({
      id,
      name: String(body.name || 'mcp_server'),
      label: body.label ? String(body.label) : undefined,
      transport: body.transport === 'http' ? 'http' : 'stdio',
      command: body.command ? String(body.command) : undefined,
      args: Array.isArray(body.args) ? body.args.map(String) : undefined,
      env: body.env && typeof body.env === 'object' ? body.env : undefined,
      url: body.url ? String(body.url) : undefined,
      headers: body.headers && typeof body.headers === 'object' ? body.headers : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
    })
    return NextResponse.json({ server })
  } catch (e) {
    console.error('[api/mcp PATCH]', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Failed to update MCP server' },
      { status: 400 },
    )
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const id = (req.nextUrl.searchParams.get('id') || '').trim()
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
    await deleteMcpServer(id)
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[api/mcp DELETE]', e)
    return NextResponse.json({ error: 'Failed to remove MCP server' }, { status: 500 })
  }
}
