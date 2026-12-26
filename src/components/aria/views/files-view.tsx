'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Braces,
  ChevronRight,
  Download,
  EllipsisVertical,
  Eye,
  FileArchive,
  FileCode,
  FilePlus,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Image as ImageIcon,
  Music,
  Pencil,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Table as TableIcon,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { cn } from '@/lib/utils'
import type { FileEntryItem, View } from '../types'

interface Props {
  onNavigate?: (v: View) => void
}

interface PreviewState {
  entry: FileEntryItem
  loading: boolean
  content?: string
  binary?: boolean
  error?: string
}

type ConsoleLine = { id: number; kind: 'cmd' | 'out' | 'sys' | 'err'; text: string }

const DELETE_INTENT = 'Confirmed in Files workspace'

/* ------------------------------ helpers ------------------------------ */

function joinPath(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((p) => p != null && String(p).trim() !== '')
    .map((p) => String(p).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')
}

function formatBytes(n: number): string {
  if (!n || n <= 0) return '0 B'
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

function fmtDate(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
        ' ' +
        d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

async function postFiles(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return (await res.json().catch(() => null)) as Record<string, unknown> | null
  } catch {
    return null
  }
}

function entryIcon(entry: FileEntryItem) {
  if (entry.type === 'dir') return <Folder className="h-4 w-4 shrink-0 text-amber-500/90" />
  const cls = 'h-4 w-4 shrink-0 text-muted-foreground'
  switch (entry.ext) {
    case 'json':
      return <Braces className={cls} />
    case 'csv':
    case 'xls':
    case 'xlsx':
      return <TableIcon className={cls} />
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'svg':
    case 'heic':
      return <ImageIcon className={cls} />
    case 'zip':
    case 'rar':
    case '7z':
    case 'tar':
    case 'gz':
      return <FileArchive className={cls} />
    case 'js':
    case 'ts':
    case 'tsx':
    case 'jsx':
    case 'py':
    case 'sh':
    case 'sql':
    case 'html':
    case 'css':
      return <FileCode className={cls} />
    case 'mp3':
    case 'wav':
    case 'm4a':
    case 'flac':
    case 'ogg':
      return <Music className={cls} />
    case 'mp4':
    case 'mov':
    case 'avi':
    case 'mkv':
    case 'webm':
      return <Film className={cls} />
    default:
      return <FileText className={cls} />
  }
}

/* ------------------------------ component ------------------------------ */

export function FilesView({ onNavigate }: Props) {
  const { toast } = useToast()

  /* ----- files ----- */
  const [cwd, setCwd] = useState('')
  const [entries, setEntries] = useState<FileEntryItem[] | null>(null)
  const [usage, setUsage] = useState('')
  const [busy, setBusy] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [searching, setSearching] = useState(false)
  const [hits, setHits] = useState<FileEntryItem[] | null>(null)

  const [mkdirOpen, setMkdirOpen] = useState(false)
  const [mkdirPath, setMkdirPath] = useState('')
  const [newFileOpen, setNewFileOpen] = useState(false)
  const [newFilePath, setNewFilePath] = useState('')
  const [newFileContent, setNewFileContent] = useState('')
  const [renameEntry, setRenameEntry] = useState<FileEntryItem | null>(null)
  const [renameTo, setRenameTo] = useState('')
  const [moveEntry, setMoveEntry] = useState<FileEntryItem | null>(null)
  const [moveTo, setMoveTo] = useState('')
  const [deleteEntry, setDeleteEntry] = useState<FileEntryItem | null>(null)
  const [deleteWord, setDeleteWord] = useState('')
  const [preview, setPreview] = useState<PreviewState | null>(null)

  const loadDir = useCallback(async (p: string) => {
    setBusy(true)
    const json = await postFiles({ action: 'list', path: p || '.' })
    const raw: unknown = json?.entries
    if (Array.isArray(raw)) {
      setEntries(raw as FileEntryItem[])
      const u: unknown = json?.usage
      setUsage(typeof u === 'string' ? u : '')
    } else {
      setEntries([])
      setUsage('')
      if (json?.error) {
        toast({ title: 'Could not open that folder', description: String(json.error), variant: 'destructive' })
      }
    }
    setBusy(false)
  }, [toast])

  useEffect(() => {
    void loadDir(cwd)
  }, [cwd, loadDir])

  const goFolder = (entry: FileEntryItem) => {
    setHits(null)
    setSearchText('')
    setCwd(entry.path)
  }

  const openPreview = async (entry: FileEntryItem) => {
    setPreview({ entry, loading: true })
    const json = await postFiles({ action: 'read', path: entry.path })
    if (!json || json.ok !== true) {
      setPreview({ entry, loading: false, error: String(json?.error ?? 'Could not read that file.') })
      return
    }
    if (json.binary === true) {
      setPreview({ entry, loading: false, binary: true })
    } else {
      const c: unknown = json.content
      setPreview({ entry, loading: false, content: typeof c === 'string' ? c : '' })
    }
  }

  const download = (entry: FileEntryItem) => {
    const a = document.createElement('a')
    a.href = `/api/files?path=${encodeURIComponent(entry.path)}&download=1`
    a.download = entry.name
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  const runSearch = async () => {
    const q = searchText.trim()
    if (!q || searching) return
    setSearching(true)
    const json = await postFiles({ action: 'search', query: q })
    const raw: unknown = json?.hits
    setHits(Array.isArray(raw) ? (raw as FileEntryItem[]) : [])
    setSearching(false)
  }

  const clearSearch = () => {
    setHits(null)
    setSearchText('')
  }

  const openMkdir = () => {
    setMkdirPath(cwd ? `${cwd}/` : '')
    setMkdirOpen(true)
  }

  const doMkdir = async () => {
    const p = mkdirPath.trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (!p) return
    const json = await postFiles({ action: 'mkdir', path: p })
    if (json?.ok === true) {
      toast({ title: 'Folder created', description: p })
      setMkdirOpen(false)
      setMkdirPath('')
      await loadDir(cwd)
    } else {
      toast({ title: 'Could not create the folder', description: String(json?.error ?? 'Try a different name.'), variant: 'destructive' })
    }
  }

  const openNewFile = () => {
    setNewFilePath(cwd ? `${cwd}/` : '')
    setNewFileContent('')
    setNewFileOpen(true)
  }

  const doWrite = async () => {
    const p = newFilePath.trim().replace(/^\/+/, '')
    if (!p) return
    const json = await postFiles({ action: 'write', path: p, content: newFileContent })
    if (json?.ok === true) {
      const size = typeof json.size === 'string' ? ` (${json.size})` : ''
      toast({ title: 'File saved', description: `${p}${size}` })
      setNewFileOpen(false)
      setNewFilePath('')
      setNewFileContent('')
      await loadDir(cwd)
    } else {
      toast({ title: 'Could not save the file', description: String(json?.error ?? 'Check the path and try again.'), variant: 'destructive' })
    }
  }

  const openRename = (entry: FileEntryItem) => {
    setRenameEntry(entry)
    setRenameTo(entry.path)
  }

  const doRename = async () => {
    if (!renameEntry) return
    const to = renameTo.trim().replace(/^\/+/, '')
    if (!to || to === renameEntry.path) {
      setRenameEntry(null)
      return
    }
    const json = await postFiles({ action: 'rename', path: renameEntry.path, to })
    if (json?.ok === true) {
      toast({ title: 'Renamed', description: `${renameEntry.path} -> ${to}` })
      setRenameEntry(null)
      await loadDir(cwd)
    } else {
      toast({ title: 'Rename failed', description: String(json?.error ?? 'Try a different target path.'), variant: 'destructive' })
    }
  }

  const openMove = (entry: FileEntryItem) => {
    setMoveEntry(entry)
    setMoveTo(cwd)
  }

  const doMove = async () => {
    if (!moveEntry) return
    const target = moveTo.trim().replace(/^\/+|\/+$/g, '')
    if (target === moveEntry.path) {
      setMoveEntry(null)
      return
    }
    const to = joinPath(target, moveEntry.name)
    const json = await postFiles({ action: 'move', path: moveEntry.path, to })
    if (json?.ok === true) {
      toast({ title: 'Moved', description: `${moveEntry.path} -> ${to || 'workspace root'}` })
      setMoveEntry(null)
      await loadDir(cwd)
    } else {
      toast({ title: 'Move failed', description: String(json?.error ?? 'Try a different target folder.'), variant: 'destructive' })
    }
  }

  const doDelete = async () => {
    if (!deleteEntry) return
    const json = await postFiles({ action: 'delete', path: deleteEntry.path, intent: DELETE_INTENT })
    if (json?.ok === true) {
      toast({ title: 'Deleted', description: deleteEntry.path })
      setDeleteEntry(null)
      setDeleteWord('')
      await loadDir(cwd)
    } else {
      toast({ title: 'Delete failed', description: String(json?.error ?? 'The item was not deleted.'), variant: 'destructive' })
    }
  }

  const organize = async () => {
    if (busy) return
    setBusy(true)
    const json = await postFiles({ action: 'organize', path: cwd || '.' })
    setBusy(false)
    if (json?.ok === true) {
      const moved = Array.isArray(json.moved) ? json.moved.length : 0
      const created = Array.isArray(json.created) ? json.created.length : 0
      toast({
        title: 'Folder organized',
        description: `Moved ${moved} ${moved === 1 ? 'file' : 'files'} into ${created} ${created === 1 ? 'folder' : 'folders'}.`,
      })
      await loadDir(cwd)
    } else {
      toast({ title: 'Could not organize', description: String(json?.error ?? 'Nothing was moved.'), variant: 'destructive' })
    }
  }

  /* ----- terminal ----- */
  const [command, setCommand] = useState('')
  const [running, setRunning] = useState(false)
  const [pending, setPending] = useState<{ command: string; reason: string } | null>(null)
  const [history, setHistory] = useState<string[]>([])
  const [histIdx, setHistIdx] = useState(-1)
  const [lines, setLines] = useState<ConsoleLine[]>([
    {
      id: 0,
      kind: 'sys',
      text: 'Guarded terminal ready. Type a command below - read-only commands run instantly.',
    },
  ])
  const lineId = useRef(1)
  const consoleRef = useRef<HTMLDivElement>(null)

  const push = (kind: ConsoleLine['kind'], text: string) => {
    setLines((ls) => [...ls, { id: lineId.current++, kind, text }])
  }

  useEffect(() => {
    const el = consoleRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines, running])

  const exec = async (cmd: string, confirmed: boolean) => {
    setRunning(true)
    try {
      const body: Record<string, unknown> = { command: cmd }
      if (confirmed) body.confirm = true
      let json: Record<string, unknown> | null = null
      try {
        const res = await fetch('/api/terminal', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        json = (await res.json().catch(() => null)) as Record<string, unknown> | null
      } catch {
        json = null
      }
      if (!json || json.error) {
        push('err', String(json?.error ?? 'Terminal request failed - is the server reachable?'))
        return
      }
      if (json.verdict === 'blocked') {
        push('err', String(json.reason ?? 'Blocked by the safety guard.'))
        return
      }
      if (json.needsConfirmation === true) {
        setPending({ command: cmd, reason: String(json.reason ?? 'This command changes things and needs your OK.') })
        push('sys', 'This command needs your approval before it runs.')
        return
      }
      push('out', String(json.output ?? '(no output)'))
    } finally {
      setRunning(false)
    }
  }

  const submitCommand = async () => {
    const cmd = command.trim()
    if (!cmd || running) return
    setCommand('')
    setHistIdx(-1)
    setPending(null)
    push('cmd', cmd)
    setHistory((h) => [cmd, ...h.filter((c) => c !== cmd)].slice(0, 50))
    await exec(cmd, false)
  }

  const approvePending = async () => {
    if (!pending) return
    const cmd = pending.command
    setPending(null)
    push('sys', 'Approved by you - running it now.')
    await exec(cmd, true)
  }

  const cancelPending = () => {
    setPending(null)
    push('sys', 'Cancelled - the command was not run.')
  }

  const onCommandKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      void submitCommand()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.min(histIdx + 1, history.length - 1)
      if (next >= 0) {
        setHistIdx(next)
        setCommand(history[next])
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const next = histIdx - 1
      if (next < 0) {
        setHistIdx(-1)
        setCommand('')
      } else {
        setHistIdx(next)
        setCommand(history[next])
      }
    }
  }

  /* ----- shared ----- */
  const crumbs = cwd.split('/').filter(Boolean)
  const showingSearch = hits !== null
  const shown: FileEntryItem[] = showingSearch ? (hits ?? []) : (entries ?? [])

  const onHitOpen = (entry: FileEntryItem) => {
    if (entry.type === 'dir') goFolder(entry)
    else void openPreview(entry)
  }

  const renderRows = (list: FileEntryItem[], isSearch: boolean) => (
    <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/70 bg-background/40">
      {list.map((entry) => (
        <div key={entry.path} className="flex items-center gap-2 px-3 py-2.5 transition-colors hover:bg-accent/40 sm:gap-3">
          <button
            type="button"
            onClick={() => onHitOpen(entry)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left sm:gap-3"
            aria-label={entry.type === 'dir' ? `Open folder ${entry.name}` : `Preview ${entry.name}`}
          >
            {entryIcon(entry)}
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className={cn('truncate text-[13px]', entry.type === 'dir' ? 'font-medium' : 'font-normal')}>
                  {entry.name}
                </span>
                {isSearch && (
                  <span className="hidden truncate text-[10.5px] text-muted-foreground/70 sm:block">{entry.path}</span>
                )}
              </span>
              {entry.modifiedAt && (
                <span className="block text-[10.5px] text-muted-foreground">{fmtDate(entry.modifiedAt)}</span>
              )}
            </span>
            <span className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground sm:block">
              {entry.type === 'dir' ? 'folder' : formatBytes(entry.size)}
            </span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                aria-label={`Actions for ${entry.name}`}
              >
                <EllipsisVertical className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {entry.type === 'dir' ? (
                <DropdownMenuItem onClick={() => goFolder(entry)}>
                  <FolderOpen />
                  Open
                </DropdownMenuItem>
              ) : (
                <>
                  <DropdownMenuItem onClick={() => void openPreview(entry)}>
                    <Eye />
                    Preview
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => download(entry)}>
                    <Download />
                    Download
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => openRename(entry)}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => openMove(entry)}>
                <FolderInput />
                Move
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-red-600 focus:text-red-600 dark:text-red-400 dark:focus:text-red-400"
                onClick={() => {
                  setDeleteEntry(entry)
                  setDeleteWord('')
                }}
              >
                <Trash2 />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ))}
    </div>
  )

  return (
    <div className="aria-rise mx-auto w-full max-w-6xl space-y-4 p-4 pb-10 sm:p-6">
      <header>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight sm:text-2xl">
          <HardDrive className="h-5 w-5 text-rose-500" />
          Files
        </h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Your workspace - browse, edit and organize it, plus a guarded terminal for the machine hosting Aria.
        </p>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
        {/* ------------------------------ FILES ------------------------------ */}
        <Card className="border-border/70">
          <CardHeader className="space-y-2 pb-3">
            <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-[15px]">
              <span className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-rose-500" />
                Workspace files
              </span>
              <span className="flex items-center gap-2 text-[11px] font-normal text-muted-foreground">
                {usage && <span>{usage} in this folder</span>}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={() => void loadDir(cwd)}
                  aria-label="Refresh folder"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
                </Button>
              </span>
            </CardTitle>

            {/* breadcrumbs */}
            <div className="flex flex-wrap items-center gap-1 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  setHits(null)
                  setSearchText('')
                  setCwd('')
                }}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-2 py-1 font-medium transition-colors',
                  cwd === '' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                )}
              >
                <HardDrive className="h-3.5 w-3.5" />
                Workspace
              </button>
              {crumbs.map((c, i) => {
                const target = crumbs.slice(0, i + 1).join('/')
                const last = i === crumbs.length - 1
                return (
                  <span key={target} className="flex items-center gap-1">
                    <ChevronRight className="h-3 w-3 text-muted-foreground/50" />
                    {last ? (
                      <span className="rounded-lg bg-muted px-2 py-1 font-medium">{c}</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setHits(null)
                          setSearchText('')
                          setCwd(target)
                        }}
                        className="rounded-lg px-2 py-1 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                      >
                        {c}
                      </button>
                    )}
                  </span>
                )
              })}
            </div>
          </CardHeader>

          <CardContent className="space-y-3">
            {/* toolbar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
                    placeholder="Search every file in the workspace..."
                    className="h-9 rounded-xl bg-background/70 pl-8 text-[13px]"
                    aria-label="Search workspace files"
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0 rounded-xl gap-1.5"
                  onClick={() => void runSearch()}
                  disabled={searching || !searchText.trim()}
                >
                  {searching ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  Search
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="sm" className="h-9 rounded-xl gap-1.5" onClick={openMkdir}>
                  <FolderPlus className="h-3.5 w-3.5" />
                  New folder
                </Button>
                <Button variant="outline" size="sm" className="h-9 rounded-xl gap-1.5" onClick={openNewFile}>
                  <FilePlus className="h-3.5 w-3.5" />
                  New file
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-xl gap-1.5"
                  onClick={() => void organize()}
                  disabled={busy}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Organize
                </Button>
              </div>
            </div>

            {/* list / search results */}
            {showingSearch ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[12.5px] text-muted-foreground">
                    {shown.length} match{shown.length === 1 ? '' : 'es'} for &ldquo;{searchText.trim()}&rdquo; across the whole workspace.
                  </p>
                  <button
                    type="button"
                    onClick={clearSearch}
                    className="flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-300"
                  >
                    <X className="h-3 w-3" />
                    Clear search
                  </button>
                </div>
                {shown.length === 0 ? (
                  <div className="rounded-xl border border-dashed p-8 text-center text-[12.5px] text-muted-foreground">
                    No files or folders match that name.
                  </div>
                ) : (
                  renderRows(shown, true)
                )}
              </div>
            ) : entries === null ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-11 w-full rounded-xl" />
                ))}
              </div>
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Folder className="h-4 w-4" />
                </span>
                <p className="max-w-[300px] text-[12.5px] text-muted-foreground">
                  Empty folder - drop files here via New file or ask Aria to save research here.
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="outline" size="sm" className="h-8 rounded-lg" onClick={openNewFile}>
                    <FilePlus className="h-3.5 w-3.5" />
                    New file
                  </Button>
                  {onNavigate && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 rounded-lg text-muted-foreground"
                      onClick={() => onNavigate('chat')}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Ask Aria to save research here
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              renderRows(entries, false)
            )}
          </CardContent>
        </Card>

        {/* ----------------------------- TERMINAL ----------------------------- */}
        <Card className="border-border/70">
          <CardHeader className="space-y-0 pb-3">
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <TerminalIcon className="h-4 w-4 text-rose-500" />
              Guarded terminal
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              ref={consoleRef}
              className="aria-scroll max-h-[50vh] min-h-[180px] overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted/70 p-3 font-mono text-[12px] leading-relaxed"
            >
              {lines.map((l) => (
                <p
                  key={l.id}
                  className={cn(
                    'break-words',
                    l.kind === 'cmd' && 'text-rose-600 dark:text-rose-300',
                    l.kind === 'out' && 'text-muted-foreground',
                    l.kind === 'sys' && 'text-amber-600 dark:text-amber-300',
                    l.kind === 'err' && 'text-red-600 dark:text-red-400'
                  )}
                >
                  {l.kind === 'cmd' ? `$ ${l.text}` : l.text}
                </p>
              ))}
              {running && <p className="text-muted-foreground/60">running...</p>}
            </div>

            {pending && (
              <div className="space-y-2 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3">
                <p className="flex items-start gap-2 text-[12.5px] leading-snug text-amber-700 dark:text-amber-200">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  {pending.reason}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="max-w-full truncate rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] text-amber-700 dark:text-amber-200">
                    {pending.command}
                  </code>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" className="h-7 rounded-lg" disabled={running} onClick={() => void approvePending()}>
                      <Play className="h-3 w-3" />
                      Run it
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 rounded-lg" onClick={cancelPending}>
                      <X className="h-3 w-3" />
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="select-none font-mono text-[13px] text-rose-500">$</span>
              <Input
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                onKeyDown={onCommandKey}
                placeholder="e.g. ls storage/workspace | df -h | uname -a"
                className="h-9 flex-1 rounded-xl bg-background/70 font-mono text-[12.5px]"
                aria-label="Terminal command"
                spellCheck={false}
                autoComplete="off"
              />
              <Button
                size="icon"
                className="h-9 w-9 shrink-0 rounded-xl"
                onClick={() => void submitCommand()}
                disabled={running || !command.trim()}
                aria-label="Run command"
              >
                {running ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              </Button>
            </div>

            {history.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="flex items-center gap-1 text-[10.5px] uppercase tracking-widest text-muted-foreground/60">
                  <History className="h-3 w-3" />
                  Recent
                </span>
                {history.slice(0, 8).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCommand(c)}
                    className="max-w-[150px] truncate rounded-full border px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground transition-colors hover:border-rose-500/40 hover:text-foreground"
                    title={c}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}

            <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
              <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
              Guarded terminal - read-only commands run instantly; anything that changes things needs your OK;
              destructive commands are hard-blocked. Runs on the machine hosting Aria (your laptop when deployed
              locally).
            </p>
          </CardContent>
        </Card>
      </div>

      {/* --------------------------- new folder --------------------------- */}
      <Dialog open={mkdirOpen} onOpenChange={(o) => !o && setMkdirOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New folder</DialogTitle>
            <DialogDescription>
              Create a folder inside the workspace. Nest it with slashes, e.g. research/notes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="mkdir-path">Folder path</Label>
            <Input
              id="mkdir-path"
              value={mkdirPath}
              onChange={(e) => setMkdirPath(e.target.value)}
              placeholder="e.g. research/notes"
              className="h-10 rounded-xl font-mono text-[13px]"
              onKeyDown={(e) => e.key === 'Enter' && void doMkdir()}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-lg" onClick={() => setMkdirOpen(false)}>
              Cancel
            </Button>
            <Button className="rounded-lg" onClick={() => void doMkdir()} disabled={!mkdirPath.trim()}>
              <FolderPlus className="h-3.5 w-3.5" />
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --------------------------- new file --------------------------- */}
      <Dialog open={newFileOpen} onOpenChange={(o) => !o && setNewFileOpen(false)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New file</DialogTitle>
            <DialogDescription>
              Write a text file into the workspace - notes, markdown, anything. Saving over an existing path
              replaces it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="newfile-path">Path</Label>
              <Input
                id="newfile-path"
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="e.g. notes/idea.md"
                className="h-10 rounded-xl font-mono text-[13px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="newfile-content">Content</Label>
              <Textarea
                id="newfile-content"
                value={newFileContent}
                onChange={(e) => setNewFileContent(e.target.value)}
                rows={8}
                placeholder="Type or paste the file content..."
                className="rounded-xl font-mono text-[12.5px]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-lg" onClick={() => setNewFileOpen(false)}>
              Cancel
            </Button>
            <Button className="rounded-lg" onClick={() => void doWrite()} disabled={!newFilePath.trim()}>
              <FilePlus className="h-3.5 w-3.5" />
              Save file
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ----------------------------- rename ----------------------------- */}
      <Dialog open={renameEntry !== null} onOpenChange={(o) => !o && setRenameEntry(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename</DialogTitle>
            <DialogDescription>
              Edit the full workspace path. Slashes move it into a (new) subfolder.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="rename-to">New path</Label>
            <Input
              id="rename-to"
              value={renameTo}
              onChange={(e) => setRenameTo(e.target.value)}
              className="h-10 rounded-xl font-mono text-[13px]"
            />
            {renameEntry && (
              <p className="text-[11px] text-muted-foreground">
                from <code className="font-mono">{renameEntry.path}</code>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-lg" onClick={() => setRenameEntry(null)}>
              Cancel
            </Button>
            <Button className="rounded-lg" onClick={() => void doRename()} disabled={!renameTo.trim()}>
              <Pencil className="h-3.5 w-3.5" />
              Rename
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ------------------------------ move ------------------------------ */}
      <Dialog open={moveEntry !== null} onOpenChange={(o) => !o && setMoveEntry(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Move</DialogTitle>
            <DialogDescription>
              Move this item into a target folder (created if it does not exist yet).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="move-to">Target folder</Label>
            <Input
              id="move-to"
              value={moveTo}
              onChange={(e) => setMoveTo(e.target.value)}
              placeholder="e.g. Documents (empty = workspace root)"
              className="h-10 rounded-xl font-mono text-[13px]"
            />
            {moveEntry && (
              <p className="text-[11px] text-muted-foreground">
                <code className="font-mono">{moveEntry.path}</code> {'-> '}
                <code className="font-mono">{joinPath(moveTo, moveEntry.name) || 'workspace root'}</code>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-lg" onClick={() => setMoveEntry(null)}>
              Cancel
            </Button>
            <Button className="rounded-lg" onClick={() => void doMove()}>
              <FolderInput className="h-3.5 w-3.5" />
              Move here
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ----------------------------- delete ----------------------------- */}
      <AlertDialog open={deleteEntry !== null} onOpenChange={(o) => !o && setDeleteEntry(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this {deleteEntry?.type === 'dir' ? 'folder' : 'file'}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Aria never deletes autonomously - this is you deleting it. Confirm &lsquo;delete&rsquo; to
                  proceed.
                </p>
                <code className="block break-all rounded-lg bg-muted/70 px-2.5 py-1.5 font-mono text-[12px] text-muted-foreground">
                  {deleteEntry?.path}
                </code>
                {deleteEntry?.type === 'dir' && (
                  <p className="text-[11.5px] text-muted-foreground">Deleting a folder removes everything inside it.</p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="delete-confirm">Type &ldquo;delete&rdquo; to enable the button</Label>
            <Input
              id="delete-confirm"
              value={deleteWord}
              onChange={(e) => setDeleteWord(e.target.value)}
              placeholder="delete"
              className="h-10 rounded-xl font-mono text-[13px]"
              autoComplete="off"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-lg">Keep it</AlertDialogCancel>
            <Button
              variant="destructive"
              className="rounded-lg gap-1.5"
              disabled={deleteWord.trim().toLowerCase() !== 'delete'}
              onClick={() => void doDelete()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete permanently
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ----------------------------- preview ----------------------------- */}
      <Dialog open={preview !== null} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="border-b border-border/70 px-5 py-4">
            <DialogTitle className="flex items-center gap-2 break-all pr-6 font-mono text-[14px]">
              {preview && entryIcon(preview.entry)}
              {preview?.entry.name}
            </DialogTitle>
            <DialogDescription>
              {preview
                ? `${formatBytes(preview.entry.size)} - ${preview.entry.path}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1">
            {preview?.loading ? (
              <div className="space-y-2 px-5 py-4">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
              </div>
            ) : preview?.error ? (
              <p className="px-5 py-6 text-center text-[13px] text-red-600 dark:text-red-400">{preview.error}</p>
            ) : preview?.binary ? (
              <div className="flex flex-col items-center gap-3 px-5 py-8 text-center">
                <p className="text-[13px] text-muted-foreground">Binary file - preview unavailable.</p>
                <Button variant="outline" size="sm" className="h-8 rounded-lg gap-1.5" onClick={() => download(preview.entry)}>
                  <Download className="h-3.5 w-3.5" />
                  Download
                </Button>
              </div>
            ) : (
              <pre className="aria-scroll max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-words px-5 py-4 font-mono text-[12px] leading-relaxed text-muted-foreground">
                {preview?.content ?? ''}
              </pre>
            )}
          </div>
          {preview && !preview.loading && !preview.error && (
            <DialogFooter className="border-t border-border/70 px-5 py-3 sm:justify-between">
              <p className="hidden text-[11px] text-muted-foreground sm:block">
                Read-only preview - use New file or ask Aria to write changes.
              </p>
              <Button variant="outline" size="sm" className="h-8 rounded-lg gap-1.5" onClick={() => download(preview.entry)}>
                <Download className="h-3.5 w-3.5" />
                Download
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
