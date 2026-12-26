'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import { MemoryRag } from './memory-rag'
import type { MemoryItem } from '../types'

/* how long a revealed note stays open before it seals itself again */
const REVEAL_MS = 30_000

const CATEGORY_LABELS: Record<string, string> = {
  identity: 'who you are',
  preference: 'what you like',
  goal: "what you're after",
  project: "what you're building",
  relationship: 'people in your life',
  fact: 'little facts',
}

interface MemorySettingsState {
  enabled: boolean
  autoSave: boolean
  passphraseSet: boolean
  count: number
}

export function MemoryView() {
  const { toast } = useToast()
  const [state, setState] = useState<MemorySettingsState | null>(null)
  const [busy, setBusy] = useState(false)

  /* the two private doors - both require the vault passphrase inside */
  const [manageOpen, setManageOpen] = useState(false)
  const [privacyOpen, setPrivacyOpen] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/memory').catch(() => null)
    const json = res ? await res.json().catch(() => null) : null
    if (json?.memory) {
      setState({ enabled: Boolean(json.memory.enabled), autoSave: Boolean(json.memory.autoSave), passphraseSet: Boolean(json.vault?.passphraseSet), count: Number(json.count) || 0 })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = useCallback(
    async (key: 'enabled' | 'autoSave', value: boolean) => {
      if (!state || busy) return
      const prev = state
      setState({ ...state, [key]: value })
      setBusy(true)
      try {
        await fetch('/api/settings', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            memoryEnabled: String(key === 'enabled' ? value : state.enabled),
            memoryAutoSave: String(key === 'autoSave' ? value : state.autoSave),
          }),
        }).catch(() => null)
      } catch {
        setState(prev)
        toast({ title: 'That switch did not move', description: 'Try it once more.', variant: 'destructive' })
      } finally {
        setBusy(false)
      }
    },
    [state, busy, toast],
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea className="aria-scroll min-h-0 flex-1">
        <div className="aria-view-in mx-auto w-full max-w-xl px-4 pb-16 pt-8 sm:px-6 sm:pt-12">
          {/* ---------------- masthead ---------------- */}
          <header>
            <p className="aria-overline">memory</p>
            <h1 className="aria-masthead mt-2 text-[2rem] leading-[1.08] sm:text-[2.35rem]">
              Memory &amp; Personalization
            </h1>
            <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-muted-foreground">
              She keeps what matters sealed. Nothing personal shows up on this page, ever — it stays
              encrypted until you open it yourself.
            </p>
          </header>

          {/* ---------------- the four things, and nothing else ---------------- */}
          <section className="mt-10 space-y-2.5" aria-label="Memory and personalization">
            {/* Memory on/off */}
            <div className="flex items-center gap-4 rounded-2xl border border-border/50 bg-card/70 p-4 sm:p-5">
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">Memory</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                  {state === null ? '…' : state.enabled ? 'Enabled — she quietly uses what she knows to take care of you.' : 'Disabled — she stops reaching for stored details. Records stay sealed and preserved.'}
                </p>
              </div>
              <Switch
                checked={state?.enabled ?? true}
                onCheckedChange={(v) => void toggle('enabled', v)}
                disabled={state === null || busy}
                aria-label="Memory enabled"
              />
            </div>

            {/* Automatic saving on/off */}
            <div className="flex items-center gap-4 rounded-2xl border border-border/50 bg-card/70 p-4 sm:p-5">
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">Automatic Saving</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                  {state === null ? '…' : state.autoSave ? 'Enabled — useful things get written down as they come up.' : 'Disabled — she asks you before writing anything new down.'}
                </p>
              </div>
              <Switch
                checked={state?.autoSave ?? true}
                onCheckedChange={(v) => void toggle('autoSave', v)}
                disabled={state === null || busy}
                aria-label="Automatic saving"
              />
            </div>

            {/* Manage memory - explicit navigation + authentication */}
            <button
              type="button"
              onClick={() => setManageOpen(true)}
              className="flex w-full items-center gap-4 rounded-2xl border border-border/50 bg-card/70 p-4 text-left transition-colors hover:border-primary/25 hover:bg-card sm:p-5"
              aria-label="Manage memory"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">Manage Memory</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                  Review, edit or forget what she keeps — behind your passphrase.
                </p>
              </div>
              <span className="flex shrink-0 items-center gap-1.5 text-primary">
                <Lock className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
                <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden />
              </span>
            </button>

            {/* Privacy settings */}
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              className="flex w-full items-center gap-4 rounded-2xl border border-border/50 bg-card/70 p-4 text-left transition-colors hover:border-primary/25 hover:bg-card sm:p-5"
              aria-label="Privacy settings"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">Privacy Settings</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                  Your passphrase, and exactly how she keeps things private.
                </p>
              </div>
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" strokeWidth={2} aria-hidden />
            </button>
          </section>

          <MemoryRag />
        </div>
      </ScrollArea>

      {/* ---------------- the private doors ---------------- */}
      <ManageMemoryDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        passphraseSet={state?.passphraseSet ?? false}
        count={state?.count ?? 0}
        onChanged={load}
      />
      <PrivacyDialog
        open={privacyOpen}
        onOpenChange={setPrivacyOpen}
        passphraseSet={state?.passphraseSet ?? false}
        onChanged={load}
      />
    </div>
  )
}

