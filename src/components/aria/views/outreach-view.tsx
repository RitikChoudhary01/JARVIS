'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Archive,
  Check,
  Copy,
  Loader2,
  Mail,
  MessageCircle,
  Linkedin,
  Plus,
  Send,
  Sparkles,
  UserRound,
} from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import type { LeadRecord, OutreachDraftItem, View } from '../types'

type DraftFilter = 'all' | 'awaiting_approval' | 'approved' | 'sent' | 'dismissed'

const DRAFT_STATUS_STYLES: Record<string, string> = {
  awaiting_approval: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  approved: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  sent: 'bg-emerald-500/25 text-emerald-700 dark:text-emerald-300',
  dismissed: 'bg-muted text-muted-foreground/70',
}

const DRAFT_STATUS_LABELS: Record<string, string> = {
  awaiting_approval: 'Awaiting approval',
  approved: 'Approved',
  sent: 'Sent',
  dismissed: 'Dismissed',
}

const CHANNELS = [
  { value: 'email', label: 'Email' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'whatsapp', label: 'WhatsApp' },
]

function ChannelIcon({ channel, className }: { channel: string; className?: string }) {
  const cls = className ?? 'h-4 w-4'
  if (channel === 'linkedin') return <Linkedin className={cls} />
  if (channel === 'whatsapp') return <MessageCircle className={cls} />
  return <Mail className={cls} />
}

function fmtDate(s: string | null | undefined): string {
  if (!s) return '—'
  const d = new Date(s)
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
        ' - ' +
        d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  const res = await fetch(url, init).catch(() => null)
  if (!res) return null
  return res.json().catch(() => null) as Promise<T | null>
}

const EMPTY_COUNTS = { awaiting_approval: 0, approved: 0, sent: 0, dismissed: 0 }

