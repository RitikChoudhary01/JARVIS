'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { Download, History, Search, Trash2 } from 'lucide-react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useToast } from '@/hooks/use-toast'
import { ChatMessage, ConversationSummary, SettingsState, TaskState, TERMINAL_TASK_STATUSES } from '@/components/aria/types'
import { LiveStage } from '@/components/aria/live/live-stage'
import { ScreenLive, type LiveMarker } from '@/components/aria/screen-live'
import { MusicPlayer } from '@/components/aria/music-player'
import { SettingsDialog } from '@/components/aria/settings-dialog'
import { Shell, type Space } from '@/components/aria/shell'
import { StreamPrinter } from '@/components/aria/stream-printer'
import { TalkView } from '@/components/aria/talk-view'
import { useRecorder } from '@/components/aria/use-recorder'
import { useVoice } from '@/components/aria/use-voice'
import { MemoryView } from '@/components/aria/views/memory-view'
import { RecentView } from '@/components/aria/views/recent-view'
import { ResearchView } from '@/components/aria/views/research-view'
import { WorkView } from '@/components/aria/views/work-view'
import { YouView } from '@/components/aria/views/you-view'
import { BuilderView } from '@/components/jarvis/builder-view'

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

export default function Home() {
  const { toast } = useToast()

  const [view, setView] = useState<Space>('talk')
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [tasks, setTasks] = useState<Record<string, TaskState>>({})
  const [thinking, setThinking] = useState(false)
  const [streamingText, setStreamingText] = useState('')
  const [liveActivity, setLiveActivity] = useState('')
  const [liveMarker, setLiveMarker] = useState<LiveMarker | null>(null)
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [deviceConnected, setDeviceConnected] = useState(false)
  const [pollTaskId, setPollTaskId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [liveOpen, setLiveOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)

  const voice = useVoice()
  const spokenIdsRef = useRef<Set<string>>(new Set())
  const abortRef = useRef<AbortController | null>(null)

  /* ---------------- send / conversation flow ---------------- */

  const refreshConversations = useCallback(async () => {
    const res = await fetch('/api/conversations').catch(() => null)
    const data = res ? await res.json().catch(() => ({ conversations: [] })) : { conversations: [] }
    setConversations(data.conversations ?? [])
  }, [])

  const fetchDetail = useCallback(async (id: string) => {
    const res = await fetch(`/api/conversations/${id}`).catch(() => null)
    if (!res || !res.ok) return null
    const data = await res.json().catch(() => null)
    if (!data) return null
    setMessages(data.messages ?? [])
    const map: Record<string, TaskState> = {}
    for (const t of data.tasks ?? []) map[t.id] = t
    setTasks(map)
    return data
  }, [])

  /** one streaming turn: her words land as she writes them, printing
   *  continuously like ChatGPT - smoothed by the StreamPrinter so the
   *  text flows in a steady stream instead of jumpy bursts */
  const streamTurn = useCallback(
    async (payload: { message?: string; editMessageId?: string; regenerate?: boolean }) => {
      // optimistic user bubble (except regenerate, which has none)
      if (payload.message && !payload.editMessageId) {
        setMessages((prev) => [
          ...prev,
          {
            id: `local-${Date.now()}`,
            role: 'user',
            kind: 'text',
            content: payload.message!,
            createdAt: new Date().toISOString(),
          },
        ])
      }
      setThinking(true)
      setStreamingText('')
      const controller = new AbortController()
      abortRef.current = controller
      const printer = new StreamPrinter(setStreamingText)
      let localText = ''
      let doneInfo: { conversationId: string; taskId: string | null; skydiveTaskId: string | null } | null = null
      try {
        const res = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, conversationId }),
          signal: controller.signal,
        })
        if (!res.ok || !res.body) throw new Error('stream unavailable')

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data:')) continue
            let ev: Record<string, unknown>
            try {
              ev = JSON.parse(trimmed.slice(5).trim())
            } catch {
              continue
            }
            if (ev.type === 'meta' && typeof ev.conversationId === 'string') {
              if (ev.conversationId !== conversationId) setConversationId(ev.conversationId)
            } else if (ev.type === 'delta' && typeof ev.text === 'string') {
              localText += ev.text
              printer.push(ev.text)
            } else if (ev.type === 'activity') {
              setLiveActivity(activityLabel(ev))
              const detail = (ev.detail && typeof ev.detail === 'object' ? ev.detail : {}) as Record<string, unknown>
              const mk = (detail.marker && typeof detail.marker === 'object' ? detail.marker : null) as
                | { x?: unknown; y?: unknown }
                | null
              if (mk && typeof mk.x === 'number' && typeof mk.y === 'number') {
                setLiveMarker({
                  key: Date.now() + Math.floor(Math.random() * 1000),
                  x: mk.x,
                  y: mk.y,
                  label: String(detail.description || detail.tool || '').replace(/_/g, ' '),
                  ok: detail.ok !== false,
                })
              }
            } else if (ev.type === 'done') {
              // let her finish printing, then swap in the saved message
              doneInfo = {
                conversationId: String(ev.conversationId ?? ''),
                taskId: ev.taskId ? String(ev.taskId) : null,
                skydiveTaskId: ev.skydiveTaskId ? String(ev.skydiveTaskId) : null,
              }
            } else if (ev.type === 'error') {
              toast({
                title: 'She lost that one for a second',
                description: String(ev.error ?? 'Try saying it again.'),
              })
            }
          }
        }
        if (doneInfo) {
          // the ChatGPT feel: never cut the tail - let the printer drain first
          await printer.finish()
          printer.dispose()
          const cid = doneInfo.conversationId
          let data: Awaited<ReturnType<typeof fetchDetail>> = null
          if (cid) data = await fetchDetail(cid)
          if (doneInfo.taskId) setPollTaskId(doneInfo.taskId)
          else if (doneInfo.skydiveTaskId) setPollTaskId(doneInfo.skydiveTaskId)
          if (!data && localText.trim()) {
            // the thread could not be refetched just now - keep what
            // actually streamed in, never let her words vanish
            setMessages((prev) => [
              ...prev,
              {
                id: `local-a-${Date.now()}`,
                role: 'assistant',
                kind: 'text',
                content: localText.trim(),
                createdAt: new Date().toISOString(),
              },
            ])
          }
          // clear the printing bubble in the same batch as the saved
          // message lands - no flash, no gap, a seamless swap
          setStreamingText('')
          if (cid) void refreshConversations()
        } else {
          // stream ended without done (aborted): keep what was said
          printer.flush()
          printer.dispose()
          if (localText.trim()) {
            setMessages((prev) => [
              ...prev,
              {
                id: `local-a-${Date.now()}`,
                role: 'assistant',
                kind: 'text',
                content: localText.trim(),
                createdAt: new Date().toISOString(),
              },
            ])
            void refreshConversations()
          }
        }
      } catch (e) {
        if ((e instanceof Error && e.name === 'AbortError') || (e as { name?: string })?.name === 'AbortError') {
          // stopped by the user - print what arrived at once; the partial
          // was persisted server-side
          printer.flush()
          printer.dispose()
          if (localText.trim()) {
            setMessages((prev) => [
              ...prev,
              {
                id: `local-a-${Date.now()}`,
                role: 'assistant',
                kind: 'text',
                content: localText.trim(),
                createdAt: new Date().toISOString(),
              },
            ])
          }
          if (conversationId) void fetchDetail(conversationId)
        } else {
          printer.dispose()
          toast({
            title: 'She lost that one for a second',
            description: e instanceof Error ? e.message : 'Try saying it again.',
          })
        }
      } finally {
        setThinking(false)
        setStreamingText('')
        setLiveActivity('')
        setLiveMarker(null)
        abortRef.current = null
      }
    },
    [conversationId, fetchDetail, refreshConversations, toast],
  )

  const handleSend = useCallback(
    (text: string) => {
      const message = text.trim()
      if (!message || thinking) return
      setView('talk')
      void streamTurn({ message })
    },
    [thinking, streamTurn],
  )

  const handleStop = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const handleEditMessage = useCallback(
    (m: ChatMessage) => {
      if (m.role !== 'user' || thinking) return
      const edited = window.prompt('Edit your message - she will rethink from here:', m.content)
      if (!edited || !edited.trim() || edited.trim() === m.content) return
      // drop everything after the edited bubble locally; the server reshapes too
      setMessages((prev) => prev.filter((x) => x.id === m.id ? { ...x, content: edited.trim() } : x.id !== m.id))
      setMessages((prev) => prev.slice(0, prev.findIndex((x) => x.id === m.id) + 1))
      void streamTurn({ message: edited.trim(), editMessageId: m.id.startsWith('local-') ? undefined : m.id })
    },
    [thinking, streamTurn],
  )

  const handleRegenerate = useCallback(() => {
    if (thinking || !conversationId) return
    // drop the trailing assistant text bubble locally
    setMessages((prev) => {
      const idx = [...prev].reverse().findIndex((m) => m.role === 'assistant' && m.kind === 'text')
      if (idx === -1) return prev
      return prev.slice(0, prev.length - 1 - idx)
    })
    void streamTurn({ regenerate: true })
  }, [thinking, conversationId, streamTurn])

  const exportConversation = useCallback(async () => {
    if (!conversationId) return
    const res = await fetch(`/api/conversations/${conversationId}`).catch(() => null)
    if (!res || !res.ok) return
    const data = await res.json().catch(() => null)
    if (!data) return
    const title = data.conversation?.title ?? 'Talk with Aria'
    const lines: string[] = [`# ${title}`, '']
    for (const m of data.messages ?? []) {
      if (m.kind !== 'text') continue
      lines.push(m.role === 'user' ? '**You:**' : '**Aria:**')
      lines.push(m.content)
      lines.push('')
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'aria-talk'}.md`
    a.click()
    URL.revokeObjectURL(url)
  }, [conversationId])

  const recorder = useRecorder(handleSend)

  const handleConfirm = useCallback(
    async (taskId: string, approve: boolean) => {
      if (approve) setPollTaskId(taskId)
      try {
        const res = await fetch(`/api/tasks/${taskId}/confirm`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ approve }),
        })
        if (res.ok) {
          if (approve) setPollTaskId(taskId)
          if (conversationId) void fetchDetail(conversationId)
        } else if (!approve) {
          setPollTaskId(null)
        }
      } catch {
        toast({ title: 'That did not go through', description: 'Try tapping it again.' })
      }
    },
    [conversationId, fetchDetail, toast],
  )

  /* ---------------- search ---------------- */

  useEffect(() => {
    if (!historyOpen) return
    const q = searchQuery.trim()
    if (!q) {
      void refreshConversations()
      return
    }
    setSearching(true)
    const t = setTimeout(() => {
      void fetch(`/api/conversations?q=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((d) => setConversations(d.conversations ?? []))
        .catch(() => undefined)
        .finally(() => setSearching(false))
    }, 300)
    return () => clearTimeout(t)
  }, [searchQuery, historyOpen, refreshConversations])

  /* ---------------- initial load ---------------- */

  useEffect(() => {
    void (async () => {
      const [conv, set, dev] = await Promise.all([
        fetch('/api/conversations').then((r) => r.json()).catch(() => ({ conversations: [] })),
        fetch('/api/settings').then((r) => r.json()).catch(() => ({ settings: null })),
        fetch('/api/device').then((r) => r.json()).catch(() => ({ connected: false })),
      ])
      setConversations(conv.conversations ?? [])
      if (set.settings) setSettings(set.settings)
      setDeviceConnected(Boolean(dev.connected))

      // Global hotkey / tray deep links: ?live=1 or ?ask=...
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search)
        if (params.get('live') === '1') {
          setLiveOpen(true)
        }
        const ask = params.get('ask')
        if (ask && ask.trim()) {
          void streamTurn({ message: ask.trim() })
        }
      }
    })()
  }, [])

  /* ---------------- she works quietly in the background ---------------- */

  useEffect(() => {
    const beat = () =>
      void fetch('/api/scheduler', { method: 'POST' })
        .then((r) => r.json())
        .then((d) => {
          if (Array.isArray(d.ran) && d.ran.length > 0) {
            toast({
              title: 'She finished some things for you',
              description: `${d.ran.join(', ')} - ask her how it went.`,
            })
          }
        })
        .catch(() => undefined)
    const first = setTimeout(beat, 4000)
    const iv = setInterval(beat, 60000)
    return () => {
      clearTimeout(first)
      clearInterval(iv)
    }
  }, [toast])

  /* ---------------- live task polling ---------------- */

  useEffect(() => {
    if (!pollTaskId || !conversationId) return
    let cancelled = false
    const tick = async () => {
      const [res, skyRes] = await Promise.all([
        fetch(`/api/conversations/${conversationId}`).catch(() => null),
        fetch(`/api/tasks/${encodeURIComponent(pollTaskId)}`).catch(() => null),
      ])
      if (cancelled) return
      const map: Record<string, TaskState> = {}
      if (res && res.ok) {
        const data = await res.json().catch(() => null)
        if (data && !cancelled) {
          setMessages(data.messages ?? [])
          for (const t of data.tasks ?? []) map[t.id] = t
        }
      }
      let live: TaskState | undefined
      if (skyRes && skyRes.ok) {
        const sky = await skyRes.json().catch(() => null)
        if (sky && !cancelled && sky.id) {
          live = {
            id: String(sky.id),
            title: String(sky.title ?? 'Laptop task'),
            goal: String(sky.goal ?? ''),
            status: sky.status,
            summary: sky.summary ?? null,
            error: sky.error ?? null,
            createdAt: String(sky.createdAt ?? new Date().toISOString()),
            startedAt: sky.startedAt ?? null,
            endedAt: sky.endedAt ?? null,
            steps: Array.isArray(sky.steps) ? sky.steps : [],
            live: true,
          }
          map[live.id] = live
        }
      }
      if (cancelled) return
      setTasks((prev) => ({ ...prev, ...map }))
      if (live && TERMINAL_TASK_STATUSES.includes(live.status)) {
        setPollTaskId(null)
        void refreshConversations()
      }
    }
    void tick()
    const iv = setInterval(() => void tick(), 1500)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [pollTaskId, conversationId, refreshConversations])

  /* ---------------- she says it out loud ---------------- */

  useEffect(() => {
    if (!settings?.voiceEnabled || !settings?.autoSpeak || messages.length === 0 || liveOpen) return
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role === 'assistant' && m.kind === 'text') {
        if (!spokenIdsRef.current.has(m.id)) {
          spokenIdsRef.current.add(m.id)
          void voice.speak(m.content, settings.voice, settings.speechRate)
        }
        break
      }
    }
  }, [messages, settings, voice, liveOpen])

  /* ---------------- voice / settings helpers ---------------- */

  const handleSpeak = useCallback(
    (text: string) => {
      if (settings) void voice.speak(text, settings.voice, settings.speechRate)
    },
    [settings, voice],
  )

  const toggleVoiceMode = useCallback(async () => {
    if (!settings) return
    const next = !settings.voiceEnabled
    setSettings({ ...settings, voiceEnabled: next, autoSpeak: next })
    if (!next) voice.stop()
    await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ voiceEnabled: String(next), autoSpeak: String(next) }),
    }).catch(() => undefined)
  }, [settings, voice])

  const newTalk = useCallback(() => {
    setConversationId(null)
    setMessages([])
    setTasks({})
    setPollTaskId(null)
    setView('talk')
    voice.stop()
  }, [voice])

  const selectConversation = useCallback(
    async (id: string) => {
      setConversationId(id)
      setPollTaskId(null)
      setView('talk')
      setHistoryOpen(false)
      voice.stop()
      const data = await fetchDetail(id)
      const running: TaskState | undefined = (data?.tasks ?? []).find(
        (t: TaskState) => !TERMINAL_TASK_STATUSES.includes(t.status),
      )
      if (running) setPollTaskId(running.id)
      void refreshConversations()
    },
    [fetchDetail, refreshConversations, voice],
  )

  /* ---------------- her live voice - the room where she speaks ---------------- */

  const openLive = useCallback(() => {
    voice.stop() // the chat voice yields the room
    if (recorder.state === 'recording') recorder.cancel()
    setLiveOpen(true)
  }, [voice, recorder])

  const closeLive = useCallback(() => setLiveOpen(false), [])

  const deleteConversation = useCallback(
    async (id: string) => {
      setConversations((prev) => prev.filter((c) => c.id !== id))
      await fetch(`/api/conversations/${id}`, { method: 'DELETE' }).catch(() => undefined)
      if (id === conversationId) {
        setConversationId(null)
        setMessages([])
        setTasks({})
        setPollTaskId(null)
      }
      void refreshConversations()
    },
    [conversationId, refreshConversations],
  )

  /* ---------------- her presence ---------------- */

  const runningTaskTitle = runningTitleOf(tasks)
  const runningTask = Object.values(tasks).find((t) => !TERMINAL_TASK_STATUSES.includes(t.status))
  const screenActive = (thinking && Boolean(liveActivity)) || Boolean(runningTask)
  const screenActivity =
    liveActivity ||
    (runningTask
      ? runningTask.summary && runningTask.summary !== 'Working on it...'
        ? runningTask.summary
        : runningTask.title
      : '')

  const orbState =
    recorder.state === 'recording'
      ? 'listening'
      : thinking
        ? 'thinking'
        : voice.speaking
          ? 'speaking'
          : runningTaskTitle
            ? 'working'
            : 'idle'

  const statusText = thinking
    ? liveActivity || (streamingText ? 'writing…' : 'thinking about it…')
    : recorder.state === 'recording'
      ? 'listening…'
      : recorder.state === 'transcribing'
        ? 'catching your words…'
        : voice.speaking
          ? 'talking to you…'
          : runningTaskTitle
          ? `working on ${runningTaskTitle}…`
          : deviceConnected
            ? 'here — and with your laptop'
            : 'here with you'

  /* ---------------- the house ---------------- */

  return (
    <>
      <Shell
      view={view}
      onView={setView}
      orbState={orbState}
      statusText={statusText}
      voiceMode={settings?.voiceEnabled ?? true}
      deviceConnected={deviceConnected}
      speaking={voice.speaking}
      onToggleVoice={() => void toggleVoiceMode()}
      onAsk={(t) => void handleSend(t)}
      onNewTalk={newTalk}
      onOpenHistory={() => setHistoryOpen(true)}
      onOpenSettings={() => setSettingsOpen(true)}
    >
      {/* ---------------- talk - her, front and center ---------------- */}
      {view === 'talk' && (
        <TalkView
          orbState={orbState}
          statusText={statusText}
          deviceConnected={deviceConnected}
          messages={messages}
          tasks={tasks}
          thinking={thinking}
          streamingText={streamingText}
          settings={settings}
          onSend={(t) => void handleSend(t)}
          onStop={handleStop}
          onEditMessage={handleEditMessage}
          onRegenerate={handleRegenerate}
          onConfirm={(taskId, approve) => void handleConfirm(taskId, approve)}
          onSpeak={handleSpeak}
          onNewTalk={newTalk}
          onGo={setView}
          onLive={openLive}
          onExport={exportConversation}
          recorderState={recorder.state}
          recorderElapsed={recorder.elapsed}
          onMicToggle={() => {
            if (recorder.state === 'recording') {
              recorder.stop()
            } else {
              voice.stop()
              void recorder.start()
            }
          }}
          onMicCancel={recorder.cancel}
        />
      )}

      {/* ---------------- research - she digs into anything ---------------- */}
      {view === 'research' && (
        <ResearchView onAsk={(t) => void handleSend(t)} onNavigate={(v) => setView(v as Space)} />
      )}

      {/* ---------------- work - the plate she carries ---------------- */}
      {view === 'work' && <WorkView onGo={setView} />}

      {/* ---------------- recent - everything you two said ---------------- */}
      {view === 'recent' && (
        <RecentView
          conversations={conversations}
          activeConversationId={conversationId}
          loading={false}
          onOpen={(id) => void selectConversation(id)}
          onDelete={(id) => void deleteConversation(id)}
          onNewTalk={newTalk}
          onGo={setView}
        />
      )}

      {/* ---------------- memory - what JARVIS remembers ---------------- */}
      {view === 'memory' && <MemoryView />}

      {/* ---------------- builder - internal development studio ---------------- */}
      {view === 'builder' && <BuilderView />}

      {/* ---------------- settings - configure JARVIS ---------------- */}
      {view === 'you' && (
        <YouView
          activeConversationId={conversationId}
          onSelectConversation={(id) => void selectConversation(id)}
          onDeleteConversation={(id) => void deleteConversation(id)}
          onNewTalk={newTalk}
        />
      )}

      {/* ---------------- your earlier talks ---------------- */}
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b px-4 py-4">
            <SheetTitle className="flex items-center gap-2.5 text-left text-base">
              <History className="h-4 w-4 text-primary" />
              Your earlier talks
            </SheetTitle>
            <SheetDescription className="text-left text-[12px]">
              Pick up where you left off — she remembers every one of these.
            </SheetDescription>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search every word you two said…"
                className="h-9 w-full rounded-xl border border-border/60 bg-card/70 pl-9 pr-3 text-[13px] outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-primary/40"
                aria-label="Search conversations"
              />
            </div>
          </SheetHeader>
          <ScrollArea className="aria-scroll min-h-0 flex-1">
            <div className="max-h-full space-y-1.5 p-4 pb-8">
              {conversations.length === 0 && !searching ? (
                <div className="flex flex-col items-center gap-2.5 px-6 py-12 text-center">
                  <p className="text-sm font-medium">{searchQuery.trim() ? 'Nothing matches that' : 'Nothing before this one'}</p>
                  <p className="max-w-[250px] text-[12px] text-muted-foreground">
                    {searchQuery.trim()
                      ? 'Try other words - she searches titles and everything either of you said.'
                      : 'Your talks with her will gather here.'}
                  </p>
                </div>
              ) : (
                conversations.map((c) => (
                  <div
                    key={c.id}
                    className={
                      'group flex items-center gap-1 rounded-xl border p-3 transition-colors ' +
                      (c.id === conversationId
                        ? 'border-primary/40 bg-primary/[0.06]'
                        : 'border-border/60 bg-card/70 hover:border-primary/25 hover:bg-card')
                    }
                  >
                    <button
                      type="button"
                      onClick={() => void selectConversation(c.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="truncate text-[13.5px] font-medium leading-snug">{c.title}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {relTime(c.updatedAt)} · {c.messageCount} messages
                      </p>
                      {(c as { excerpt?: string }).excerpt && (
                        <p className="mt-1 line-clamp-2 rounded-lg bg-muted/50 px-2 py-1 text-[11px] leading-snug text-muted-foreground">
                          {(c as { excerpt?: string }).excerpt}
                        </p>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteConversation(c.id)}
                      className="hidden h-7 w-7 shrink-0 rounded-lg text-muted-foreground/50 transition-colors hover:bg-red-500/10 hover:text-red-500 group-hover:block"
                      aria-label={`Forget this talk: ${c.title}`}
                    >
                      <Trash2 className="mx-auto h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* ---------------- settings, kept out of the way ---------------- */}
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onSaved={(s) => setSettings(s)}
      />
    </Shell>

    {/* ---------------- live laptop screen — what Jarvis sees ---------------- */}
    <ScreenLive active={screenActive} activity={screenActivity} marker={liveMarker} />

    {/* ---------------- her voice, face to face ---------------- */}
    <AnimatePresence>
      {liveOpen && <LiveStage key="aria-live" onClose={closeLive} />}
    </AnimatePresence>

    {/* ---------------- her hands on the music ---------------- */}
    <MusicPlayer />

  </>
  )
}

/* the title of whatever she's still carrying, if any */
function runningTitleOf(tasks: Record<string, TaskState>): string | null {
  const running = Object.values(tasks).find((t) => !TERMINAL_TASK_STATUSES.includes(t.status))
  return running ? running.title.toLowerCase() : null
}

/** Human status line for live Skydive / coordinator task events streamed over SSE. */
function activityLabel(ev: Record<string, unknown>): string {
  const node = String(ev.node || '')
  const d = (ev.detail && typeof ev.detail === 'object' ? ev.detail : {}) as Record<string, unknown>
  const stage = String(d.stage || node || '')
  const tool = String(d.tool || '')
  const desc = String(d.description || '')
  if (stage === 'observe') {
    const app = String(d.app || d.window || '')
    return app ? `looking at ${app}…` : 'looking at your screen…'
  }
  if (stage === 'execute') return desc ? `${desc}…` : tool ? `running ${tool.replace(/_/g, ' ')}…` : 'doing it…'
  if (stage === 'execute_result') {
    if (d.ok === false) return `retrying ${desc || tool.replace(/_/g, ' ')}…`
    return `${desc || tool.replace(/_/g, ' ')} done`
  }
  if (stage === 'awaiting_approval' || node === 'task.paused') {
    return stage === 'awaiting_approval' ? 'waiting for your OK…' : 'paused — say resume…'
  }
  if (stage === 'report') return d.status === 'awaiting_approval' ? 'waiting for your OK…' : 'finishing up…'
  if (node === 'task.resumed') return 'resuming…'
  if (node === 'task.steered') return 'adjusting the plan…'
  if (node === 'coordinator.plan') return 'planning the steps…'
  return stage ? `${stage.replace(/_/g, ' ')}…` : 'working on it…'
}
