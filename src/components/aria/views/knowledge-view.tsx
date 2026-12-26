'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Brain,
  Eye,
  FolderGit2,
  Heart,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Target,
  Trash2,
  Users,
  type LucideIcon,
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
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import type { MemoryItem, View } from '../types'

const CATEGORIES: Record<string, { label: string; icon: LucideIcon; tint: string }> = {
  identity: { label: 'About you', icon: Heart, tint: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  preference: { label: 'Preferences', icon: SlidersHorizontal, tint: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  goal: { label: 'Goals', icon: Target, tint: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
  project: { label: 'Projects', icon: FolderGit2, tint: 'bg-orange-500/15 text-orange-600 dark:text-orange-400' },
  relationship: { label: 'People', icon: Users, tint: 'bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400' },
  fact: { label: 'Facts', icon: BookOpen, tint: 'bg-teal-500/15 text-teal-600 dark:text-teal-400' },
}
const CATEGORY_ORDER = ['identity', 'preference', 'goal', 'project', 'relationship', 'fact']

function catOf(category: string) {
  return CATEGORIES[category] ?? { label: category, icon: Brain, tint: 'bg-muted text-muted-foreground' }
}

export function KnowledgeView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [memories, setMemories] = useState<MemoryItem[] | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string>('all')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<MemoryItem | null>(null)
  const [formCategory, setFormCategory] = useState('identity')
  const [formKey, setFormKey] = useState('')
  const [formValue, setFormValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/memory').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setMemories(data?.memories ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const openAdd = () => {
    setEditing(null)
    setFormCategory('fact')
    setFormKey('')
    setFormValue('')
    setDialogOpen(true)
  }

  const openEdit = (m: MemoryItem) => {
    setEditing(m)
    setFormCategory(m.category)
    setFormKey(m.key)
    setFormValue(m.value ?? '')
    setDialogOpen(true)
  }

  const save = async () => {
    if (!formKey.trim() || !formValue.trim() || saving) return
    setSaving(true)
    try {
      const ok = editing
        ? await fetch('/api/memory', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: editing.id, category: formCategory, key: formKey.trim(), value: formValue.trim() }),
          }).then((r) => r.ok).catch(() => false)
        : await fetch('/api/memory', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ category: formCategory, key: formKey.trim(), value: formValue.trim() }),
          }).then((r) => r.ok).catch(() => false)
      if (ok) {
        setDialogOpen(false)
        toast({
          title: editing ? 'Memory updated' : 'Aria will remember that',
          description: `${formKey.trim()} - ${formValue.trim().slice(0, 60)}${formValue.trim().length > 60 ? '...' : ''}`,
        })
        await load()
      } else {
        toast({ title: 'Could not save that memory', description: 'Check the fields and try again.' })
      }
    } finally {
      setSaving(false)
    }
  }

  const remove = async (m: MemoryItem) => {
    setMemories((prev) => (prev ? prev.filter((x) => x.id !== m.id) : prev))
    setDeleteTarget(null)
    await fetch(`/api/memory?id=${encodeURIComponent(m.id)}`, { method: 'DELETE' }).catch(() => null)
    toast({ title: 'Forgotten', description: `"${m.key}" removed from Aria's memory.` })
    await load()
  }

  const filtered = useMemo(() => {
    if (!memories) return []
    const q = query.trim().toLowerCase()
    return memories.filter((m) => {
      if (category !== 'all' && m.category !== category) return false
      if (!q) return true
      return m.key.toLowerCase().includes(q) || (m.value ?? '').toLowerCase().includes(q)
    })
  }, [memories, query, category])

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: memories?.length ?? 0 }
    for (const cat of CATEGORY_ORDER) c[cat] = memories?.filter((m) => m.category === cat).length ?? 0
    return c
  }, [memories])

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
            <Brain className="h-6 w-6 shrink-0 text-rose-500" />
            Aria&apos;s memory
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Everything she knows about you - learned from your chats and editable by you.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-1.5 rounded-xl" onClick={() => void load()} aria-label="Refresh memories">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button
            size="sm"
            className="gap-1.5 rounded-xl"
            onClick={openAdd}
          >
            <Plus className="h-3.5 w-3.5" />
            Teach Aria a fact
          </Button>
        </div>
      </div>

      {/* honest note */}
      <div className="flex items-start gap-3 rounded-2xl border border-border/70 bg-card/60 p-4">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-500">
          <Info className="h-4 w-4" />
        </span>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Aria reads these memories before every reply - keep them accurate and she stays personalized. You
          can correct or delete anything.{' '}
          <button
            type="button"
            className="font-medium text-rose-600 underline underline-offset-2 hover:opacity-80 dark:text-rose-400"
            onClick={() => onNavigate?.('chat')}
          >
            Tell her something new in chat
          </button>{' '}
          and it lands here automatically.
        </p>
      </div>

      {/* filters */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search memories..."
            className="h-10 rounded-xl bg-background/70 pl-9"
            aria-label="Search memories"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Chip
            active={category === 'all'}
            icon={<Brain className="h-3.5 w-3.5" />}
            label="All"
            count={counts.all}
            onClick={() => setCategory('all')}
          />
          {CATEGORY_ORDER.map((cat) => {
            const meta = CATEGORIES[cat]
            return (
              <Chip
                key={cat}
                active={category === cat}
                icon={<meta.icon className="h-3.5 w-3.5" />}
                label={meta.label}
                count={counts[cat]}
                onClick={() => setCategory(category === cat ? 'all' : cat)}
              />
            )
          })}
        </div>
      </div>

      {/* list */}
      {memories === null ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Card className="border-border/70 border-dashed bg-card/40">
          <CardContent className="flex flex-col items-center gap-2.5 py-10 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
              <Brain className="h-5 w-5" />
            </span>
            <p className="max-w-[360px] text-[13px] text-muted-foreground">
              {memories.length === 0
                ? 'Blank page - tell her about yourself in chat and this fills up. "My name is...", "I want to...", "I\'m building..."'
                : 'No memories match that filter - try clearing the search or picking "All".'}
            </p>
            {memories.length === 0 && (
              <Button variant="outline" size="sm" className="h-7 rounded-lg text-xs" onClick={openAdd}>
                Teach the first fact
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {filtered.map((m) => {
            const meta = catOf(m.category)
            return (
              <Card key={m.id} className="group border-border/70 bg-card/80 transition-colors hover:border-rose-500/30">
                <CardContent className="space-y-2.5 p-4">
                  <div className="flex items-start gap-2.5">
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', meta.tint)}>
                      <meta.icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13.5px] font-semibold leading-snug">{m.key}</p>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{m.value}</p>
                    </div>
                    <div className="flex shrink-0 gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                      <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(m)} aria-label={`Edit ${m.key}`}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <AlertDialog open={deleteTarget?.id === m.id} onOpenChange={(o) => setDeleteTarget(o ? m : null)}>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-red-500"
                            aria-label={`Forget ${m.key}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Forget &quot;{m.key}&quot;?</AlertDialogTitle>
                            <AlertDialogDescription>
                              Aria will stop using this in every reply. You can teach her again anytime.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Keep it</AlertDialogCancel>
                            <AlertDialogAction className="bg-red-600 text-white hover:bg-red-600/90" onClick={() => void remove(m)}>
                              Forget it
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 pt-2.5">
                    <Badge variant="outline" className={cn('border-0 text-[10px]', meta.tint)}>
                      {meta.label}
                    </Badge>
                    <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                      confidence
                      <span className="inline-block h-1 w-12 overflow-hidden rounded-full bg-muted">
                        <span
                          className="block h-full rounded-full bg-rose-500/70"
                          style={{ width: `${Math.max(4, Math.min(100, m.confidence))}%` }}
                        />
                      </span>
                      <span className="tabular-nums">{m.confidence}%</span>
                    </span>
                    <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground">
                      <Eye className="h-3 w-3" />
                      {m.source === 'manual' ? 'you' : m.source === 'chat' ? 'learned in chat' : m.source}
                    </span>
                    <span className="ml-auto text-[10.5px] text-muted-foreground">
                      {new Date(m.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* add / edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit memory' : 'Teach Aria a fact'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="space-y-2">
              <Label>Category</Label>
              <Select value={formCategory} onValueChange={setFormCategory}>
                <SelectTrigger className="w-full" aria-label="Memory category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CATEGORY_ORDER.map((c) => (
                    <SelectItem key={c} value={c}>
                      {CATEGORIES[c].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Key</Label>
              <Input
                value={formKey}
                onChange={(e) => setFormKey(e.target.value)}
                placeholder="e.g. favorite coffee"
                maxLength={80}
              />
            </div>
            <div className="space-y-2">
              <Label>Value</Label>
              <Input
                value={formValue}
                onChange={(e) => setFormValue(e.target.value)}
                placeholder="e.g. oat milk flat white"
                maxLength={400}
                onKeyDown={(e) => e.key === 'Enter' && void save()}
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => void save()} disabled={!formKey.trim() || !formValue.trim() || saving} className="gap-1.5">
              {saving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Chip(props: { active: boolean; icon: ReactNode; label: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      className={cn(
        'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] transition-colors',
        props.active
          ? 'border-rose-500/50 bg-rose-500/10 text-rose-600 dark:text-rose-300'
          : 'border-border/60 bg-background/50 text-muted-foreground hover:border-rose-500/30 hover:text-foreground'
      )}
    >
      {props.icon}
      <span>{props.label}</span>
      <span className="tabular-nums text-[10.5px] text-muted-foreground">{props.count}</span>
    </button>
  )
}
