import os from 'os'
import { promises as fs } from 'fs'
import { exec } from 'child_process'
import { promisify } from 'util'

const pexec = promisify(exec)

const CACHE_TTL_MS = 5000

export interface ProcessInfo {
  pid: string
  name: string
  cpu: string
  mem: string
}

export interface BatteryInfo {
  percent: number
  charging: boolean | null
  status: string
}

export interface ServerStats {
  host: string
  platform: string
  cpuPercent: number
  cores: number
  mem: { total: number; used: number; percent: number }
  disk: { total: number; used: number; percent: number } | null
  battery: BatteryInfo | null
  uptimeSeconds: number
  load: number
  processes: ProcessInfo[]
  cachedAt?: string
}

const globalForSysinfo = globalThis as unknown as {
  __ariaSysinfoCache?: { stats: ServerStats; expiresAt: number }
  __ariaSysinfoInFlight?: Promise<ServerStats> | null
}

async function sampleCpuPercent(): Promise<number> {
  const start = os.cpus().map((c) => c.times)
  await new Promise((r) => setTimeout(r, 150))
  const end = os.cpus().map((c) => c.times)
  let idle = 0
  let total = 0
  for (let i = 0; i < end.length; i++) {
    const s = start[i]
    const e = end[i]
    if (!s || !e) continue
    idle += e.idle - s.idle
    total += e.user - s.user + (e.nice - s.nice) + (e.sys - s.sys) + (e.idle - s.idle) + (e.irq - s.irq)
  }
  return total > 0 ? Math.max(0, Math.min(100, Math.round(((total - idle) / total) * 100))) : 0
}

async function getDiskStats(): Promise<ServerStats['disk']> {
  // Node.js fs.statfs works natively on both Windows and Linux without spawning a shell
  if (typeof fs.statfs === 'function') {
    try {
      const target = process.platform === 'win32' ? process.cwd() : '/'
      const s = await fs.statfs(target)
      const total = Number(s.blocks) * Number(s.bsize)
      const free = Number(s.bavail ?? s.bfree) * Number(s.bsize)
      const used = Math.max(0, total - free)
      if (total > 0) {
        return { total, used, percent: Math.round((used / total) * 100) }
      }
    } catch {
      /* fallback below */
    }
  }

  if (process.platform !== 'win32') {
    try {
      const { stdout } = await pexec('df -B1 / | tail -1', { timeout: 2500 })
      const parts = stdout.trim().split(/\s+/)
      if (parts.length >= 3) {
        const t = Number(parts[1])
        const u = Number(parts[2])
        if (t > 0) return { total: t, used: u, percent: Math.round((u / t) * 100) }
      }
    } catch {
      /* disk info unavailable */
    }
  }

  return null
}

async function getBatteryStats(): Promise<BatteryInfo | null> {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await pexec(
        'powershell -NoProfile -NonInteractive -Command "Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus | ConvertTo-Json -Compress"',
        { timeout: 2500 },
      )
      const raw = stdout.trim()
      if (!raw) return null
      const parsed = JSON.parse(raw) as { EstimatedChargeRemaining?: number; BatteryStatus?: number } | null
      if (!parsed || typeof parsed.EstimatedChargeRemaining !== 'number') return null
      const statusNum = parsed.BatteryStatus ?? 0
      // Win32_Battery.BatteryStatus: 2 = AC/Online, 6..9 = Charging
      const charging = [2, 6, 7, 8, 9].includes(statusNum) ? true : statusNum === 1 ? false : null
      return {
        percent: Math.max(0, Math.min(100, Math.round(parsed.EstimatedChargeRemaining))),
        charging,
        status: charging === true ? 'charging' : charging === false ? 'discharging' : 'unknown',
      }
    } catch {
      return null
    }
  }

  // Linux sysfs fallback
  try {
    const cap = await fs.readFile('/sys/class/power_supply/BAT0/capacity', 'utf8')
    const st = await fs.readFile('/sys/class/power_supply/BAT0/status', 'utf8').catch(() => 'unknown')
    const percent = Number(cap.trim())
    if (!Number.isFinite(percent)) return null
    const statusText = st.trim().toLowerCase()
    const charging = statusText.includes('charging') && !statusText.includes('discharging')
      ? true
      : statusText.includes('discharging')
        ? false
        : null
    return { percent: Math.max(0, Math.min(100, Math.round(percent))), charging, status: statusText || 'unknown' }
  } catch {
    return null
  }
}

