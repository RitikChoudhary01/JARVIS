'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  BarChart3,
  Bot,
  GraduationCap,
  IndianRupee,
  ListTodo,
  Loader2,
  Plus,
  Send,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Trash2,
  Users,
  Wallet,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import type { AnalyticsData, View } from '../types'

interface FinanceEntry {
  id: string
  kind: 'revenue' | 'expense' | string
  category: string | null
  description: string
  amount: number
  date: string
}

const DEFAULT_KPIS: AnalyticsData['kpis'] = {
  totalLeads: 0,
  qualified: 0,
  won: 0,
  wonValue: 0,
  avgScore: 0,
  openTodos: 0,
  doneTodos: 0,
  tasksCompleted: 0,
  tasksFailed: 0,
  lessonsCompleted: 0,
  draftsAwaiting: 0,
  monthRevenue: 0,
  monthExpenses: 0,
  profitThisMonth: 0,
}

const ROSE = '#f43f5e'
const AMBER = '#f59e0b'
const EMERALD = '#10b981'
const ORANGE = '#fb923c'
const FUCHSIA = '#e879f9'

const axisTick = { fontSize: 11, fill: 'currentColor' }
const tooltipStyle = {
  background: 'var(--popover)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  fontSize: 12,
  color: 'var(--popover-foreground)',
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  const res = await fetch(url, init).catch(() => null)
  if (!res) return null
  return res.json().catch(() => null) as Promise<T | null>
}

function money(n: number): string {
  return n > 0 ? `₹${n.toLocaleString()}` : '—'
}

