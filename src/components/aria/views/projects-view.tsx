'use client'

import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import {
  CalendarDays,
  Check,
  ChevronDown,
  Circle,
  Clock,
  FolderGit2,
  FolderPlus,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  User,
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
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
import type { ProjectItem, TodoItem, View } from '../types'

const PERSONAL = 'personal'

const PRIORITY_CLASS: Record<string, string> = {
  high: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
  medium: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  low: 'bg-muted text-muted-foreground',
}

const PROJECT_STATUS: Record<string, { label: string; dot: string }> = {
  active: { label: 'Active', dot: 'bg-emerald-500' },
  paused: { label: 'Paused', dot: 'bg-amber-500' },
  done: { label: 'Done', dot: 'bg-muted-foreground/50' },
}

type GroupKey = 'overdue' | 'today' | 'upcoming' | 'someday' | 'done'

const GROUP_META: Record<GroupKey, { label: string; hint: string; badge: string }> = {
  overdue: { label: 'Overdue', hint: 'past its date', badge: 'bg-red-500/15 text-red-600 dark:text-red-400' },
  today: { label: 'Today', hint: 'due today', badge: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
  upcoming: { label: 'Upcoming', hint: 'future dates', badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' },
  someday: { label: 'Someday', hint: 'no date set', badge: 'bg-muted text-muted-foreground' },
  done: { label: 'Done', hint: 'completed', badge: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' },
}

const nextStatus = (s: string) => (s === 'todo' ? 'doing' : s === 'doing' ? 'done' : 'todo')

function dayOf(iso: string): number {
  const d = new Date(iso)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function groupOf(t: TodoItem): GroupKey {
  if (t.status === 'done') return 'done'
  if (!t.dueAt) return 'someday'
  const today = dayOf(new Date().toISOString())
  const due = dayOf(t.dueAt)
  if (due < today) return 'overdue'
  if (due === today) return 'today'
  return 'upcoming'
}

function fmtDue(iso: string): string {
  const d = new Date(iso)
  const today = dayOf(new Date().toISOString())
  const due = dayOf(iso)
  if (due === today) return 'today'
  if (due === today + 86400000) return 'tomorrow'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const STATUS_ICON: Record<string, { icon: ComponentType<{ className?: string }>; className: string; label: string }> = {
  todo: { icon: Circle, className: 'text-muted-foreground/60', label: 'Not started - click to start' },
  doing: { icon: Loader2, className: 'animate-spin text-amber-500', label: 'In progress - click to finish' },
  done: { icon: Check, className: 'text-emerald-500', label: 'Done - click to reopen' },
}

/* ------------------------------------------------------------------ */

export function ProjectsView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [projects, setProjects] = useState<ProjectItem[] | null>(null)
  const [todos, setTodos] = useState<TodoItem[] | null>(null)
  const [selected, setSelected] = useState<string>(PERSONAL)
  const [doneOpen, setDoneOpen] = useState(false)
  const [showForm, setShowForm] = useState(true)

  // new project dialog
  const [projOpen, setProjOpen] = useState(false)
  const [projName, setProjName] = useState('')
  const [projDesc, setProjDesc] = useState('')
  const [projRepo, setProjRepo] = useState('')
  const [projBlueprint, setProjBlueprint] = useState('')
  const [projSaving, setProjSaving] = useState(false)
  const [deleteProjectTarget, setDeleteProjectTarget] = useState<ProjectItem | null>(null)

  // add todo form
  const [todoTitle, setTodoTitle] = useState('')
  const [todoPriority, setTodoPriority] = useState('medium')
  const [todoDue, setTodoDue] = useState('')
  const [todoProject, setTodoProject] = useState<string>(PERSONAL)
  const [todoSaving, setTodoSaving] = useState(false)

  const load = useCallback(async () => {
    const [p, t] = await Promise.all([
      fetch('/api/projects').catch(() => null),
      fetch('/api/todos').catch(() => null),
    ])
    const pdata = p ? await p.json().catch(() => null) : null
    const tdata = t ? await t.json().catch(() => null) : null
    setProjects(pdata?.projects ?? [])
    setTodos(tdata?.todos ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setTodoProject(selected)
  }, [selected])

  const visibleTodos = useMemo(() => {
    if (!todos) return []
    return todos.filter((t) => (selected === PERSONAL ? !t.projectId : t.projectId === selected))
  }, [todos, selected])

  const groups = useMemo(() => {
    const g: Record<GroupKey, TodoItem[]> = { overdue: [], today: [], upcoming: [], someday: [], done: [] }
    for (const t of visibleTodos) g[groupOf(t)].push(t)
    const byDue = (a: TodoItem, b: TodoItem) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999')
    g.overdue.sort(byDue)
    g.today.sort(byDue)
    g.upcoming.sort(byDue)
    return g
  }, [visibleTodos])

  const openCount = (projectId: string | null) =>
    (todos ?? []).filter((t) => t.projectId === projectId && t.status !== 'done').length

  const selectedProject = selected === PERSONAL ? null : projects?.find((p) => p.id === selected) ?? null

  /* ---------------- mutations ---------------- */

  const createProject = async () => {
    const name = projName.trim()
    if (!name || projSaving) return
    setProjSaving(true)
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          description: projDesc.trim() || undefined,
          repoPath: projRepo.trim() || undefined,
          blueprintPath: projBlueprint.trim() || undefined,
          isDefault: true,
        }),
      }).catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      if (res?.ok && data?.id) {
        setProjOpen(false)
        setProjName('')
        setProjDesc('')
        setProjRepo('')
        setProjBlueprint('')
        setSelected(String(data.id))
        toast({ title: 'Project created', description: `${name} is now Aria's active project.` })
        await load()
      } else {
        toast({ title: 'Could not create it', description: data?.error ?? 'Try again in a moment.' })
      }
    } finally {
      setProjSaving(false)
    }
  }

  const setProjectActive = async (project: ProjectItem) => {
    setProjects((prev) => (prev ? prev.map((p) => ({ ...p, isDefault: p.id === project.id })) : prev))
    await fetch('/api/projects', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: project.id, isDefault: true }),
    }).catch(() => null)
    toast({ title: 'Active project updated', description: `Aria will work on ${project.name}.` })
    await load()
  }

  const cycleMilestone = async (project: ProjectItem, milestoneId: string) => {
    const next = (project.milestones ?? []).map((m) =>
      m.id === milestoneId
        ? { ...m, status: (m.status === 'todo' ? 'in_progress' : m.status === 'in_progress' ? 'done' : 'todo') as 'todo' | 'in_progress' | 'done' }
        : m,
    )
    setProjects((prev) => (prev ? prev.map((p) => (p.id === project.id ? { ...p, milestones: next } : p)) : prev))
    await fetch('/api/projects', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: project.id, milestones: next }),
    }).catch(() => null)
  }

  const setProjectStatus = async (project: ProjectItem, status: string) => {
    setProjects((prev) => (prev ? prev.map((p) => (p.id === project.id ? { ...p, status } : p)) : prev))
    await fetch('/api/projects', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: project.id, status }),
    }).catch(() => null)
    await load()
  }

  const deleteProject = async (project: ProjectItem) => {
    setProjects((prev) => (prev ? prev.filter((p) => p.id !== project.id) : prev))
    if (selected === project.id) setSelected(PERSONAL)
    setDeleteProjectTarget(null)
    await fetch(`/api/projects?id=${encodeURIComponent(project.id)}`, { method: 'DELETE' }).catch(() => null)
    toast({ title: 'Project deleted', description: `${project.name} and its todos are gone.` })
    await load()
  }

  const addTodo = async () => {
    const title = todoTitle.trim()
    if (!title || todoSaving) return
    setTodoSaving(true)
    try {
      const res = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title,
          priority: todoPriority,
          dueAt: todoDue || undefined,
          projectId: todoProject === PERSONAL ? undefined : todoProject,
        }),
      }).catch(() => null)
      if (res?.ok) {
        setTodoTitle('')
        setTodoDue('')
        toast({ title: 'Todo added', description: todoDue ? `Due ${fmtDue(todoDue)}` : 'No date - it lands in Someday.' })
        await load()
      } else {
        toast({ title: 'Could not add that todo', description: 'Try again in a moment.' })
      }
    } finally {
      setTodoSaving(false)
    }
  }

  const cycleTodo = async (todo: TodoItem) => {
    const status = nextStatus(todo.status)
    setTodos((prev) => (prev ? prev.map((t) => (t.id === todo.id ? { ...t, status } : t)) : prev))
    await fetch('/api/todos', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: todo.id, status }),
    }).catch(() => null)
    if (status === 'done') toast({ title: 'Done', description: todo.title })
  }

  const deleteTodo = async (todo: TodoItem) => {
    setTodos((prev) => (prev ? prev.filter((t) => t.id !== todo.id) : prev))
    await fetch(`/api/todos?id=${encodeURIComponent(todo.id)}`, { method: 'DELETE' }).catch(() => null)
    toast({ title: 'Todo deleted', description: todo.title })
  }

  const loading = projects === null || todos === null

  /* ---------------- render ---------------- */

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
            <FolderGit2 className="h-6 w-6 shrink-0 text-rose-500" />
            Projects & planner
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your work split into projects, plus a daily planner for everything else.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-1.5 rounded-xl" onClick={() => void load()} aria-label="Refresh projects">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button size="sm" className="gap-1.5 rounded-xl" onClick={() => setProjOpen(true)}>
            <FolderPlus className="h-3.5 w-3.5" />
            New project
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[250px_1fr]">
        {/* left - project list */}
        <Card className="border-border/70 bg-card/60 self-start">
          <CardHeader className="pb-2 pt-3">
            <CardTitle className="text-[13px] font-medium text-muted-foreground">Workspaces</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {loading ? (
              <>
                <Skeleton className="h-10 rounded-xl" />
                <Skeleton className="h-10 rounded-xl" />
                <Skeleton className="h-10 rounded-xl" />
              </>
            ) : (
              <>
                <ProjectButton
                  active={selected === PERSONAL}
                  icon={<User className="h-4 w-4" />}
                  name="Personal"
                  count={openCount(null)}
                  onClick={() => setSelected(PERSONAL)}
                />
                {(projects ?? []).map((p) => (
                  <ProjectButton
                    key={p.id}
                    active={selected === p.id}
                    icon={
                      <span
                        className={cn('h-2.5 w-2.5 rounded-full', (PROJECT_STATUS[p.status] ?? PROJECT_STATUS.active).dot)}
                        aria-hidden
                      />
                    }
                    name={p.name}
                    count={openCount(p.id)}
                    onClick={() => setSelected(p.id)}
                  />
                ))}
                {(projects ?? []).length === 0 && (
                  <p className="rounded-xl border border-dashed px-3 py-3 text-center text-[12px] text-muted-foreground">
                    No projects yet - create one to group your todos.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* right - planner */}
        <div className="min-w-0 space-y-4">
          {/* selected project header */}
          {loading ? (
            <Skeleton className="h-24 rounded-2xl" />
          ) : selectedProject ? (
            <Card className="border-border/70 bg-card/60">
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-[17px] font-semibold">{selectedProject.name}</h2>
                    {selectedProject.description && (
                      <p className="mt-0.5 line-clamp-2 text-[12.5px] text-muted-foreground">
                        {selectedProject.description}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {selectedProject.isDefault ? (
                      <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/15 text-[10.5px] text-emerald-500">
                        Active for Aria
                      </Badge>
                    ) : (
                      <Button variant="outline" size="sm" className="h-8 rounded-lg text-xs" onClick={() => void setProjectActive(selectedProject)}>
                        Set Active
                      </Button>
                    )}
                    <Select value={selectedProject.status} onValueChange={(v) => void setProjectStatus(selectedProject, v)}>
                      <SelectTrigger className="h-8 w-[110px] rounded-lg text-xs" aria-label="Project status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="paused">Paused</SelectItem>
                        <SelectItem value="done">Done</SelectItem>
                      </SelectContent>
                    </Select>
                    <AlertDialog
                      open={deleteProjectTarget?.id === selectedProject.id}
                      onOpenChange={(o) => setDeleteProjectTarget(o ? selectedProject : null)}
                    >
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-red-500"
                          aria-label={`Delete ${selectedProject.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete {selectedProject.name}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            Its todos go with it. This cannot be undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Keep it</AlertDialogCancel>
                          <AlertDialogAction
                            className="bg-red-600 text-white hover:bg-red-600/90"
                            onClick={() => void deleteProject(selectedProject)}
                          >
                            Delete project
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                  <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                    {visibleTodos.filter((t) => t.status !== 'done').length} open
                  </Badge>
                  <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                    {groups.overdue.length} overdue
                  </Badge>
                  <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
                    created {new Date(selectedProject.createdAt).toLocaleDateString()}
                  </Badge>
                </div>
                {(selectedProject.repoPath || selectedProject.stack || selectedProject.blueprintPath) && (
                  <div className="space-y-1 rounded-xl border border-border/50 bg-background/40 px-3 py-2 text-[11.5px] text-muted-foreground">
                    {selectedProject.repoPath && (
                      <p className="truncate font-mono text-[11px]">
                        <span className="font-sans font-medium text-foreground/80">Repo:</span> {selectedProject.repoPath}
                      </p>
                    )}
                    {selectedProject.stack && (
                      <p className="truncate">
                        <span className="font-medium text-foreground/80">Stack:</span> {selectedProject.stack}
                      </p>
                    )}
                    {selectedProject.blueprintPath && (
                      <p className="truncate font-mono text-[11px]">
                        <span className="font-sans font-medium text-foreground/80">Blueprint:</span> {selectedProject.blueprintPath}
                      </p>
                    )}
                  </div>
                )}
                {(selectedProject.milestones?.length ?? 0) > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Milestones ({selectedProject.milestones!.filter((m) => m.status === 'done').length}/{selectedProject.milestones!.length})
                    </p>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {selectedProject.milestones!.map((m) => {
                        const iconMeta = STATUS_ICON[m.status === 'in_progress' ? 'doing' : m.status] ?? STATUS_ICON.todo
                        const MIcon = iconMeta.icon
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => void cycleMilestone(selectedProject, m.id)}
                            className="flex items-center gap-2 rounded-lg border border-border/50 bg-background/40 px-2.5 py-1.5 text-left text-[12px] transition-colors hover:border-rose-500/30"
                          >
                            <MIcon className={cn('h-3.5 w-3.5 shrink-0', iconMeta.className)} />
                            <span className="font-mono text-[10.5px] font-semibold text-foreground/80">{m.id}</span>
                            <span className={cn('min-w-0 flex-1 truncate', m.status === 'done' && 'line-through text-muted-foreground')}>
                              {m.title}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card className="border-border/70 bg-card/60">
              <CardContent className="flex flex-wrap items-center gap-3 p-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-500/15 text-rose-500">
                  <User className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[17px] font-semibold">Personal</h2>
                  <p className="text-[12.5px] text-muted-foreground">
                    Todos without a project live here - your day-to-day planner.
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {/* ask aria + add todo */}
          <Card className="border-border/70 bg-card/60">
            <CardContent className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 text-[13px] font-semibold">
                  <CalendarDays className="h-4 w-4 text-rose-500" />
                  Daily planner
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5 rounded-xl"
                    onClick={() => onNavigate?.('chat')}
                  >
                    <MessageSquare className="h-3.5 w-3.5" />
                    Ask Aria to plan my day
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground" onClick={() => setShowForm((v) => !v)}>
                    {showForm ? 'Hide form' : 'Add todo'}
                  </Button>
                </div>
              </div>

              {showForm && (
                <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                  <div className="grid gap-2 sm:grid-cols-[1fr_130px_150px]">
                    <Input
                      value={todoTitle}
                      onChange={(e) => setTodoTitle(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && void addTodo()}
                      placeholder="What needs doing?"
                      maxLength={160}
                      className="h-9 rounded-xl bg-background/70"
                      aria-label="Todo title"
                    />
                    <Select value={todoPriority} onValueChange={setTodoPriority}>
                      <SelectTrigger className="h-9 rounded-xl bg-background/70" aria-label="Priority">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="low">Low</SelectItem>
                        <SelectItem value="medium">Medium</SelectItem>
                        <SelectItem value="high">High</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      type="date"
                      value={todoDue}
                      onChange={(e) => setTodoDue(e.target.value)}
                      className="h-9 rounded-xl bg-background/70"
                      aria-label="Due date"
                    />
                  </div>
                  <div className="flex gap-2">
                    <Select value={todoProject} onValueChange={setTodoProject}>
                      <SelectTrigger className="h-9 w-[150px] rounded-xl bg-background/70" aria-label="Project">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={PERSONAL}>Personal</SelectItem>
                        {(projects ?? []).map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button className="h-9 gap-1.5 rounded-xl" disabled={!todoTitle.trim() || todoSaving} onClick={() => void addTodo()}>
                      {todoSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                      Add
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* groups */}
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-20 rounded-2xl" />
              <Skeleton className="h-20 rounded-2xl" />
            </div>
          ) : visibleTodos.length === 0 ? (
            <Card className="border-border/70 border-dashed bg-card/40">
              <CardContent className="flex flex-col items-center gap-2.5 py-10 text-center">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
                  <CalendarDays className="h-5 w-5" />
                </span>
                <p className="max-w-[340px] text-[13px] text-muted-foreground">
                  Nothing here yet - add a todo above, or ask Aria to plan your day and she will fill this in from
                  your real work.
                </p>
                <Button variant="outline" size="sm" className="h-7 rounded-lg text-xs" onClick={() => onNavigate?.('chat')}>
                  Ask Aria
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {(['overdue', 'today', 'upcoming', 'someday'] as const).map((key) => {
                const items = groups[key]
                if (items.length === 0) return null
                return (
                  <section key={key} className="rounded-2xl border border-border/70 bg-card/40 p-3">
                    <div className="mb-2 flex items-center gap-2 px-1">
                      <h3 className="text-[12.5px] font-semibold">{GROUP_META[key].label}</h3>
                      <Badge variant="outline" className={cn('border-0 text-[10px]', GROUP_META[key].badge)}>
                        {items.length}
                      </Badge>
                      <span className="text-[10.5px] text-muted-foreground">{GROUP_META[key].hint}</span>
                    </div>
                    <div className="space-y-1.5">
                      {items.map((t) => (
                        <TodoRow
                          key={t.id}
                          todo={t}
                          showProject={selected === PERSONAL}
                          onCycle={() => void cycleTodo(t)}
                          onDelete={() => void deleteTodo(t)}
                        />
                      ))}
                    </div>
                  </section>
                )
              })}
              {groups.done.length > 0 && (
                <section className="rounded-2xl border border-border/70 bg-card/40 p-3">
                  <button
                    type="button"
                    onClick={() => setDoneOpen((v) => !v)}
                    className="flex w-full items-center gap-2 px-1 text-left"
                    aria-expanded={doneOpen}
                  >
                    <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform', !doneOpen && '-rotate-90')} />
                    <h3 className="text-[12.5px] font-semibold">Done</h3>
                    <Badge variant="outline" className="border-0 bg-emerald-500/15 text-[10px] text-emerald-600 dark:text-emerald-400">
                      {groups.done.length}
                    </Badge>
                    <span className="text-[10.5px] text-muted-foreground">{doneOpen ? 'hide completed' : 'show completed'}</span>
                  </button>
                  {doneOpen && (
                    <div className="mt-2 space-y-1.5">
                      {groups.done.map((t) => (
                        <TodoRow
                          key={t.id}
                          todo={t}
                          showProject={selected === PERSONAL}
                          onCycle={() => void cycleTodo(t)}
                          onDelete={() => void deleteTodo(t)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {/* new project dialog */}
      <Dialog open={projOpen} onOpenChange={setProjOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="space-y-2">
              <Label>Name</Label>
              <Input
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void createProject()}
                placeholder="e.g. Aria launch, Client portal, Thesis"
                maxLength={120}
              />
            </div>
            <div className="space-y-2">
              <Label>
                Description <span className="text-muted-foreground/60">(optional)</span>
              </Label>
              <Input
                value={projDesc}
                onChange={(e) => setProjDesc(e.target.value)}
                placeholder="What is this project about?"
                maxLength={1000}
              />
            </div>
            <div className="space-y-2">
              <Label>
                Repo folder path <span className="text-muted-foreground/60">(for Aria Co-Pilot)</span>
              </Label>
              <Input
                value={projRepo}
                onChange={(e) => setProjRepo(e.target.value)}
                placeholder="e.g. D:\Projects\gnanova-os"
                maxLength={400}
              />
            </div>
            <div className="space-y-2">
              <Label>
                Blueprint file (.docx / .md) <span className="text-muted-foreground/60">(optional)</span>
              </Label>
              <Input
                value={projBlueprint}
                onChange={(e) => setProjBlueprint(e.target.value)}
                placeholder="e.g. D:\...\Blueprint.docx"
                maxLength={500}
              />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => void createProject()} disabled={!projName.trim() || projSaving} className="gap-1.5">
              {projSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create project
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/* ------------------------------------------------------------------ */

function ProjectButton(props: { active: boolean; icon: ReactNode; name: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      className={cn(
        'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
        props.active
          ? 'border-rose-500/40 bg-rose-500/10 text-foreground'
          : 'border-transparent hover:border-border/60 hover:bg-accent/40'
      )}
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center">{props.icon}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{props.name}</span>
      {props.count > 0 && (
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
          {props.count}
        </span>
      )}
    </button>
  )
}

function TodoRow(props: { todo: TodoItem; showProject: boolean; onCycle: () => void; onDelete: () => void }) {
  const { todo } = props
  const statusMeta = STATUS_ICON[todo.status] ?? STATUS_ICON.todo
  const StatusIcon = statusMeta.icon
  const overdue = todo.status !== 'done' && todo.dueAt && dayOf(todo.dueAt) < dayOf(new Date().toISOString())
  return (
    <div className="group flex items-center gap-2.5 rounded-xl border border-border/60 bg-background/40 px-3 py-2.5 transition-colors hover:border-rose-500/30">
      <button
        type="button"
        onClick={props.onCycle}
        aria-label={`${statusMeta.label}: ${todo.title}`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent"
      >
        <StatusIcon className={cn('h-4 w-4', statusMeta.className)} />
      </button>
      <div className="min-w-0 flex-1">
        <p className={cn('truncate text-[13px] font-medium', todo.status === 'done' && 'line-through text-muted-foreground')}>
          {todo.title}
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
          <Badge variant="outline" className={cn('border-0 px-1.5 text-[9.5px]', PRIORITY_CLASS[todo.priority] ?? PRIORITY_CLASS.low)}>
            {todo.priority}
          </Badge>
          {todo.dueAt && (
            <span className={cn('flex items-center gap-1', overdue && 'font-medium text-red-600 dark:text-red-400')}>
              <Clock className="h-3 w-3" />
              {fmtDue(todo.dueAt)}
            </span>
          )}
          {props.showProject && todo.projectName && (
            <span className="flex items-center gap-1">
              <FolderGit2 className="h-3 w-3" />
              {todo.projectName}
            </span>
          )}
          {todo.status === 'doing' && <span className="text-amber-600 dark:text-amber-400">in progress</span>}
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 shrink-0 text-muted-foreground opacity-100 hover:text-red-500 sm:opacity-0 sm:group-hover:opacity-100"
        onClick={props.onDelete}
        aria-label={`Delete ${todo.title}`}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
