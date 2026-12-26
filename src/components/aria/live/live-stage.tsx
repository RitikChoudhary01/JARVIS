'use client'

import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Keyboard, MessageSquareText, Mic, MicOff, PanelRightClose, PhoneOff, SendHorizontal, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { LiveOrb } from './live-orb'
import { LiveSettings } from './live-settings'
import { ScreenLive } from '@/components/aria/screen-live'
import { useAriaLive } from './use-aria-live'
import { emitMusicCommand } from '@/lib/music/bus'

/* ------------------------------------------------------------------------
   THE LIVE STAGE - a dark room, her ember, your voice and hers.

   Full-duplex by design: the microphone never closes while she speaks;
   cutting in stops her mid-word, discards what was still in flight, and
   hands the floor back to you.
------------------------------------------------------------------------- */

export function LiveStage({ onClose }: { onClose: () => void }) {
  const live = useAriaLive()
  const isMobile = useIsMobile()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [typingOpen, setTypingOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : true
  )
  const [draft, setDraft] = useState('')
  const logEndRef = useRef<HTMLDivElement | null>(null)

  // she wakes the moment the stage appears
  useEffect(() => {
    void live.start()
  }, [])

  // her music verdicts land in the app's player
  useEffect(() => {
    live.onMusic((cmd) => emitMusicCommand(cmd))
  }, [live])

  useEffect(() => {
    if (sidebarOpen) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [sidebarOpen, live.log.length, live.ariaText, live.partialText])

  const orbSize = isMobile ? 216 : 330
  const statusTone =
    live.phase === 'error'
      ? 'bad'
      : live.phase === 'speaking'
        ? 'voice'
        : live.phase === 'thinking' ||
          live.phase === 'processing' ||
          live.phase === 'researching' ||
          live.phase === 'executing_tool'
          ? 'mind'
          : 'quiet'

  const lastAria =
    live.ariaText || live.log.filter((l) => l.who === 'aria').slice(-1)[0]?.text || ''
  const lastCommittedAria = live.log.filter((l) => l.who === 'aria').slice(-1)[0]?.text || ''
  const showLiveStreamingAria = Boolean(live.ariaText && live.ariaText.trim() !== lastCommittedAria.trim())

  const connectionLabel =
    live.phase === 'reconnecting'
      ? 'reconnecting'
      : !live.connected
        ? 'reaching her'
        : live.phase === 'error'
          ? 'error'
          : 'live'
  const connectionOk = live.connected && live.phase !== 'error' && live.phase !== 'reconnecting'

  return (
    <motion.div
      className="live-stage fixed inset-0 z-[70] flex flex-col overflow-hidden"
      initial={{ opacity: 0, scale: 1.012 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.985 }}
      transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
      role="dialog"
      aria-label="JARVIS live voice"
    >
      <div className="live-ambient" aria-hidden />
      <div className="aria-grain" aria-hidden />

      {/* ---------------- who is on the line ---------------- */}
      <header className="relative z-10 flex shrink-0 items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6">
        <div className="flex items-center gap-2.5">
          <span className="live-dot" data-tone={statusTone} aria-hidden />
          <span className="aria-masthead text-[17px] text-[#f2e7de]">JARVIS</span>
        </div>
        <button
          type="button"
          onClick={() => {
            if (!connectionOk) live.reconnect()
          }}
          className={cn(
            'live-conn transition-transform active:scale-95',
            !connectionOk && 'cursor-pointer hover:border-amber-500/40'
          )}
          data-ok={connectionOk}
          title={connectionOk ? 'Connected' : 'Click to reconnect'}
        >
          {connectionLabel}
        </button>
      </header>

      {/* ---------------- main stage + live side chat bar ---------------- */}
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* ---------------- her, in the room ---------------- */}
          <main className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6">
            <LiveOrb size={orbSize} phase={live.phase} voiceState={live.voiceState} levels={live.levels} onTap={live.tapOrb} />

            <p className="live-status mt-6 sm:mt-8" data-tone={statusTone}>
              {live.phase === 'user' || live.phase === 'speech_detected' ? '…' : live.phaseText}
            </p>
          </main>

          {/* ---------------- the words, as they happen ---------------- */}
          <section
            className="relative z-10 mx-auto w-full max-w-xl shrink-0 px-5 text-center"
            aria-live="polite"
          >
            {(live.userText || live.partialText) && (
              <p className="live-caption-user mb-2.5">
                <span className="live-who">you</span>
                {live.userText || (
                  <>
                    {live.partialText}
                    {(live.phase === 'user' || live.phase === 'speech_detected' || live.phase === 'processing') && (
                      <span className="live-partial-cursor" aria-hidden />
                    )}
                  </>
                )}
              </p>
            )}
            <p className={`live-caption-aria ${lastAria ? 'opacity-100' : 'opacity-0'} ${live.phase === 'speaking' ? 'is-speaking' : ''}`}>
              {lastAria || '\u00a0'}
            </p>
          </section>

          {/* ---------------- when hands are easier ---------------- */}
          <AnimatePresence initial={false}>
            {typingOpen && (
              <motion.form
                key="type"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                transition={{ duration: 0.22 }}
                className="relative z-10 mx-auto flex w-full max-w-xl shrink-0 items-center gap-2 px-5 pb-3 pt-4"
                onSubmit={(e) => {
                  e.preventDefault()
                  const text = draft.trim()
                  if (!text) return
                  setDraft('')
                  live.sendText(text)
                }}
              >
                <Input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="say it with hands instead…"
                  autoFocus
                  className="live-input h-11 flex-1 rounded-2xl"
                  aria-label="Type to JARVIS"
                />
                <Button
                  type="submit"
                  size="icon"
                  className="live-send h-11 w-11 shrink-0 rounded-2xl"
                  disabled={!draft.trim()}
                  aria-label="Send"
                >
                  <SendHorizontal className="h-[18px] w-[18px]" strokeWidth={1.9} />
                </Button>
              </motion.form>
            )}
          </AnimatePresence>

          {/* ---------------- trouble, said plainly ---------------- */}
          <AnimatePresence initial={false}>
            {live.error && (
              <motion.p
                key="err"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="live-error relative z-10 mx-auto mb-2.5 max-w-md px-5 text-center"
              >
                {live.error}
              </motion.p>
            )}
          </AnimatePresence>

          {/* ---------------- the controls, thumb-reach ---------------- */}
          <nav
            className="relative z-10 flex shrink-0 items-center justify-center gap-2.5 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1.5"
            aria-label="Voice controls"
          >
            <button
              type="button"
              onClick={live.toggleMute}
              className="live-ctrl"
              aria-label={live.muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={live.muted}
            >
              {live.muted ? <MicOff className="h-[19px] w-[19px]" strokeWidth={1.8} /> : <Mic className="h-[19px] w-[19px]" strokeWidth={1.8} />}
            </button>
            <button
              type="button"
              onClick={() => setTypingOpen((v) => !v)}
              className={`live-ctrl ${typingOpen ? 'is-on' : ''}`}
              aria-label={typingOpen ? 'Hide keyboard' : 'Type instead of speaking'}
              aria-pressed={typingOpen}
            >
              <Keyboard className="h-[19px] w-[19px]" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              className={`live-ctrl ${sidebarOpen ? 'is-on' : ''}`}
              aria-label={sidebarOpen ? 'Hide live chat bar' : 'Show live chat bar'}
              aria-pressed={sidebarOpen}
              title="Live Chat Log"
            >
              <MessageSquareText className="h-[19px] w-[19px]" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="live-ctrl"
              aria-label="Voice settings"
            >
              <SlidersHorizontal className="h-[19px] w-[19px]" strokeWidth={1.8} />
            </button>
            <button type="button" onClick={onClose} className="live-ctrl is-end" aria-label="End the call">
              <PhoneOff className="h-[19px] w-[19px]" strokeWidth={1.8} />
            </button>
          </nav>
        </div>

        {/* ---------------- side bar: live conversation log ---------------- */}
        <AnimatePresence initial={false}>
          {sidebarOpen && (
            <motion.aside
              key="live-sidebar"
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 24 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className={cn(
                'live-sidebar flex shrink-0 flex-col',
                isMobile
                  ? 'fixed inset-y-0 right-0 z-30 w-[86vw] max-w-[340px]'
                  : 'my-3 mr-3 w-[340px] rounded-2xl'
              )}
              aria-label="Live conversation transcript"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3">
                <div className="flex items-center gap-2">
                  <MessageSquareText className="h-4 w-4 text-amber-300/80" />
                  <span className="text-[12px] font-semibold tracking-wide text-[#f2e7de]">Live Chat</span>
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-amber-200/75">
                    {live.log.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="rounded-lg p-1 text-[#d9c2b4]/70 transition-colors hover:bg-white/10 hover:text-[#fff3e9]"
                  aria-label="Collapse live chat bar"
                >
                  <PanelRightClose className="h-4 w-4" />
                </button>
              </div>

              <ScrollArea className="min-h-0 flex-1 px-3.5 py-3">
                <div className="flex flex-col gap-2.5">
                  {live.log.length === 0 && !live.partialText && !showLiveStreamingAria && (
                    <p className="py-8 text-center text-[12px] text-[#d9c2b4]/55">
                      Jo bhi aap aur JARVIS abhi baat karenge, woh yahan live dikhega.
                    </p>
                  )}
                  {live.log.map((entry, idx) => (
                    <div
                      key={`${entry.who}-${idx}`}
                      className={cn(
                        'rounded-xl border px-3 py-2 text-[12.5px] leading-relaxed',
                        entry.who === 'you'
                          ? 'ml-4 border-amber-400/20 bg-amber-500/10 text-[#f5e8de]'
                          : 'mr-3 border-white/10 bg-white/[0.045] text-[#f0ded2]'
                      )}
                    >
                      <div className="mb-0.5 flex items-center justify-between gap-2">
                        <span className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-amber-300/75">
                          {entry.who === 'you' ? 'You' : 'JARVIS'}
                        </span>
                        {entry.interrupted && (
                          <span className="text-[9.5px] text-amber-400/70">interrupted</span>
                        )}
                      </div>
                      <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                    </div>
                  ))}
                  {live.partialText && (
                    <div className="ml-4 rounded-xl border border-amber-400/25 border-dashed bg-amber-500/10 px-3 py-2 text-[12.5px] text-[#f5e8de]/85">
                      <span className="mb-0.5 block text-[9.5px] font-bold uppercase tracking-[0.16em] text-amber-300/75">
                        You (listening…)
                      </span>
                      <p className="whitespace-pre-wrap break-words">
                        {live.partialText}
                        <span className="live-partial-cursor" aria-hidden />
                      </p>
                    </div>
                  )}
                  {showLiveStreamingAria && (
                    <div className="mr-3 rounded-xl border border-amber-300/25 bg-white/[0.06] px-3 py-2 text-[12.5px] text-[#fff3e9]">
                      <span className="mb-0.5 block text-[9.5px] font-bold uppercase tracking-[0.16em] text-amber-300/80">
                        JARVIS
                      </span>
                      <p className="whitespace-pre-wrap break-words">{live.ariaText}</p>
                    </div>
                  )}
                  <div ref={logEndRef} />
                </div>
              </ScrollArea>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      <ScreenLive
        overlay
        active={live.workActive || ['thinking', 'processing', 'researching', 'executing_tool'].includes(live.phase)}
        activity={live.workText || live.phaseText}
      />

      <LiveSettings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={live.settings}
        onChange={live.updateSettings}
        timings={live.timings}
        stats={live.stats}
        diag={live.diag}
        capability={live.capability}
      />
    </motion.div>
  )
}
