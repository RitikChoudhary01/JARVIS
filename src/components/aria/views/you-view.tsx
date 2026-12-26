'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, Lock, MessageCirclePlus, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import { Orb } from '../orb'
import { YouSkills } from './you-skills'
import { YouMcp } from './you-mcp'
import { YouPresence } from './you-presence'
import type { ConversationSummary, IntegrationItem, PermissionItem, SettingsState } from '../types'

/* what each level of trust means, in plain words */
const LEVELS = [
  { value: '1', label: 'automatic' },
  { value: '2', label: 'ask me first' },
  { value: '3', label: 'never' },
]

const DEFAULT_SETTINGS: SettingsState = {
  userName: '',
  voiceEnabled: true,
  autoSpeak: true,
  voice: 'jarvis',
  speechRate: 1,
  bridgeUrl: '',
  bridgeToken: '',
}

/* how a connection reads, quietly */
const INTEGRATION_STATUS: Record<string, { label: string; dot: string; badge: string }> = {
  connected: {
    label: 'connected',
    dot: 'bg-emerald-500',
    badge: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  },
  not_connected: {
    label: 'not connected',
    dot: 'bg-muted-foreground/40',
    badge: 'border-border bg-muted text-muted-foreground',
  },
  error: {
    label: 'needs attention',
    dot: 'bg-red-500',
    badge: 'border-red-500/25 bg-red-500/10 text-red-600 dark:text-red-400',
  },
}