/* ======================= the authenticated manage area ======================= */

interface ManageProps {
  open: boolean
  onOpenChange: (v: boolean) => void
  passphraseSet: boolean
  count: number
  onChanged: () => void
}

function ManageMemoryDialog({ open, onOpenChange, passphraseSet, count, onChanged }: ManageProps) {
  const { toast } = useToast()
  const [passphrase, setPassphrase] = useState('')
  const [unlocked, setUnlocked] = useState(false)
  const [items, setItems] = useState<MemoryItem[] | null>(null)
  const [working, setWorking] = useState(false)
  const [setupMode, setSetupMode] = useState(false)
  const [newPass, setNewPass] = useState('')

  /* one note open at a time, resealing itself */
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null)
  const resealTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* editing / deleting in place */
  const [editing, setEditing] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [addKey, setAddKey] = useState('')
  const [addCategory, setAddCategory] = useState('fact')
  const [addValue, setAddValue] = useState('')

  const reset = useCallback(() => {
    setPassphrase('')
    setUnlocked(false)
    setItems(null)
    setRevealed(null)
    setEditing(null)
    setConfirmDelete(null)
    setAdding(false)
    setSetupMode(false)
    setNewPass('')
    if (resealTimer.current) clearTimeout(resealTimer.current)
  }, [])

  useEffect(() => {
    if (!open) reset()
  }, [open, reset])

  const openVault = useCallback(async () => {
    if (!passphrase.trim() || working) return
    setWorking(true)
    try {
      const res = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'That did not open it', description: String(json?.error ?? 'Wrong passphrase.'), variant: 'destructive' })
        return
      }
      setItems(Array.isArray(json.memories) ? json.memories : [])
      setUnlocked(true)
    } catch {
      toast({ title: 'The vault did not respond', description: 'Try again in a moment.', variant: 'destructive' })
    } finally {
      setWorking(false)
    }
  }, [passphrase, working, toast])

  const setVaultPassphrase = useCallback(async () => {
    if (newPass.trim().length < 6) {
      toast({ title: 'Make it at least six characters', description: 'It guards everything she keeps.' })
      return
    }
    setWorking(true)
    try {
      const res = await fetch('/api/memory/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'set-passphrase', passphrase: newPass }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'Could not set it', description: String(json?.error ?? 'Try again.'), variant: 'destructive' })
        return
      }
      setPassphrase(newPass)
      setNewPass('')
      setSetupMode(false)
      onChanged()
      toast({ title: 'The vault has its seal', description: 'From now on it only opens for this passphrase.' })
    } finally {
      setWorking(false)
    }
  }, [newPass, onChanged, toast])

  const reveal = useCallback(
    async (id: string) => {
      if (!passphrase || working) return
      setWorking(true)
      try {
        const res = await fetch('/api/memory/unlock', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'unlock', id, passphrase }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast({ title: 'It stayed sealed', description: String(json?.error ?? 'Wrong passphrase.'), variant: 'destructive' })
          return
        }
        setRevealed({ id, value: String(json.value ?? '') })
        if (resealTimer.current) clearTimeout(resealTimer.current)
        resealTimer.current = setTimeout(() => setRevealed(null), REVEAL_MS)
      } finally {
        setWorking(false)
      }
    },
    [passphrase, working, toast],
  )

  const saveEdit = useCallback(
    async (id: string) => {
      if (!editValue.trim() || !passphrase || working) return
      setWorking(true)
      try {
        const res = await fetch('/api/memory', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, passphrase, value: editValue }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast({ title: 'Could not correct it', description: String(json?.error ?? 'Try again.'), variant: 'destructive' })
          return
        }
        setEditing(null)
        setRevealed(null)
        toast({ title: 'Corrected', description: 'Sealed back with the new words.' })
      } finally {
        setWorking(false)
      }
    },
    [editValue, passphrase, working, toast],
  )

  const remove = useCallback(
    async (id: string) => {
      if (!passphrase || working) return
      setWorking(true)
      try {
        const res = await fetch('/api/memory', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, passphrase }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast({ title: 'Could not forget it', description: String(json?.error ?? 'Try again.'), variant: 'destructive' })
          return
        }
        setItems((prev) => (prev ? prev.filter((m) => m.id !== id) : prev))
        setConfirmDelete(null)
        setRevealed(null)
        onChanged()
        toast({ title: 'Forgotten', description: 'That one is gone for good.' })
      } finally {
        setWorking(false)
      }
    },
    [passphrase, working, toast, onChanged],
  )

  const addNote = useCallback(async () => {
    if (!addValue.trim() || working) return
    setWorking(true)
    try {
      const res = await fetch('/api/memory', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: addCategory, key: addKey, value: addValue }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'Could not write it down', description: String(json?.error ?? 'Try again.'), variant: 'destructive' })
        return
      }
      setAddKey('')
      setAddValue('')
      setAdding(false)
      onChanged()
      toast({ title: 'Written down', description: 'Sealed where only your passphrase opens it.' })
      const again = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      })
      const j2 = await again.json().catch(() => null)
      if (again.ok && Array.isArray(j2?.memories)) setItems(j2.memories)
    } finally {
      setWorking(false)
    }
  }, [addKey, addCategory, addValue, working, passphrase, onChanged, toast])

  const list = items ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] w-full flex-col gap-0 overflow-hidden rounded-2xl sm:max-w-lg">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-left text-base">
            <LockOpen className="h-4 w-4 text-primary" />
            Manage memory
          </DialogTitle>
          <DialogDescription className="text-left text-[12px]">
            {unlocked
              ? 'Labels only, still sealed. Open one note at a time — it reseals itself in half a minute.'
              : 'This area stays closed until your passphrase opens it.'}
          </DialogDescription>
        </DialogHeader>

        {/* ---------- authentication ---------- */}
        {!unlocked && !setupMode && (
          <form
            className="space-y-3 px-5 py-5"
            onSubmit={(e) => {
              e.preventDefault()
              void openVault()
            }}
          >
            {passphraseSet ? (
              <>
                <Label htmlFor="vault-pass">Vault passphrase</Label>
                <Input
                  id="vault-pass"
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="the words only you know"
                  autoComplete="off"
                  autoFocus
                />
                <Button type="submit" disabled={!passphrase.trim() || working} className="w-full">
                  {working ? 'Opening…' : 'Open the vault'}
                </Button>
              </>
            ) : (
              <div className="space-y-3">
                <p className="text-[13px] leading-relaxed text-muted-foreground">
                  The vault has no passphrase yet. Set one now — it is the only key to everything she
                  keeps about you.
                </p>
                <Button type="button" onClick={() => setSetupMode(true)} className="w-full">
                  <KeyRound className="mr-2 h-4 w-4" />
                  Set the passphrase
                </Button>
              </div>
            )}
          </form>
        )}

        {/* ---------- first-time setup ---------- */}
        {setupMode && !unlocked && (
          <form
            className="space-y-3 px-5 py-5"
            onSubmit={(e) => {
              e.preventDefault()
              void setVaultPassphrase()
            }}
          >
            <Label htmlFor="new-vault-pass">New passphrase</Label>
            <Input
              id="new-vault-pass"
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="at least six characters"
              autoComplete="off"
              autoFocus
            />
            <Button type="submit" disabled={working} className="w-full">
              {working ? 'Sealing…' : 'Seal the vault'}
            </Button>
          </form>
        )}

        {/* ---------- the private list ---------- */}
        {unlocked && (
          <ScrollArea className="aria-scroll min-h-0 flex-1">
            <div className="space-y-1.5 px-4 py-4">
              {list.length === 0 && (
                <div className="px-4 py-10 text-center">
                  <p className="text-[13.5px] font-medium">Nothing kept yet</p>
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    What she learns about you will gather here — sealed.
                  </p>
                </div>
              )}
              {list.map((m) => {
                const isOpen = revealed?.id === m.id
                const isEditing = editing === m.id
                const isConfirming = confirmDelete === m.id
                return (
                  <div
                    key={m.id}
                    className="rounded-xl border border-border/60 bg-card/60 p-3.5 transition-colors"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium">{m.key}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {CATEGORY_LABELS[m.category] ?? m.category} · {m.confidence}% sure
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        {!isOpen && !isEditing && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => void reveal(m.id)}
                            aria-label={`Reveal ${m.key}`}
                            disabled={working}
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {isOpen && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => setRevealed(null)}
                            aria-label="Seal it back"
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => {
                            setEditing(isEditing ? null : m.id)
                            setEditValue(isOpen ? revealed?.value ?? '' : '')
                          }}
                          aria-label={`Correct ${m.key}`}
                          disabled={working || !isOpen}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={cn('h-8 w-8', isConfirming ? 'text-red-500' : '')}
                          onClick={() => (isConfirming ? void remove(m.id) : setConfirmDelete(m.id))}
                          aria-label={`Forget ${m.key}`}
                          disabled={working}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>

                    {isConfirming && (
                      <p className="mt-2 text-[11px] text-red-500">
                        Tap the bin again to forget this one for good.
                      </p>
                    )}

                    {isOpen && !isEditing && (
                      <div className="mt-2.5 rounded-lg bg-muted/60 p-3">
                        <p className="text-[13px] leading-relaxed">{revealed?.value}</p>
                        <p className="mt-1.5 text-[10.5px] text-muted-foreground">
                          Seals itself again in {Math.round(REVEAL_MS / 1000)}s
                        </p>
                      </div>
                    )}

                    {isEditing && (
                      <form
                        className="mt-2.5 space-y-2"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void saveEdit(m.id)
                        }}
                      >
                        <Input value={editValue} onChange={(e) => setEditValue(e.target.value)} placeholder="what it should say instead" autoFocus />
                        <div className="flex gap-2">
                          <Button type="submit" size="sm" disabled={!editValue.trim() || working}>
                            Correct it
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                            Never mind
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                )
              })}

              {/* write something new, sealed */}
              {adding ? (
                <form
                  className="space-y-2.5 rounded-xl border border-primary/25 bg-primary/[0.04] p-4"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void addNote()
                  }}
                >
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1.5">
                      <Label className="text-[11px]">Label</Label>
                      <Input value={addKey} onChange={(e) => setAddKey(e.target.value)} placeholder="what to call it" />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-[11px]">Shelf</Label>
                      <Select value={addCategory} onValueChange={setAddCategory}>
                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                            <SelectItem key={k} value={k}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[11px]">What it says</Label>
                    <Input value={addValue} onChange={(e) => setAddValue(e.target.value)} placeholder="one natural sentence" autoFocus />
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" disabled={!addValue.trim() || working}>
                      Seal it in
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
                      Never mind
                    </Button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAdding(true)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/60 p-3 text-[12px] text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Write something down
                </button>
              )}
            </div>
          </ScrollArea>
        )}

        <DialogFooter className="border-t px-5 py-3">
          <Badge variant="outline" className="gap-1 rounded-full text-[10px] font-normal text-muted-foreground">
            <Lock className="h-2.5 w-2.5" />
            {unlocked ? `${list.length} kept · sealed at rest` : 'sealed at rest · AES-256'}
          </Badge>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ======================= privacy settings ======================= */

