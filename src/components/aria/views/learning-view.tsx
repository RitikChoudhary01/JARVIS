'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  BookOpenCheck,
  ChevronDown,
  Circle,
  GraduationCap,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Trophy,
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import type { LessonItem, LearningTopicItem, QuizQuestion, View } from '../types'

const EXAMPLES = [
  'Python',
  'AI Agents',
  'n8n',
  'Voice AI',
  'APIs',
  'Sales',
  'Marketing',
  'Entrepreneurship',
  'Machine Learning',
  'Software Development',
]

const LEVEL_CLASS: Record<string, string> = {
  beginner: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  intermediate: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
  advanced: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
}

/* ------------------------------------------------------------------ */
/* Minimal markdown renderer (no library): #/##/###, **, *, `, lists  */
/* ------------------------------------------------------------------ */

const INLINE_RE = /\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = new RegExp(INLINE_RE.source, 'g')
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1] !== undefined) {
      out.push(
        <strong key={`${keyPrefix}-b-${m.index}`} className="font-semibold text-foreground">
          {m[1]}
        </strong>
      )
    } else if (m[2] !== undefined) {
      out.push(
        <em key={`${keyPrefix}-i-${m.index}`} className="italic">
          {m[2]}
        </em>
      )
    } else {
      out.push(
        <code key={`${keyPrefix}-c-${m.index}`} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[12px]">
          {m[3]}
        </code>
      )
    }
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function MarkdownLite({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let k = 0
  while (i < lines.length) {
    const t = lines[i].trim()
    if (!t) {
      i++
      continue
    }
    if (t.startsWith('```')) {
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i])
        i++
      }
      i++
      blocks.push(
        <pre
          key={`k${k++}`}
          className="aria-scroll overflow-x-auto rounded-xl bg-muted px-3 py-2.5 font-mono text-[12px] leading-relaxed"
        >
          {code.join('\n')}
        </pre>
      )
      continue
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(t)
    if (h) {
      const depth = h[1].length
      blocks.push(
        <p
          key={`k${k++}`}
          className={cn(
            'pt-1 font-semibold text-foreground',
            depth === 1 ? 'text-lg' : depth === 2 ? 'text-[15px]' : 'text-sm'
          )}
        >
          {renderInline(h[2], `h${k}`)}
        </p>
      )
      i++
      continue
    }
    if (/^[-*]\s+/.test(t)) {
      const items: string[] = []
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''))
        i++
      }
      blocks.push(
        <ul key={`k${k++}`} className="list-disc space-y-1 pl-5">
          {items.map((it, j) => (
            <li key={j} className="text-[13.5px] leading-relaxed">
              {renderInline(it, `li${k}-${j}`)}
            </li>
          ))}
        </ul>
      )
      continue
    }
    if (/^\d+[.)]\s+/.test(t)) {
      const items: string[] = []
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''))
        i++
      }
      blocks.push(
        <ol key={`k${k++}`} className="list-decimal space-y-1 pl-5">
          {items.map((it, j) => (
            <li key={j} className="text-[13.5px] leading-relaxed">
              {renderInline(it, `ol${k}-${j}`)}
            </li>
          ))}
        </ol>
      )
      continue
    }
    blocks.push(
      <p key={`k${k++}`} className="text-[13.5px] leading-relaxed">
        {renderInline(t, `p${k}`)}
      </p>
    )
    i++
  }
  return <div className="space-y-2.5 text-muted-foreground">{blocks}</div>
}

