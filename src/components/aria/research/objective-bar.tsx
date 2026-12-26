'use client'

/* The entry state of the research lab: the masthead plus the objective she
 * takes. Three modes - Quick, Deep, Expert - with Expert offering focus
 * lenses; the depth chips travel with the objective. The parent owns starting. */

import { Loader2, Telescope } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  EXAMPLE_OBJECTIVES,
  EXPERT_FAMILY,
  EXPERT_FOCUS,
  PRIMARY_MODES,
  RESEARCH_DEPTHS,
  type ResearchDepth,
  type ResearchMode,
} from './types'

interface Props {
  objective: string
  onObjective: (v: string) => void
  mode: ResearchMode
  onMode: (m: ResearchMode) => void
  depth: ResearchDepth
  onDepth: (d: ResearchDepth) => void
  starting: boolean
  onStart: () => void
}

export function ObjectiveBar({
  objective,
  onObjective,
  mode,
  onMode,
  depth,
  onDepth,
  starting,
  onStart,
}: Props) {
  const primary: 'quick' | 'deep' | 'expert' =
    mode === 'quick' ? 'quick' : mode === 'deep' ? 'deep' : 'expert'
  const expertActive = EXPERT_FAMILY.includes(mode)
  const modeBlurb = expertActive
    ? EXPERT_FOCUS.find((f) => f.key === mode)?.blurb
    : PRIMARY_MODES.find((m) => m.key === primary)?.blurb
  const depthBlurb = RESEARCH_DEPTHS.find((d) => d.key === depth)?.blurb

  return (
    <>
      <header>
        <p className="aria-overline">research</p>
        <h1 className="aria-masthead mt-2 text-[2rem] leading-[1.08] sm:text-[2.35rem]">
          She goes and finds out.
        </h1>
        <p className="mt-3 max-w-lg text-[13.5px] leading-relaxed text-muted-foreground">
          Give her an objective. She plans the investigation, searches the open web, reads what is
          actually there, verifies the claims that matter, and files a written report — sources
          attached, receipts kept.
        </p>
      </header>

      <section className="mt-10" aria-label="Research objective">
        <p className="aria-overline">the objective</p>
        <div className="aria-rule mt-3" />

        <form
          onSubmit={(e) => {
            e.preventDefault()
            onStart()
          }}
          className="mt-4 rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm backdrop-blur-xl transition duration-300 focus-within:border-primary/45 focus-within:ring-4 focus-within:ring-primary/10 sm:p-5"
        >
          <div className="flex items-start gap-3">
            <Telescope
              className="mt-1.5 h-[18px] w-[18px] shrink-0 text-muted-foreground/70"
              aria-hidden
            />
            <Textarea
              value={objective}
              onChange={(e) => onObjective(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="Give her a research objective — a question worth answering, a market worth sizing, a company worth knowing."
              aria-label="Research objective"
              className="min-h-[88px] flex-1 resize-none border-0 bg-transparent p-0 text-[14.5px] leading-relaxed placeholder:text-muted-foreground/60 focus-visible:ring-0 focus-visible:ring-offset-0"
            />
          </div>

          <div className="mt-5">
            <p className="aria-overline">mode</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {PRIMARY_MODES.map((m) => {
                const active = primary === m.key && (m.key !== 'expert' || expertActive)
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => onMode(m.key)}
                    aria-pressed={primary === m.key}
                    className={cn(
                      'aria-press min-h-11 px-4 text-[12px] font-medium sm:min-h-9',
                      active
                        ? 'rounded-full border border-primary/45 bg-primary/10 text-primary'
                        : 'rounded-full border border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                    )}
                  >
                    {m.label}
                  </button>
                )
              })}
            </div>
            {modeBlurb && <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">{modeBlurb}</p>}
          </div>

          {primary === 'expert' && (
            <div className="mt-4">
              <p className="aria-overline">expert focus</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {EXPERT_FOCUS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => onMode(f.key)}
                    aria-pressed={mode === f.key}
                    className={cn(
                      'aria-press min-h-11 px-4 text-[12px] font-medium sm:min-h-9',
                      mode === f.key
                        ? 'rounded-full border border-primary/45 bg-primary/10 text-primary'
                        : 'rounded-full border border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                Every focus runs at expert grade — the lens just tells her what to weigh hardest.
              </p>
            </div>
          )}

          <div className="mt-5">
            <p className="aria-overline">depth</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {RESEARCH_DEPTHS.map((d) => (
                <button
                  key={d.key}
                  type="button"
                  onClick={() => onDepth(d.key)}
                  aria-pressed={depth === d.key}
                  className={cn(
                    'aria-press min-h-11 px-4 text-[12px] font-medium sm:min-h-9',
                    depth === d.key
                      ? 'rounded-full border border-primary/45 bg-primary/10 text-primary'
                      : 'rounded-full border border-border/70 bg-card/40 text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  {d.label}
                </button>
              ))}
            </div>
            {depthBlurb && <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">{depthBlurb}</p>}
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={!objective.trim() || starting}
              className="h-11 gap-2 rounded-xl bg-gradient-to-r from-primary to-[var(--chart-2)] px-6 text-white hover:shadow-lg hover:shadow-primary/25"
            >
              {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Telescope className="h-4 w-4" />}
              Start the research
            </Button>
            <p className="min-w-40 flex-1 text-[11.5px] leading-relaxed text-muted-foreground">
              She keeps working even if you leave this page — the run lives on her side, and every
              move lands in the file you can reopen.
            </p>
          </div>
        </form>

        <div className="aria-stagger mt-4 flex flex-wrap items-center gap-2">
          <span className="aria-overline mr-1">for instance</span>
          {EXAMPLE_OBJECTIVES.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => onObjective(p)}
              className="aria-action min-h-11 px-4 text-[12px] font-medium sm:min-h-9"
            >
              {p}
            </button>
          ))}
        </div>
      </section>
    </>
  )
}