export function AnalyticsView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [data, setData] = useState<AnalyticsData | null>(null)
  const [entries, setEntries] = useState<FinanceEntry[]>([])
  const [loading, setLoading] = useState(true)

  // finance form
  const [kind, setKind] = useState<'revenue' | 'expense'>('revenue')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [category, setCategory] = useState('')
  const [saving, setSaving] = useState(false)

  const warned = useRef(false)

  const load = useCallback(async () => {
    const [analytics, finance] = await Promise.all([
      apiJson<AnalyticsData>('/api/analytics'),
      apiJson<{ entries?: FinanceEntry[] }>('/api/finance'),
    ])
    if (analytics) setData(analytics)
    if (finance && Array.isArray(finance.entries)) setEntries(finance.entries)
    if (!analytics && !warned.current) {
      warned.current = true
      toast({
        title: 'Could not load analytics',
        description: 'Numbers are only shown when they are real - retry in a moment.',
        variant: 'destructive',
      })
    }
    setLoading(false)
  }, [toast])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const k = data?.kpis ?? DEFAULT_KPIS
  const hasData = data?.hasData ?? false

  const financeMonths = useMemo(() => {
    const map = new Map<string, { month: string; revenue: number; expenses: number }>()
    for (const m of data?.revenueByMonth ?? []) {
      map.set(m.month, { month: m.month, revenue: m.total, expenses: 0 })
    }
    for (const m of data?.expensesByMonth ?? []) {
      const cur = map.get(m.month) ?? { month: m.month, revenue: 0, expenses: 0 }
      cur.expenses = m.total
      map.set(m.month, cur)
    }
    return Array.from(map.values())
  }, [data])

  // this month totals computed live from real entries (matches the logged list)
  const monthKey = new Date().toISOString().slice(0, 7)
  const liveRevenue = entries
    .filter((e) => e.kind === 'revenue' && (e.date ?? '').slice(0, 7) === monthKey)
    .reduce((a, e) => a + e.amount, 0)
  const liveExpenses = entries
    .filter((e) => e.kind === 'expense' && (e.date ?? '').slice(0, 7) === monthKey)
    .reduce((a, e) => a + e.amount, 0)
  const liveProfit = liveRevenue - liveExpenses

  /* ------------------------------ mutations ------------------------------ */

  const addFinance = async () => {
    const desc = description.trim()
    const amt = Number(amount)
    if (!desc) {
      toast({ title: 'What was this for?', description: 'Add a short description first.', variant: 'destructive' })
      return
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      toast({ title: 'Enter a real amount', variant: 'destructive' })
      return
    }
    setSaving(true)
    const json = await apiJson<{ ok?: boolean; error?: string }>('/api/finance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind,
        description: desc,
        amount: amt,
        category: category.trim() || undefined,
      }),
    })
    setSaving(false)
    if (!json || !json.ok) {
      toast({ title: 'Could not record that entry', description: json?.error ?? 'Try again in a moment.', variant: 'destructive' })
      return
    }
    toast({ title: 'Logged', description: `${kind === 'revenue' ? 'Revenue' : 'Expense'} of ₹${amt.toLocaleString()} recorded - from your real entries.` })
    setDescription('')
    setAmount('')
    setCategory('')
    void load()
  }

  const deleteFinance = async (id: string) => {
    const res = await fetch(`/api/finance?id=${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => null)
    if (!res) {
      toast({ title: 'Could not delete that entry', variant: 'destructive' })
      return
    }
    toast({ title: 'Entry removed' })
    void load()
  }

  /* ------------------------------- render ------------------------------- */

  if (loading) {
    return (
      <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
        <Skeleton className="h-8 w-44" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    )
  }

  const kpiCards = (
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      <Kpi icon={<Users className="h-4 w-4" />} label="Leads" value={k.totalLeads} hint="researched for real" />
      <Kpi icon={<Sparkles className="h-4 w-4" />} label="Qualified" value={k.qualified} hint="qualified + interested + meetings + proposals" />
      <Kpi
        icon={<TrendingUp className="h-4 w-4" />}
        label="Won"
        value={k.won}
        hint={k.wonValue > 0 ? `${money(k.wonValue)} value` : 'value not set yet'}
        tone="good"
      />
      <Kpi icon={<BarChart3 className="h-4 w-4" />} label="Avg score" value={k.avgScore} hint="across all leads" />
      <Kpi icon={<ListTodo className="h-4 w-4" />} label="Open todos" value={k.openTodos} hint={`${k.doneTodos} done`} />
      <Kpi
        icon={<Bot className="h-4 w-4" />}
        label="Tasks completed"
        value={k.tasksCompleted}
        hint={`${k.tasksFailed} failed`}
        tone={k.tasksFailed > 0 ? 'alert' : undefined}
      />
      <Kpi icon={<GraduationCap className="h-4 w-4" />} label="Lessons completed" value={k.lessonsCompleted} hint="score 60 or better" />
      <Kpi
        icon={<Send className="h-4 w-4" />}
        label="Drafts awaiting"
        value={k.draftsAwaiting}
        hint="your approval"
        tone={k.draftsAwaiting > 0 ? 'alert' : undefined}
      />
      <Kpi icon={<IndianRupee className="h-4 w-4" />} label="Month revenue" value={money(k.monthRevenue)} hint="from your real entries" tone="good" text />
      <Kpi icon={<TrendingDown className="h-4 w-4" />} label="Month expenses" value={money(k.monthExpenses)} hint="from your real entries" text />
      <Kpi
        icon={<Wallet className="h-4 w-4" />}
        label="Profit this month"
        value={money(k.profitThisMonth)}
        hint={k.profitThisMonth > 0 ? 'in the green' : k.profitThisMonth < 0 ? 'in the red' : 'nothing logged yet'}
        tone={k.profitThisMonth > 0 ? 'good' : k.profitThisMonth < 0 ? 'alert' : undefined}
        text
      />
    </section>
  )

  const charts = (
    <section className="grid gap-4 lg:grid-cols-2">
      <Card className="border-border/70">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <BarChart3 className="h-4 w-4 text-rose-500" /> Pipeline by status
          </CardTitle>
        </CardHeader>
        <CardContent className="h-[320px] text-muted-foreground">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data?.pipeline ?? []} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
              <CartesianGrid strokeOpacity={0.12} horizontal={false} />
              <XAxis type="number" allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis
                type="category"
                dataKey="status"
                width={118}
                tick={{ ...axisTick, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(244,63,94,0.08)' }} />
              <Bar dataKey="count" name="leads" fill={ROSE} radius={[0, 4, 4, 0]} barSize={14} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <BarChart3 className="h-4 w-4 text-orange-500" /> Lead-score distribution
          </CardTitle>
        </CardHeader>
        <CardContent className="h-[320px] text-muted-foreground">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data?.scoreBuckets ?? []} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <CartesianGrid strokeOpacity={0.12} vertical={false} />
              <XAxis dataKey="range" tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={30} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(251,146,60,0.08)' }} />
              <Bar dataKey="count" name="leads" fill={ORANGE} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <TrendingUp className="h-4 w-4 text-emerald-500" /> Leads per day
          </CardTitle>
        </CardHeader>
        <CardContent className="h-[240px] text-muted-foreground">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data?.leadsPerDay ?? []} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <defs>
                <linearGradient id="leadsPerDayFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={EMERALD} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={EMERALD} stopOpacity={0.03} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeOpacity={0.12} vertical={false} />
              <XAxis dataKey="date" tick={axisTick} axisLine={false} tickLine={false} interval={1} />
              <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={30} />
              <Tooltip contentStyle={tooltipStyle} />
              <Area
                type="monotone"
                dataKey="count"
                name="leads"
                stroke={EMERALD}
                strokeWidth={2}
                fill="url(#leadsPerDayFill)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card className="border-border/70">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <Wallet className="h-4 w-4 text-fuchsia-500" /> Revenue vs expenses
          </CardTitle>
        </CardHeader>
        <CardContent className="h-[240px] text-muted-foreground">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={financeMonths} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
              <CartesianGrid strokeOpacity={0.12} vertical={false} />
              <XAxis dataKey="month" tick={axisTick} axisLine={false} tickLine={false} />
              <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'rgba(232,121,249,0.08)' }} />
              <Legend wrapperStyle={{ fontSize: 11 }} iconSize={9} />
              <Bar dataKey="revenue" name="revenue" fill={EMERALD} radius={[4, 4, 0, 0]} barSize={18} />
              <Bar dataKey="expenses" name="expenses" fill={ROSE} radius={[4, 4, 0, 0]} barSize={18} />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </section>
  )

  return (
    <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Analytics</h1>
        <p className="text-[11.5px] text-muted-foreground">
          Computed from your real records only - no fake numbers here.
        </p>
      </header>

      {!hasData && (
        <Card className="border-border/70">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <BarChart3 className="h-5 w-5" />
            </span>
            <div className="max-w-md space-y-1">
              <p className="text-sm font-medium">Nothing to analyze yet</p>
              <p className="text-[12.5px] text-muted-foreground">
                No fake numbers here. Run research, add leads or log finance below, and this page
                fills itself with real data.
              </p>
            </div>
            {onNavigate && (
              <Button
                className="bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
                onClick={() => onNavigate('research')}
              >
                <Sparkles className="h-4 w-4" /> Run research
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {hasData && kpiCards}
      {hasData && charts}

      {/* -------------------------- business finance ------------------------- */}
      <Card className="border-border/70">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <Wallet className="h-4 w-4 text-rose-500" /> Business finance
          </CardTitle>
          <div className="flex items-center gap-3 text-[11.5px] text-muted-foreground">
            <span>
              Revenue <span className="font-semibold text-emerald-600 dark:text-emerald-400">{money(liveRevenue)}</span>
            </span>
            <span>
              Expenses <span className="font-semibold text-rose-600 dark:text-rose-400">{money(liveExpenses)}</span>
            </span>
            <span>
              Profit{' '}
              <span
                className={cn(
                  'font-semibold',
                  liveProfit > 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : liveProfit < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-muted-foreground',
                )}
              >
                {liveProfit > 0 ? `₹${liveProfit.toLocaleString()}` : liveProfit < 0 ? `-₹${Math.abs(liveProfit).toLocaleString()}` : '—'}
              </span>
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* form */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[130px_1fr_110px_140px_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="fin-kind">Kind</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as 'revenue' | 'expense')}>
                <SelectTrigger id="fin-kind" className="w-full" aria-label="Entry kind">
                  <SelectValue placeholder="Kind" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="revenue">Revenue</SelectItem>
                  <SelectItem value="expense">Expense</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fin-desc">Description</Label>
              <Input
                id="fin-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Client retainer, hosting bill..."
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fin-amount">Amount</Label>
              <Input
                id="fin-amount"
                type="number"
                min={0}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="e.g. 25000"
                inputMode="decimal"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fin-cat">Category (optional)</Label>
              <Input
                id="fin-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="SaaS, salary, travel"
              />
            </div>
            <Button
              onClick={() => void addFinance()}
              disabled={saving}
              className="h-9 gap-1.5 bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Log entry
            </Button>
          </div>

          {/* entries */}
          {entries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/70 p-4 text-center text-[12.5px] text-muted-foreground">
              No finance entries yet. Log your first revenue or expense above - the totals stay real,
              never estimated.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto aria-scroll rounded-xl border border-border/70">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="hidden sm:table-cell">Category</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    <TableHead className="w-10" aria-label="Delete entry" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell className="whitespace-nowrap text-[12px] text-muted-foreground">
                        {new Date(e.date).toLocaleDateString()}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={cn(
                            'h-auto border-0 px-2 text-[10px] whitespace-nowrap',
                            e.kind === 'revenue'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
                          )}
                        >
                          {e.kind}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate text-[12.5px]">{e.description}</TableCell>
                      <TableCell className="hidden text-[12px] text-muted-foreground sm:table-cell">
                        {e.category || '—'}
                      </TableCell>
                      <TableCell
                        className={cn(
                          'text-right text-[12.5px] font-medium tabular-nums',
                          e.kind === 'revenue' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
                        )}
                      >
                        {e.kind === 'expense' ? '-' : ''}₹{e.amount.toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-red-500"
                          onClick={() => void deleteFinance(e.id)}
                          aria-label={`Delete ${e.description}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Month totals above come straight from these entries - nothing is invented.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}

function Kpi(props: {
  icon: React.ReactNode
  label: string
  value: number | string
  hint?: string
  tone?: 'good' | 'alert'
  text?: boolean
}) {
  return (
    <Card className={cn('border-border/70', props.tone === 'alert' && 'border-rose-500/30')}>
      <CardContent className="flex items-center gap-3 p-3.5">
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground',
            props.tone === 'good' && 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
            props.tone === 'alert' && 'bg-rose-500/15 text-rose-600 dark:text-rose-300',
          )}
        >
          {props.icon}
        </span>
        <span className="min-w-0">
          <span className="block text-[11px] text-muted-foreground">{props.label}</span>
          <span
            className={cn(
              'block truncate font-semibold leading-tight',
              props.text ? 'text-[15px]' : 'text-[19px] tabular-nums',
            )}
          >
            {props.value}
          </span>
          {props.hint && <span className="block truncate text-[10.5px] text-muted-foreground">{props.hint}</span>}
        </span>
      </CardContent>
    </Card>
  )
}
