import { exec } from 'child_process'
import { promises as fs } from 'fs'
import path from 'path'
import { db } from '../db'
import { routerJson } from './router'
import { classifyCommand } from './terminal'

export interface ProjectMilestone {
  id: string
  title: string
  status: 'todo' | 'in_progress' | 'done'
  notes?: string
}

export interface ActiveProjectInfo {
  id: string
  name: string
  description: string | null
  status: string
  repoPath: string | null
  blueprintPath: string | null
  blueprintText: string | null
  stack: string | null
  milestones: ProjectMilestone[]
  isDefault: boolean
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '__pycache__', '.venv', 'venv', 'dist', 'build', '.pytest_cache'])
const SECRET_FILE_RE = /(?:^|[/\\])\.env(?:\.[^/\\]+)?$|\.pem$|\.key$|aria_token\.txt$/i

export function parseMilestones(raw: string | null | undefined): ProjectMilestone[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((m) => m && typeof m === 'object' && m.title)
      .map((m, idx) => ({
        id: String(m.id || `M${idx}`),
        title: String(m.title).slice(0, 140),
        status: m.status === 'done' || m.status === 'in_progress' ? m.status : 'todo',
        notes: m.notes ? String(m.notes).slice(0, 400) : undefined,
      }))
  } catch {
    return []
  }
}

export async function getActiveProject(): Promise<ActiveProjectInfo | null> {
  const row =
    (await db.project.findFirst({ where: { isDefault: true }, orderBy: { updatedAt: 'desc' } }).catch(() => null)) ??
    (await db.project.findFirst({ where: { status: 'active' }, orderBy: { updatedAt: 'desc' } }).catch(() => null))
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    repoPath: row.repoPath,
    blueprintPath: row.blueprintPath,
    blueprintText: row.blueprintText,
    stack: row.stack,
    milestones: parseMilestones(row.milestonesJson),
    isDefault: row.isDefault,
  }
}

/** Resolve a relative path strictly inside repoRoot, rejecting traversal or credential files. */
export function resolveRepoPath(repoRoot: string, relPath: string, allowEnvRead = false): string {
  const rootResolved = path.resolve(repoRoot)
  const target = path.resolve(rootResolved, relPath || '.')
  const normRoot = rootResolved.toLowerCase()
  const normTarget = target.toLowerCase()
  if (normTarget !== normRoot && !normTarget.startsWith(normRoot + path.sep)) {
    throw new Error(`Path "${relPath}" escapes the project workspace "${repoRoot}".`)
  }
  if (!allowEnvRead && SECRET_FILE_RE.test(target)) {
    throw new Error(`Access to secret/credential file "${relPath}" is restricted.`)
  }
  return target
}

/** Extract text, stack, and milestones from a .docx, .md, or .txt blueprint file. */
export async function extractBlueprintFromFile(filePath: string): Promise<{
  summary: string
  stack: string
  milestones: ProjectMilestone[]
}> {
  const abs = path.resolve(filePath.replace(/^~/, process.env.USERPROFILE || process.env.HOME || '~'))
  const ext = path.extname(abs).toLowerCase()
  let rawText = ''

  if (ext === '.docx') {
    const mammoth = await import('mammoth')
    const buf = await fs.readFile(abs)
    const result = await mammoth.extractRawText({ buffer: buf })
    rawText = result.value || ''
  } else {
    rawText = await fs.readFile(abs, 'utf8')
  }

  const clean = rawText.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim()
  if (!clean) throw new Error('Blueprint file was empty.')

  // Fast deterministic milestone extraction (e.g. M0 – Discovery & architecture)
  const milestones: ProjectMilestone[] = []
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean)
  const seenIds = new Set<string>()
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(M\d{1,2})\s*[–\-:]\s*(.+)$/i)
    if (m) {
      const id = m[1].toUpperCase()
      if (!seenIds.has(id)) {
        seenIds.add(id)
        const nextLine = lines[i + 1] && !/^M\d{1,2}\s*[–\-:]/i.test(lines[i + 1]) ? lines[i + 1].slice(0, 220) : undefined
        milestones.push({ id, title: m[2].trim().slice(0, 120), status: 'todo', notes: nextLine })
      }
    }
  }

  // Extract concise tech stack hints
  const stackHints: string[] = []
  for (const [label, re] of [
    ['React + TypeScript', /\bReact\b.*\bTypeScript\b|\bNext\.js\b/i],
    ['Tailwind + shadcn/ui', /\bTailwind\b/i],
    ['Python + FastAPI', /\bFastAPI\b/i],
    ['PostgreSQL / Supabase', /\bPostgreSQL\b|\bSupabase\b/i],
    ['LangGraph', /\bLangGraph\b/i],
    ['n8n', /\bn8n\b/i],
    ['Pytest', /\bPytest\b/i],
  ] as [string, RegExp][]) {
    if (re.test(clean)) stackHints.push(label)
  }

  // Keep a high-density blueprint digest under 6,000 chars for prompt injection / AI dev planning
  const summary = clean.slice(0, 6000)
  return {
    summary,
    stack: stackHints.join(', '),
    milestones,
  }
}

