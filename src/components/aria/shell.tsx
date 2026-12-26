'use client'

import { useEffect, useState } from 'react'
import {
  Brain,
  Clock,
  Hammer,
  Lock,
  MessageCircle,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Telescope,
  Volume2,
  VolumeX,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { NudgeBell } from './nudge-bell'
import { Orb, type OrbState } from './orb'

export type Space = 'talk' | 'research' | 'work' | 'memory' | 'builder' | 'you' | 'recent'

interface SpaceDef {
  key: Space
  label: string
  short: string
  hint: string
  icon: LucideIcon
}

const SPACES: SpaceDef[] = [
  { key: 'talk', label: 'Assistant', short: 'Assistant', hint: 'Chat, voice & live tasks', icon: MessageCircle },
  { key: 'research', label: 'Research', short: 'Research', hint: 'Web research & Perplexity', icon: Telescope },
  { key: 'work', label: 'Work', short: 'Work', hint: 'Tasks, projects & startup ops', icon: Hammer },
  { key: 'memory', label: 'Memory', short: 'Memory', hint: 'Vault & persistent context', icon: Brain },
  { key: 'builder', label: 'Builder', short: 'Builder', hint: 'Architecture, capabilities & telemetry', icon: Wrench },
  { key: 'you', label: 'Settings', short: 'Settings', hint: 'Preferences, permissions & bridge', icon: SlidersHorizontal },
]

const SIDEBAR_STORAGE_KEY = 'aria.sidebar.collapsed'

interface ShellProps {
  view: Space
  onView: (v: Space) => void
  orbState: OrbState
  statusText: string
  voiceMode: boolean
  deviceConnected: boolean
  speaking: boolean
  onToggleVoice: () => void
  onAsk: (text: string) => void
  onNewTalk: () => void
  onOpenHistory: () => void
  onOpenSettings: () => void
  loading?: boolean
  onEscape?: () => void
  children: React.ReactNode
}

function ShellSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 p-6">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-full bg-white/[0.06]" />
        <div className="space-y-2">
          <Skeleton className="h-4 w-40 bg-white/[0.06]" />
          <Skeleton className="h-3 w-28 bg-white/[0.04]" />
        </div>
      </div>
      <Skeleton className="h-32 w-full rounded-2xl bg-white/[0.05]" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Skeleton className="h-24 rounded-2xl bg-white/[0.05]" />
        <Skeleton className="h-24 rounded-2xl bg-white/[0.05]" />
      </div>
      <Skeleton className="mt-auto h-14 w-full rounded-2xl bg-white/[0.05]" />
    </div>
  )
}