interface PrivacyProps {
  open: boolean
  onOpenChange: (v: boolean) => void
  passphraseSet: boolean
  onChanged: () => void
}

function PrivacyDialog({ open, onOpenChange, passphraseSet, onChanged }: PrivacyProps) {
  const { toast } = useToast()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [working, setWorking] = useState(false)

  useEffect(() => {
    if (!open) {
      setCurrent('')
      setNext('')
    }
  }, [open])

  const change = useCallback(async () => {
    if (working) return
    if (current.trim().length === 0 || next.trim().length < 6) {
      toast({ title: 'Both are needed', description: 'The current one, and a new one (six or more characters).' })
      return
    }
    setWorking(true)
    try {
      const res = await fetch('/api/memory/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'change-passphrase', current, next }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast({ title: 'Could not change it', description: String(json?.error ?? 'Try again.'), variant: 'destructive' })
        return
      }
      setCurrent('')
      setNext('')
      onChanged()
      toast({ title: 'The passphrase is changed', description: 'The old words no longer open anything.' })
    } finally {
      setWorking(false)
    }
  }, [current, next, working, onChanged, toast])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-left text-base">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Privacy settings
          </DialogTitle>
          <DialogDescription className="text-left text-[12px]">
            How she keeps what she knows about you.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <ul className="space-y-2 text-[12.5px] leading-relaxed text-muted-foreground">
            <li className="flex gap-2">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              Everything she keeps is encrypted at rest (AES-256-GCM). The database never holds plain words.
            </li>
            <li className="flex gap-2">
              <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              Nothing personal is ever displayed, previewed, pushed in a notification or put in a suggestion line.
            </li>
            <li className="flex gap-2">
              <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              Values open only for your passphrase, one note at a time, and reseal themselves.
            </li>
          </ul>

          <div className="rounded-xl border border-border/60 bg-card/60 p-4">
            <p className="text-[13px] font-medium">{passphraseSet ? 'Change the passphrase' : 'Set a passphrase'}</p>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
              {passphraseSet ? 'The current one must open the vault first.' : 'First time — this becomes the only key.'}
            </p>
            {passphraseSet && (
              <form
                className="mt-3 space-y-2.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  void change()
                }}
              >
                <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} placeholder="current passphrase" autoComplete="off" />
                <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="new passphrase (6+)" autoComplete="off" />
                <Button type="submit" size="sm" disabled={working} className="w-full">
                  {working ? 'Changing…' : 'Change it'}
                </Button>
              </form>
            )}
            {!passphraseSet && (
              <p className="mt-3 rounded-lg bg-muted/50 p-3 text-[11.5px] text-muted-foreground">
                Set it from Manage Memory — open that door once and it will offer to seal the vault.
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
