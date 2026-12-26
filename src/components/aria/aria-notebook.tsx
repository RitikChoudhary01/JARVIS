'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Compass,
  Hammer,
  Heart,
  Pencil,
  Plus,
  Sparkles,
  Sun,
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
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { Orb } from './orb'
import type { MemoryItem } from './types'

/* what each kind of note means - said like a person would */
const GROUPS: Record<string, { label: string; icon: LucideIcon; hint: string }> = {
  identity: { label: 'About you', icon: Heart, hint: 'who you are' },
  preference: { label: 'What you like', icon: Sun, hint: 'your tastes' },
  goal: { label: 'Where you are headed', icon: Compass, hint: 'what you want' },
  project: { label: 'What you are building', icon: Hammer, hint: 'your work in progress' },
  relationship: { label: 'People in your life', icon: Users, hint: 'who matters to you' },
  fact: { label: 'Little things', icon: Sparkles, hint: 'everything else she picked up' },
}
const GROUP_ORDER = ['identity', 'goal', 'relationship', 'project', 'preference', 'fact']

function groupOf(category: string) {
  return GROUPS[category] ?? GROUPS.fact
}

/** derive a quiet machine key from her sentence (never shown to the user) */
function keyFromValue(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .join(' ')
    .slice(0, 60) || 'something she remembered'
}