async function getTopProcesses(totalMem: number): Promise<ProcessInfo[]> {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await pexec(
        'powershell -NoProfile -NonInteractive -Command "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 Id,ProcessName,CPU,WorkingSet64 | ConvertTo-Json -Compress"',
        { timeout: 2500 },
      )
      const raw = stdout.trim()
      if (!raw) return []
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed) ? parsed : [parsed]
      return list.map((p: { Id?: number; ProcessName?: string; CPU?: number | null; WorkingSet64?: number }) => {
        const memPct = totalMem > 0 && p.WorkingSet64 ? ((p.WorkingSet64 / totalMem) * 100).toFixed(1) : '0.0'
        const cpuSec = typeof p.CPU === 'number' ? p.CPU.toFixed(1) : '0.0'
        return {
          pid: String(p.Id ?? ''),
          name: String(p.ProcessName ?? ''),
          cpu: cpuSec,
          mem: memPct,
        }
      })
    } catch {
      return []
    }
  }

  try {
    const { stdout } = await pexec('ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 9', { timeout: 2500 })
    return stdout
      .trim()
      .split('\n')
      .slice(1)
      .map((l) => {
        const p = l.trim().split(/\s+/)
        return { pid: p[0] || '', name: (p[1] || '').split('/').pop() || '', cpu: p[2] || '0', mem: p[3] || '0' }
      })
  } catch {
    return []
  }
}

async function collectServerStats(): Promise<ServerStats> {
  const totalMem = os.totalmem()
  const freeMem = os.freemem()
  const usedMem = Math.max(0, totalMem - freeMem)
  const cores = os.cpus().length

  const [cpuPercent, disk, battery, processes] = await Promise.all([
    sampleCpuPercent(),
    getDiskStats(),
    getBatteryStats(),
    getTopProcesses(totalMem),
  ])

  const rawLoad = os.loadavg()[0]
  const load = rawLoad > 0 ? Number(rawLoad.toFixed(2)) : Number(((cpuPercent / 100) * cores).toFixed(2))

  return {
    host: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    cpuPercent,
    cores,
    mem: {
      total: totalMem,
      used: usedMem,
      percent: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
    },
    disk,
    battery,
    uptimeSeconds: Math.round(os.uptime()),
    load,
    processes,
    cachedAt: new Date().toISOString(),
  }
}

/**
 * Real health stats of the server Aria runs on (Windows & Linux).
 * Results are cached for 5 seconds and concurrent refreshes are deduplicated
 * so polling never hammers WMI or psutil.
 */
export async function getServerStats(opts?: { forceRefresh?: boolean }): Promise<ServerStats> {
  const now = Date.now()
  const cached = globalForSysinfo.__ariaSysinfoCache
  if (!opts?.forceRefresh && cached && now < cached.expiresAt) {
    return cached.stats
  }

  if (globalForSysinfo.__ariaSysinfoInFlight) {
    return globalForSysinfo.__ariaSysinfoInFlight
  }

  const pending = collectServerStats()
    .then((stats) => {
      globalForSysinfo.__ariaSysinfoCache = {
        stats,
        expiresAt: Date.now() + CACHE_TTL_MS,
      }
      return stats
    })
    .finally(() => {
      globalForSysinfo.__ariaSysinfoInFlight = null
    })

  globalForSysinfo.__ariaSysinfoInFlight = pending
  return pending
}
