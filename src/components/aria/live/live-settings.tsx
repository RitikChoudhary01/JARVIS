'use client'

import { useEffect, useState } from 'react'
import { Activity, Gauge, Mic2, Timer, Speech, Radio } from 'lucide-react'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Slider } from '@/components/ui/slider'
import {
  BARGE_PROFILES,
  VOICES,
  type BargeLevel,
  type LiveTimings,
  type LiveVoiceSettings,
  type SpeakStyle,
  type TurnStats,
  type Verbosity,
  type VoiceCapability,
  type VoiceDiagnostics,
  type VoiceLanguage,
} from './protocol'

const BARGE_LABEL: Record<BargeLevel, string> = {
  instant: 'Instantly',
  balanced: 'Balanced',
  careful: 'Held back',
}

const STYLE_LABEL: Record<SpeakStyle, string> = {
  general: 'Neutral',
  friendly: 'Friendly',
  calm: 'Calm',
  cheerful: 'Cheerful',
  empathetic: 'Gentle',
}

const LANGUAGE_LABEL: Record<VoiceLanguage, string> = {
  auto: 'Follow me',
  en: 'English',
  hi: 'Hindi',
}

const LENGTH_LABEL: Record<Verbosity, string> = {
  brief: 'Brief',
  natural: 'Natural',
  detailed: 'Detailed',
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[#9d867b]">{k}</span>
      <span className="text-[#e8d5c8]">{v}</span>
    </div>
  )
}

function MicOption({ id, label }: { id: string; label: string }) {
  return (
    <SelectItem value={id} className="text-[13px] text-[#e8d5c8]">
      {label}
    </SelectItem>
  )
}