function firstCap(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AriaNotebook({ open, onOpenChange }: Props) {
  const { toast } = useToast()
  const [memories, setMemories] = useState<MemoryItem[] | null>(null)
  const [editing, setEditing] = useState<MemoryItem | null>(null)
  const [adding, setAdding] = useState(false)
  const [formValue, setFormValue] = useState('')
  const [formCategory, setFormCategory] = useState('fact')
  const [saving, setSaving] = useState(false)
  const [forgetTarget, setForgetTarget] = useState<MemoryItem | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/memory').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setMemories(data?.memories ?? [])
  }, [])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const openAdd = () => {
    setEditing(null)
    setFormValue('')
    setFormCategory('fact')
    setAdding(true)
  }

  const openCorrect = (m: MemoryItem) => {
    setEditing(m)
    setFormValue(m.value ?? '')
    setFormCategory(m.category)
    setAdding(false)
  }

  const save = async () => {
    const value = formValue.trim()
    if (!value || saving) return
    setSaving(true)
    try {
      const ok = editing
        ? await fetch('/api/memory', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: editing.id, category: formCategory, key: keyFromValue(value), value }),
          }).then((r) => r.ok).catch(() => false)
        : await fetch('/api/memory', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ category: formCategory, key: keyFromValue(value), value }),
          }).then((r) => r.ok).catch(() => false)
      if (ok) {
        setAdding(false)
        setEditing(null)
        toast({
          title: editing ? 'Corrected' : 'She wrote it down',
          description: editing
            ? "She'll take it from here."
            : 'One more thing she knows about you now.',
        })
        await load()
      } else {
        toast({ title: 'That did not go through', description: 'Give it another try in a moment.' })
      }
    } finally {
      setSaving(false)
    }
  }

  const forget = async (m: MemoryItem) => {
    setMemories((prev) => (prev ? prev.filter((x) => x.id !== m.id) : prev))
    setForgetTarget(null)
    await fetch(`/api/memory?id=${encodeURIComponent(m.id)}`, { method: 'DELETE' }).catch(() => null)
    toast({ title: 'Forgotten', description: "She won't bring it up again." })
    await load()
  }

  const grouped = useMemo(() => {
    const map = new Map<string, MemoryItem[]>()
    for (const m of memories ?? []) {
      const list = map.get(m.category) ?? []
      list.push(m)
      map.set(m.category, list)
    }
    return map
  }, [memories])

  const count = memories?.length ?? 0

  return (
    <>
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="mx-auto w-full max-w-xl px-4 pb-10 pt-2 sm:px-6">
          {/* her little intro - said in her voice */}
          <div className="flex items-start gap-3.5 rounded-2xl border border-border/70 bg-card/60 p-4">
            <Orb size={34} state="idle" className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-[14.5px] font-medium leading-relaxed">
                This is what I remember about you.
              </p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                I keep it quietly and use it to take better care of you — nothing leaves this machine.
                If I ever get you wrong, correct me. I&apos;d rather know you properly.
              </p>
            </div>
          </div>

          {/* the notes */}
          {memories === null ? (
            <div className="mt-4 space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-16 rounded-2xl" />
              ))}
            </div>
          ) : count === 0 ? (
            <div className="mt-6 flex flex-col items-center gap-3 rounded-2xl border border-dashed bg-card/40 px-6 py-10 text-center">
              <p className="max-w-[320px] text-[13px] leading-relaxed text-muted-foreground">
                Blank pages so far. Talk to me and I&apos;ll pick things up on my own — or tell me
                something about you right now and I&apos;ll write it down.
              </p>
              <Button size="sm" className="h-8 rounded-full gap-1.5 text-[12.5px]" onClick={openAdd}>
                <Plus className="h-3.5 w-3.5" />
                Tell her something
              </Button>
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              {GROUP_ORDER.filter((g) => (grouped.get(g) ?? []).length > 0).map((g) => {
                const meta = GROUPS[g]
                const items = grouped.get(g) ?? []
                return (
                  <section key={g} aria-label={meta.label}>
                    <div className="mb-2 flex items-center gap-2 px-1">
                      <meta.icon className="h-3.5 w-3.5 text-muted-foreground" />
                      <p className="text-[12px] font-medium tracking-wide text-muted-foreground">
                        {meta.label}
                      </p>
                      <span className="text-[11px] tabular-nums text-muted-foreground/60">
                        {items.length}
                      </span>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {items.map((m) => (
                        <div key={m.id} className="aria-note group p-4 pl-5">
                          <p className="min-h-[2.6rem] text-[13.5px] italic leading-relaxed text-foreground/90">
                            {firstCap(m.value ?? '')}
                          </p>
                          <div className="mt-2 flex items-center justify-end gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100">
                            <button
                              type="button"
                              onClick={() => openCorrect(m)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                              aria-label="Correct this note"
                            >
                              <Pencil className="h-3 w-3" />
                              Correct
                            </button>
                            <button
                              type="button"
                              onClick={() => setForgetTarget(m)}
                              className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
                              aria-label="Have her forget this"
                            >
                              <Trash2 className="h-3 w-3" />
                              Forget
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                )
              })}

              <div className="flex justify-center pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-full gap-1.5 text-[12.5px]"
                  onClick={openAdd}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Tell her something else
                </Button>
              </div>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* write / correct a note */}
      <Dialog open={adding || Boolean(editing)} onOpenChange={(o) => { if (!o) { setAdding(false); setEditing(null) } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? 'Correct what she remembers' : 'Tell her something'}</DialogTitle>
            <DialogDescription>
              {editing
                ? 'Say it the way it should be — she takes corrections gracefully.'
                : 'One sentence is enough. She writes it in her own book and keeps it quietly.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="space-y-2">
              <Label htmlFor="note-value">{editing ? 'The corrected version' : 'What should she know'}</Label>
              <Textarea
                id="note-value"
                value={formValue}
                onChange={(e) => setFormValue(e.target.value)}
                placeholder="e.g. I sell AI voice agents to small businesses in Chennai"
                rows={2}
                maxLength={400}
                className="resize-none"
              />
            </div>
            <div className="space-y-2">
              <Label>What kind of thing is it</Label>
              <Select value={formCategory} onValueChange={setFormCategory}>
                <SelectTrigger className="w-full" aria-label="Kind of note">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GROUP_ORDER.map((c) => (
                    <SelectItem key={c} value={c}>
                      {GROUPS[c].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              onClick={() => void save()}
              disabled={!formValue.trim() || saving}
              className="gap-1.5"
            >
              {saving && <span className="aria-dots" aria-hidden />}
              {editing ? 'Set it right' : 'Write it down'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* forget */}
      <AlertDialog open={Boolean(forgetTarget)} onOpenChange={(o) => setForgetTarget(o ? forgetTarget : null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Forget this?</AlertDialogTitle>
            <AlertDialogDescription>
              She&apos;ll stop bringing it up. You can always tell her again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-600/90"
              onClick={() => forgetTarget && void forget(forgetTarget)}
            >
              Forget it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
