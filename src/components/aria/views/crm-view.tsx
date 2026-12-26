'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  LayoutGrid,
  Linkedin,
  List,
  Loader2,
  Mail,
  MoreHorizontal,
  Phone,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Download,
  Users,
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
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { LEAD_STATUS_COLORS, type LeadRecord, type LeadsResponse, type View } from '../types'

const FALLBACK_STATUSES = Object.keys(LEAD_STATUS_COLORS)

const STATUS_DOT: Record<string, string> = {
  New: 'bg-muted-foreground/60',
  Researching: 'bg-amber-500',
  Qualified: 'bg-emerald-500',
  Contacted: 'bg-rose-500',
  Replied: 'bg-rose-400',
  Interested: 'bg-fuchsia-500',
  'Meeting Scheduled': 'bg-violet-500',
  'Proposal Sent': 'bg-orange-500',
  Won: 'bg-emerald-500',
  Lost: 'bg-muted-foreground/40',
}

function scoreBarColor(score: number): string {
  if (score >= 80) return '[&>div]:bg-emerald-500'
  if (score >= 60) return '[&>div]:bg-rose-500'
  if (score >= 40) return '[&>div]:bg-amber-500'
  return '[&>div]:bg-muted-foreground/60'
}

function money(n: number | null): string {
  return n == null || n === 0 ? '—' : `₹${n.toLocaleString()}`
}

function fmtDate(s: string | null | undefined): string {
  if (!s) return '—'
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString()
}

function orNot(v: string | null | undefined): string {
  const t = v?.trim()
  return t ? t : 'not found'
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  const res = await fetch(url, init).catch(() => null)
  if (!res) return null
  return res.json().catch(() => null) as Promise<T | null>
}

const EMPTY_FORM = {
  name: '',
  website: '',
  industry: '',
  location: '',
  contactPerson: '',
  email: '',
  phone: '',
  linkedin: '',
  businessProblem: '',
  automationOpportunity: '',
  notes: '',
  score: '50',
  status: 'New',
  value: '',
}

