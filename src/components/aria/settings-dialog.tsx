'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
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
import type { SettingsState } from './types'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: SettingsState | null
  onSaved: (settings: SettingsState) => void
}

export function SettingsDialog({ open, onOpenChange, settings, onSaved }: Props) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (settings && open) {
      setName(settings.userName)
    }
  }, [settings, open])

  const save = async () => {
    setSaving(true)
    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userName: name.trim() }),
      })
      const data = await res.json()
      if (res.ok && data.settings) onSaved(data.settings)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Aria settings</DialogTitle>
          <DialogDescription>Make her yours - the name she calls you.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-1">
          <div className="space-y-2">
            <Label htmlFor="aria-name">What should Aria call you?</Label>
            <Input
              id="aria-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name or nickname"
              maxLength={40}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save()
              }}
            />
          </div>

          <p className="rounded-xl border border-border/60 bg-muted/40 px-3.5 py-3 text-[12px] leading-relaxed text-muted-foreground">
            You talk, she chats - her replies always print here as text, streaming in
            word by word. Tap the mic any time to speak to her instead of typing.
          </p>
        </div>

        <DialogFooter>
          <Button onClick={save} disabled={saving} className="bg-gradient-to-r from-rose-500 to-pink-500 text-white hover:from-rose-500/90 hover:to-pink-500/90">
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