/** The house she lives in - a sleek collapsible rail on desktop, her name up top on the go. */
export function Shell({
  view,
  onView,
  orbState,
  statusText,
  voiceMode,
  deviceConnected,
  speaking,
  onToggleVoice,
  onAsk,
  onNewTalk,
  onOpenHistory,
  onOpenSettings,
  loading = false,
  onEscape,
  children,
}: ShellProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)

  // Restore sidebar preference cleanly after mount without cascading renders
  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      try {
        const saved = window.localStorage.getItem(SIDEBAR_STORAGE_KEY)
        if (saved === 'true') setCollapsed(true)
      } catch {
        /* ignore storage access errors */
      }
    })
    return () => {
      active = false
    }
  }, [])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next))
      } catch {
        /* ignore */
      }
      return next
    })
  }

  // Global keyboard shortcuts: Cmd/Ctrl+K for Command Palette, Escape to close modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandOpen((open) => !open)
        return
      }
      if (e.key === 'Escape') {
        if (commandOpen) {
          setCommandOpen(false)
          return
        }
        onEscape?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [commandOpen, onEscape])

  const runCommand = (fn: () => void) => {
    setCommandOpen(false)
    fn()
  }

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-[#0a0a0a] text-[#f5f2eb]">
      {/* the room she keeps - deep midnight ember & cool blue breath */}
      <div className="aria-room" aria-hidden />
      <div className="aria-grain" aria-hidden />

      {/* ---------------- mobile: her name up top ---------------- */}
      <header className="relative z-10 flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.08] bg-[#0a0a0a]/80 px-3 backdrop-blur-md transition-colors duration-200 md:hidden sm:px-4">
        <button
          type="button"
          onClick={() => onView('talk')}
          className="flex min-w-0 items-center gap-3 transition-opacity duration-200 hover:opacity-90"
          aria-label="Back to Aria"
        >
          <Orb size={32} state={orbState} />
          <span className="min-w-0 text-left">
            <span className="aria-masthead block text-[16px] leading-tight text-[#f5f2eb]">JARVIS</span>
            <span className="block truncate text-[11px] text-muted-foreground">{statusText}</span>
          </span>
        </button>
        {speaking && (
          <span className="aria-eq shrink-0 text-amber-400" aria-hidden>
            <span />
            <span />
            <span />
            <span />
          </span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon"
            className="h-10 w-10 text-muted-foreground transition-colors duration-200 hover:text-[#f5f2eb]"
            onClick={() => setCommandOpen(true)}
            aria-label="Open command palette"
            title="Command palette (Ctrl+K)"
          >
            <Search className="h-[17px] w-[17px]" />
          </Button>
          <NudgeBell onAsk={onAsk} />
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              'h-10 w-10 transition-colors duration-200',
              voiceMode ? 'text-amber-400' : 'text-muted-foreground',
            )}
            onClick={onToggleVoice}
            aria-label={voiceMode ? 'Voice on - she speaks' : 'Voice off'}
          >
            {voiceMode ? <Volume2 className="h-[18px] w-[18px]" /> : <VolumeX className="h-[18px] w-[18px]" />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-10 w-10" aria-label="More">
                <MoreHorizontal className="h-[18px] w-[18px]" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56 rounded-xl border-white/10 bg-[#121215]">
              <DropdownMenuItem onClick={onNewTalk} className="gap-2.5 rounded-lg py-2.5">
                <MessageCircle className="h-4 w-4 text-amber-400" />
                Start a fresh talk
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onOpenHistory} className="gap-2.5 rounded-lg py-2.5">
                <Clock className="h-4 w-4 text-sky-400" />
                Your earlier talks
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onView('memory')} className="gap-2.5 rounded-lg py-2.5">
                <Brain className="h-4 w-4 text-muted-foreground" />
                Memory vault
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onView('builder')} className="gap-2.5 rounded-lg py-2.5">
                <Wrench className="h-4 w-4 text-amber-400" />
                Builder Mode
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onOpenSettings} className="gap-2.5 rounded-lg py-2.5">
                <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
                Settings
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* ---------------- desktop: collapsible rail + main ---------------- */}
      <div className="relative z-10 flex min-h-0 flex-1">
        <nav
          className={cn(
            'hidden shrink-0 flex-col border-r border-white/[0.08] bg-[#0d0d10]/85 py-4 backdrop-blur-xl transition-[width] duration-300 ease-out md:flex',
            collapsed ? 'w-[74px] items-center px-2' : 'w-[200px] px-3',
          )}
          aria-label="Her spaces"
        >
          {/* brand + collapse toggle */}
          <div className={cn('mb-3 flex items-center', collapsed ? 'flex-col gap-2' : 'justify-between px-1')}>
            <button
              type="button"
              onClick={() => onView('talk')}
              className="flex items-center gap-2.5 rounded-xl py-1 text-left transition-opacity duration-200 hover:opacity-90"
              aria-label="Aria - back to her"
            >
              <Orb size={collapsed ? 36 : 34} state={orbState} />
              {!collapsed && (
                <span className="min-w-0 overflow-hidden transition-all duration-200">
                  <span className="aria-masthead block text-[17px] leading-none text-[#f5f2eb]">JARVIS</span>
                  <span className="mt-0.5 block truncate text-[10px] text-amber-400/80">os online</span>
                </span>
              )}
            </button>
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleCollapsed}
              className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-white/[0.06] hover:text-[#f5f2eb]"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </Button>
          </div>

          {/* quick command palette trigger */}
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className={cn(
              'mb-3 flex items-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-xs text-muted-foreground transition-all duration-200 hover:border-amber-500/35 hover:bg-white/[0.05] hover:text-[#f5f2eb]',
              collapsed ? 'h-9 w-10 justify-center' : 'h-9 w-full justify-between px-2.5',
            )}
            title="Command palette (Ctrl+K)"
            aria-label="Open command palette"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
              {!collapsed && <span>Command</span>}
            </span>
            {!collapsed && (
              <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                ⌘K
              </kbd>
            )}
          </button>

          <span className="mb-3 h-px w-full bg-white/[0.06]" aria-hidden />

          {/* spaces */}
          <div className="flex w-full flex-col gap-1">
            {SPACES.map(({ key, label, short, icon: Icon }) => {
              const active = view === key
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onView(key)}
                  data-active={active}
                  aria-current={active ? 'page' : undefined}
                  title={collapsed ? label : undefined}
                  className={cn(
                    'group relative flex items-center rounded-xl transition-all duration-200 ease-out',
                    collapsed ? 'mx-auto h-11 w-11 justify-center' : 'h-10 w-full gap-3 px-3',
                    active
                      ? 'bg-amber-500/[0.13] text-amber-300 shadow-[inset_0_0_0_1px_rgba(245,158,11,0.22)]'
                      : 'text-[#a19e95] hover:bg-white/[0.05] hover:text-[#f5f2eb]',
                  )}
                >
                  {active && (
                    <span
                      className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-amber-400"
                      aria-hidden
                    />
                  )}
                  <Icon
                    className={cn('h-[18px] w-[18px] shrink-0 transition-transform duration-200 group-hover:scale-105')}
                    strokeWidth={1.8}
                  />
                  {!collapsed && (
                    <span className="truncate text-[13px] font-medium tracking-[0.01em]">{short}</span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="flex-1" />

          {/* quiet utilities */}
          <div
            className={cn(
              'flex gap-1 border-t border-white/[0.06] pt-3',
              collapsed ? 'flex-col items-center' : 'items-center justify-between',
            )}
          >
            <NudgeBell onAsk={onAsk} />
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'h-9 w-9 rounded-lg transition-colors duration-200',
                voiceMode ? 'text-amber-400 hover:bg-amber-500/10' : 'text-muted-foreground hover:text-[#f5f2eb]',
              )}
              onClick={onToggleVoice}
              aria-label={voiceMode ? 'Voice on - she speaks' : 'Voice off'}
              title={voiceMode ? 'Voice on - she speaks out loud' : 'Voice off'}
            >
              {voiceMode ? <Volume2 className="h-[17px] w-[17px]" strokeWidth={1.8} /> : <VolumeX className="h-[17px] w-[17px]" strokeWidth={1.8} />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-white/[0.05] hover:text-[#f5f2eb]"
              onClick={onOpenHistory}
              aria-label="Your earlier talks"
              title="Your earlier talks"
            >
              <Clock className="h-[17px] w-[17px]" strokeWidth={1.8} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-white/[0.05] hover:text-[#f5f2eb]"
              onClick={onOpenSettings}
              aria-label="Settings"
              title="Settings"
            >
              <SlidersHorizontal className="h-[17px] w-[17px]" strokeWidth={1.8} />
            </Button>
          </div>
        </nav>

        {/* ---------------- the space itself ---------------- */}
        <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">
          <main className="relative flex min-h-0 flex-1 flex-col transition-opacity duration-200 ease-out">
            {loading ? <ShellSkeleton /> : children}
          </main>

          {/* ---------------- desktop: the quiet floor ---------------- */}
          <footer className="hidden h-7 shrink-0 items-center justify-center gap-2 border-t border-white/[0.06] bg-[#0a0a0a]/80 px-4 text-[10.5px] text-muted-foreground/75 backdrop-blur-md md:flex">
            <Lock className="h-3 w-3 shrink-0 text-amber-400/70" strokeWidth={2} aria-hidden />
            {deviceConnected && (
              <span className="flex items-center gap-1 text-sky-400">
                <span>·</span>
                <span className="h-1.5 w-1.5 rounded-full bg-sky-400" aria-hidden />
                <span>laptop linked</span>
              </span>
            )}
          </footer>
        </div>
      </div>

      {/* ---------------- mobile: her spaces, thumb-reach ---------------- */}
      <nav
        className="relative z-10 grid shrink-0 grid-cols-6 border-t border-white/[0.08] bg-[#0a0a0a]/90 backdrop-blur-md md:hidden"
        aria-label="Her spaces"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {SPACES.map(({ key, short, icon: Icon }) => {
          const active = view === key
          return (
            <button
              key={key}
              type="button"
              onClick={() => onView(key)}
              data-active={active}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'mx-0.5 my-1.5 flex h-[50px] flex-col items-center justify-center gap-1 rounded-xl transition-all duration-200',
                active ? 'bg-amber-500/[0.14] text-amber-300' : 'text-muted-foreground hover:text-[#f5f2eb]',
              )}
            >
              <Icon className="h-[18px] w-[18px]" strokeWidth={1.8} />
              <span className="text-[9.5px] font-medium tracking-[0.02em]">{short}</span>
            </button>
          )
        })}
      </nav>

      {/* ---------------- Command Palette (Cmd/Ctrl + K) ---------------- */}
      <CommandDialog
        open={commandOpen}
        onOpenChange={setCommandOpen}
        title="Aria Command Palette"
        description="Jump to any space or run a quick action."
        className="border-white/10 bg-[#121215] text-[#f5f2eb]"
      >
        <CommandInput placeholder="Jump to a space, ask Aria, or toggle settings…" />
        <CommandList className="aria-scroll">
          <CommandEmpty>No matching command.</CommandEmpty>
          <CommandGroup heading="Spaces">
            {SPACES.map(({ key, label, hint, icon: Icon }) => (
              <CommandItem key={key} onSelect={() => runCommand(() => onView(key))}>
                <Icon className="h-4 w-4 text-amber-400" />
                <span>{label}</span>
                <span className="ml-2 text-xs text-muted-foreground">{hint}</span>
                {view === key && <CommandShortcut>Active</CommandShortcut>}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => runCommand(onNewTalk)}>
              <Plus className="h-4 w-4 text-amber-400" />
              <span>Start a fresh talk</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(onToggleVoice)}>
              {voiceMode ? <VolumeX className="h-4 w-4 text-sky-400" /> : <Volume2 className="h-4 w-4 text-amber-400" />}
              <span>{voiceMode ? 'Mute Aria voice' : 'Enable Aria voice'}</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(onOpenHistory)}>
              <Clock className="h-4 w-4 text-sky-400" />
              <span>Open earlier talks</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(onOpenSettings)}>
              <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
              <span>Open quick settings</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(toggleCollapsed)}>
              {collapsed ? <PanelLeftOpen className="h-4 w-4 text-sky-400" /> : <PanelLeftClose className="h-4 w-4 text-sky-400" />}
              <span>{collapsed ? 'Expand sidebar' : 'Collapse sidebar'}</span>
            </CommandItem>
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Ask Aria">
            <CommandItem onSelect={() => runCommand(() => onAsk('What does my day look like?'))}>
              <Sparkles className="h-4 w-4 text-amber-400" />
              <span>What does my day look like?</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => onAsk('Summarize my active tasks and research'))}>
              <Telescope className="h-4 w-4 text-sky-400" />
              <span>Summarize active tasks and research</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </div>
  )
}
