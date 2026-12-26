'use client'

import { useCallback, useEffect, useState } from 'react'
import { Download, FileText, RefreshCw, Trash2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import type { ReportItem } from '../types'

export function ReportsView() {
  const [reports, setReports] = useState<ReportItem[] | null>(null)
  const [active, setActive] = useState<ReportItem | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/reports').catch(() => null)
    const data = res ? await res.json().catch(() => ({ reports: [] })) : { reports: [] }
    setReports(data.reports ?? [])
  }, [])

  useEffect(() => {
    let alive = true
    fetch('/api/reports')
      .then((r) => r.json())
      .then((d) => {
        if (alive) setReports(d.reports ?? [])
      })
      .catch(() => {
        if (alive) setReports([])
      })
    return () => {
      alive = false
    }
  }, [])

  const remove = async (id: string) => {
    setReports((prev) => (prev ? prev.filter((r) => r.id !== id) : prev))
    if (active?.id === id) setActive(null)
    await fetch(`/api/reports?id=${id}`, { method: 'DELETE' })
  }

  const download = (r: ReportItem) => {
    const blob = new Blob([r.content], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${r.title.replace(/[^\w\d-]+/g, '_').slice(0, 60)}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <FileText className="h-5 w-5 text-rose-500" />
            Reports & drafts
          </h2>
          <p className="text-sm text-muted-foreground">Research summaries, email drafts and anything she wrote for you.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} className="gap-1.5">
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>

      {reports === null ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-20 rounded-2xl" />
          ))}
        </div>
      ) : reports.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          Nothing yet. Research tasks end with a saved report here.
        </div>
      ) : (
        <div className="space-y-2.5">
          {reports.map((r) => (
            <div key={r.id} className="group flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-md">
              <FileText className="h-5 w-5 shrink-0 text-rose-500/80" />
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setActive(r)}>
                <p className="truncate text-sm font-medium">{r.title}</p>
                <p className="text-xs text-muted-foreground">
                  {r.content.split(/\s+/).length} words - {new Date(r.createdAt).toLocaleDateString()}
                </p>
              </button>
              <div className="hidden shrink-0 gap-1 group-hover:flex">
                <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => download(r)} aria-label={`Download ${r.title}`}>
                  <Download className="h-4 w-4" />
                </Button>
                <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-red-500" onClick={() => void remove(r.id)} aria-label={`Delete ${r.title}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={!!active} onOpenChange={(o) => !o && setActive(null)}>
        <DialogContent className="aria-scroll max-h-[80vh] max-w-2xl overflow-y-auto">
          {active && (
            <>
              <DialogHeader>
                <DialogTitle className="pr-8">{active.title}</DialogTitle>
              </DialogHeader>
              <div className="aria-md text-sm text-card-foreground">
                <ReactMarkdown
                  components={{
                    a: ({ href, children }) => (
                      <a href={href} target="_blank" rel="noreferrer noopener">
                        {children}
                      </a>
                    ),
                  }}
                >
                  {active.content}
                </ReactMarkdown>
              </div>
              <div className="mt-2 flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => download(active)} className="gap-1.5">
                  <Download className="h-3.5 w-3.5" />
                  Download
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
