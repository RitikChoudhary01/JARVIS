import { exec, execFile } from 'child_process'
import { logActivity } from './activity'

/**
 * The guarded terminal. NOTHING reaches the shell without passing this
 * classifier first - the LLM can never pipe an arbitrary command through.
 */

/** Level 3: hard-blocked substrings (destruction & danger). Never executed. */
const BLOCKED_PATTERNS: RegExp[] = [
  /rm\s+-rf?\s+[/"~]/i, /mkfs/i, /\bformat\b\s+[a-z]:/i, /shutdown\s+/i, /\bdel\s+\/[sf]/i,
  /\brd\s+\/s/i, /remove-item\s+[-_]?recurse/i, /drop\s+(table|database)/i, /truncate\s+table/i,
  /\/dev\/sd[a-z]/i, /chmod\s+-r\s+777\s+\//i, /:\(\)\{.*\};:/i, /\bcurl\b[^|]*\|\s*(ba)?sh/i,
  /\bwget\b[^|]*\|\s*(ba)?sh/i, /mkfs\./i, /\bregedit\b/i, /\bcd\b.*&&\s*rm\b/i, /vssadmin\s+delete/i,
  /\bryptlocker\b/i, /powershell\s+-enc/i, /iex\s*\(/i, /invoke-expression/i, /format\s+c:/i,
  /dd\s+if=\/dev\/(zero|random)/i, /:\(\)\{.*\|:.*\};:/i, /kill\s+-9\s+1\b/i, /killall/i, /taskkill\s+\/f\s+\/im\s+explorer/i,
]

/** Level 1: read-only safe commands - run automatically. */
const SAFE_PREFIXES: RegExp[] = [
  /^(ls|dir)\b/i, /^cat\s+[^\|>&]*$/i, /^type\s+[^>|&]+$/i, /^head\b/i, /^tail\b/i, /^wc\b/i,
  /^(pwd|whoami|date|cal|uname|hostname)\b/i, /^echo\s+[^\|>&]*$/i, /^which\s+\S+$/i, /^file\s+\S+$/i,
  /^(node|bun|deno|python|python3|pip|git|npm|npx|yarn|pnpm)\s+(-[\w.]+|(-[\w.-]+\s+[\w.\-/]+)?|version|--version|-v|-V)\s*$/i,
  /^git\s+(status|log|branch|diff|remote\s+-v|show\s+[\w-]+)\b[^\|>&]*$/i,
  /^df\s*(-[hkt]?\s*)*$/i, /^du\s*(-[sh]?\s*)*[\w.\-\/ ]*$/i, /^free\s*(-[mgt]?\s*)*$/i,
  /^ps\s+[\w\s\-:]*$/i, /^tasklist\s*(\/v)?$/i, /^systeminfo\b/i, /^nvidia-smi\s*$/i,
  /^ipconfig\s*(\/all)?\s*$/i, /^ifconfig\s*$/i, /^netstat\s*(-[anr]?\s*)*$/i,
]

export type TerminalVerdict = 'safe' | 'confirm' | 'blocked'

export function classifyCommand(cmd: string): { verdict: TerminalVerdict; reason: string } {
  const c = cmd.trim()
  if (!c) return { verdict: 'blocked', reason: 'Empty command' }
  for (const re of BLOCKED_PATTERNS) {
    if (re.test(c)) {
      return { verdict: 'blocked', reason: 'This command matches a hard-blocked destructive pattern (Level 3). Aria will never run it.' }
    }
  }
  // pipes/redirects/escapes with anything not in the tiny safe list escalate to confirm
  for (const re of SAFE_PREFIXES) {
    if (re.test(c) && !/[|>&;`$]\s*\S/.test(c.replace(/\s+/g, ' '))) {
      return { verdict: 'safe', reason: 'Read-only command - runs automatically.' }
    }
  }
  return {
    verdict: 'confirm',
    reason: 'This command can change things on the machine, so it needs your explicit confirmation first (Level 2).',
  }
}

export interface TerminalRunResult {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
}

export function runCommand(cmd: string, timeoutMs = 20000): Promise<TerminalRunResult> {
  const started = Date.now()
  return new Promise((resolve) => {
    const finish = (err: Error | null, stdout: string, stderr: string) => {
      const timedOut = Boolean(err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed)
      resolve({
        ok: !err,
        stdout: String(stdout ?? '').slice(0, 20000),
        stderr: String(stderr ?? '').slice(0, 8000),
        exitCode: err ? (err as NodeJS.ErrnoException & { code?: number }).code ?? 1 : 0,
        timedOut,
        durationMs: Date.now() - started,
      })
    }

    if (process.platform === 'win32') {
      const encoded = Buffer.from(cmd, 'utf16le').toString('base64')
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { timeout: timeoutMs, cwd: process.cwd(), maxBuffer: 1024 * 512, windowsHide: true },
        (err, stdout, stderr) => finish(err, String(stdout ?? ''), String(stderr ?? '')),
      )
      return
    }

    exec(
      cmd,
      {
        timeout: timeoutMs,
        cwd: process.cwd(),
        maxBuffer: 1024 * 512,
        windowsHide: true,
        shell: '/bin/sh',
      },
      (err, stdout, stderr) => finish(err, String(stdout ?? ''), String(stderr ?? '')),
    )
  })
}

/** Full guarded execution used by the API and the orchestrator tool. */
export async function guardedRun(cmd: string, confirm: boolean): Promise<{ ok: boolean; output: string; verdict?: TerminalVerdict }> {
  const { verdict, reason } = classifyCommand(cmd)
  if (verdict === 'blocked') {
    await logActivity('permission', 'Blocked terminal command', `${cmd.slice(0, 120)} - ${reason}`)
    return { ok: false, output: reason, verdict }
  }
  if (verdict === 'confirm' && !confirm) {
    return { ok: false, output: reason, verdict }
  }
  const res = await runCommand(cmd)
  const out = [
    res.stdout.trim() && `$ ${cmd}\n${res.stdout.trim()}`,
    res.stderr.trim() && `stderr: ${res.stderr.trim()}`,
    res.timedOut && '(command timed out)',
    !res.ok && !res.stderr.trim() && !res.timedOut && `(exit code ${res.exitCode})`,
  ]
    .filter(Boolean)
    .join('\n')
  await logActivity('system', `Terminal: ${cmd.slice(0, 100)}`, `${verdict} - exit ${res.exitCode} in ${res.durationMs}ms`)
  return { ok: res.ok || res.stdout.trim().length > 0, output: out || `$ ${cmd}\n(done, no output)`, verdict }
}