export interface RepoCmdResult {
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
}

export function runRepoCommand(repoPath: string, cmd: string, timeoutMs = 45_000): Promise<RepoCmdResult> {
  const verdict = classifyCommand(cmd)
  if (verdict.verdict === 'blocked') {
    return Promise.resolve({
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: verdict.reason,
      durationMs: 0,
      timedOut: false,
    })
  }
  const cwd = path.resolve(repoPath)
  const started = Date.now()
  return new Promise((resolve) => {
    exec(
      cmd,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/sh',
      },
      (err, stdout, stderr) => {
        const timedOut = Boolean(err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed)
        resolve({
          ok: !err,
          exitCode: err ? ((err as NodeJS.ErrnoException & { code?: number }).code ?? 1) : 0,
          stdout: String(stdout ?? '').slice(0, 16000),
          stderr: String(stderr ?? '').slice(0, 8000),
          durationMs: Date.now() - started,
          timedOut,
        })
      },
    )
  })
}

async function listRepoFiles(root: string, maxFiles = 120): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string, relBase: string) {
    if (out.length >= maxFiles) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const ent of entries) {
      if (out.length >= maxFiles) return
      if (SKIP_DIRS.has(ent.name)) continue
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        await walk(path.join(dir, ent.name), rel)
      } else {
        out.push(rel)
      }
    }
  }
  await walk(root, '')
  return out
}

export async function inspectRepo(repoPath: string): Promise<{
  exists: boolean
  files: string[]
  gitBranch: string
  gitStatus: string
  suggestedTestCmd: string
}> {
  const abs = path.resolve(repoPath)
  const stat = await fs.stat(abs).catch(() => null)
  if (!stat || !stat.isDirectory()) {
    return { exists: false, files: [], gitBranch: '', gitStatus: '', suggestedTestCmd: '' }
  }

  const [files, branchRes, statusRes] = await Promise.all([
    listRepoFiles(abs, 140),
    runRepoCommand(abs, 'git branch --show-current', 5000),
    runRepoCommand(abs, 'git status --short', 5000),
  ])

  let suggestedTestCmd = ''
  if (files.some((f) => f === 'pytest.ini' || f === 'pyproject.toml' || f.startsWith('tests/'))) {
    suggestedTestCmd = 'pytest -q'
  }
  if (files.includes('package.json')) {
    const pkgRaw = await fs.readFile(path.join(abs, 'package.json'), 'utf8').catch(() => '')
    if (pkgRaw.includes('"test"')) suggestedTestCmd = suggestedTestCmd ? `${suggestedTestCmd}` : 'npm test'
    else if (pkgRaw.includes('"build"')) suggestedTestCmd = 'npm run build'
    else if (files.includes('tsconfig.json')) suggestedTestCmd = 'npx tsc --noEmit'
  }

  return {
    exists: true,
    files,
    gitBranch: branchRes.ok ? branchRes.stdout.trim() : '',
    gitStatus: statusRes.ok ? statusRes.stdout.trim() : '',
    suggestedTestCmd,
  }
}

