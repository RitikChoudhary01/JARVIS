'use client'

import { useCallback, useEffect, useState } from 'react'
import { Activity, Bot, CheckCircle2, Keyboard, Loader2, RefreshCw, Send } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

interface TelegramState {
  configured: boolean
  enabled: boolean
  botUsername: string | null
  allowedChatId: string | null
  polling: boolean
  lastError: string | null
}

interface HeartbeatState {
  enabled: boolean
  intervalMin: number
  recentRuns: { id: string; status: string; summary: string | null; startedAt: string; durationMs: number | null }[]
}

export function YouPresence() {
  const { toast } = useToast()
  const [hb, setHb] = useState<HeartbeatState | null>(null)
  const [tg, setTg] = useState<TelegramState | null>(null)
  const [checkingHb, setCheckingHb] = useState(false)
  const [savingTg, setSavingTg] = useState(false)
  const [testingTg, setTestingTg] = useState(false)

  const [botToken, setBotToken] = useState('')
  const [chatId, setChatId] = useState('')

  const load = useCallback(async () => {
    const [hbRes, tgRes] = await Promise.all([
      fetch('/api/heartbeat').then((r) => r.json()).catch(() => null),
      fetch('/api/telegram').then((r) => r.json()).catch(() => null),
    ])
    if (hbRes) setHb(hbRes)
    if (tgRes?.telegram) {
      setTg(tgRes.telegram)
      setChatId(tgRes.telegram.allowedChatId ?? '')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggleHeartbeat = async (enabled: boolean) => {
    if (!hb) return
    setHb({ ...hb, enabled })
    await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ heartbeatEnabled: String(enabled) }),
    }).catch(() => undefined)
  }

  const runHeartbeatNow = async () => {
    setCheckingHb(true)
    try {
      const res = await fetch('/api/heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ force: true }),
      })
      const data = await res.json().catch(() => null)
      toast({
        title: 'Heartbeat checked',
        description: data?.ran
          ? `Laptop ${data.checks?.laptop?.online ? 'online' : 'offline'} · ${data.newNudges ?? 0} new nudge(s) (${data.durationMs ?? 0}ms).`
          : data?.reason || 'Skipped',
      })
      await load()
    } finally {
      setCheckingHb(false)
    }
  }

  const saveTelegram = async (enabledOverride?: boolean) => {
    setSavingTg(true)
    try {
      const payload: Record<string, unknown> = {
        allowedChatId: chatId.trim(),
        enabled: enabledOverride !== undefined ? enabledOverride : tg?.enabled ?? Boolean(botToken.trim() || tg?.configured),
      }
      if (botToken.trim()) payload.botToken = botToken.trim()
      const res = await fetch('/api/telegram', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        toast({ title: 'Telegram setup error', description: data?.error || 'Could not save', variant: 'destructive' })
        return
      }
      setBotToken('')
      if (data?.telegram) setTg(data.telegram)
      toast({
        title: data?.telegram?.enabled ? 'Telegram bridge active' : 'Telegram settings saved',
        description: data?.telegram?.botUsername ? `Bot @${data.telegram.botUsername}` : 'Saved cleanly.',
      })
    } finally {
      setSavingTg(false)
    }
  }

  const testTelegramSend = async () => {
    setTestingTg(true)
    try {
      const res = await fetch('/api/telegram', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'test_send', text: 'Aria online! Phone bridge working.' }),
      })
      const data = await res.json().catch(() => null)
      toast({
        title: data?.ok ? 'Test message sent to Telegram' : 'Send failed',
        description: data?.ok ? 'Check your Telegram chat.' : data?.telegram?.lastError || 'Ensure Bot Token + Chat ID are set.',
        variant: data?.ok ? 'default' : 'destructive',
      })
    } finally {
      setTestingTg(false)
    }
  }

  return (
    <section className="mt-12 space-y-6" aria-label="Always-on presence">
      <div>
        <p className="aria-overline">always-on presence</p>
        <div className="aria-rule mt-2.5" />
      </div>

      {/* 1. Proactive Heartbeat */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4 w-4 text-primary" />
            <div>
              <p className="text-[13.5px] font-medium">Proactive Heartbeat</p>
              <p className="text-[11px] text-muted-foreground">
                Quietly watches laptop vitals, stalled tasks, and project milestones every {hb?.intervalMin ?? 15} min.
              </p>
            </div>
          </div>
          <Switch checked={hb?.enabled ?? true} onCheckedChange={(v) => void toggleHeartbeat(v)} aria-label="Toggle proactive heartbeat" />
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <p className="text-[11px] text-muted-foreground">
            {hb?.recentRuns?.[0]
              ? `Last run: ${hb.recentRuns[0].summary ?? hb.recentRuns[0].status} (${hb.recentRuns[0].durationMs ?? 0}ms)`
              : 'Ready whenever Aria is awake.'}
          </p>
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 rounded-full px-3 text-[11px]" onClick={() => void runHeartbeatNow()} disabled={checkingHb}>
            {checkingHb ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            Run Check Now
          </Button>
        </div>
      </div>

      {/* 2. Windows Global Hotkey & Tray */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="flex items-start gap-2.5">
          <Keyboard className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[13.5px] font-medium">Windows System Tray &amp; Global Hotkeys</p>
              <Badge variant="outline" className="rounded-full px-2 py-0 text-[10px]">Ctrl+Shift+A</Badge>
              <Badge variant="outline" className="rounded-full px-2 py-0 text-[10px]">Ctrl+Shift+V</Badge>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              Press <span className="font-mono text-foreground">Ctrl+Shift+A</span> anywhere on Windows for Aria&apos;s
              floating quick-command bar, or <span className="font-mono text-foreground">Ctrl+Shift+V</span> for Live
              Voice. Launch via <span className="font-mono">device-agent/Start_Aria_Tray.bat</span>.
            </p>
          </div>
        </div>
      </div>

      {/* 3. Telegram Phone Bridge */}
      <div className="rounded-xl border border-border/60 bg-card/60 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bot className="h-4 w-4 text-primary" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[13.5px] font-medium">Telegram Phone Bridge</p>
                {tg?.enabled && (
                  <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-[10px] text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="mr-1 h-2.5 w-2.5" />
                    {tg.botUsername ? `@${tg.botUsername}` : 'active'}
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Command Aria &amp; receive urgent laptop/project alerts from your phone (owner Chat ID locked).
              </p>
            </div>
          </div>
          <Switch
            checked={tg?.enabled ?? false}
            disabled={savingTg || !tg?.configured}
            onCheckedChange={(v) => void saveTelegram(v)}
            aria-label="Enable Telegram bridge"
          />
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_150px_auto]">
          <div>
            <Label className="text-[10.5px] text-muted-foreground">Bot Token (AES-sealed)</Label>
            <Input
              type="password"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder={tg?.configured ? '•••••••• (token saved)' : '123456:ABC-DEF...'}
              className="mt-1 h-8.5 text-[12px]"
            />
          </div>
          <div>
            <Label className="text-[10.5px] text-muted-foreground">Your Chat ID</Label>
            <Input
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              placeholder="e.g. 987654321"
              className="mt-1 h-8.5 text-[12px]"
            />
          </div>
          <div className="flex items-end gap-1.5">
            <Button type="button" size="sm" className="h-8.5 rounded-lg px-3 text-[11.5px]" onClick={() => void saveTelegram()} disabled={savingTg}>
              {savingTg && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
              Save
            </Button>
            {tg?.configured && tg?.allowedChatId && (
              <Button type="button" variant="outline" size="sm" className="h-8.5 gap-1 rounded-lg px-2.5 text-[11.5px]" onClick={() => void testTelegramSend()} disabled={testingTg}>
                {testingTg ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Ping
              </Button>
            )}
          </div>
        </div>
        {tg?.lastError && (
          <p className={cn('mt-2 text-[11px] text-red-500')}>{tg.lastError}</p>
        )}
      </div>
    </section>
  )
}
