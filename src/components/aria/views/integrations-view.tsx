'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Calendar,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  Hash,
  HardDrive,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Mail,
  MessageCircle,
  MonitorSmartphone,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Table,
  Users,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import type { IntegrationItem, View } from '../types'

interface DeviceState {
  connected: boolean
  url: string
  token: string
}

interface HealthInfo {
  hostname?: string
  os?: string
  [k: string]: unknown
}

const APP_ICON: Record<string, LucideIcon> = {
  device_bridge: MonitorSmartphone,
  google_sheets: Table,
  gmail: Mail,
  google_drive: HardDrive,
  google_calendar: Calendar,
  whatsapp: MessageCircle,
  slack: Hash,
  notion: Layers,
  github: GitBranch,
  hubspot: Users,
  airtable: Table,
}

const CATEGORY_LABEL: Record<string, string> = {
  device: 'Device',
  google: 'Google',
  dev: 'Developer',
  comms: 'Comms',
  crm: 'CRM',
  work: 'Work',
}

const CREDENTIAL_HINT = 'Needs your OAuth / API credentials on your deployment - Aria never fakes a connection.'

function fmtSync(iso: string | null): string {
  if (!iso) return 'never synced'
  const d = new Date(iso)
  const diff = Date.now() - d.getTime()
  const m = Math.floor(diff / 60000)
  if (m < 1) return 'synced just now'
  if (m < 60) return `synced ${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `synced ${h} h ago`
  return `synced ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

function maskToken(token: string): string {
  if (!token) return 'not set'
  if (token.length <= 10) return `${token.slice(0, 3)}...`
  return `${token.slice(0, 6)}...${token.slice(-4)}`
}

export function IntegrationsView({
  onNavigate,
  onChanged,
}: {
  onNavigate?: (v: View) => void
  onChanged?: (connected: boolean) => void
}) {
  const { toast } = useToast()
  const [integrations, setIntegrations] = useState<IntegrationItem[] | null>(null)
  const [device, setDevice] = useState<DeviceState | null>(null)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [testing, setTesting] = useState(false)
  const [health, setHealth] = useState<HealthInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    const [i, d] = await Promise.all([
      fetch('/api/integrations').catch(() => null),
      fetch('/api/device').catch(() => null),
    ])
    const idata = i ? await i.json().catch(() => null) : null
    const ddata = d ? await d.json().catch(() => null) : null
    setIntegrations(idata?.integrations ?? [])
    const dev: DeviceState = {
      connected: Boolean(ddata?.connected),
      url: ddata?.url ?? '',
      token: ddata?.token ?? '',
    }
    setDevice(dev)
    setUrl((prev) => (prev ? prev : dev.url))
    setToken((prev) => (prev ? prev : dev.token))
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const connect = async () => {
    const u = url.trim()
    if (!u || !token.trim() || connecting) return
    setConnecting(true)
    setError(null)
    setHealth(null)
    try {
      const res = await fetch('/api/device', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: u, token: token.trim() }),
      }).catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      if (res?.ok && data?.ok) {
        setHealth((data.health as HealthInfo) ?? {})
        await load()
        onChanged?.(true)
        toast({
          title: 'Your laptop is live',
          description: `Device Bridge connected${data.health?.hostname ? ` to ${data.health.hostname}` : ''}.`,
        })
      } else {
        setError(data?.error || 'Could not reach the agent - is it running on your laptop?')
      }
    } finally {
      setConnecting(false)
    }
  }

  const healthCheck = async () => {
    if (!device?.connected || testing) return
    setTesting(true)
    try {
      const res = await fetch('/api/device', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: device.url, token: device.token }),
      }).catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      if (res?.ok && data?.ok) {
        setHealth((data.health as HealthInfo) ?? {})
        toast({ title: 'Laptop is responding', description: 'The bridge agent answered a live health check.' })
      } else {
        toast({ title: 'No answer', description: data?.error ?? 'The agent did not respond - it may have stopped.' })
      }
    } finally {
      setTesting(false)
    }
  }

  const disconnect = async () => {
    await fetch('/api/device', { method: 'DELETE' }).catch(() => null)
    setHealth(null)
    setError(null)
    setUrl('')
    await load()
    onChanged?.(false)
    toast({ title: 'Device Bridge disconnected', description: 'Aria can no longer reach your laptop.' })
  }

  const copyCommand = () => {
    const cmd = `python aria_agent.py --token ${device?.token ?? '<your-token>'}`
    void navigator.clipboard?.writeText(cmd).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  const connectedCount = integrations?.filter((i) => i.status === 'connected').length ?? 0
  const readyCount = integrations ? integrations.length - connectedCount : 0

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
            <PlugZap className="h-6 w-6 shrink-0 text-rose-500" />
            Integrations
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            What Aria can touch - and what needs your credentials first.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 rounded-xl"
          onClick={() => void load()}
          aria-label="Refresh integrations"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {/* summary strip */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-[12.5px]">
        <span className="flex items-center gap-2 font-medium text-emerald-600 dark:text-emerald-400">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          {connectedCount} live connection{connectedCount === 1 ? '' : 's'}
        </span>
        <span className="text-muted-foreground">-</span>
        <span className="text-muted-foreground">
          {readyCount} app{readyCount === 1 ? '' : 's'} ready to connect with your credentials
        </span>
      </div>

      {/* device bridge - the one that works end to end */}
      {integrations === null || device === null ? (
        <div className="space-y-3">
          <Skeleton className="h-40 rounded-2xl" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-44 rounded-2xl" />
            <Skeleton className="h-44 rounded-2xl" />
          </div>
        </div>
      ) : (
        <TooltipProvider delayDuration={100}>
          <div className="space-y-4">
            {/* ------------------ device bridge card ------------------ */}
            <Card
              className={cn(
                'border-border/70 bg-card/80',
                device.connected && 'border-emerald-500/40 ring-1 ring-emerald-500/20'
              )}
            >
              <CardContent className="space-y-4 p-4 sm:p-5">
                <div className="flex flex-wrap items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-500">
                    <MonitorSmartphone className="h-5.5 w-5.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[15px] font-semibold">Windows Laptop Bridge</h2>
                      {device.connected ? (
                        <Badge variant="outline" className="border-0 bg-emerald-500/15 text-[10px] text-emerald-600 dark:text-emerald-400">
                          <span className="mr-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          live
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                          not connected
                        </Badge>
                      )}
                      <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                        {CATEGORY_LABEL.device}
                      </Badge>
                    </div>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      Apps, windows, files, typing and screenshots on your Windows laptop - on your terms.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                      {[
                        'Open / switch apps',
                        'Type & press keys',
                        'See the screen on demand',
                        'Read laptop files',
                      ].map((cap) => (
                        <Badge key={cap} variant="outline" className="border-0 bg-muted/60 px-2 text-[9.5px] font-normal text-muted-foreground">
                          {cap}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>

                {device.connected ? (
                  <div className="space-y-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-4">
                    <div className="flex items-center gap-3">
                      <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-500" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Your laptop is live
                        </p>
                        <p className="truncate text-[11.5px] text-muted-foreground">{device.url}</p>
                        {health?.hostname && (
                          <p className="mt-0.5 text-[11.5px] text-emerald-600 dark:text-emerald-400">
                            {health.hostname} - {String(health.os ?? '')} - apps, files, input and screenshots ready.
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button variant="outline" size="sm" className="gap-1.5 rounded-lg" onClick={() => void healthCheck()} disabled={testing}>
                          {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                          Health check
                        </Button>
                        <Button variant="outline" size="sm" className="rounded-lg hover:text-red-500" onClick={() => void disconnect()}>
                          Disconnect
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* step 1 */}
                    <div className="rounded-2xl border border-border/60 bg-background/40 p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-[11px] font-bold text-rose-600 dark:text-rose-300">
                          1
                        </span>
                        <p className="text-[13px] font-semibold">Download the bridge agent</p>
                        <a href="/api/device/agent" download="aria_agent.py" className="ml-auto">
                          <Button size="sm" className="gap-1.5 rounded-lg">
                            <Download className="h-3.5 w-3.5" />
                            aria_agent.py
                          </Button>
                        </a>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                        One small Python file - FastAPI, psutil, pyautogui. It listens only on your laptop and only
                        answers requests signed with your token.
                      </p>
                    </div>

                    {/* step 2 */}
                    <div className="rounded-2xl border border-border/60 bg-background/40 p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-[11px] font-bold text-rose-600 dark:text-rose-300">
                          2
                        </span>
                        <p className="text-[13px] font-semibold">Run it on your laptop</p>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="ml-auto h-7 w-7 shrink-0"
                          onClick={copyCommand}
                          aria-label="Copy run command"
                        >
                          {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                        </Button>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <code className="min-w-0 flex-1 truncate rounded-xl bg-muted px-3 py-2 font-mono text-[11.5px]">
                          python aria_agent.py --token {reveal ? device.token : maskToken(device.token)}
                        </code>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0"
                          onClick={() => setReveal((v) => !v)}
                          aria-label={reveal ? 'Hide bridge token' : 'Show bridge token'}
                        >
                          {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </Button>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                        Your suggested token is <span className="font-mono">{maskToken(device.token)}</span> - or
                        use your own when launching. Allow it through the Windows firewall prompt (private
                        networks).
                      </p>
                    </div>

                    {/* step 3 */}
                    <div className="rounded-2xl border border-border/60 bg-background/40 p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-500/15 text-[11px] font-bold text-rose-600 dark:text-rose-300">
                          3
                        </span>
                        <p className="text-[13px] font-semibold">Direct connection to your laptop</p>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-foreground">
                        Aria connects directly to your Windows laptop on{' '}
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">http://127.0.0.1:8844</code>{' '}
                        with zero ngrok or tunnel setup needed.
                      </p>
                      <div className="mt-3 grid gap-2.5 sm:grid-cols-[1fr_190px_auto]">
                        <div className="space-y-1.5">
                          <Label className="text-[11px] text-muted-foreground">
                            <Link2 className="mr-1 inline h-3 w-3" /> Agent URL
                          </Label>
                          <Input
                            value={url}
                            onChange={(e) => setUrl(e.target.value)}
                            placeholder="http://127.0.0.1:8844"
                            className="h-9 rounded-xl"
                            aria-label="Agent URL"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-[11px] text-muted-foreground">
                            <KeyRound className="mr-1 inline h-3 w-3" /> Token
                          </Label>
                          <Input
                            value={token}
                            onChange={(e) => setToken(e.target.value)}
                            placeholder="your token"
                            className="h-9 rounded-xl"
                            aria-label="Bridge token"
                          />
                        </div>
                        <div className="flex items-end">
                          <Button
                            className="h-9 w-full gap-1.5 rounded-xl sm:w-auto"
                            onClick={() => void connect()}
                            disabled={connecting || !url.trim() || !token.trim()}
                          >
                            {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
                            Connect
                          </Button>
                        </div>
                      </div>
                      {error && (
                        <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">
                          {error}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex items-start gap-2.5 rounded-2xl border border-dashed px-3.5 py-3">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-rose-500" />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    No file-deletion endpoint exists at all - permanent deletes are Level 3, yours alone.
                    Destructive commands are blocked in code, system folders are write-protected, and every call
                    is token-signed.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* ------------------ other apps ------------------ */}
            <div className="grid gap-4 sm:grid-cols-2">
              {integrations
                .filter((i) => i.app !== 'device_bridge')
                .map((i) => {
                  const Icon = APP_ICON[i.app] ?? Globe
                  return (
                    <Card key={i.app} className="border-border/70 bg-card/60">
                      <CardContent className="space-y-3 p-4">
                        <div className="flex items-start gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                            <Icon className="h-4.5 w-4.5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-[14px] font-semibold">{i.name}</h2>
                              {i.status === 'connected' ? (
                                <Badge variant="outline" className="border-0 bg-emerald-500/15 text-[10px] text-emerald-600 dark:text-emerald-400">
                                  <span className="mr-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                  connected
                                </Badge>
                              ) : i.status === 'error' ? (
                                <Badge variant="outline" className="border-0 bg-red-500/15 text-[10px] text-red-600 dark:text-red-400">
                                  error
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                                  not connected
                                </Badge>
                              )}
                              <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                                {CATEGORY_LABEL[i.category] ?? i.category}
                              </Badge>
                            </div>
                            <p className="mt-1 text-[11px] text-muted-foreground">{fmtSync(i.lastSync)}</p>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {i.capabilities.map((cap) => (
                            <Badge
                              key={cap}
                              variant="outline"
                              className="border-0 bg-muted/60 px-2 text-[9.5px] font-normal text-muted-foreground"
                            >
                              {cap}
                            </Badge>
                          ))}
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-muted-foreground">{i.note}</p>
                        <div className="flex items-center justify-between border-t border-border/60 pt-3">
                          <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground/70">
                            <XCircle className="h-3 w-3" />
                            requires your credentials
                          </span>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span tabIndex={0} className="inline-flex">
                                <Button size="sm" className="rounded-lg" disabled aria-label={`Connect ${i.name}`}>
                                  Connect
                                </Button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-[220px] text-center">
                              {CREDENTIAL_HINT}
                            </TooltipContent>
                          </Tooltip>
                        </div>
                      </CardContent>
                    </Card>
                  )
                })}
            </div>

            <p className="px-1 text-center text-[11px] leading-relaxed text-muted-foreground">
              Aria never fakes a connection - the bridge above is the one integration that works end to end
              today. Want another one live?{' '}
              <button
                type="button"
                className="font-medium text-rose-600 underline underline-offset-2 hover:opacity-80 dark:text-rose-400"
                onClick={() => onNavigate?.('chat')}
              >
                Ask her what it takes
              </button>
              .
            </p>
          </div>
        </TooltipProvider>
      )}
    </div>
  )
}
