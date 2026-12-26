'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Plug, Plus, RefreshCw, Trash2, Wrench } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

interface McpServerItem {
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
  tools: { name: string; description: string }[]
}

interface McpTemplate {
  id: string
  name: string
  label: string
  description: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  envPlaceholders?: string[]
}

export function YouMcp() {
  const { toast } = useToast()
  const [servers, setServers] = useState<McpServerItem[] | null>(null)
  const [templates, setTemplates] = useState<McpTemplate[]>([])
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const [name, setName] = useState('')
  const [label, setLabel] = useState('')
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio')
  const [command, setCommand] = useState('npx')
  const [argsText, setArgsText] = useState('')
  const [url, setUrl] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [secretVal, setSecretVal] = useState('')

  const load = useCallback(async () => {
    const res = await fetch('/api/mcp').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data) {
      setServers(data.servers ?? [])
      setTemplates(data.templates ?? [])
    } else {
      setServers([])
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const openFromTemplate = (t?: McpTemplate) => {
    if (t) {
      setName(t.name)
      setLabel(t.label)
      setTransport(t.transport)
      setCommand(t.command ?? 'npx')
      setArgsText((t.args ?? []).join(' '))
      setUrl('')
      setSecretKey(t.envPlaceholders?.[0] ?? '')
      setSecretVal('')
    } else {
      setName('')
      setLabel('')
      setTransport('stdio')
      setCommand('npx')
      setArgsText('')
      setUrl('')
      setSecretKey('')
      setSecretVal('')
    }
    setOpen(true)
  }

  const createServer = async () => {
    if (!name.trim() || saving) return
    setSaving(true)
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        label: label.trim() || name.trim(),
        transport,
        connectNow: true,
      }
      if (transport === 'stdio') {
        payload.command = command.trim()
        payload.args = argsText
          .trim()
          .split(/\s+/)
          .filter(Boolean)
        if (secretKey.trim() && secretVal.trim()) {
          payload.env = { [secretKey.trim()]: secretVal.trim() }
        }
      } else {
        payload.url = url.trim()
        if (secretKey.trim() && secretVal.trim()) {
          payload.headers = { [secretKey.trim()]: secretVal.trim() }
        }
      }

      const res = await fetch('/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'Could not add MCP server', description: data.error || 'Check settings.', variant: 'destructive' })
        return
      }
      const toolCount = data.server?.tools?.length ?? 0
      toast({
        title: data.server?.status === 'connected' ? 'MCP connected' : 'MCP saved',
        description:
          data.server?.status === 'connected'
            ? `${toolCount} tool(s) discovered (${data.test?.durationMs ?? 0}ms).`
            : data.server?.lastError || 'Saved - click test to verify connection.',
      })
      setOpen(false)
      await load()
    } finally {
      setSaving(false)
    }
  }

  const testServer = async (s: McpServerItem) => {
    setBusyId(s.id)
    try {
      const res = await fetch(`/api/mcp/${encodeURIComponent(s.id)}/test`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      toast({
        title: data.ok ? `${s.label} ready` : `${s.label} failed`,
        description: data.ok
          ? `${data.tools?.length ?? 0} live tools synced in ${data.durationMs ?? 0}ms.`
          : data.error || 'Connection error',
        variant: data.ok ? 'default' : 'destructive',
      })
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const removeServer = async (id: string) => {
    setBusyId(id)
    try {
      await fetch(`/api/mcp?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      await load()
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="mt-12" aria-label="MCP tool servers">
      <div className="flex items-center justify-between gap-3">
        <p className="aria-overline">mcp tool servers</p>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 rounded-full px-3 text-[11px]"
          onClick={() => openFromTemplate()}
        >
          <Plus className="h-3 w-3" /> Add MCP server
        </Button>
      </div>
      <div className="aria-rule mt-2.5" />

      {templates.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {templates.map((t) => (
            <Button
              key={t.id}
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 rounded-full border border-border/60 bg-card/50 px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => openFromTemplate(t)}
            >
              <Plug className="h-3 w-3" /> {t.label}
            </Button>
          ))}
        </div>
      )}

      <div className="mt-3 space-y-2">
        {servers === null ? (
          <div className="h-14 animate-pulse rounded-xl bg-muted/40" />
        ) : servers.length === 0 ? (
          <p className="px-2 py-3 text-[12px] leading-relaxed text-muted-foreground">
            Plug any Model Context Protocol server (GitHub, Filesystem, Postgres, custom scripts) so Aria gets real
            live external tools.
          </p>
        ) : (
          servers.map((s) => (
            <div
              key={s.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/60 px-4 py-3"
            >
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  s.status === 'connected'
                    ? 'bg-emerald-500'
                    : s.status === 'error'
                      ? 'bg-red-500'
                      : 'bg-muted-foreground/40',
                )}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="truncate text-[13.5px] font-medium">{s.label}</p>
                  <Badge variant="outline" className="rounded-full px-2 py-0 text-[10px]">
                    {s.transport}
                  </Badge>
                  <Badge variant="outline" className="gap-1 rounded-full px-2 py-0 text-[10px] text-muted-foreground">
                    <Wrench className="h-2.5 w-2.5" /> {s.tools.length} tools
                  </Badge>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {s.lastError ? s.lastError : s.transport === 'stdio' ? `${s.command ?? ''} ${s.args.join(' ')}` : s.url}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
                  disabled={busyId === s.id}
                  onClick={() => void testServer(s)}
                >
                  {busyId === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Test
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-red-500"
                  disabled={busyId === s.id}
                  onClick={() => void removeServer(s.id)}
                  aria-label={`Remove ${s.label}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect MCP Server</DialogTitle>
            <DialogDescription>
              Connect a stdio or HTTP MCP server. Secret tokens are encrypted in your local vault.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <Label className="text-[11px]">Slug ID</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="github" className="mt-1 h-9 text-[12.5px]" />
              </div>
              <div>
                <Label className="text-[11px]">Transport</Label>
                <Select value={transport} onValueChange={(v) => setTransport(v === 'http' ? 'http' : 'stdio')}>
                  <SelectTrigger className="mt-1 h-9 text-[12.5px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="stdio">stdio (local command)</SelectItem>
                    <SelectItem value="http">http / sse (URL)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label className="text-[11px]">Display Label</Label>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="GitHub MCP" className="mt-1 h-9 text-[12.5px]" />
            </div>
            {transport === 'stdio' ? (
              <>
                <div className="grid grid-cols-[110px_1fr] gap-2.5">
                  <div>
                    <Label className="text-[11px]">Command</Label>
                    <Input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" className="mt-1 h-9 text-[12.5px]" />
                  </div>
                  <div>
                    <Label className="text-[11px]">Arguments (space-separated)</Label>
                    <Input value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="-y @modelcontextprotocol/server-filesystem d:/work" className="mt-1 h-9 text-[12.5px]" />
                  </div>
                </div>
              </>
            ) : (
              <div>
                <Label className="text-[11px]">Server URL</Label>
                <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:4000/mcp" className="mt-1 h-9 text-[12.5px]" />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <Label className="text-[11px]">{transport === 'stdio' ? 'Secret Env Key (opt)' : 'Header Name (opt)'}</Label>
                <Input value={secretKey} onChange={(e) => setSecretKey(e.target.value)} placeholder={transport === 'stdio' ? 'GITHUB_PERSONAL_ACCESS_TOKEN' : 'Authorization'} className="mt-1 h-9 text-[12px]" />
              </div>
              <div>
                <Label className="text-[11px]">Secret Value (sealed)</Label>
                <Input type="password" value={secretVal} onChange={(e) => setSecretVal(e.target.value)} placeholder="••••••" className="mt-1 h-9 text-[12px]" />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => void createServer()} disabled={saving || !name.trim()}>
              {saving && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Connect &amp; Discover Tools
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