function relTime(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

interface Props {
  activeConversationId: string | null
  onSelectConversation: (id: string) => void
  onDeleteConversation: (id: string) => void
  onNewTalk: () => void
}

/** You - make her yours: her name for you, how far she may reach, the talks you've had. */
export function YouView({ activeConversationId, onSelectConversation, onDeleteConversation, onNewTalk }: Props) {
  const { toast } = useToast()
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [device, setDevice] = useState<{ connected: boolean; url: string } | null>(null)
  const [integrations, setIntegrations] = useState<IntegrationItem[] | null>(null)
  const [permissions, setPermissions] = useState<PermissionItem[] | null>(null)
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null)

  /* drafts stay null until you touch them, so they mirror what she already holds */
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const [savingName, setSavingName] = useState(false)
  const [urlDraft, setUrlDraft] = useState<string | null>(null)
  const [tokenDraft, setTokenDraft] = useState<string | null>(null)
  const [savingBridge, setSavingBridge] = useState(false)

  const load = useCallback(async () => {
    const [s, d, i, p, c] = await Promise.all([
      fetch('/api/settings').then((r) => r.json()).catch(() => null),
      fetch('/api/device').then((r) => r.json()).catch(() => null),
      fetch('/api/integrations').then((r) => r.json()).catch(() => null),
      fetch('/api/permissions').then((r) => r.json()).catch(() => null),
      fetch('/api/conversations').then((r) => r.json()).catch(() => null),
    ])
    setSettings((s?.settings as SettingsState | undefined) ?? DEFAULT_SETTINGS)
    setDevice({ connected: Boolean(d?.connected), url: (d?.url as string | undefined) ?? '' })
    setIntegrations((i?.integrations as IntegrationItem[] | undefined) ?? [])
    setPermissions((p?.permissions as PermissionItem[] | undefined) ?? [])
    setConversations((c?.conversations as ConversationSummary[] | undefined) ?? [])
  }, [])

  const refreshDevice = useCallback(async () => {
    const d = await fetch('/api/device').then((r) => r.json()).catch(() => null)
    setDevice({ connected: Boolean(d?.connected), url: (d?.url as string | undefined) ?? '' })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /* save a piece of her settings, gently - string values, like she keeps them */
  const patchSettings = useCallback(async (patch: Record<string, string>): Promise<boolean> => {
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (res?.ok && data?.settings) {
      setSettings(data.settings as SettingsState)
      return true
    }
    return false
  }, [])

  const saveName = async () => {
    const name = (nameDraft ?? '').trim()
    if (!name || savingName) return
    setSavingName(true)
    try {
      const ok = await patchSettings({ userName: name })
      if (ok) {
        setNameDraft(null)
        toast({ title: 'She will call you that', description: 'Consider it remembered.' })
      } else {
        toast({ title: 'That did not go through', description: 'She left it as it was.' })
      }
    } finally {
      setSavingName(false)
    }
  }

  const saveBridge = async () => {
    if (savingBridge) return
    const url = (urlDraft ?? settings?.bridgeUrl ?? '').trim()
    const token = (tokenDraft ?? settings?.bridgeToken ?? '').trim()
    setSavingBridge(true)
    try {
      const ok = await patchSettings({ bridgeUrl: url, bridgeToken: token })
      if (ok) {
        setUrlDraft(null)
        setTokenDraft(null)
        await refreshDevice()
        toast({ title: 'Noted', description: 'She will use this to reach your laptop.' })
      } else {
        toast({ title: 'That did not go through', description: 'She left it as it was.' })
      }
    } finally {
      setSavingBridge(false)
    }
  }

  /* how far she may go - one row at a time */
  const setLevel = async (p: PermissionItem, level: number) => {
    if (level === p.level) return
    const prev = permissions
    setPermissions((ps) => (ps ? ps.map((x) => (x.action === p.action ? { ...x, level } : x)) : ps))
    const res = await fetch('/api/permissions', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: p.action, level }),
    }).catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data?.permission) {
      const updated = data.permission as PermissionItem
      setPermissions((ps) => (ps ? ps.map((x) => (x.action === updated.action ? updated : x)) : ps))
    } else {
      if (prev) setPermissions(prev)
      toast({ title: 'That did not go through', description: 'She left it as it was.' })
    }
  }

  const levelGroups = useMemo(
    () =>
      [
        { level: 1, label: 'she does these on her own' },
        { level: 2, label: 'she asks you first' },
        { level: 3, label: 'she never will' },
      ].map((g) => ({ ...g, items: (permissions ?? []).filter((p) => p.level === g.level) })),
    [permissions],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="aria-view-in mx-auto w-full max-w-[680px] px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
          {/* ---------------- masthead ---------------- */}
          <header>
            <p className="aria-overline">you</p>
            <h1 className="aria-masthead mt-2 text-[2.35rem] leading-[1.08] sm:text-[2.75rem]">
              Make her yours.
            </h1>
            <p className="mt-3 max-w-[52ch] text-[13px] leading-relaxed text-muted-foreground">
              Her name for you, how far she may reach — all of it lives here, set gently,
              and none of it leaves this machine.
            </p>
          </header>

          {/* ---------------- who you are ---------------- */}
          <section className="mt-10" aria-label="Who you are">
            <p className="aria-overline">who you are</p>
            <div className="aria-rule mt-2.5" />
            {settings === null ? (
              <Skeleton className="mt-3 h-11 w-full rounded-xl" />
            ) : (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <Input
                  value={nameDraft ?? settings.userName}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="The name she calls you"
                  maxLength={40}
                  className="h-9 flex-1 text-[13.5px]"
                  aria-label="The name she calls you"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveName()
                  }}
                />
                <Button
                  className="h-9 shrink-0 gap-1.5 rounded-xl px-5 text-[12.5px]"
                  disabled={
                    savingName ||
                    nameDraft === null ||
                    !nameDraft.trim() ||
                    nameDraft.trim() === settings.userName
                  }
                  onClick={() => void saveName()}
                >
                  {savingName && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save
                </Button>
              </div>
            )}
          </section>

          {/* ---------------- computer access ---------------- */}
          <section className="mt-12" aria-label="Computer access">
            <p className="aria-overline">computer access</p>
            <div className="aria-rule mt-2.5" />
            {device === null || settings === null ? (
              <div className="mt-3 space-y-2">
                <Skeleton className="h-16 w-full rounded-xl" />
                <Skeleton className="h-11 w-full rounded-xl" />
              </div>
            ) : (
              <>
                <div className="mt-3 flex items-center gap-3.5 rounded-xl border border-border/60 bg-card/60 px-4 py-3.5">
                  <span
                    className={cn(
                      'h-2.5 w-2.5 shrink-0 rounded-full',
                      device.connected
                        ? 'bg-emerald-500 shadow-[0_0_12px_2px_rgba(16,185,129,0.35)]'
                        : 'bg-muted-foreground/35',
                    )}
                    aria-hidden
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-medium leading-snug">
                      {device.connected ? 'Your laptop is with her' : 'She cannot reach your laptop yet'}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {device.connected
                        ? device.url || 'connected'
                        : 'Run her little agent on it, then paste its address below.'}
                    </p>
                  </div>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_170px_auto]">
                  <Input
                    value={urlDraft ?? settings.bridgeUrl}
                    onChange={(e) => setUrlDraft(e.target.value)}
                    placeholder="http://127.0.0.1:8844"
                    className="h-9 text-[12.5px]"
                    aria-label="Agent URL"
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <Input
                    value={tokenDraft ?? settings.bridgeToken}
                    onChange={(e) => setTokenDraft(e.target.value)}
                    placeholder="token"
                    className="h-9 text-[12.5px]"
                    aria-label="Bridge token"
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <Button
                    className="h-9 shrink-0 gap-1.5 rounded-xl px-5 text-[12.5px]"
                    disabled={savingBridge || (urlDraft === null && tokenDraft === null)}
                    onClick={() => void saveBridge()}
                  >
                    {savingBridge && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Save
                  </Button>
                </div>
                <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
                  With her agent running there, she can open things, keep an eye on what&apos;s
                  running, and look at the screen when you ask — never in the background, and only
                  within the limits you set below.
                </p>
              </>
            )}
          </section>

          {/* ---------------- connected applications ---------------- */}
          <section className="mt-12" aria-label="Connected applications">
            <p className="aria-overline">connected applications</p>
            <div className="aria-rule mt-2.5" />
            <div className="mt-3 space-y-2">
              {integrations === null ? (
                [0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)
              ) : integrations.length === 0 ? (
                <p className="px-2 py-4 text-[12.5px] leading-relaxed text-muted-foreground">
                  Nothing linked yet. When you connect a tool, she&apos;ll keep it here — quietly,
                  out of the way.
                </p>
              ) : (
                integrations.map((it) => {
                  const meta = INTEGRATION_STATUS[it.status] ?? INTEGRATION_STATUS.not_connected
                  return (
                    <div
                      key={it.app}
                      className="flex items-center gap-3.5 rounded-xl border border-border/60 bg-card/60 px-4 py-3"
                    >
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', meta.dot)} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium leading-snug">{it.name}</p>
                        {it.capabilities.length > 0 && (
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {it.capabilities.join(' · ')}
                          </p>
                        )}
                      </div>
                      <Badge
                        variant="outline"
                        className={cn(
                          'shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium',
                          meta.badge,
                        )}
                      >
                        {meta.label}
                      </Badge>
                    </div>
                  )
                })
              )}
            </div>
          </section>

          <YouMcp />

          <YouPresence />

          {/* ---------------- what she may do ---------------- */}
          <section className="mt-12" aria-label="What she may do">
            <p className="aria-overline">what she may do</p>
            <div className="aria-rule mt-2.5" />
            <div className="mt-3">
              {permissions === null ? (
                <div className="space-y-2">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-12 w-full rounded-xl" />
                  ))}
                </div>
              ) : permissions.length === 0 ? (
                <p className="px-2 py-4 text-[12.5px] leading-relaxed text-muted-foreground">
                  Her rules didn&apos;t come through just now — give it a moment and look again.
                </p>
              ) : (
                levelGroups.map((g) =>
                  g.items.length === 0 ? null : (
                    <div key={g.level} className={g.level === 1 ? '' : 'mt-6'}>
                      <p className="px-1 text-[11px] font-medium tracking-wide text-muted-foreground">
                        {g.label}
                      </p>
                      <div className="mt-0.5 space-y-0.5">
                        {g.items.map((p) => (
                          <div
                            key={p.action}
                            className="flex items-center gap-3 rounded-xl px-2 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-[13.5px] leading-snug">{p.name}</p>
                              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                                {p.description}
                              </p>
                            </div>
                            {p.floor >= 3 ? (
                              <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-[10.5px] font-medium text-muted-foreground">
                                never — locked
                              </span>
                            ) : (
                              <Select
                                value={String(p.level)}
                                onValueChange={(v) => void setLevel(p, Number(v))}
                              >
                                <SelectTrigger
                                  className="h-8 w-[142px] shrink-0 rounded-full text-[11.5px]"
                                  aria-label={`Permission for ${p.name}`}
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {LEVELS.map((l) => (
                                    <SelectItem
                                      key={l.value}
                                      value={l.value}
                                      disabled={Number(l.value) < p.floor}
                                    >
                                      {l.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ),
                )
              )}
            </div>
            <p className="mt-4 px-1 text-[11px] leading-relaxed text-muted-foreground/70">
              Some lines are locked for good — a few things should never be hers to decide.
            </p>
          </section>

          {/* ---------------- ways of working (teach her how) ---------------- */}
          <YouSkills />

          {/* ---------------- your talks ---------------- */}
          <section className="mt-12" aria-label="Your talks">
            <div className="flex items-center justify-between gap-3">
              <p className="aria-overline">your talks</p>
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 rounded-full px-3 text-[11.5px]"
                onClick={onNewTalk}
              >
                <MessageCirclePlus className="h-3.5 w-3.5" />
                Fresh talk
              </Button>
            </div>
            <div className="aria-rule mt-2.5" />
            <div className="mt-3 space-y-1.5">
              {conversations === null ? (
                <div className="space-y-2">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-16 w-full rounded-xl" />
                  ))}
                </div>
              ) : conversations.length === 0 ? (
                <div className="flex flex-col items-center gap-2.5 px-6 py-10 text-center">
                  <Orb size={30} state="idle" />
                  <p className="text-[14px] font-medium">No talks yet</p>
                  <p className="max-w-[250px] text-[12px] leading-relaxed text-muted-foreground">
                    The first thing you say to her is where it starts.
                  </p>
                </div>
              ) : (
                conversations.slice(0, 15).map((c) => (
                  <div
                    key={c.id}
                    className={cn(
                      'group flex items-center gap-1 rounded-xl border p-3 transition-colors',
                      c.id === activeConversationId
                        ? 'border-primary/40 bg-primary/[0.06]'
                        : 'border-border/60 bg-card/70 hover:border-primary/25 hover:bg-card',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectConversation(c.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="aria-masthead truncate text-[14.5px] font-normal leading-snug">
                        {c.title}
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {relTime(c.updatedAt)} · {c.messageCount} messages
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteConversation(c.id)}
                      className="hidden h-7 w-7 shrink-0 rounded-lg text-muted-foreground/50 transition-colors hover:bg-red-500/10 hover:text-red-500 group-hover:block max-sm:block"
                      aria-label={`Forget this talk: ${c.title}`}
                    >
                      <Trash2 className="mx-auto h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* ---------------- the quiet footer ---------------- */}
          <footer className="mt-14 flex items-center gap-2.5 border-t border-border/60 pt-6">
            <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
            <p className="text-[11.5px] leading-relaxed text-muted-foreground">
              Everything stays on this machine.
            </p>
          </footer>
        </div>
      </ScrollArea>
    </div>
  )
}