export function OutreachView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [drafts, setDrafts] = useState<OutreachDraftItem[]>([])
  const [counts, setCounts] = useState<Record<string, number>>(EMPTY_COUNTS)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<DraftFilter>('all')
  const [busyId, setBusyId] = useState<string | null>(null)

  // new draft dialog
  const [newOpen, setNewOpen] = useState(false)
  const [leads, setLeads] = useState<LeadRecord[]>([])
  const [leadId, setLeadId] = useState('none')
  const [channel, setChannel] = useState('email')
  const [goal, setGoal] = useState('')
  const [tone, setTone] = useState('')
  const [generating, setGenerating] = useState(false)

  // mark-sent confirm
  const [sentTarget, setSentTarget] = useState<OutreachDraftItem | null>(null)

  const warned = useRef(false)

  const load = useCallback(async () => {
    const json = await apiJson<{
      drafts?: OutreachDraftItem[]
      counts?: Record<string, number>
    }>('/api/outreach')
    if (json && Array.isArray(json.drafts)) {
      setDrafts(json.drafts)
      setCounts({ ...EMPTY_COUNTS, ...(json.counts ?? {}) })
    } else if (!warned.current) {
      warned.current = true
      toast({
        title: 'Could not load drafts',
        description: 'The outreach list is unreachable right now.',
        variant: 'destructive',
      })
    }
    setLoading(false)
  }, [toast])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const loadLeads = useCallback(async () => {
    const json = await apiJson<{ leads?: LeadRecord[] }>('/api/leads?sort=score')
    if (json && Array.isArray(json.leads)) setLeads(json.leads)
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadLeads()
  }, [loadLeads])

  const leadScoreById = new Map(leads.map((l) => [l.id, l.score] as const))

  const filtered =
    filter === 'all' ? drafts : drafts.filter((d) => d.status === filter)

  /* ------------------------------ mutations ------------------------------ */

  const patchDraft = async (id: string, status: string, okTitle: string, okDescription: string) => {
    setBusyId(id)
    const json = await apiJson<{ ok?: boolean; error?: string }>('/api/outreach', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, status }),
    })
    setBusyId(null)
    if (!json || !json.ok) {
      toast({ title: 'Could not update that draft', description: json?.error ?? 'Try again in a moment.', variant: 'destructive' })
      return
    }
    toast({ title: okTitle, description: okDescription })
    void load()
  }

  const approve = (d: OutreachDraftItem) =>
    patchDraft(d.id, 'approved', 'Draft approved', `Ready for you to send to ${d.leadName ?? 'your prospect'} - Aria never sends on her own.`)

  const dismiss = (d: OutreachDraftItem) =>
    patchDraft(d.id, 'dismissed', 'Draft dismissed', 'It stays in history in case you change your mind.')

  const markSent = async (d: OutreachDraftItem | null) => {
    if (!d) return
    await patchDraft(d.id, 'sent', 'Marked as sent', 'The CRM now reflects reality - truth first.')
    setSentTarget(null)
  }

  const copyDraft = async (d: OutreachDraftItem) => {
    const text = d.subject ? `${d.subject}\n\n${d.body}` : d.body
    try {
      await navigator.clipboard.writeText(text)
      toast({ title: 'Copied to clipboard', description: 'Paste it wherever you send from - Aria only writes.' })
    } catch {
      toast({
        title: 'Copy failed',
        description: 'Your browser blocked clipboard access. Select the text manually instead.',
        variant: 'destructive',
      })
    }
  }

  const generate = async () => {
    setGenerating(true)
    const body: Record<string, unknown> = { channel }
    if (leadId !== 'none') body.leadId = leadId
    if (goal.trim()) body.goal = goal.trim()
    if (tone.trim()) body.tone = tone.trim()
    const json = await apiJson<{ ok?: boolean; error?: string; draftId?: string }>('/api/outreach', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    setGenerating(false)
    if (!json || !json.ok) {
      toast({ title: 'Draft generation failed', description: json?.error ?? 'Aria could not write that draft. Try again.', variant: 'destructive' })
      return
    }
    toast({
      title: 'Draft ready',
      description: 'Grounded in the real CRM data for that lead - review it below before anything goes out.',
    })
    setGoal('')
    setTone('')
    setLeadId('none')
    setChannel('email')
    setNewOpen(false)
    setFilter('all')
    void load()
  }

  /* ------------------------------- render ------------------------------- */

  if (loading) {
    return (
      <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-9 w-full max-w-md" />
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-40 w-full rounded-xl" />
        ))}
      </div>
    )
  }

  const totalDrafts = drafts.length

  const filterTab = (value: DraftFilter, label: string, count: number) => (
    <TabsTrigger value={value} className="gap-1.5 text-[12px]">
      {label}
      <span className="rounded-full bg-background/80 px-1.5 text-[10px] tabular-nums text-muted-foreground">
        {count}
      </span>
    </TabsTrigger>
  )

  return (
    <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
      {/* header */}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Outreach</h1>
        <p className="hidden max-w-md text-[11.5px] text-muted-foreground sm:block">
          Aria writes drafts grounded in real CRM data - she never sends anything herself.
        </p>
        <Button
          size="sm"
          className="ml-auto h-8 gap-1.5 bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
          onClick={() => setNewOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" /> New draft
        </Button>
      </header>

      {/* filters */}
      <Tabs value={filter} onValueChange={(v) => setFilter(v as DraftFilter)}>
        <TabsList className="h-9 flex-wrap">
          {filterTab('all', 'All', totalDrafts)}
          {filterTab('awaiting_approval', 'Awaiting approval', counts.awaiting_approval ?? 0)}
          {filterTab('approved', 'Approved', counts.approved ?? 0)}
          {filterTab('sent', 'Sent', counts.sent ?? 0)}
          {filterTab('dismissed', 'Dismissed', counts.dismissed ?? 0)}
        </TabsList>
      </Tabs>

      {/* empty states */}
      {totalDrafts === 0 && (
        <Card className="border-border/70">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Sparkles className="h-5 w-5" />
            </span>
            <div className="max-w-sm space-y-1">
              <p className="text-sm font-medium">No outreach drafts yet.</p>
              <p className="text-[12.5px] text-muted-foreground">
                Aria writes personalized drafts grounded in your real CRM research - every message
                stays in your hands before it goes out.
              </p>
            </div>
            <Button
              className="bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
              onClick={() => setNewOpen(true)}
            >
              <Sparkles className="h-4 w-4" /> Generate your first draft
            </Button>
          </CardContent>
        </Card>
      )}

      {totalDrafts > 0 && filtered.length === 0 && (
        <Card className="border-border/70">
          <CardContent className="py-8 text-center text-[12.5px] text-muted-foreground">
            Nothing in this tab yet. Switch filters or generate a new draft.
          </CardContent>
        </Card>
      )}

      {/* draft list */}
      {filtered.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          {filtered.map((d) => {
            const busy = busyId === d.id
            return (
              <Card key={d.id} className="border-border/70">
                <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2">
                  <CardTitle className="flex min-w-0 items-center gap-2 text-[14px]">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-300">
                      <ChannelIcon channel={d.channel} className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{d.leadName ?? 'Generic prospect'}</span>
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {d.channel} draft - {fmtDate(d.createdAt)}
                      </span>
                    </span>
                    {leadScoreById.has(d.leadId ?? '') && (
                      <Badge variant="outline" className="h-auto shrink-0 border-0 bg-rose-500/15 px-1.5 text-[10px] text-rose-600 dark:text-rose-300">
                        score {leadScoreById.get(d.leadId ?? '')}
                      </Badge>
                    )}
                  </CardTitle>
                  <Badge variant="outline" className={cn('h-auto shrink-0 border-0 px-2 text-[10px]', DRAFT_STATUS_STYLES[d.status] ?? 'bg-muted text-muted-foreground')}>
                    {DRAFT_STATUS_LABELS[d.status] ?? d.status}
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-3">
                  {d.subject && (
                    <p className="truncate text-[13px] font-medium">{d.subject}</p>
                  )}
                  <p className="line-clamp-4 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-muted-foreground">
                    {d.body}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-dashed pt-3">
                    {d.status === 'awaiting_approval' && (
                      <Button size="sm" className="h-7 gap-1 bg-gradient-to-r from-rose-500 to-pink-500 text-[11px] text-white hover:from-rose-500/90 hover:to-pink-500/90" disabled={busy} onClick={() => void approve(d)}>
                        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Approve
                      </Button>
                    )}
                    <Button variant="outline" size="sm" className="h-7 gap-1 text-[11px]" disabled={busy} onClick={() => void copyDraft(d)}>
                      <Copy className="h-3 w-3" /> Copy
                    </Button>
                    {(d.status === 'awaiting_approval' || d.status === 'approved') && (
                      <Button variant="outline" size="sm" className="h-7 gap-1 text-[11px]" disabled={busy} onClick={() => setSentTarget(d)}>
                        <Send className="h-3 w-3" /> Mark as sent
                      </Button>
                    )}
                    {(d.status === 'awaiting_approval' || d.status === 'approved') && (
                      <Button variant="ghost" size="sm" className="h-7 gap-1 text-[11px] text-muted-foreground" disabled={busy} onClick={() => void dismiss(d)}>
                        <Archive className="h-3 w-3" /> Dismiss
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* -------------------------- new draft dialog ------------------------- */}
      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Generate a new draft</DialogTitle>
            <DialogDescription>
              Aria writes drafts grounded in real CRM data - she never sends anything herself. You
              review, you send, from your own accounts.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="draft-lead">Lead</Label>
              <Select value={leadId} onValueChange={setLeadId}>
                <SelectTrigger id="draft-lead" className="w-full">
                  <SelectValue placeholder="Pick a lead" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">
                    <span className="flex items-center gap-2">
                      <UserRound className="h-3.5 w-3.5 text-muted-foreground" /> No specific lead (generic)
                    </span>
                  </SelectItem>
                  {leads.slice(0, 200).map((l) => (
                    <SelectItem key={l.id} value={l.id} className="max-w-[22rem]">
                      <span className="truncate">{l.name}</span>
                      <span className="ml-auto text-[10px] text-muted-foreground">score {l.score}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {leads.length === 0 && (
                <p className="text-[11px] text-muted-foreground">
                  No leads in the CRM yet - the draft will be generic.{' '}
                  {onNavigate && (
                    <button
                      type="button"
                      className="text-rose-600 underline dark:text-rose-300"
                      onClick={() => {
                        setNewOpen(false)
                        onNavigate('research')
                      }}
                    >
                      Run research first
                    </button>
                  )}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="draft-channel">Channel</Label>
              <Select value={channel} onValueChange={setChannel}>
                <SelectTrigger id="draft-channel" className="w-full">
                  <SelectValue placeholder="Channel" />
                </SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="draft-goal">Goal</Label>
              <Input
                id="draft-goal"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="What should this message achieve?"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="draft-tone">Tone (optional)</Label>
              <Input
                id="draft-tone"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                placeholder="warm, direct, playful..."
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setNewOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void generate()} disabled={generating}>
              {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {generating ? 'Writing...' : 'Generate draft'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* -------------------------- mark sent confirm ------------------------ */}
      <AlertDialog open={sentTarget !== null} onOpenChange={(o) => !o && setSentTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>You sent this yourself?</AlertDialogTitle>
            <AlertDialogDescription>
              You sent it yourself from your own client? Mark it sent so the CRM stays truthful.
              Aria never sends on her own - this only records what you already did.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => void markSent(sentTarget)}>
              <Send className="h-3.5 w-3.5" /> Yes, mark as sent
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
