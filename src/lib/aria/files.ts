import { promises as fs } from 'fs'
import path from 'path'

/** The user's personal file workspace - the only writable tree. */
export const WORKSPACE_ROOT = path.join(process.cwd(), 'storage', 'workspace')
/** Readable roots (browse + read-only): the workspace and the app's own project. */
export const READ_ROOTS = [WORKSPACE_ROOT, path.join(process.cwd(), 'public')]

export interface FileEntry {
  name: string
  path: string // relative to workspace root, always forward slashes
  type: 'file' | 'dir'
  size: number
  modifiedAt: string
  ext: string
}

function ensureInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function resolveWorkspace(rel: string): string | null {
  const clean = (rel || '.').replace(/\\/g, '/').replace(/^\/+/, '')
  const target = path.resolve(WORKSPACE_ROOT, clean)
  return ensureInside(WORKSPACE_ROOT, target) ? target : null
}

export async function ensureWorkspace(): Promise<void> {
  await fs.mkdir(WORKSPACE_ROOT, { recursive: true })
}

export async function listDir(rel = '.'): Promise<FileEntry[]> {
  await ensureWorkspace()
  const dir = resolveWorkspace(rel)
  if (!dir) throw new Error('Path escapes the workspace')
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const out: FileEntry[] = []
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.gitignore') continue
    const full = path.join(dir, e.name)
    let size = 0
    let modifiedAt = ''
    try {
      const st = await fs.stat(full)
      size = st.size
      modifiedAt = st.mtime.toISOString()
    } catch {
      /* skip stat issues */
    }
    out.push({
      name: e.name,
      path: path.posix.join((rel || '').replace(/\\/g, '/'), e.name),
      type: e.isDirectory() ? 'dir' : 'file',
      size,
      modifiedAt,
      ext: e.isDirectory() ? '' : (path.extname(e.name).slice(1) || '').toLowerCase(),
    })
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
}

const TEXT_EXTS = new Set(['txt', 'md', 'json', 'csv', 'ts', 'tsx', 'js', 'jsx', 'py', 'yml', 'yaml', 'html', 'css', 'xml', 'log', 'sh', 'sql', 'env', 'gitignore', 'prisma'])

export function isTextFile(ext: string): boolean {
  return TEXT_EXTS.has(ext)
}

export async function readFileContent(rel: string): Promise<{ ok: boolean; content?: string; binary?: boolean; error?: string }> {
  const file = resolveWorkspace(rel)
  if (!file) return { ok: false, error: 'Path escapes the workspace' }
  try {
    const st = await fs.stat(file)
    if (st.isDirectory()) return { ok: false, error: 'That is a folder, not a file' }
    if (st.size > 2_000_000) return { ok: false, error: 'File is too large to preview (over 2 MB)' }
    const ext = path.extname(file).slice(1).toLowerCase()
    if (!isTextFile(ext)) return { ok: true, binary: true, content: '' }
    const buf = await fs.readFile(file, 'utf-8')
    return { ok: true, content: buf.slice(0, 200_000) }
  } catch {
    return { ok: false, error: 'File not found' }
  }
}

export async function writeFile(rel: string, content: string): Promise<void> {
  await ensureWorkspace()
  const file = resolveWorkspace(rel)
  if (!file) throw new Error('Path escapes the workspace')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content, 'utf-8')
}

export async function makeDir(rel: string): Promise<void> {
  await ensureWorkspace()
  const dir = resolveWorkspace(rel)
  if (!dir) throw new Error('Path escapes the workspace')
  await fs.mkdir(dir, { recursive: true })
}

export async function renameOrMove(fromRel: string, toRel: string): Promise<void> {
  const from = resolveWorkspace(fromRel)
  const to = resolveWorkspace(toRel)
  if (!from || !to) throw new Error('Path escapes the workspace')
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.rename(from, to)
}

export async function deletePath(rel: string): Promise<void> {
  const target = resolveWorkspace(rel)
  if (!target) throw new Error('Path escapes the workspace')
  const st = await fs.stat(target)
  if (st.isDirectory()) await fs.rm(target, { recursive: true })
  else await fs.unlink(target)
}

export async function searchWorkspace(query: string, max = 80): Promise<FileEntry[]> {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits: FileEntry[] = []

  async function walk(dir: string, rel: string) {
    if (hits.length >= max) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (hits.length >= max) return
      if (e.name.startsWith('.') || e.name === 'node_modules') continue
      const full = path.join(dir, e.name)
      const relPath = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name.toLowerCase().includes(q)) {
          hits.push({ name: e.name, path: relPath, type: 'dir', size: 0, modifiedAt: '', ext: '' })
        }
        await walk(full, relPath)
      } else if (e.name.toLowerCase().includes(q)) {
        let size = 0
        try {
          size = (await fs.stat(full)).size
        } catch { /* ignore */ }
        hits.push({
          name: e.name, path: relPath, type: 'file', size,
          modifiedAt: '', ext: path.extname(e.name).slice(1).toLowerCase(),
        })
      }
    }
  }
  await ensureWorkspace()
  await walk(WORKSPACE_ROOT, '')
  return hits.slice(0, max)
}

/** Organize a folder: group loose files into subfolders by category. */
export async function organizeFolder(rel: string): Promise<{ moved: string[][]; created: string[] }> {
  const dir = resolveWorkspace(rel || '.')
  if (!dir) throw new Error('Path escapes the workspace')
  const groups: Record<string, string> = {
    Images: 'jpg jpeg png gif webp svg bmp heic',
    Documents: 'pdf docx doc txt md rtf odt xlsx xls csv pptx ppt',
    Archives: 'zip rar 7z tar gz',
    Code: 'js ts jsx tsx py html css json sh sql ipynb',
    Video: 'mp4 mov avi mkv webm',
    Audio: 'mp3 wav m4a flac ogg aac',
    Other: '',
  }
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const moved: string[][] = []
  const created: string[] = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const ext = path.extname(e.name).slice(1).toLowerCase()
    const group = Object.keys(groups).find((g) => groups[g].split(' ').includes(ext)) ?? 'Other'
    const groupDir = path.join(dir, group)
    try {
      await fs.access(groupDir)
    } catch {
      await fs.mkdir(groupDir, { recursive: true })
      created.push(group)
    }
    const dest = path.join(groupDir, e.name)
    try {
      await fs.access(dest)
      // name clash: skip, never overwrite
      continue
    } catch { /* not there - good */ }
    await fs.rename(path.join(dir, e.name), dest)
    moved.push([e.name, group])
  }
  return { moved, created }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}