export function CrmView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [data, setData] = useState<LeadsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)

  // filters
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const [minScore, setMinScore] = useState('0')
  const [sort, setSort] = useState('score')
  const [tab, setTab] = useState('table')

  // dialogs + busy
  const [addOpen, setAddOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [csvText, setCsvText] = useState('')
  const [form, setForm] = useState(EMPTY_FORM)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<{ ids: string[]; label: string } | null>(null)

  // details dialog
  const [detail, setDetail] = useState<LeadRecord | null>(null)
  const [detailDraft, setDetailDraft] = useState({ status: '', notes: '', value: '' })

  // bulk selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const warned = useRef(false)

  const load = useCallback(async () => {
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    if (status !== 'all') params.set('status', status)
    if (minScore !== '0') params.set('minScore', minScore)
    params.set('sort', sort)
    const json = await apiJson<LeadsResponse>(`/api/leads?${params.toString()}`)
    if (json && Array.isArray(json.leads)) {
      setData(json)
      setLoadFailed(false)
    } else if (!warned.current) {
      warned.current = true
      setLoadFailed(true)
      toast({
        title: 'Could not load the CRM',
        description: 'Check your connection and try again - filters still apply.',
        variant: 'destructive',
      })
    }
    setLoading(false)
  }, [q, status, minScore, sort, toast])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  // debounce search input
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 350)
    return () => clearTimeout(t)
  }, [search])

  // filters changed -> drop selection
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedIds(new Set())
  }, [q, status, minScore, sort])

  const statuses = data?.statuses?.length ? data.statuses : FALLBACK_STATUSES
  const counts = data?.counts ?? {}
  const leads = data?.leads ?? []
  const total = data?.total ?? 0

  const exportUrl = useMemo(() => {
    const p = new URLSearchParams()
    if (q) p.set('q', q)
    if (status !== 'all') p.set('status', status)
    const s = p.toString()
    return `/api/leads/export${s ? `?${s}` : ''}`
  }, [q, status])

  /* ------------------------------ mutations ------------------------------ */

  const patchLead = async (id: string, fields: Record<string, unknown>): Promise<boolean> => {
    setBusy(true)
    const json = await apiJson<{ ok?: boolean; error?: string }>('/api/leads', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, ...fields }),
    })
    setBusy(false)
    if (!json || !json.ok) {
      toast({
        title: 'Could not save that change',
        description: json?.error ?? 'The CRM did not accept the update. Try again.',
        variant: 'destructive',
      })
      return false
    }
    return true
  }

  const handleStatusChange = async (lead: LeadRecord, next: string) => {
    if (next === lead.status) return
    const ok = await patchLead(lead.id, { status: next })
    if (ok) void load()
  }

  const openDetail = (lead: LeadRecord) => {
    setDetail(lead)
    setDetailDraft({
      status: lead.status,
      notes: lead.notes ?? '',
      value: lead.value == null ? '' : String(lead.value),
    })
  }

  const closeDetail = () => setDetail(null)

  const saveDetail = async () => {
    if (!detail) return
    const fields: Record<string, unknown> = {}
    if (detailDraft.status !== detail.status) fields.status = detailDraft.status
    if (detailDraft.notes !== (detail.notes ?? '')) fields.notes = detailDraft.notes
    const origValue = detail.value == null ? '' : String(detail.value)
    if (detailDraft.value !== origValue) {
      fields.value = detailDraft.value.trim() === '' ? null : Number(detailDraft.value) || 0
    }
    if (Object.keys(fields).length === 0) {
      closeDetail()
      return
    }
    setBusy(true)
    const ok = await patchLead(detail.id, fields)
    setBusy(false)
    if (ok) {
      toast({
        title: 'Saved',
        description: 'Only the fields you changed were written - research data stays intact.',
      })
      closeDetail()
      void load()
    }
  }

  const addLead = async () => {
    const name = form.name.trim()
    if (!name) {
      toast({ title: 'A company name is required', variant: 'destructive' })
      return
    }
    setBusy(true)
    const lead: Record<string, unknown> = {
      name,
      website: form.website.trim(),
      industry: form.industry.trim(),
      location: form.location.trim(),
      contactPerson: form.contactPerson.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      linkedin: form.linkedin.trim(),
      businessProblem: form.businessProblem.trim(),
      automationOpportunity: form.automationOpportunity.trim(),
      notes: form.notes.trim(),
      score: Math.max(0, Math.min(100, Number(form.score) || 0)),
      status: form.status,
      value: form.value.trim() === '' ? null : Number(form.value) || 0,
    }
    const json = await apiJson<{ ok?: boolean; error?: string; created?: number; updated?: number; duplicates?: number }>(
      '/api/leads',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lead }),
      },
    )
    setBusy(false)
    if (!json || !json.ok) {
      toast({ title: 'Could not add that lead', description: json?.error ?? 'Please try again.', variant: 'destructive' })
      return
    }
    toast({
      title: `${name} added`,
      description: [
        `${json.created ?? 0} created`,
        `${json.updated ?? 0} updated`,
        `${json.duplicates ?? 0} duplicates skipped`,
      ].join(' - '),
    })
    setForm(EMPTY_FORM)
    setAddOpen(false)
    void load()
  }

  const importCsv = async () => {
    const csv = csvText.trim()
    if (!csv) {
      toast({ title: 'Paste some CSV text first', variant: 'destructive' })
      return
    }
    setBusy(true)
    const json = await apiJson<{
      ok?: boolean
      error?: string
      rows?: number
      created?: number
      updated?: number
      duplicates?: number
    }>('/api/leads/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ csv }),
    })
    setBusy(false)
    if (!json || !json.ok) {
      toast({ title: 'Import failed', description: json?.error ?? 'Check the CSV format and try again.', variant: 'destructive' })
      return
    }
    toast({
      title: 'Import finished',
      description: `${json.rows ?? 0} rows parsed - ${json.created ?? 0} created, ${json.updated ?? 0} updated, ${
        json.duplicates ?? 0
      } duplicates`,
    })
    setCsvText('')
    setImportOpen(false)
    void load()
  }

  const doDelete = async () => {
    if (!confirmDelete) return
    const ids = confirmDelete.ids
    setBusy(true)
    await Promise.all(
      ids.map((id) =>
        fetch(`/api/leads?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null),
      ),
    )
    setBusy(false)
    toast({ title: 'Removed', description: `${ids.length === 1 ? 'Lead' : `${ids.length} leads`} removed from the CRM.` })
    setConfirmDelete(null)
    setSelectedIds(new Set())
    void load()
  }

  const bulkSetStatus = async (next: string) => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || !next) return
    setBusy(true)
    await Promise.all(
      ids.map((id) =>
        fetch('/api/leads', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, status: next }),
        }).catch(() => null),
      ),
    )
    setBusy(false)
    toast({ title: 'Status updated', description: `${ids.length} lead${ids.length === 1 ? '' : 's'} moved to ${next}.` })
    setSelectedIds(new Set())
    void load()
  }

  const toggleSelected = (id: string, on: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const allVisibleSelected = leads.length > 0 && leads.every((l) => selectedIds.has(l.id))
  const someVisibleSelected = leads.some((l) => selectedIds.has(l.id))

  /* ------------------------------- render ------------------------------- */

  if (loading) {
    return (
      <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
        <Skeleton className="h-8 w-56" />
        <div className="flex flex-wrap gap-1.5">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-7 w-24 rounded-full" />
          ))}
        </div>
        <Skeleton className="h-10 w-full max-w-xl" />
        <Card className="border-border/70">
          <CardContent className="space-y-3 py-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </CardContent>
        </Card>
      </div>
    )
  }

  const statusChip = (s: string, count: number) => {
    const active = status === s
    return (
      <button
        key={s}
        type="button"
        onClick={() => setStatus(active ? 'all' : s)}
        aria-pressed={active}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
          active
            ? cn('border-transparent', LEAD_STATUS_COLORS[s] ?? 'bg-muted text-muted-foreground')
            : 'border-border/70 bg-background/40 text-muted-foreground hover:border-rose-500/40 hover:text-foreground',
        )}
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[s] ?? 'bg-muted-foreground/60')} />
        {s}
        <span className="tabular-nums opacity-80">{count}</span>
      </button>
    )
  }

  return (
    <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
      {/* header */}
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Clients &amp; CRM</h1>
          <Badge variant="outline" className="border-0 bg-rose-500/15 text-[11px] text-rose-600 dark:text-rose-300">
            {total} {total === 1 ? 'lead' : 'leads'} tracked
          </Badge>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {statusChip('all', total)}
          {statuses
            .filter((s) => (counts[s] ?? 0) > 0)
            .map((s) => statusChip(s, counts[s] ?? 0))}
        </div>
      </header>

      {/* toolbar */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[190px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company, contact, notes..."
              className="pl-9"
              aria-label="Search leads"
            />
          </div>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="w-[150px]" aria-label="Filter by status">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {statuses.map((s) => (
                <SelectItem key={s} value={s}>
                  {s} ({counts[s] ?? 0})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={minScore} onValueChange={setMinScore}>
            <SelectTrigger className="w-[130px]" aria-label="Minimum score filter">
              <SelectValue placeholder="Any score" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">Any score</SelectItem>
              <SelectItem value="40">Score 40+</SelectItem>
              <SelectItem value="60">Score 60+</SelectItem>
              <SelectItem value="80">Score 80+</SelectItem>
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={setSort}>
            <SelectTrigger className="w-[130px]" aria-label="Sort leads">
              <SelectValue placeholder="Sort" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="score">Top scored</SelectItem>
              <SelectItem value="recent">Recently added</SelectItem>
              <SelectItem value="name">Name A-Z</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setImportOpen(true)}>
            <Upload className="h-3.5 w-3.5" /> Import CSV
          </Button>
          <Button variant="outline" size="sm" className="h-8 gap-1.5" asChild>
            <a href={exportUrl} aria-label="Export filtered leads as CSV">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </a>
          </Button>
          <Button
            size="sm"
            className="ml-auto h-8 gap-1.5 bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
            onClick={() => setAddOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" /> Add lead
          </Button>
        </div>
      </section>

      {loadFailed && (
        <Card className="border-border/70">
          <CardContent className="py-3 text-[12.5px] text-muted-foreground">
            The CRM could not be reached just now. Filters still work - retry by refreshing.
          </CardContent>
        </Card>
      )}

      {/* empty state */}
      {!loadFailed && total === 0 && (
        <Card className="border-border/70">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Users className="h-5 w-5" />
            </span>
            <div className="max-w-sm space-y-1">
              <p className="text-sm font-medium">No clients tracked yet.</p>
              <p className="text-[12.5px] text-muted-foreground">
                Tell Aria who to find and she&apos;ll research them for real - websites, contacts, pain
                points and all.
              </p>
            </div>
            {onNavigate && (
              <Button
                className="bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
                onClick={() => onNavigate('research')}
              >
                <Sparkles className="h-4 w-4" /> Find clients with Aria
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* main list */}
      {total > 0 && (
        <Tabs value={tab} onValueChange={setTab}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList className="h-9">
              <TabsTrigger value="table" className="gap-1.5">
                <List className="h-3.5 w-3.5" /> Table
              </TabsTrigger>
              <TabsTrigger value="pipeline" className="gap-1.5">
                <LayoutGrid className="h-3.5 w-3.5" /> Pipeline
              </TabsTrigger>
            </TabsList>
            <p className="text-[11px] text-muted-foreground">
              Showing {leads.length} of {total}
            </p>
          </div>

          <TabsContent value="table" className="space-y-2">
            {leads.length === 0 ? (
              <Card className="border-border/70">
                <CardContent className="py-8 text-center text-[12.5px] text-muted-foreground">
                  No leads match these filters. Loosen the search or score filter.
                </CardContent>
              </Card>
            ) : (
              <>
                {selectedIds.size > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 px-3 py-2">
                    <p className="text-[12px] font-medium">
                      {selectedIds.size} selected
                    </p>
                    <Select onValueChange={(v) => void bulkSetStatus(v)}>
                      <SelectTrigger size="sm" className="h-7 w-[170px] text-[12px]" aria-label="Set status for selected leads">
                        <SelectValue placeholder="Set status..." />
                      </SelectTrigger>
                      <SelectContent>
                        {statuses.map((s) => (
                          <SelectItem key={s} value={s}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1.5 border-red-500/40 text-[12px] text-red-600 dark:text-red-300"
                      onClick={() =>
                        setConfirmDelete({
                          ids: Array.from(selectedIds),
                          label: `${selectedIds.size} selected leads`,
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete selected
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-[12px] text-muted-foreground"
                      onClick={() => setSelectedIds(new Set())}
                    >
                      Clear
                    </Button>
                  </div>
                )}
                <Card className="border-border/70">
                  <CardContent className="p-0 py-1">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-9">
                            <Checkbox
                              checked={allVisibleSelected ? true : someVisibleSelected ? 'indeterminate' : false}
                              onCheckedChange={(v) => {
                                setSelectedIds((prev) => {
                                  const next = new Set(prev)
                                  for (const l of leads) {
                                    if (v === true) next.add(l.id)
                                    else next.delete(l.id)
                                  }
                                  return next
                                })
                              }}
                              aria-label="Select all visible leads"
                            />
                          </TableHead>
                          <TableHead>Company</TableHead>
                          <TableHead className="w-[110px]">Score</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="hidden lg:table-cell">Location</TableHead>
                          <TableHead className="hidden md:table-cell">Contact</TableHead>
                          <TableHead className="hidden lg:table-cell">Added</TableHead>
                          <TableHead className="w-10" aria-label="Row actions" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {leads.map((l) => (
                          <TableRow key={l.id} data-state={selectedIds.has(l.id) ? 'selected' : undefined}>
                            <TableCell>
                              <Checkbox
                                checked={selectedIds.has(l.id)}
                                onCheckedChange={(v) => toggleSelected(l.id, v === true)}
                                aria-label={`Select ${l.name}`}
                              />
                            </TableCell>
                            <TableCell className="max-w-[240px]">
                              <button
                                type="button"
                                onClick={() => openDetail(l)}
                                className="block max-w-full text-left"
                                aria-label={`Open details for ${l.name}`}
                              >
                                <span className="block truncate text-[13px] font-medium">{l.name}</span>
                                <span className="block truncate text-[11px] text-muted-foreground">
                                  {l.industry || 'industry not set'}
                                  {l.website ? ` - ${l.domain ?? l.website}` : ''}
                                </span>
                              </button>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <Progress value={l.score} className={cn('h-1.5 w-12', scoreBarColor(l.score))} />
                                <span className="text-[12px] tabular-nums">{l.score}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={cn('h-auto border-0 px-2 text-[11px] whitespace-nowrap', LEAD_STATUS_COLORS[l.status] ?? 'bg-muted text-muted-foreground')}
                              >
                                {l.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden max-w-[160px] truncate text-[12px] text-muted-foreground lg:table-cell">
                              {l.location || '—'}
                            </TableCell>
                            <TableCell className="hidden md:table-cell">
                              <div className="flex items-center gap-2 text-muted-foreground">
                                {l.email && (
                                  <a
                                    href={`mailto:${l.email}`}
                                    className="transition-colors hover:text-foreground"
                                    aria-label={`Email ${l.name}`}
                                    title={l.email}
                                  >
                                    <Mail className="h-3.5 w-3.5" />
                                  </a>
                                )}
                                {l.phone && (
                                  <a
                                    href={`tel:${l.phone.replace(/\s+/g, '')}`}
                                    className="transition-colors hover:text-foreground"
                                    aria-label={`Call ${l.name}`}
                                    title={l.phone}
                                  >
                                    <Phone className="h-3.5 w-3.5" />
                                  </a>
                                )}
                                {l.linkedin && (
                                  <a
                                    href={l.linkedin}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="transition-colors hover:text-foreground"
                                    aria-label={`Open LinkedIn for ${l.name}`}
                                    title="LinkedIn"
                                  >
                                    <Linkedin className="h-3.5 w-3.5" />
                                  </a>
                                )}
                                {!l.email && !l.phone && !l.linkedin && (
                                  <span className="text-[11px] text-muted-foreground/60">not found</span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="hidden text-[12px] text-muted-foreground lg:table-cell">
                              {fmtDate(l.createdAt)}
                            </TableCell>
                            <TableCell>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Actions for ${l.name}`}>
                                    <MoreHorizontal className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-48">
                                  <DropdownMenuItem onClick={() => openDetail(l)}>
                                    <Globe className="h-3.5 w-3.5" /> Open details
                                  </DropdownMenuItem>
                                  <DropdownMenuSub>
                                    <DropdownMenuSubTrigger className="text-[13px]">Set status</DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent className="w-44">
                                      {statuses.map((s) => (
                                        <DropdownMenuItem
                                          key={s}
                                          disabled={s === l.status}
                                          onClick={() => void handleStatusChange(l, s)}
                                        >
                                          {s === l.status ? (
                                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                          ) : (
                                            <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT[s] ?? 'bg-muted-foreground/60')} />
                                          )}
                                          {s}
                                        </DropdownMenuItem>
                                      ))}
                                    </DropdownMenuSubContent>
                                  </DropdownMenuSub>
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem
                                    className="text-red-600 dark:text-red-300"
                                    onClick={() => setConfirmDelete({ ids: [l.id], label: l.name })}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" /> Delete
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              </>
            )}
          </TabsContent>

          <TabsContent value="pipeline">
            <div className="aria-scroll flex gap-3 overflow-x-auto pb-2">
              {statuses.map((s) => {
                const col = leads.filter((l) => l.status === s)
                return (
                  <div key={s} className="flex w-60 shrink-0 flex-col rounded-xl border border-border/70 bg-card/40">
                    <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[s] ?? 'bg-muted-foreground/60')} />
                      <span className="truncate text-[12px] font-medium">{s}</span>
                      <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{col.length}</span>
                    </div>
                    <div className="max-h-[26rem] space-y-2 overflow-y-auto aria-scroll p-2">
                      {col.map((l) => (
                        <div key={l.id} className="rounded-lg border border-border/70 bg-background/60 p-2.5">
                          <button
                            type="button"
                            onClick={() => openDetail(l)}
                            className="block w-full text-left"
                            aria-label={`Open details for ${l.name}`}
                          >
                            <span className="flex items-start justify-between gap-2">
                              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{l.name}</span>
                              <Badge variant="outline" className="h-auto shrink-0 border-0 bg-rose-500/15 px-1.5 text-[10px] text-rose-600 dark:text-rose-300">
                                {l.score}
                              </Badge>
                            </span>
                            {(l.industry || l.location) && (
                              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                                {[l.industry, l.location].filter(Boolean).join(' - ')}
                              </span>
                            )}
                          </button>
                          <div className="mt-2">
                            <Select value={l.status} onValueChange={(v) => void handleStatusChange(l, v)}>
                              <SelectTrigger size="sm" className="h-7 w-full text-[11px]" aria-label={`Move ${l.name} to another status`}>
                                <SelectValue placeholder="Move to..." />
                              </SelectTrigger>
                              <SelectContent>
                                {statuses.map((s2) => (
                                  <SelectItem key={s2} value={s2} className="text-[12px]">
                                    {s2}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      ))}
                      {col.length === 0 && (
                        <p className="px-1 py-1.5 text-[11px] text-muted-foreground/60">empty</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </TabsContent>
        </Tabs>
      )}

      {/* ------------------------- add lead dialog ------------------------- */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto aria-scroll sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a lead</DialogTitle>
            <DialogDescription>
              Manual entries are yours - Aria&apos;s research never overwrites them. Duplicates are
              detected by domain, email or name.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-name">Company name *</Label>
              <Input id="lead-name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Acme Dental Clinic" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-website">Website</Label>
              <Input id="lead-website" value={form.website} onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))} placeholder="https://acme.com" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-industry">Industry</Label>
              <Input id="lead-industry" value={form.industry} onChange={(e) => setForm((f) => ({ ...f, industry: e.target.value }))} placeholder="Healthcare" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-location">Location</Label>
              <Input id="lead-location" value={form.location} onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} placeholder="Austin, TX" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-contact">Contact person</Label>
              <Input id="lead-contact" value={form.contactPerson} onChange={(e) => setForm((f) => ({ ...f, contactPerson: e.target.value }))} placeholder="Dr. Jane Roe" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-email">Email</Label>
              <Input id="lead-email" type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} placeholder="jane@acme.com" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-phone">Phone</Label>
              <Input id="lead-phone" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="+1 555 0100" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-linkedin">LinkedIn</Label>
              <Input id="lead-linkedin" value={form.linkedin} onChange={(e) => setForm((f) => ({ ...f, linkedin: e.target.value }))} placeholder="https://linkedin.com/in/jane" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-score">Score (0-100)</Label>
              <Input id="lead-score" type="number" min={0} max={100} value={form.score} onChange={(e) => setForm((f) => ({ ...f, score: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-status">Status</Label>
              <Select value={form.status} onValueChange={(v) => setForm((f) => ({ ...f, status: v }))}>
                <SelectTrigger id="lead-status" className="w-full">
                  <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent>
                  {FALLBACK_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lead-value">Deal value</Label>
              <Input id="lead-value" type="number" min={0} value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} placeholder="e.g. 25000" />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-problem">Business problem</Label>
              <Textarea id="lead-problem" rows={2} value={form.businessProblem} onChange={(e) => setForm((f) => ({ ...f, businessProblem: e.target.value }))} placeholder="Missed calls after 6pm..." />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-automation">Automation opportunity</Label>
              <Textarea id="lead-automation" rows={2} value={form.automationOpportunity} onChange={(e) => setForm((f) => ({ ...f, automationOpportunity: e.target.value }))} placeholder="AI receptionist for bookings..." />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="lead-notes">Notes</Label>
              <Textarea id="lead-notes" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Anything worth remembering" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void addLead()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add lead
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ------------------------- import csv dialog ------------------------ */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Import leads from CSV</DialogTitle>
            <DialogDescription>
              Paste your CSV text below. Known columns include Company Name, Website, Industry,
              Location, Email, Phone, Score, Status, Notes - extra columns are ignored. Duplicates
              are merged, never doubled.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            rows={9}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={'Company Name,Website,Industry,Location,Email\nAcme Clinic,https://acme.com,Healthcare,Austin,jane@acme.com'}
            aria-label="Paste CSV text"
            className="font-mono text-[12px]"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setImportOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void importCsv()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Import
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ------------------------- lead details dialog ---------------------- */}
      <Dialog open={detail !== null} onOpenChange={(o) => (o ? undefined : closeDetail())}>
        {detail && (
          <DialogContent className="max-h-[85vh] overflow-y-auto aria-scroll sm:max-w-xl">
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
                <span className="truncate">{detail.name}</span>
                <Badge
                  variant="outline"
                  className={cn('h-auto shrink-0 border-0 px-2 text-[11px]', LEAD_STATUS_COLORS[detail.status] ?? 'bg-muted text-muted-foreground')}
                >
                  {detail.status}
                </Badge>
              </DialogTitle>
              <DialogDescription>
                Added {fmtDate(detail.createdAt)} - source: {detail.source}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              {/* score */}
              <div className="flex items-center gap-3 rounded-xl border border-border/70 bg-background/50 p-3">
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <Progress value={detail.score} className={cn('h-2 flex-1', scoreBarColor(detail.score))} />
                    <span className="text-[13px] font-semibold tabular-nums">{detail.score}</span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    {detail.reason ? `Why this score: ${detail.reason}` : 'No scoring reason recorded yet.'}
                  </p>
                </div>
              </div>

              {/* quick edit */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="detail-status">Status</Label>
                  <Select value={detailDraft.status} onValueChange={(v) => setDetailDraft((d) => ({ ...d, status: v }))}>
                    <SelectTrigger id="detail-status" className="w-full">
                      <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                      {statuses.map((s) => (
                        <SelectItem key={s} value={s}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="detail-value">Deal value</Label>
                  <Input
                    id="detail-value"
                    type="number"
                    min={0}
                    value={detailDraft.value}
                    onChange={(e) => setDetailDraft((d) => ({ ...d, value: e.target.value }))}
                    placeholder="not set"
                  />
                </div>
              </div>

              {/* contact */}
              <section className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/60">Contact</p>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-xl border border-border/70 bg-background/40 p-3 text-[12.5px] sm:grid-cols-2">
                  <Field label="Website">
                    {detail.website ? (
                      <a href={detail.website} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate text-rose-600 dark:text-rose-300">
                        {detail.domain ?? detail.website} <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground/70">not found</span>
                    )}
                  </Field>
                  <Field label="Contact person">{orNot(detail.contactPerson)}</Field>
                  <Field label="Email">
                    {detail.email ? (
                      <a href={`mailto:${detail.email}`} className="truncate text-rose-600 dark:text-rose-300">
                        {detail.email}
                      </a>
                    ) : (
                      <span className="text-muted-foreground/70">not found</span>
                    )}
                  </Field>
                  <Field label="Phone">
                    {detail.phone ? (
                      <a href={`tel:${detail.phone.replace(/\s+/g, '')}`} className="text-rose-600 dark:text-rose-300">
                        {detail.phone}
                      </a>
                    ) : (
                      <span className="text-muted-foreground/70">not found</span>
                    )}
                  </Field>
                  <Field label="LinkedIn">
                    {detail.linkedin ? (
                      <a href={detail.linkedin} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate text-rose-600 dark:text-rose-300">
                        profile <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground/70">not found</span>
                    )}
                  </Field>
                  <Field label="Booking method">{orNot(detail.bookingMethod)}</Field>
                </div>
              </section>

              {/* business fit */}
              <section className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/60">Business fit</p>
                <div className="space-y-2 rounded-xl border border-border/70 bg-background/40 p-3 text-[12.5px]">
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <span className="text-muted-foreground">Industry: <span className="text-foreground">{orNot(detail.industry)}</span></span>
                    <span className="text-muted-foreground">Location: <span className="text-foreground">{orNot(detail.location)}</span></span>
                    <span className="text-muted-foreground">Value: <span className="text-foreground">{money(detail.value)}</span></span>
                  </div>
                  <Separator className="bg-border/70" />
                  <Field label="Business problem">{orNot(detail.businessProblem)}</Field>
                  <Field label="Automation opportunity">{orNot(detail.automationOpportunity)}</Field>
                </div>
              </section>

              {/* research evidence */}
              <section className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/60">Research evidence</p>
                <div className="space-y-2 rounded-xl border border-border/70 bg-background/40 p-3 text-[12.5px]">
                  <Field label="Evidence">{orNot(detail.evidence)}</Field>
                  <Field label="Source">
                    {detail.sourceUrl ? (
                      <a href={detail.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-rose-600 dark:text-rose-300">
                        {detail.sourceUrl} <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ) : (
                      <span className="text-muted-foreground/70">not found</span>
                    )}
                  </Field>
                </div>
              </section>

              {/* notes - editable */}
              <div className="space-y-1.5">
                <Label htmlFor="detail-notes">Notes (editable)</Label>
                <Textarea
                  id="detail-notes"
                  rows={3}
                  value={detailDraft.notes}
                  onChange={(e) => setDetailDraft((d) => ({ ...d, notes: e.target.value }))}
                  placeholder="Your private notes about this lead"
                />
                <p className="text-[11px] text-muted-foreground">
                  Only the fields you changed are saved on update.
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={closeDetail}>
                Close
              </Button>
              <Button onClick={() => void saveDetail()} disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Save changes
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      {/* ------------------------- delete confirm -------------------------- */}
      <AlertDialog open={confirmDelete !== null} onOpenChange={(o) => !o && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {confirmDelete?.label} from the CRM?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the lead and its research history for good. Nothing is sent anywhere -
              this only tidies your own CRM.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-500 text-white hover:bg-red-500/90"
              onClick={() => void doDelete()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="whitespace-pre-wrap break-words leading-relaxed">{children}</span>
    </div>
  )
}
