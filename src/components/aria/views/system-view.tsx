'use client'

import { useCallback, useEffect, useState } from 'react'
import { Cpu, HardDrive, Loader2, MemoryStick, MonitorSmartphone, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

interface ServerStats {
  host: string
  platform: string
  cpuPercent: number
  cores: number
  mem: { total: number; used: number; percent: number }
  disk: { total: number; used: number; percent: number } | null
  uptimeSeconds: number
  load: number
  processes: { pid: string; name: string; cpu: string; mem: string }[]
}

interface LaptopInfo {
  cpu?: number
  memory?: { percent?: number }
  disk?: { percent?: number }
  hostname?: string
  os?: string
  uptime_seconds?: number
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`

function Gauge({
  icon,
  label,
  percent,
  detail,
}: {
  icon: React.ReactNode
  label: string
  percent: number
  detail: string
}) {
  return (
    <div className="rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        {icon}
        <p className="text-xs font-medium">{label}</p>
        <span className="ml-auto tabular-nums text-sm font-semibold text-card-foreground">{percent}%</span>
      </div>
      <Progress
        value={percent}
        className="mt-2 h-2 [&>div]:bg-gradient-to-r [&>div]:from-rose-500 [&>div]:to-amber-400"
      />
      <p className="mt-1.5 text-[11px] text-muted-foreground">{detail}</p>
    </div>
  )
}

export function SystemView() {
  const [stats, setStats] = useState<ServerStats | null>(null)
  const [laptop, setLaptop] = useState<{ ok: boolean; info?: LaptopInfo; error?: string } | null>(null)
  const [testing, setTesting] = useState(false)
  const [connected, setConnected] = useState<boolean | null>(null)

  const loadServer = useCallback(async () => {
    const res = await fetch('/api/system/stats').catch(() => null)
    const data = res ? await res.json().catch(() => ({}) ) : {}
    if (data.stats) setStats(data.stats)
  }, [])

  useEffect(() => {
    void loadServer()
    void fetch('/api/device')
      .then((r) => r.json())
      .then((d) => setConnected(Boolean(d.connected)))
      .catch(() => setConnected(false))
    const iv = setInterval(() => void loadServer(), 10000)
    return () => clearInterval(iv)
  }, [loadServer])

  const testLaptop = async () => {
    setTesting(true)
    try {
      const res = await fetch('/api/device/test', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (data.ok && data.system) {
        setLaptop({ ok: true, info: data.system as LaptopInfo })
      } else {
        setLaptop({ ok: false, error: data.error || 'Device Bridge unreachable' })
      }
    } catch {
      setLaptop({ ok: false, error: 'Request failed' })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Cpu className="h-5 w-5 text-rose-500" />
        System health
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Live vitals of Aria&apos;s cloud server - and your laptop once the bridge is connected.
      </p>

      {/* server */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Aria&apos;s server {stats ? `- ${stats.host}` : ''}</h3>
          <Button variant="outline" size="sm" onClick={() => void loadServer()} className="h-7 gap-1.5 text-xs">
            <RefreshCw className="h-3 w-3" />
          </Button>
        </div>
        {!stats ? (
          <div className="grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-24 rounded-2xl" />
            ))}
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Gauge
                icon={<Cpu className="h-3.5 w-3.5" />}
                label={`CPU - ${stats.cores} cores`}
                percent={stats.cpuPercent}
                detail={`load ${stats.load}`}
              />
              <Gauge
                icon={<MemoryStick className="h-3.5 w-3.5" />}
                label="RAM"
                percent={stats.mem.percent}
                detail={`${gb(stats.mem.used)} of ${gb(stats.mem.total)}`}
              />
              <Gauge
                icon={<HardDrive className="h-3.5 w-3.5" />}
                label="Disk"
                percent={stats.disk?.percent ?? 0}
                detail={stats.disk ? `${gb(stats.disk.used)} of ${gb(stats.disk.total)}` : 'n/a'}
              />
            </div>
            <div className="mt-3 rounded-2xl border bg-card p-4">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">Top processes</p>
                <Badge variant="outline" className="text-[10px] text-muted-foreground">
                  up {Math.floor(stats.uptimeSeconds / 3600)}h
                </Badge>
              </div>
              <div className="aria-scroll max-h-44 overflow-y-auto">
                <table className="w-full text-xs">
                  <tbody>
                    {stats.processes.map((p) => (
                      <tr key={p.pid} className="border-b border-border/40 last:border-0">
                        <td className="py-1.5 font-medium">{p.name}</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{p.cpu}% cpu</td>
                        <td className="py-1.5 text-right tabular-nums text-muted-foreground">{p.mem}% mem</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>

      {/* laptop */}
      <section className="mt-8">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <MonitorSmartphone className="h-4 w-4 text-rose-500" />
            Your laptop
          </h3>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void testLaptop()}
            disabled={testing || connected === false}
            className="h-7 gap-1.5 text-xs"
          >
            {testing && <Loader2 className="h-3 w-3 animate-spin" />}
            Check now
          </Button>
        </div>
        {connected === false ? (
          <div className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            Not connected yet - open the <b>Device Bridge</b> panel to give Aria her eyes and hands on
            your Windows laptop.
          </div>
        ) : laptop === null ? (
          <div className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {connected ? 'Bridge is connected - hit "Check now" for live vitals.' : 'Checking bridge…'}
          </div>
        ) : !laptop.ok ? (
          <div className="rounded-2xl border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-600 dark:text-red-300">
            {laptop.error}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <Gauge icon={<Cpu className="h-3.5 w-3.5" />} label={`CPU - ${laptop.info?.hostname ?? 'laptop'}`} percent={Math.round(laptop.info?.cpu ?? 0)} detail={laptop.info?.os ?? ''} />
            <Gauge icon={<MemoryStick className="h-3.5 w-3.5" />} label="RAM" percent={Math.round(laptop.info?.memory?.percent ?? 0)} detail="live from your laptop" />
            <Gauge icon={<HardDrive className="h-3.5 w-3.5" />} label="Disk" percent={Math.round(laptop.info?.disk?.percent ?? 0)} detail={`up ${Math.round((laptop.info?.uptime_seconds ?? 0) / 3600)}h`} />
          </div>
        )}
      </section>
    </div>
  )
}
