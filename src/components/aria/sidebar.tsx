'use client'

import {
  BarChart3,
  Bot,
  FileText,
  FolderOpen,
  GraduationCap,
  Home,
  Laptop,
  Library,
  ListTodo,
  MessageCircle,
  Moon,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  Users,
  Workflow,
  Zap,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useTheme } from 'next-themes'
import { cn } from '@/lib/utils'
import { Orb } from './orb'
import type { ConversationSummary, View } from './types'

interface NavItem {
  view: View
  label: string
  icon: React.ComponentType<{ className?: string }>
}

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Core',
    items: [
      { view: 'home', label: 'Home', icon: Home },
      { view: 'chat', label: 'AI Assistant', icon: MessageCircle },
    ],
  },
  {
    label: 'Business',
    items: [
      { view: 'research', label: 'Research', icon: Zap },
      { view: 'crm', label: 'Clients & CRM', icon: Users },
      { view: 'outreach', label: 'Outreach', icon: Send },
    ],
  },
  {
    label: 'Work',
    items: [
      { view: 'projects', label: 'Projects', icon: FolderOpen },
      { view: 'learning', label: 'Learning', icon: GraduationCap },
      { view: 'knowledge', label: 'Knowledge', icon: Library },
      { view: 'tasks', label: 'Tasks', icon: ListTodo },
      { view: 'files', label: 'Files', icon: FileText },
    ],
  },
  {
    label: 'System',
    items: [
      { view: 'automations', label: 'Automations', icon: Workflow },
      { view: 'verification', label: 'Verification', icon: ShieldCheck },
      { view: 'integrations', label: 'Integrations', icon: Bot },
      { view: 'analytics', label: 'Analytics', icon: BarChart3 },
      { view: 'settings', label: 'Settings', icon: Settings },
    ],
  },
]

interface Props {
  view: View
  onNavigate: (view: View) => void
  conversations: ConversationSummary[]
  conversationId: string | null
  onSelectConversation: (id: string) => void
  onNewChat: () => void
  onDeleteConversation: (id: string) => void
  deviceConnected: boolean
  userName: string
  onOpenSettings: () => void
}

export function SidebarContent({
  view,
  onNavigate,
  conversations,
  conversationId,
  onSelectConversation,
  onNewChat,
  onDeleteConversation,
  deviceConnected,
  userName,
  onOpenSettings,
}: Props) {
  const { theme, setTheme } = useTheme()

  return (
    <div className="flex h-full flex-col">
      {/* brand */}
      <button
        type="button"
        className="flex items-center gap-3 px-4 pt-5 pb-4 text-left"
        onClick={() => onNavigate('home')}
      >
        <Orb size={38} />
        <div className="min-w-0">
          <p className="text-[17px] font-semibold leading-tight tracking-tight">
            Aria<span className="aria-gradient-text"> OS</span>
          </p>
          <p className="truncate text-[11px] text-muted-foreground">
            {userName ? `yours, ${userName}` : 'your personal AI operating system'}
          </p>
        </div>
      </button>

      {/* new chat */}
      <div className="px-3">
        <Button
          onClick={onNewChat}
          variant="outline"
          className="h-9 w-full justify-start gap-2 rounded-xl border-rose-500/30 text-[13px] hover:border-rose-500/60 hover:bg-rose-500/10"
        >
          <Plus className="h-4 w-4 text-rose-500" />
          New chat
        </Button>
      </div>

      {/* nav */}
      <nav className="mt-3 px-3" aria-label="Main navigation">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="mb-1">
            <p className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">
              {group.label}
            </p>
            <div className="space-y-0.5">
              {group.items.map(({ view: v, label, icon: Icon }) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => onNavigate(v)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13px] font-medium transition-colors',
                    view === v
                      ? 'bg-rose-500/15 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {label}
                  {v === 'integrations' && (
                    <span
                      className={cn(
                        'ml-auto flex items-center gap-1 text-[10px] font-semibold',
                        deviceConnected ? 'text-emerald-500' : 'text-muted-foreground/70'
                      )}
                    >
                      <Laptop className="h-3 w-3" />
                      {deviceConnected ? 'live' : ''}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* conversations */}
      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <p className="px-4 pb-1.5 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/70">
          Recent chats
        </p>
        <ScrollArea className="aria-scroll min-h-0 flex-1">
          <div className="space-y-0.5 px-3 pb-2">
            {conversations.length === 0 && (
              <p className="px-1 py-2 text-xs text-muted-foreground">No conversations yet.</p>
            )}
            {conversations.map((c) => (
              <div
                key={c.id}
                className={cn(
                  'group flex items-center gap-1 rounded-xl pr-1 transition-colors',
                  conversationId === c.id ? 'bg-rose-500/10' : 'hover:bg-accent/60'
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelectConversation(c.id)}
                  className="flex-1 truncate py-2 pl-3 pr-1 text-left text-[13px] text-muted-foreground group-hover:text-foreground"
                >
                  <span className="block truncate">{c.title}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteConversation(c.id)}
                  className="hidden h-7 w-7 shrink-0 rounded-lg text-muted-foreground/60 hover:text-red-500 group-hover:block"
                  aria-label={`Delete ${c.title}`}
                >
                  <Trash2 className="mx-auto h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </ScrollArea>
      </div>

      {/* footer controls */}
      <div className="flex items-center gap-1 border-t px-3 py-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={onOpenSettings}
          className="h-8 gap-2 text-[13px] text-muted-foreground"
        >
          <Settings className="h-4 w-4" />
          Settings
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto h-8 w-8 text-muted-foreground"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label="Toggle theme"
        >
          <Sun className="h-4 w-4 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
          <Moon className="absolute h-4 w-4 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
        </Button>
      </div>
    </div>
  )
}

export function Sidebar(props: Props) {
  return (
    <aside className="hidden w-64 shrink-0 border-r bg-sidebar md:flex md:flex-col">
      <SidebarContent {...props} />
    </aside>
  )
}