export async function readRepoFile(repoPath: string, relPath: string, startLine = 1, endLine = 220): Promise<string> {
  const abs = resolveRepoPath(repoPath, relPath)
  const raw = await fs.readFile(abs, 'utf8')
  const lines = raw.split(/\r?\n/)
  const s = Math.max(1, startLine)
  const e = Math.min(lines.length, endLine)
  return lines
    .slice(s - 1, e)
    .map((l, idx) => `${s + idx}: ${l}`)
    .join('\n')
}

export async function searchRepo(repoPath: string, query: string, maxHits = 30): Promise<string[]> {
  const abs = path.resolve(repoPath)
  const files = await listRepoFiles(abs, 300)
  const needle = query.toLowerCase()
  const hits: string[] = []
  for (const rel of files) {
    if (hits.length >= maxHits) break
    if (SECRET_FILE_RE.test(rel)) continue
    const full = path.join(abs, rel)
    const content = await fs.readFile(full, 'utf8').catch(() => '')
    if (!content) continue
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`)
        if (hits.length >= maxHits) break
      }
    }
  }
  return hits
}

export async function writeRepoFile(repoPath: string, relPath: string, content: string): Promise<{ bytes: number }> {
  const abs = resolveRepoPath(repoPath, relPath)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.writeFile(abs, content, 'utf8')
  return { bytes: Buffer.byteLength(content, 'utf8') }
}

interface DevEdit {
  path: string
  action: 'write' | 'patch'
  content?: string
  target?: string
  replacement?: string
}

/**
 * Autonomous software engineering loop:
 * Inspect Repo -> Plan/Read relevant files -> Write/Patch code -> Run tests/build -> Auto-fix failures.
 */
export async function runProjectDevLoop(opts: {
  repoPath: string
  goal: string
  blueprintDigest?: string | null
  testCommand?: string
  maxIterations?: number
}): Promise<{ ok: boolean; summary: string; changedFiles: string[]; testOutput: string }> {
  const repoAbs = path.resolve(opts.repoPath)
  await fs.mkdir(repoAbs, { recursive: true })

  const info = await inspectRepo(repoAbs)
  const testCmd = (opts.testCommand || info.suggestedTestCmd || '').trim()
  const maxIter = Math.min(3, Math.max(1, opts.maxIterations ?? 2))

  // Phase 1: Ask the reasoning model which existing files to inspect first (if repo isn't empty)
  let fileSnapshots = ''
  if (info.files.length > 0) {
    const inspectPlan = await routerJson<{ files_to_read?: string[] }>(
      `You are a senior software engineer working in repo "${repoAbs}". Return JSON {"files_to_read": ["rel/path", ...]} naming up to 6 existing files you need to read before implementing the goal.`,
      `GOAL: ${opts.goal}\nFILES:\n${info.files.slice(0, 100).join('\n')}\n${opts.blueprintDigest ? `\nBLUEPRINT EXCERPT:\n${opts.blueprintDigest.slice(0, 2000)}` : ''}`,
      { taskKind: 'plan', tag: 'dev-inspect', maxTokens: 600 },
    ).catch(() => ({ files_to_read: [] }))

    const toRead = (inspectPlan.files_to_read ?? []).slice(0, 6)
    const parts: string[] = []
    for (const rel of toRead) {
      try {
        const snippet = await readRepoFile(repoAbs, rel, 1, 200)
        parts.push(`=== ${rel} ===\n${snippet}`)
      } catch {
        /* ignore unreadable or restricted files */
      }
    }
    fileSnapshots = parts.join('\n\n')
  }

  const changedFiles = new Set<string>()
  let lastTestOut = ''
  let lastNotes = ''

  for (let round = 1; round <= maxIter; round++) {
    const plan = await routerJson<{
      summary?: string
      test_command?: string
      edits?: DevEdit[]
    }>(
      `You are an autonomous Principal Software Engineer working inside repo "${repoAbs}".
Write real, production-grade code — never placeholders, TODOs, or mock stubs.
Return ONLY a JSON object:
{
  "summary": "short explanation of changes",
  "test_command": "command to run inside the repo to verify (e.g. pytest -q, npx tsc --noEmit, python -m py_compile ...)",
  "edits": [
    {"path": "relative/path.ext", "action": "write", "content": "full file content"},
    {"path": "relative/path.ext", "action": "patch", "target": "exact substring", "replacement": "new substring"}
  ]
}`,
      `ROUND ${round}/${maxIter}
GOAL: ${opts.goal}
REPO FILES (${info.files.length}): ${info.files.slice(0, 90).join(', ') || '(empty new repo)'}
${opts.blueprintDigest ? `\nBLUEPRINT CONTEXT:\n${opts.blueprintDigest.slice(0, 2500)}` : ''}
${fileSnapshots ? `\nEXISTING FILE CONTENTS:\n${fileSnapshots.slice(0, 10000)}` : ''}
${lastTestOut ? `\nPREVIOUS VERIFICATION FAILURE (FIX THIS):\n${lastTestOut.slice(0, 5000)}` : ''}`,
      { taskKind: round === 1 ? 'deep' : 'debug', tag: `dev-loop-r${round}`, maxTokens: 4000 },
    )

    lastNotes = plan.summary || lastNotes
    const edits = Array.isArray(plan.edits) ? plan.edits : []
    for (const ed of edits) {
      if (!ed?.path) continue
      const targetPath = resolveRepoPath(repoAbs, ed.path)
      if (ed.action === 'patch' && ed.target !== undefined && ed.replacement !== undefined) {
        const cur = await fs.readFile(targetPath, 'utf8').catch(() => '')
        if (cur && cur.includes(ed.target)) {
          await fs.writeFile(targetPath, cur.replace(ed.target, ed.replacement), 'utf8')
          changedFiles.add(ed.path)
        } else if (ed.content) {
          await writeRepoFile(repoAbs, ed.path, ed.content)
          changedFiles.add(ed.path)
        }
      } else if (ed.content !== undefined) {
        await writeRepoFile(repoAbs, ed.path, ed.content)
        changedFiles.add(ed.path)
      }
    }

    const effectiveCmd = (opts.testCommand || plan.test_command || testCmd || '').trim()
    if (!effectiveCmd) {
      return {
        ok: changedFiles.size > 0,
        summary: lastNotes || `Updated ${changedFiles.size} file(s).`,
        changedFiles: [...changedFiles],
        testOutput: '(no test command configured/detected)',
      }
    }

    const check = await runRepoCommand(repoAbs, effectiveCmd, 60_000)
    lastTestOut = [check.stdout.trim(), check.stderr.trim()].filter(Boolean).join('\n') || `(exit ${check.exitCode})`
    if (check.ok) {
      return {
        ok: true,
        summary: `${lastNotes || 'Implemented changes'} — verified with \`${effectiveCmd}\` (${check.durationMs}ms).`,
        changedFiles: [...changedFiles],
        testOutput: lastTestOut.slice(0, 3000),
      }
    }
    // Refresh snapshots of changed files so next round sees exact code
    const updatedParts: string[] = []
    for (const rel of [...changedFiles].slice(0, 5)) {
      const s = await readRepoFile(repoAbs, rel, 1, 200).catch(() => '')
      if (s) updatedParts.push(`=== ${rel} ===\n${s}`)
    }
    if (updatedParts.length) fileSnapshots = updatedParts.join('\n\n')
  }

  return {
    ok: false,
    summary: `Modified ${changedFiles.size} file(s), but verification failed after ${maxIter} attempts.`,
    changedFiles: [...changedFiles],
    testOutput: lastTestOut.slice(0, 3000),
  }
}