/** Her voice, tuned to the person she belongs to - and the honest numbers. */
export function LiveSettings({
  open,
  onOpenChange,
  settings,
  onChange,
  timings,
  stats,
  diag,
  capability,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: LiveVoiceSettings
  onChange: (patch: Partial<LiveVoiceSettings>) => void
  timings: LiveTimings
  stats: TurnStats | null
  diag: VoiceDiagnostics
  capability: VoiceCapability | null
}) {
  // the server's live catalog wins; the static list is the offline fallback
  const voices = capability?.voices?.length
    ? capability.voices.map((v) => ({ id: v.id, label: v.label, note: v.note }))
    : VOICES
  const [mics, setMics] = useState<{ id: string; label: string }[]>([])

  // enumerate microphones (labels appear once permission has been granted)
  useEffect(() => {
    if (!open) return
    void navigator.mediaDevices
      ?.enumerateDevices()
      .then((devices) => {
        setMics(
          devices
            .filter((d) => d.kind === 'audioinput')
            .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })),
        )
      })
      .catch(() => setMics([]))
  }, [open, diag.mode])

  const first = Math.max(timings.firstAudioMs ?? 0, stats?.firstAudioMs ?? 0)
  const asr = stats?.asrMs ?? 0
  const llm = stats?.llmMs ?? 0
  const interrupt = timings.interruptMs ?? 0
  const end = timings.endOfTurnMs ?? 0
  const prob = diag.speechProb >= 0 ? diag.speechProb.toFixed(2) : '—'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="live-settings flex w-full flex-col gap-0 border-white/[0.07] bg-[#12090a] p-0 sm:max-w-[400px]">
        <SheetHeader className="border-b border-white/[0.07] px-5 py-4">
          <SheetTitle className="text-left text-[15px] font-normal tracking-[0.02em] text-[#f4e8df]">
            JARVIS voice settings
          </SheetTitle>
          <SheetDescription className="text-left text-[11.5px] leading-relaxed text-[#c4a99c]">
            Everything stays on this machine — these tune listening, VAD, and voice output.
          </SheetDescription>
        </SheetHeader>

        <div className="aria-scroll min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {/* ---- the voice itself ---- */}
          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Speech className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Voice
            </Label>
            <Select value={settings.voice} onValueChange={(v) => onChange({ voice: v })}>
              <SelectTrigger className="live-select h-11 w-full rounded-xl border-white/10 bg-white/[0.04] text-[13.5px] text-[#f0e3da]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="live-select-menu border-white/10 bg-[#140b0c]">
                {voices.map((v) => (
                  <SelectItem key={v.id} value={v.id} className="text-[13px] text-[#e8d5c8]">
                    {v.label} - {v.note}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-2.5 text-[11px] leading-relaxed text-[#9d867b]">
              {capability
                ? `Speaking through ${capability.provider}.${
                    capability.devanagari
                      ? ' Hindi is spoken natively.'
                      : ' Hindi is spoken in romanised Hinglish - add a Hindi voice (or AZURE_SPEECH_KEY for hi-IN-Swara) for Devanagari Hindi.'
                  }`
                : 'These are the Indian voices this engine offers.'}
            </p>
          </section>

          {/* ---- how she sounds and how much she says ---- */}
          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Speech className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Speaking style
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(STYLE_LABEL) as SpeakStyle[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onChange({ style: s })}
                  data-active={settings.style === s}
                  className="live-segment rounded-xl px-2 py-2.5 text-[12px] font-medium"
                >
                  {STYLE_LABEL[s]}
                </button>
              ))}
            </div>
          </section>

          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Speech className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Language
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(LANGUAGE_LABEL) as VoiceLanguage[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => onChange({ language: l })}
                  data-active={settings.language === l}
                  className="live-segment rounded-xl px-2 py-2.5 text-[12px] font-medium"
                >
                  {LANGUAGE_LABEL[l]}
                </button>
              ))}
            </div>
            <p className="mt-2.5 text-[11px] leading-relaxed text-[#9d867b]">
              On “Follow me” she mirrors whatever you speak - Hindi, English or Hinglish - and never
              translates you into English.
            </p>
          </section>

          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Speech className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Response length
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(LENGTH_LABEL) as Verbosity[]).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => onChange({ verbosity: v })}
                  data-active={settings.verbosity === v}
                  className="live-segment rounded-xl px-2 py-2.5 text-[12px] font-medium"
                >
                  {LENGTH_LABEL[v]}
                </button>
              ))}
            </div>
          </section>

          {/* ---- the microphone itself ---- */}
          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Mic2 className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Microphone
            </Label>
            <Select
              value={settings.micDeviceId || 'default'}
              onValueChange={(v) => onChange({ micDeviceId: v === 'default' ? '' : v })}
            >
              <SelectTrigger className="live-select h-11 w-full rounded-xl border-white/10 bg-white/[0.04] text-[13.5px] text-[#f0e3da]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="live-select-menu border-white/10 bg-[#140b0c]">
                <MicOption id="default" label="System default" />
                {mics
                  .filter((m) => m.id && m.id !== 'default' && m.id !== 'communications')
                  .map((m) => (
                    <MicOption key={m.id} id={m.id} label={m.label} />
                  ))}
              </SelectContent>
            </Select>
            <p className="mt-2.5 text-[11px] leading-relaxed text-[#9d867b]">
              Pick the mic you actually speak into. If it is ever unplugged, she recovers to the
              default on her own.
            </p>
          </section>

          {/* ---- her pace ---- */}
          <section className="mb-7">
            <div className="mb-3 flex items-center gap-2">
              <Label className="live-label flex items-center gap-2">
                <Timer className="h-4 w-4 text-[#d8a18e]" aria-hidden />
                Pace
              </Label>
              <span className="ml-auto font-mono text-[11px] text-[#b59a8d]">
                {settings.speed.toFixed(2)}x
              </span>
            </div>
            <Slider
              value={[settings.speed]}
              min={0.5}
              max={2}
              step={0.05}
              onValueChange={([v]) => onChange({ speed: v })}
              aria-label="Speaking pace"
            />
          </section>

          {/* ---- how sharply she hears speech vs noise ---- */}
          <section className="mb-7">
            <div className="mb-3 flex items-center gap-2">
              <Label className="live-label flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#d8a18e]" aria-hidden />
                Speech gate
              </Label>
              <span className="ml-auto font-mono text-[11px] text-[#b59a8d]">
                {Math.round(settings.vadSensitivity * 100)}%
              </span>
            </div>
            <Slider
              value={[settings.vadSensitivity]}
              min={0.5}
              max={0.95}
              step={0.01}
              onValueChange={([v]) => onChange({ vadSensitivity: v })}
              aria-label="Speech detection strictness"
            />
            <p className="mt-2.5 text-[11px] leading-relaxed text-[#9d867b]">
              A neural net (Silero) decides what is speech and what is fan hum, traffic or keyboard.
              Higher is stricter: raise it in a loud room, lower it when you speak softly.
            </p>
          </section>

          {/* ---- how long she waits for you ---- */}
          <section className="mb-7">
            <div className="mb-3 flex items-center gap-2">
              <Label className="live-label flex items-center gap-2">
                <Mic2 className="h-4 w-4 text-[#d8a18e]" aria-hidden />
                Turn pause
              </Label>
              <span className="ml-auto font-mono text-[11px] text-[#b59a8d]">
                {settings.endSilenceMs}ms
              </span>
            </div>
            <Slider
              value={[settings.endSilenceMs]}
              min={400}
              max={1500}
              step={50}
              onValueChange={([v]) => onChange({ endSilenceMs: v })}
              aria-label="How long she waits before replying"
            />
            <p className="mt-2.5 text-[11px] leading-relaxed text-[#9d867b]">
              Lower and she answers quickly; higher and she holds the floor open while you gather a
              thought. She always waits a little longer after a mid-sentence pause - that part she
              does on her own.
            </p>
          </section>

          {/* ---- how easily you can cut in ---- */}
          <section className="mb-7">
            <Label className="live-label mb-3 flex items-center gap-2">
              <Gauge className="h-4 w-4 text-[#d8a18e]" aria-hidden />
              Cutting in
            </Label>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(BARGE_PROFILES) as BargeLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => onChange({ barge: level })}
                  data-active={settings.barge === level}
                  className="live-segment rounded-xl px-2 py-2.5 text-[12px] font-medium"
                >
                  {BARGE_LABEL[level]}
                </button>
              ))}
            </div>
          </section>

          {/* ---- the honest numbers ---- */}
          <section className="mt-2 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
            <p className="live-label mb-3">Last exchange, measured</p>
            <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 font-mono text-[11.5px]">
              <Stat k="to hear you" v={asr > 0 ? `${Math.round(asr)}ms` : '—'} />
              <Stat k="to her first word" v={llm > 0 ? `${Math.round(llm)}ms` : '—'} />
              <Stat k="to her voice" v={first > 0 ? `${Math.round(first)}ms` : '—'} />
              <Stat k="you cut in → silenced" v={interrupt > 0 ? `${Math.round(interrupt)}ms` : '—'} />
              <Stat k="she waited for your turn" v={end > 0 ? `${Math.round(end)}ms` : '—'} />
            </div>
          </section>

          {/* ---- her ears, live ---- */}
          <section className="mt-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
            <div className="mb-3 flex items-center gap-2">
              <Radio className="h-3.5 w-3.5 text-[#d8a18e]" aria-hidden />
              <p className="live-label">Her ears, right now</p>
              <span
                className="ml-auto rounded-full px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider"
                style={{
                  color: diag.mode === 'silero' ? '#7dd3a8' : '#a08a80',
                  background: diag.mode === 'silero' ? 'rgba(52,160,110,0.12)' : 'rgba(160,138,128,0.1)',
                }}
              >
                {diag.mode === 'silero' ? 'silero neural' : 'off'}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 font-mono text-[11.5px]">
              <Stat k="speech probability" v={prob} />
              <Stat k="mic level" v={`${Math.round(diag.micDb)} dBFS`} />
              <Stat k="noise floor" v={`${Math.round(diag.noiseFloorDb)} dBFS`} />
              <Stat k="echo cancellation" v={diag.aec ? 'on' : 'off'} />
              <Stat k="noise suppression" v={diag.ns ? 'on' : 'off'} />
              <Stat k="auto gain" v={diag.agc ? 'on' : 'off'} />
              <Stat k="speech starts / misfires" v={`${diag.speechStarts} / ${diag.misfires}`} />
              <Stat k="last event" v={diag.lastEvent} />
            </div>
            <p className="mt-3 text-[10.5px] leading-relaxed text-[#8a7166]">
              Real numbers from the live session - the same ones her engine uses to decide. If the
              gate misjudges your room, adjust the speech gate above and watch the probability
              respond.
            </p>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}
