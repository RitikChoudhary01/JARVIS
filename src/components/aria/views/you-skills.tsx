'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, GraduationCap, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'

interface TaughtSkill {
  id: string
  name: string
  description: string
  steps: string[]
  enabled: boolean
  useCount: number
  lastUsedAt: string | null
  updatedAt: string
}

/**
 * Ways of working - the procedures THEY taught her. When she doesn't know how
 * to do something, they explain it once; from then on she follows their way.
 */
export function YouSkills() {
  const { toast } = useToast()
  const [skills, setSkills] = useState<TaughtSkill[] | null>(null)
  const [teaching, setTeaching] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [stepsText, setStepsText] = useState('')
  const [working, setWorking] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [editSteps, setEditSteps] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/skills').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    const list: unknown = json?.skills
    setSkills(Array.isArray(list) ? (list as TaughtSkill[]) : [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const teach = useCallback(async () => {
    const steps = stepsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!name.trim() || steps.length === 0 || working) return
    setWorking(true)
    try {
      const res = await fetch('/api/skills', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), description: description.trim(), steps }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'Could not learn it', description: String(json?.error ?? 'Try once more.'), variant: 'destructive' })
        return
      }
      setName('')
      setDescription('')
      setStepsText('')
      setTeaching(false)
      await load()
      toast({
        title: 'She learned that way',
        description: `From now on, "${name.trim()}" follows your steps - and says plainly if a piece needs something she doesn\'t have yet.`,
      })
    } finally {
      setWorking(false)
    }
  }, [name, description, stepsText, working, load, toast])

  const toggle = useCallback(
    async (id: string, enabled: boolean) => {
      setSkills((prev) => (prev ? prev.map((s) => (s.id === id ? { ...s, enabled } : s)) : prev))
      await fetch(`/api/skills/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled }),
      }).catch(() => null)
    },
    [],
  )

  const saveSteps = useCallback(
    async (id: string) => {
      const steps = editSteps
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      if (steps.length === 0 || working) return
      setWorking(true)
      try {
        const res = await fetch(`/api/skills/${id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ steps }),
        })
        if (res.ok) {
          setEditing(null)
          await load()
          toast({ title: 'Re-taught', description: 'She keeps it your way now.' })
        } else {
          toast({ title: 'Could not re-teach it', variant: 'destructive' })
        }
      } finally {
        setWorking(false)
      }
    },
    [editSteps, working, load, toast],
  )

  const remove = useCallback(
    async (id: string) => {
      setSkills((prev) => (prev ? prev.filter((s) => s.id !== id) : prev))
      setConfirmDelete(null)
      await fetch(`/api/skills/${id}`, { method: 'DELETE' }).catch(() => null)
      toast({ title: 'Forgotten', description: 'She lost that way of working - teach her again anytime.' })
    },
    [toast],
  )

  const list = skills ?? []

  return (
    <section className="mt-12" aria-label="Ways of working">
      <div className="flex items-center justify-between gap-3">
        <p className="aria-overline">ways of working</p>
        <Button
          size="sm"
          variant={teaching ? 'ghost' : 'outline'}
          className="h-8 gap-1.5 rounded-full px-3 text-[11.5px]"
          onClick={() => setTeaching((v) => !v)}
        >
          <GraduationCap className="h-3.5 w-3.5" />
          {teaching ? 'Close' : 'Teach her a way'}
        </Button>
      </div>

      <div className="mt-3">
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          When she doesn&apos;t know how you want something done, teach her here — or just explain it
          to her in conversation and she&apos;ll learn it on the spot. She&apos;ll follow your steps
          every time after, and tell you honestly if a piece needs something she doesn&apos;t have yet.
        </p>
      </div>

      {/* ---------- the teaching form ---------- */}
      {teaching && (
        <form
          className="mt-4 space-y-3 rounded-2xl border border-primary/25 bg-primary/[0.04] p-4"
          onSubmit={(e) => {
            e.preventDefault()
            void teach()
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[11px]">Name it</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="finding clients" autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[11px]">When to use it</Label>
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="whenever I ask you to find clients" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-[11px]">Your steps, one per line — your words</Label>
            <Textarea
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              placeholder={'open chrome and search for the kind of business\nopen the map tab to see which ones are nearby\npick the best ones\nsave them into my google sheet'}
              rows={5}
              className="text-[13px]"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Steps stay exactly as you say them — she translates them to what she can really do.
            </p>
            <Button type="submit" size="sm" disabled={!name.trim() || !stepsText.trim() || working}>
              {working ? 'Learning…' : 'Learn it'}
            </Button>
          </div>
        </form>
      )}

      {/* ---------- what she has learned ---------- */}
      <div className="mt-4 space-y-2">
        {skills === null && (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        )}
        {skills !== null && list.length === 0 && !teaching && (
          <button
            type="button"
            onClick={() => setTeaching(true)}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 p-5 text-[12.5px] text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground"
          >
            <Plus className="h-4 w-4" />
            Nothing taught yet — teach her the first way
          </button>
        )}
        {list.map((s) => (
          <div key={s.id} className="rounded-xl border border-border/60 bg-card/60 p-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[13.5px] font-medium">{s.name}</p>
                  {!s.enabled && (
                    <Badge variant="outline" className="rounded-full text-[10px] font-normal text-muted-foreground">
                      paused
                    </Badge>
                  )}
                </div>
                {s.description && (
                  <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{s.description}</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => {
                    setEditing(editing === s.id ? null : s.id)
                    setEditSteps(s.steps.join('\n'))
                  }}
                  aria-label={`Re-teach ${s.name}`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn('h-8 w-8', confirmDelete === s.id ? 'text-red-500' : '')}
                  onClick={() => (confirmDelete === s.id ? void remove(s.id) : setConfirmDelete(s.id))}
                  aria-label={`Forget ${s.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
                <Switch checked={s.enabled} onCheckedChange={(v) => void toggle(s.id, v)} aria-label={`${s.name} active`} />
              </div>
            </div>

            <ol className="mt-3 space-y-1">
              {s.steps.map((step, i) => (
                <li key={i} className="flex items-start gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[9px] font-medium text-primary">
                    {i + 1}
                  </span>
                  {step}
                </li>
              ))}
            </ol>

            {confirmDelete === s.id && (
              <p className="mt-2 text-[11px] text-red-500">Tap the bin again — this way is forgotten for good.</p>
            )}

            {editing === s.id && (
              <form
                className="mt-3 space-y-2 rounded-lg bg-muted/40 p-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveSteps(s.id)
                }}
              >
                <Textarea value={editSteps} onChange={(e) => setEditSteps(e.target.value)} rows={4} className="text-[12.5px]" />
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={working}>
                    <Check className="mr-1 h-3.5 w-3.5" />
                    Keep it this way
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    <X className="mr-1 h-3.5 w-3.5" />
                    Never mind
                  </Button>
                </div>
              </form>
            )}

            {s.useCount > 0 && (
              <p className="mt-2.5 text-[10.5px] text-muted-foreground/70">
                followed your way {s.useCount} time{s.useCount === 1 ? '' : 's'}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
