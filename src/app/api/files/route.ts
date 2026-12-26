import { NextRequest, NextResponse } from 'next/server'
import {
  listDir, readFileContent, writeFile, makeDir, renameOrMove, deletePath,
  searchWorkspace, organizeFolder, formatBytes, resolveWorkspace,
} from '@/lib/aria/files'
import { logActivity } from '@/lib/aria/activity'
import { promises as fs } from 'fs'
import path from 'path'

export const dynamic = 'force-dynamic'

/** GET /api/files?path=notes/idea.md&download=1 - download a workspace file. */
export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams
    const rel = sp.get('path') || ''
    const target = resolveWorkspace(rel)
    if (!target) return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    let st
    try {
      st = await fs.stat(target)
    } catch {
      return NextResponse.json({ error: 'File not found' }, { status: 404 })
    }
    if (st.isDirectory()) return NextResponse.json({ error: 'That is a folder' }, { status: 400 })
    const buf = await fs.readFile(target)
    const mime =
      {
        csv: 'text/csv', md: 'text/markdown', txt: 'text/plain', json: 'application/json',
        pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
        gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', zip: 'application/zip',
      }[path.extname(target).slice(1).toLowerCase()] || 'application/octet-stream'
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'content-type': mime,
        'content-length': String(st.size),
        'content-disposition': `attachment; filename="${encodeURIComponent(path.basename(target))}"`,
      },
    })
  } catch (e) {
    console.error('[api/files GET]', e)
    return NextResponse.json({ error: 'Download failed' }, { status: 500 })
  }
}

/**
 * POST /api/files - one action endpoint for the file workspace.
 * Actions: list | read | write | mkdir | rename | move | delete | search | organize | info
 * Deletion is Level 3 for the ORCHESTRATOR - here it only happens from the
 * Files UI with the user's own explicit click (with an `intent` description).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const action = String(body.action || 'list')
    const p = String(body.path || '')

    switch (action) {
      case 'list': {
        const entries = await listDir(p || '.')
        let usage = 0
        try {
          usage = await dirSize(resolveWorkspace(p || '.') ?? '')
        } catch { /* ignore */ }
        return NextResponse.json({ entries, usageBytes: usage, usage: formatBytes(usage) })
      }
      case 'read': {
        const res = await readFileContent(p)
        if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404 })
        if (res.binary) return NextResponse.json({ ok: true, binary: true })
        return NextResponse.json({ ok: true, content: res.content })
      }
      case 'write': {
        const content = String(body.content ?? '')
        await writeFile(p, content)
        await logActivity('files', `File written: ${p}`, formatBytes(Buffer.byteLength(content)))
        return NextResponse.json({ ok: true, size: formatBytes(Buffer.byteLength(content)) })
      }
      case 'mkdir': {
        await makeDir(p)
        await logActivity('files', `Folder created: ${p}`)
        return NextResponse.json({ ok: true })
      }
      case 'rename': {
        await renameOrMove(p, String(body.to || ''))
        return NextResponse.json({ ok: true })
      }
      case 'move': {
        await renameOrMove(p, String(body.to || ''))
        await logActivity('files', `Moved: ${p} -> ${String(body.to)}`)
        return NextResponse.json({ ok: true })
      }
      case 'delete': {
        if (!String(body.intent || '').trim()) {
          return NextResponse.json({ error: 'Deletion needs your explicit confirmation' }, { status: 400 })
        }
        await deletePath(p)
        await logActivity('permission', `File deleted by user: ${p}`, String(body.intent).slice(0, 200))
        return NextResponse.json({ ok: true })
      }
      case 'search': {
        const hits = await searchWorkspace(String(body.query || ''))
        return NextResponse.json({ hits })
      }
      case 'organize': {
        const res = await organizeFolder(p || '.')
        await logActivity('files', `Organized ${p || 'workspace'}`, `${res.moved.length} files moved into ${res.created.length} folders`)
        return NextResponse.json({ ok: true, ...res })
      }
      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 })
    }
  } catch (e) {
    console.error('[api/files POST]', e)
    return NextResponse.json({ error: e instanceof Error ? e.message : 'File operation failed' }, { status: 500 })
  }
}

async function dirSize(dir: string): Promise<number> {
  if (!dir) return 0
  let total = 0
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) total += await dirSize(full)
      else {
        try {
          total += (await fs.stat(full)).size
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return total
}
