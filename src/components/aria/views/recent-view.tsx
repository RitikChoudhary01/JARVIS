'use client'

import { useState } from 'react'
import { History, MessageCircle, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import type { Space } from '../shell'

interface Props {
  conversations: {
    id: string
    title: string
    updatedAt: string
    messageCount: number
    excerpt?: string
  }[]
  activeConversationId: string | null
  loading: boolean
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  onNewTalk: () => void
  onGo: (space: Space) => void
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

/** Recent conversations - every talk the two of you have had, searchable. */
export function RecentView({ conversations, activeConversationId, loading, onOpen, onDelete, onNewTalk, onGo }: Props) {
  const [query, setQuery] = useState('')

  const visible = query.trim()
    ? conversations.filter(
        (c) =>
          c.title.toLowerCase().includes(query.toLowerCase()) ||
          (c.excerpt ?? '').toLowerCase().includes(query.toLowerCase()),
      )
    : conversations

  return (
    <ScrollArea className="aria-scroll min-h-0 flex-1">
      <div className="aria-view-in mx-auto w-full max-w-3xl px-4 pb-10 pt-8 sm:px-6 sm:pt-12">
        {/* masthead */}
        <header className="flex items-start justify-between gap-4">
          <div>
            <p className="aria-overline">your earlier talks</p>
            <h1 className="aria-masthead mt-2 text-[2rem] leading-[1.1] sm:text-[2.4rem]">Everything you two said.</h1>
            <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-muted-foreground">
              Pick up any thread - she remembers where each one left off.
            </p>
          </div>
          <Button
            size="sm"
            className="mt-2 hidden h-9 shrink-0 gap-1.5 rounded-xl bg-gradient-to-r from-primary to-[var(--chart-2)] px-4 text-white sm:flex"
            onClick={onNewTalk}
          >
            <MessageCircle className="h-4 w-4" />
            Fresh talk
          </Button>
        </header>

        {/* search is handled by the history sheet in the header; here a local filter */}
        <div className="relative mt-6">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter these talks… (the magnifier in the header searches every word)"
            className="h-11 w-full rounded-2xl border border-border/60 bg-card/70 pl-10 pr-4 text-[14px] outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/40"
            aria-label="Filter conversations"
          />
        </div>

        {/* the talks */}
        <div className="mt-5 space-y-2">
          {loading ? (
            <>
              <Skeleton className="h-[74px] w-full rounded-2xl" />
              <Skeleton className="h-[74px] w-full rounded-2xl" />
              <Skeleton className="h-[74px] w-full rounded-2xl" />
            </>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border/70 px-6 py-12 text-center">
              <History className="h-5 w-5 text-muted-foreground/50" />
              <p className="aria-masthead text-[16px]">{query.trim() ? 'Nothing matches that' : 'No talks yet'}</p>
              <p className="max-w-[260px] text-[12.5px] leading-relaxed text-muted-foreground">
                {query.trim() ? 'Try other words.' : 'Say anything to her and the thread starts here.'}
              </p>
              <Button size="sm" variant="outline" className="mt-1 h-9 gap-1.5 rounded-xl" onClick={() => onGo('talk')}>
                <MessageCircle className="h-4 w-4" />
                Start talking
              </Button>
            </div>
          ) : (
            visible.map((c) => (
              <div
                key={c.id}
                className={
                  'group flex items-center gap-1 rounded-2xl border p-4 transition-colors ' +
                  (c.id === activeConversationId
                    ? 'border-primary/40 bg-primary/[0.06]'
                    : 'border-border/60 bg-card/70 hover:border-primary/25 hover:bg-card')
                }
              >
                <button type="button" onClick={() => onOpen(c.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-[14px] font-medium leading-snug">{c.title}</p>
                  <p className="mt-1 text-[11.5px] text-muted-foreground">
                    {relTime(c.updatedAt)} · {c.messageCount} messages
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(c.id)}
                  className="hidden h-8 w-8 shrink-0 rounded-lg text-muted-foreground/50 transition-colors hover:bg-red-500/10 hover:text-red-500 group-hover:block"
                  aria-label={`Forget this talk: ${c.title}`}
                >
                  <Trash2 className="mx-auto h-4 w-4" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </ScrollArea>
  )
}