function parseQuiz(lesson: LessonItem): QuizQuestion[] {
  if (!lesson.quiz) return []
  try {
    const parsed = JSON.parse(lesson.quiz)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (q): q is QuizQuestion =>
        q && typeof q.question === 'string' && Array.isArray(q.choices) && typeof q.answerIndex === 'number'
    )
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* Quiz block                                                          */
/* ------------------------------------------------------------------ */

function QuizBlock({
  lesson,
  onScored,
}: {
  lesson: LessonItem
  onScored: () => void
}) {
  const questions = parseQuiz(lesson)
  const [answers, setAnswers] = useState<Record<number, number>>({})
  const [result, setResult] = useState<{ correct: number; total: number; score: number } | null>(null)

  if (questions.length === 0) return null

  const submit = async () => {
    const correct = questions.reduce((n, q, idx) => (answers[idx] === q.answerIndex ? n + 1 : n), 0)
    const total = questions.length
    const score = Math.round((correct / total) * 100)
    setResult({ correct, total, score })
    await fetch('/api/learning', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lessonId: lesson.id, score }),
    }).catch(() => null)
    onScored()
  }

  const retake = () => {
    setAnswers({})
    setResult(null)
  }

  return (
    <div className="rounded-2xl border border-border/70 bg-background/40 p-4">
      <p className="flex items-center gap-2 text-[13px] font-semibold">
        <Circle className="h-3.5 w-3.5 text-rose-500" />
        Quick quiz - {questions.length} question{questions.length > 1 ? 's' : ''}
        {lesson.score !== null && lesson.score !== undefined && (
          <Badge variant="outline" className={cn('ml-auto border-0 text-[10px]', lesson.score >= 60 ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400')}>
            best {lesson.score}
          </Badge>
        )}
      </p>
      <div className="mt-3 space-y-4">
        {questions.map((q, idx) => (
          <div key={idx}>
            <p className="text-[13px] font-medium">
              {idx + 1}. {q.question}
            </p>
            <div role="radiogroup" aria-label={`Question ${idx + 1}`} className="mt-2 grid gap-1.5">
              {q.choices.map((choice, c) => {
                const selected = answers[idx] === c
                return (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={result !== null}
                    onClick={() => setAnswers((prev) => ({ ...prev, [idx]: c }))}
                    className={cn(
                      'flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-[13px] transition-colors',
                      selected
                        ? 'border-rose-500/50 bg-rose-500/10 text-foreground'
                        : 'border-border/60 hover:border-rose-500/30 hover:bg-accent/40',
                      result !== null && selected && answers[idx] === q.answerIndex && 'border-emerald-500/50 bg-emerald-500/10',
                      result !== null && selected && answers[idx] !== q.answerIndex && 'border-red-500/50 bg-red-500/10'
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                        selected ? 'border-rose-500 bg-rose-500/80' : 'border-muted-foreground/40'
                      )}
                    />
                    <span className="min-w-0 flex-1">{choice}</span>
                    {result !== null && c === q.answerIndex && (
                      <Trophy className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-label="correct answer" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      {result === null ? (
        <Button
          size="sm"
          className="mt-4 gap-1.5 rounded-xl"
          disabled={Object.keys(answers).length < questions.length}
          onClick={() => void submit()}
        >
          Submit answers
        </Button>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-border/60 bg-card/60 p-3">
          <span
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[12px] font-bold',
              result.score >= 60 ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            )}
          >
            {result.score}
          </span>
          <p className="min-w-0 flex-1 text-[13px]">
            {result.correct}/{result.total} correct - score {result.score}
            <span className="block text-[11.5px] text-muted-foreground">
              {result.score >= 80 ? 'Nailed it. Ready for the next step.' : result.score >= 60 ? 'Solid - the gaps above are worth a re-read.' : 'Worth retaking once the lesson sinks in.'}
            </span>
          </p>
          <Button variant="outline" size="sm" className="h-8 rounded-lg text-xs" onClick={retake}>
            Retake
          </Button>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Lesson panel                                                        */
/* ------------------------------------------------------------------ */

function LessonPanel({
  lesson,
  topic,
  onScored,
  onNext,
  nextLoading,
  onMastered,
}: {
  lesson: LessonItem
  topic: LearningTopicItem
  onScored: () => void
  onNext: () => void
  nextLoading: boolean
  onMastered: () => void
}) {
  return (
    <div className="mt-2 space-y-4 rounded-2xl border border-rose-500/20 bg-card/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="border-0 bg-rose-500/15 text-[10px] text-rose-600 dark:text-rose-300">
          Lesson {lesson.index + 1}
        </Badge>
        <p className="min-w-0 flex-1 text-[14px] font-semibold">{lesson.title}</p>
        {lesson.score !== null && lesson.score !== undefined && (
          <Badge
            variant="outline"
            className={cn('border-0 text-[10px]', lesson.score >= 60 ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400')}
          >
            score {lesson.score}
          </Badge>
        )}
      </div>
      <MarkdownLite text={lesson.content} />
      <QuizBlock key={lesson.id} lesson={lesson} onScored={onScored} />
      <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3">
        <Button size="sm" className="gap-1.5 rounded-xl" onClick={onNext} disabled={nextLoading}>
          {nextLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          {nextLoading ? 'Aria is writing it now...' : 'Next lesson'}
        </Button>
        {topic.status !== 'mastered' && (
          <Button variant="outline" size="sm" className="gap-1.5 rounded-xl" onClick={onMastered}>
            <BookOpenCheck className="h-3.5 w-3.5" />
            Mark mastered
          </Button>
        )}
        <p className="ml-auto hidden self-center text-[11px] text-muted-foreground sm:block">
          Generating a lesson takes about 10-20 seconds
        </p>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Main view                                                           */
/* ------------------------------------------------------------------ */

export function LearningView({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const { toast } = useToast()
  const [topics, setTopics] = useState<LearningTopicItem[] | null>(null)
  const [subject, setSubject] = useState('')
  const [level, setLevel] = useState('beginner')
  const [focus, setFocus] = useState('')
  const [creating, setCreating] = useState(false)
  const [nextTopicId, setNextTopicId] = useState<string | null>(null)
  const [openTopicId, setOpenTopicId] = useState<string | null>(null)
  const [openLessonId, setOpenLessonId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<LearningTopicItem | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/learning').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setTopics(data?.topics ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const createTopic = async () => {
    const s = subject.trim()
    if (!s || creating) return
    setCreating(true)
    try {
      const res = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subject: s, level, focus: focus.trim() || undefined }),
      }).catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      await load()
      setSubject('')
      setFocus('')
      if (data?.topicId) {
        setOpenTopicId(String(data.topicId))
        setOpenLessonId(null)
        if (data.lessonId) {
          setOpenLessonId(String(data.lessonId))
          toast({ title: 'First lesson ready', description: `${s} - open it and take the quiz.` })
        } else {
          toast({
            title: 'Topic saved',
            description: 'The first lesson is still being written - reopen in a moment, or ask Aria in chat.',
          })
        }
      } else {
        toast({ title: 'Could not start that topic', description: data?.error ?? 'Something went wrong - try again.' })
      }
    } finally {
      setCreating(false)
    }
  }

  const nextLesson = async (topicId: string) => {
    if (nextTopicId) return
    setNextTopicId(topicId)
    try {
      const res = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ topicId }),
      }).catch(() => null)
      const data = res ? await res.json().catch(() => null) : null
      await load()
      if (res?.ok && data?.lessonId) {
        setOpenLessonId(String(data.lessonId))
        toast({ title: 'Next lesson is ready', description: 'New content and a fresh quiz below.' })
      } else {
        toast({ title: 'Lesson generation failed', description: data?.error ?? 'Try again in a moment.' })
      }
    } finally {
      setNextTopicId(null)
    }
  }

  const markMastered = async (topic: LearningTopicItem) => {
    await fetch('/api/learning', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topicId: topic.id, status: 'mastered' }),
    }).catch(() => null)
    toast({ title: 'Mastered', description: `${topic.subject} marked as mastered.` })
    await load()
  }

  const deleteTopic = async (topic: LearningTopicItem) => {
    setTopics((prev) => (prev ? prev.filter((t) => t.id !== topic.id) : prev))
    if (openTopicId === topic.id) {
      setOpenTopicId(null)
      setOpenLessonId(null)
    }
    await fetch(`/api/learning?topicId=${encodeURIComponent(topic.id)}`, { method: 'DELETE' }).catch(() => null)
    toast({ title: 'Topic deleted', description: `${topic.subject} removed from your learning.` })
    await load()
  }

  const busy = creating || nextTopicId !== null

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      {/* hero - new subject form */}
      <section className="aria-hero rounded-2xl border bg-card/60 p-5 sm:p-7">
        <p className="text-xs font-medium uppercase tracking-[0.2em] text-muted-foreground">Personal teacher</p>
        <h1 className="mt-1.5 flex items-center gap-2.5 text-2xl font-semibold tracking-tight sm:text-3xl">
          <GraduationCap className="h-6 w-6 shrink-0 text-rose-500" />
          Learn with Aria
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Pick anything - I adapt to your level, write the lessons and quiz you on them.
        </p>
        <div className="mt-4 grid gap-2.5 sm:grid-cols-[1fr_170px_auto]">
          <div className="space-y-1">
            <Label htmlFor="learn-subject" className="text-[11px] text-muted-foreground">
              Subject
            </Label>
            <Input
              id="learn-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void createTopic()}
              placeholder="e.g. Voice AI, selling to clinics, Spanish"
              maxLength={120}
              className="h-10 rounded-xl bg-background/70"
              aria-label="Subject to learn"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">Level</Label>
            <Select value={level} onValueChange={setLevel}>
              <SelectTrigger className="h-10 w-full rounded-xl bg-background/70" aria-label="Level">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="beginner">Beginner</SelectItem>
                <SelectItem value="intermediate">Intermediate</SelectItem>
                <SelectItem value="advanced">Advanced</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button
              className="h-10 w-full gap-1.5 rounded-xl sm:w-auto"
              disabled={!subject.trim() || busy}
              onClick={() => void createTopic()}
            >
              {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              Start learning
            </Button>
          </div>
        </div>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[1fr_auto]">
          <div className="space-y-1">
            <Label htmlFor="learn-focus" className="text-[11px] text-muted-foreground">
              Focus <span className="text-muted-foreground/60">(optional)</span>
            </Label>
            <Input
              id="learn-focus"
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
              placeholder="e.g. focus on practical n8n workflows, not theory"
              maxLength={200}
              className="h-10 rounded-xl bg-background/70"
              aria-label="Optional focus for the lesson"
            />
          </div>
        </div>
        {creating && (
          <p className="mt-3 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 px-3 py-2 text-[12.5px]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-500" />
            Aria is writing your first lesson... this takes about 10-20 seconds.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              disabled={busy}
              onClick={() => setSubject(ex)}
              className="rounded-full border bg-background/60 px-3 py-1.5 text-[12px] text-muted-foreground transition-colors hover:border-rose-500/40 hover:text-foreground disabled:opacity-50"
            >
              {ex}
            </button>
          ))}
        </div>
      </section>

      {/* topics */}
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          Your subjects
          {topics && (
            <Badge variant="outline" className="border-0 bg-muted text-[10px] text-muted-foreground">
              {topics.length}
            </Badge>
          )}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 text-xs text-muted-foreground"
          onClick={() => void load()}
          aria-label="Refresh topics"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </Button>
      </div>

      {topics === null ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      ) : topics.length === 0 ? (
        <Card className="border-border/70 border-dashed bg-card/40">
          <CardContent className="flex flex-col items-center gap-2.5 py-10 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
              <GraduationCap className="h-5 w-5" />
            </span>
            <p className="max-w-[340px] text-[13px] text-muted-foreground">
              What should I teach you? Pick anything - I adapt to your level, build lessons and quiz you.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="h-7 rounded-lg text-xs"
              onClick={() => {
                setSubject('AI Agents')
                document.getElementById('learn-subject')?.focus()
              }}
            >
              Try AI Agents
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {topics.map((topic) => {
            const total = topic.lessons.length
            const passed = topic.lessons.filter((l) => (l.score ?? 0) >= 60).length
            const pct = total > 0 ? Math.round((passed / total) * 100) : 0
            const open = openTopicId === topic.id
            const lastLesson = topic.lessons[topic.lessons.length - 1]
            return (
              <Card key={topic.id} className={cn('border-border/70', open && 'border-rose-500/30')}>
                <CardHeader className="cursor-pointer space-y-0 pb-3" onClick={() => setOpenTopicId(open ? null : topic.id)}>
                  <div className="flex w-full items-start gap-3">
                    <span
                      className={cn(
                        'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
                        topic.status === 'mastered' ? 'bg-emerald-500/15 text-emerald-500' : 'bg-rose-500/15 text-rose-500'
                      )}
                    >
                      {topic.status === 'mastered' ? <Trophy className="h-4 w-4" /> : <BookOpenCheck className="h-4 w-4" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <CardTitle className="text-[15px]">{topic.subject}</CardTitle>
                        <Badge variant="outline" className={cn('border-0 px-2 text-[10px]', LEVEL_CLASS[topic.level] ?? 'bg-muted text-muted-foreground')}>
                          {topic.level}
                        </Badge>
                        <Badge
                          variant="outline"
                          className={cn(
                            'border-0 px-2 text-[10px]',
                            topic.status === 'mastered'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : 'bg-muted text-muted-foreground'
                          )}
                        >
                          {topic.status === 'mastered' ? 'mastered' : 'learning'}
                        </Badge>
                      </div>
                      <div className="mt-2 flex items-center gap-2.5">
                        <Progress
                          value={pct}
                          className="h-1.5 w-24 shrink-0 sm:w-36 [&>div]:bg-gradient-to-r [&>div]:from-rose-500 [&>div]:to-amber-400"
                          aria-label={`${topic.subject} progress`}
                        />
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {passed}/{total} lessons passed
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <AlertDialog open={deleteTarget?.id === topic.id} onOpenChange={(o) => setDeleteTarget(o ? topic : null)}>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground hover:text-red-500"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeleteTarget(topic)
                            }}
                            aria-label={`Delete ${topic.subject}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Delete {topic.subject}?</AlertDialogTitle>
                            <AlertDialogDescription>
                              All {total} lesson{total === 1 ? '' : 's'} and your quiz scores will be removed. This
                              cannot be undone.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Keep it</AlertDialogCancel>
                            <AlertDialogAction
                              className="bg-red-600 text-white hover:bg-red-600/90"
                              onClick={() => void deleteTopic(topic)}
                            >
                              Delete topic
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                      <ChevronDown
                        className={cn('h-4 w-4 text-muted-foreground transition-transform', open && 'rotate-180')}
                        aria-hidden
                      />
                    </div>
                  </div>
                </CardHeader>

                {open && (
                  <CardContent className="space-y-2 border-t border-border/60 pt-3">
                    {total === 0 ? (
                      <p className="rounded-xl border border-dashed px-4 py-5 text-center text-[12.5px] text-muted-foreground">
                        The first lesson is still being written - refresh in a moment.
                      </p>
                    ) : (
                      <>
                        <div className="space-y-1.5">
                          {topic.lessons.map((lesson) => {
                            const lessonOpen = openLessonId === lesson.id
                            return (
                              <div key={lesson.id}>
                                <button
                                  type="button"
                                  onClick={() => setOpenLessonId(lessonOpen ? null : lesson.id)}
                                  className={cn(
                                    'flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
                                    lessonOpen ? 'border-rose-500/40 bg-rose-500/5' : 'border-border/60 hover:border-rose-500/30'
                                  )}
                                  aria-expanded={lessonOpen}
                                >
                                  <span
                                    className={cn(
                                      'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                                      (lesson.score ?? 0) >= 60
                                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                        : 'bg-muted text-muted-foreground'
                                    )}
                                  >
                                    {lesson.index + 1}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{lesson.title}</span>
                                  {lesson.score !== null && lesson.score !== undefined && (
                                    <Badge
                                      variant="outline"
                                      className={cn(
                                        'shrink-0 border-0 text-[10px]',
                                        lesson.score >= 60
                                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                      )}
                                    >
                                      {lesson.score}
                                    </Badge>
                                  )}
                                  <ChevronDown
                                    className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', lessonOpen && 'rotate-180')}
                                    aria-hidden
                                  />
                                </button>
                                {lessonOpen && (
                                  <LessonPanel
                                    lesson={lesson}
                                    topic={topic}
                                    onScored={() => void load()}
                                    onNext={() => void nextLesson(topic.id)}
                                    nextLoading={nextTopicId === topic.id}
                                    onMastered={() => void markMastered(topic)}
                                  />
                                )}
                              </div>
                            )
                          })}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5 rounded-xl"
                            disabled={nextTopicId === topic.id}
                            onClick={() => void nextLesson(topic.id)}
                          >
                            {nextTopicId === topic.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                            Generate lesson {total + 1}
                          </Button>
                          {topic.status !== 'mastered' && (
                            <Button size="sm" variant="outline" className="gap-1.5 rounded-xl" onClick={() => void markMastered(topic)}>
                              <Trophy className="h-3.5 w-3.5" />
                              Mark mastered
                            </Button>
                          )}
                          {lastLesson && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="ml-auto gap-1.5 text-xs text-muted-foreground"
                              onClick={() => onNavigate?.('chat')}
                            >
                              Ask Aria about this
                            </Button>
                          )}
                        </div>
                      </>
                    )}
                  </CardContent>
                )}
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
