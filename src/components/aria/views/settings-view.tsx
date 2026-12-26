'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Activity as ActivityIcon,
  Bot,
  Brain,
  Cpu,
  Download,
  Globe2,
  HardDrive,
  Heart,
  Info,
  Lock,
  MemoryStick,
  Mic,
  MonitorSmartphone,
  Radio,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { useToast } from '@/hooks/use-toast'
import { useVoice } from '../use-voice'
import {
  DEFAULT_VOICE_PREFERENCES,
  VAD_LEVEL_THRESHOLD,
  VOICE_PREFS_STORAGE_KEY,
  type ActivityItem,
  type PermissionItem,
  type SettingsState,
  type VadSensitivityLevel,
  type View,
  type VoiceLanguage,
  type VoicePreferences,
} from '../types'

const VOICE_OPTIONS = [
  { id: 'neerja', label: 'Neerja - warm, intelligent (Natural Indian English female)' },
  { id: 'neerja-expressive', label: 'Neerja - expressive, friendly (Natural Indian English female)' },
  { id: 'swara', label: 'Swara - fluent Hindi (Natural female)' },
]

const VOICE_LANGUAGES: { id: VoiceLanguage; label: string; hint: string }[] = [
  { id: 'en', label: 'English', hint: 'Clear global & Indian English' },
  { id: 'hi', label: 'Hindi', hint: 'Natural Hindi responses' },
  { id: 'hinglish', label: 'Hinglish', hint: 'Conversational Hindi + English mix' },
]

const VAD_LEVELS: VadSensitivityLevel[] = ['low', 'medium', 'high']

const KIND_ICON: Record<string, { icon: typeof Bot; className: string }> = {
  chat: { icon: Bot, className: 'bg-amber-500/15 text-amber-400' },
  task: { icon: Zap, className: 'bg-amber-500/15 text-amber-300' },
  tool: { icon: ActivityIcon, className: 'bg-sky-500/15 text-sky-400' },
  voice: { icon: Mic, className: 'bg-amber-500/15 text-amber-400' },
  system: { icon: Cpu, className: 'bg-sky-500/15 text-sky-400' },
  permission: { icon: ShieldCheck, className: 'bg-amber-500/15 text-amber-300' },
  device: { icon: MonitorSmartphone, className: 'bg-sky-500/15 text-sky-400' },
}

interface ServerStats {
  host: string
  platform: string
  cpuPercent: number
  cores: number
  mem: { total: number; used: number; percent: number }
  disk: { total: number; used: number; percent: number } | null
  uptimeSeconds: number
  load: number
  processes: { pid: string; name: string; cpu: string; mem: string }[]
}

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`

const LEVEL_LABEL: Record<number, string> = { 1: 'Auto', 2: 'Ask me', 3: 'Never' }

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const m = Math.floor(diff / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

function readStoredVoicePrefs(): VoicePreferences {
  if (typeof window === 'undefined') return DEFAULT_VOICE_PREFERENCES
  try {
    const raw = window.localStorage.getItem(VOICE_PREFS_STORAGE_KEY)
    if (!raw) return DEFAULT_VOICE_PREFERENCES
    const parsed = JSON.parse(raw) as Partial<VoicePreferences>
    const vadSensitivity: VadSensitivityLevel =
      parsed.vadSensitivity === 'low' || parsed.vadSensitivity === 'medium' || parsed.vadSensitivity === 'high'
        ? parsed.vadSensitivity
        : DEFAULT_VOICE_PREFERENCES.vadSensitivity
    const language: VoiceLanguage =
      parsed.language === 'en' || parsed.language === 'hi' || parsed.language === 'hinglish'
        ? parsed.language
        : DEFAULT_VOICE_PREFERENCES.language
    const speed =
      typeof parsed.speed === 'number' && parsed.speed >= 0.5 && parsed.speed <= 2
        ? parsed.speed
        : DEFAULT_VOICE_PREFERENCES.speed
    return {
      speed,
      language,
      vadSensitivity,
      vadThreshold: VAD_LEVEL_THRESHOLD[vadSensitivity].threshold,
      pushToTalk: Boolean(parsed.pushToTalk),
    }
  } catch {
    return DEFAULT_VOICE_PREFERENCES
  }
}

function persistVoicePrefs(prefs: VoicePreferences) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(VOICE_PREFS_STORAGE_KEY, JSON.stringify(prefs))
    window.dispatchEvent(new CustomEvent('aria:voice-prefs-updated', { detail: prefs }))
  } catch {
    /* ignore storage quota errors */
  }
}

/* ------------------------------------------------------------------ */

export function SettingsView({
  onNavigate,
  settings,
  onSettingsSaved,
  deviceConnected,
  onDeviceChanged,
}: {
  onNavigate?: (v: View) => void
  settings?: SettingsState | null
  onSettingsSaved?: (s: SettingsState) => void
  deviceConnected?: boolean
  onDeviceChanged?: (connected: boolean) => void
}) {
  const { toast } = useToast()
  const voice = useVoice()

  // profile form
  const [name, setName] = useState('')
  const [voiceId, setVoiceId] = useState('neerja')
  const [rate, setRate] = useState(1)
  const [voiceEnabled, setVoiceEnabled] = useState(true)
  const [autoSpeak, setAutoSpeak] = useState(true)
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>('en')
  const [vadSensitivity, setVadSensitivity] = useState<VadSensitivityLevel>('medium')
  const [pushToTalk, setPushToTalk] = useState(false)
  const [saving, setSaving] = useState(false)
  const [fetched, setFetched] = useState(false)

  // Load local voice preferences on mount
  useEffect(() => {
    const stored = readStoredVoicePrefs()
    setVoiceLanguage(stored.language)
    setVadSensitivity(stored.vadSensitivity)
    setPushToTalk(stored.pushToTalk)
    if (!settings) setRate(stored.speed)
  }, [settings])

  const updateVoicePrefs = useCallback(
    (patch: Partial<VoicePreferences>) => {
      const nextSensitivity = patch.vadSensitivity ?? vadSensitivity
      const next: VoicePreferences = {
        speed: patch.speed ?? rate,
        language: patch.language ?? voiceLanguage,
        vadSensitivity: nextSensitivity,
        vadThreshold: VAD_LEVEL_THRESHOLD[nextSensitivity].threshold,
        pushToTalk: patch.pushToTalk ?? pushToTalk,
      }
      persistVoicePrefs(next)
    },
    [pushToTalk, rate, vadSensitivity, voiceLanguage],
  )

  const applySettings = useCallback((s: SettingsState | null | undefined) => {
    if (!s) return
    setName(s.userName ?? '')
    setVoiceId(s.voice && s.voice !== 'tongtong' && s.voice !== 'aarav' ? s.voice : 'neerja')
    setRate(typeof s.speechRate === 'number' ? s.speechRate : 1)
    setVoiceEnabled(Boolean(s.voiceEnabled))
    setAutoSpeak(Boolean(s.autoSpeak))
  }, [])

  const fetchSettings = useCallback(async () => {
    const res = await fetch('/api/settings').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data?.settings) {
      applySettings(data.settings)
      onSettingsSaved?.(data.settings)
    }
    setFetched(true)
  }, [applySettings, onSettingsSaved])

  useEffect(() => {
    if (settings) applySettings(settings)
    if (!settings) void fetchSettings()
  }, [settings, applySettings, fetchSettings])

  const saveProfile = async () => {
    if (saving) return
    setSaving(true)
    try {
      updateVoicePrefs({
        speed: rate,
        language: voiceLanguage,
        vadSensitivity,
        pushToTalk,
      })

      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          userName: name.trim(),
          voice: voiceId,
          speechRate: String(rate),
          voiceEnabled: String(voiceEnabled),
          autoSpeak: String(autoSpeak),
        }),
      }).catch(() => null)
      if (res?.ok) {
        const fresh = await fetch('/api/settings').catch(() => null)
        const data = fresh ? await fresh.json().catch(() => null) : null
        if (data?.settings) {
          applySettings(data.settings)
          onSettingsSaved?.({
            ...data.settings,
            voiceLanguage,
            vadSensitivity,
            pushToTalk,
          })
        }
        toast({ title: 'Saved', description: 'Voice preferences & Aria settings updated.' })
      } else {
        toast({
          title: 'Saved locally',
          description: 'Voice preferences saved to this browser; server settings could not be reached.',
        })
      }
    } finally {
      setSaving(false)
    }
  }

  const testVoice = () => {
    if (voice.speaking) {
      voice.stop()
      return
    }
    const sampleByLang: Record<VoiceLanguage, string> = {
      en: `Hi${name.trim() ? ` ${name.trim()}` : ''}, this is my voice at ${rate.toFixed(1)}x speed.`,
      hi: `Namaste${name.trim() ? ` ${name.trim()}` : ''}, main Aria hoon. Aapki awaaz ki settings taiyar hain.`,
      hinglish: `Hey${name.trim() ? ` ${name.trim()}` : ''}, sab set hai! Main ab ${rate.toFixed(1)}x speed par baat kar rahi hoon.`,
    }
    void voice.speak(sampleByLang[voiceLanguage], voiceId, rate)
  }

  const vadIndex = VAD_LEVELS.indexOf(vadSensitivity)
  const vadMeta = VAD_LEVEL_THRESHOLD[vadSensitivity]

  return (
    <div className="aria-rise mx-auto w-full max-w-5xl space-y-4 p-4 pb-10 sm:p-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight text-[#f5f2eb]">
          <SettingsIcon className="h-6 w-6 shrink-0 text-amber-400" />
          Settings
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Aria&apos;s identity, voice preferences, limits, and the machine she runs on.
        </p>
      </div>

      <Tabs defaultValue="profile" className="space-y-4">
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1 rounded-xl border border-white/[0.08] bg-[#111114] p-1">
          <TabsTrigger value="profile" className="flex-1 rounded-lg text-xs transition-all duration-200 sm:flex-none">
            Profile &amp; voice
          </TabsTrigger>
          <TabsTrigger value="permissions" className="flex-1 rounded-lg text-xs transition-all duration-200 sm:flex-none">
            Permissions
          </TabsTrigger>
          <TabsTrigger value="system" className="flex-1 rounded-lg text-xs transition-all duration-200 sm:flex-none">
            System
          </TabsTrigger>
          <TabsTrigger value="data" className="flex-1 rounded-lg text-xs transition-all duration-200 sm:flex-none">
            Data &amp; activity
          </TabsTrigger>
          <TabsTrigger value="about" className="flex-1 rounded-lg text-xs transition-all duration-200 sm:flex-none">
            About
          </TabsTrigger>
        </TabsList>

        {/* ---------------- profile & voice ---------------- */}
        <TabsContent value="profile" className="space-y-4">
          {!fetched && !settings ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-64 rounded-xl bg-white/[0.06]" />
              <Skeleton className="h-72 rounded-2xl bg-white/[0.05]" />
            </div>
          ) : (
            <Card className="border-white/[0.08] bg-[#111114]/90 transition-all duration-200">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-[15px] text-[#f5f2eb]">
                  <Volume2 className="h-4 w-4 text-amber-400" /> Profile &amp; voice preferences
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="grid gap-5 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="settings-name">What should Aria call you?</Label>
                    <Input
                      id="settings-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name or nickname"
                      maxLength={40}
                      className="rounded-xl border-white/10 bg-[#0a0a0a]/80"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label>Her voice</Label>
                    <Select value={voiceId} onValueChange={setVoiceId}>
                      <SelectTrigger className="w-full rounded-xl border-white/10 bg-[#0a0a0a]/80" aria-label="Voice">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-white/10 bg-[#141418]">
                        {VOICE_OPTIONS.map((v) => (
                          <SelectItem key={v.id} value={v.id}>
                            <span className="flex items-center gap-2">
                              <Volume2 className="h-3.5 w-3.5 text-amber-400" />
                              {v.label}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Voice Speed Slider (0.5x - 2.0x) */}
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <Label className="text-sm font-medium text-[#f5f2eb]">Voice speed</Label>
                      <p className="text-xs text-muted-foreground">Adjust Aria&apos;s speaking pace (0.5x – 2.0x)</p>
                    </div>
                    <Badge variant="outline" className="border-sky-500/30 bg-sky-500/10 font-mono text-xs tabular-nums text-sky-300">
                      {rate.toFixed(1)}x
                    </Badge>
                  </div>
                  <Slider
                    value={[rate]}
                    min={0.5}
                    max={2.0}
                    step={0.1}
                    onValueChange={(v) => {
                      const nextSpeed = v[0] ?? rate
                      setRate(nextSpeed)
                      updateVoicePrefs({ speed: nextSpeed })
                    }}
                    aria-label="Voice speed"
                  />
                  <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
                    <span>0.5x Slow</span>
                    <span>1.0x Normal</span>
                    <span>2.0x Fast</span>
                  </div>
                </div>

                {/* Voice Language Preference (English / Hindi / Hinglish) */}
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <Label className="flex items-center gap-2 text-sm font-medium text-[#f5f2eb]">
                        <Globe2 className="h-4 w-4 text-amber-400" />
                        Voice language preference
                      </Label>
                      <p className="text-xs text-muted-foreground">Preferred spoken language &amp; phrasing style</p>
                    </div>
                    <Badge variant="outline" className="border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-300">
                      {VOICE_LANGUAGES.find((l) => l.id === voiceLanguage)?.label}
                    </Badge>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Voice language preference">
                    {VOICE_LANGUAGES.map((lang) => {
                      const active = voiceLanguage === lang.id
                      return (
                        <button
                          key={lang.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => {
                            setVoiceLanguage(lang.id)
                            updateVoicePrefs({ language: lang.id })
                          }}
                          className={cn(
                            'rounded-xl border px-3 py-2.5 text-left transition-all duration-200 ease-out',
                            active
                              ? 'border-amber-500/50 bg-amber-500/15 text-[#f5f2eb] shadow-[0_0_16px_-6px_rgba(245,158,11,0.45)]'
                              : 'border-white/[0.08] bg-[#111114]/70 text-muted-foreground hover:border-white/20 hover:text-[#f5f2eb]',
                          )}
                        >
                          <p className={cn('text-xs font-semibold', active && 'text-amber-300')}>{lang.label}</p>
                          <p className="mt-0.5 text-[11px] text-muted-foreground">{lang.hint}</p>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* VAD Sensitivity Slider (Low / Medium / High -> energy threshold) */}
                <div className={cn(
                  'space-y-3 rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-4 transition-opacity duration-200',
                  pushToTalk && 'opacity-60',
                )}>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <Label className="flex items-center gap-2 text-sm font-medium text-[#f5f2eb]">
                        <Radio className="h-4 w-4 text-sky-400" />
                        VAD sensitivity
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        Maps to speech-gate threshold ({pushToTalk ? 'disabled while Push-to-Talk is on' : 'active in hands-free mode'})
                      </p>
                    </div>
                    <Badge variant="outline" className="border-sky-500/30 bg-sky-500/10 font-mono text-[11px] text-sky-300">
                      {vadMeta.label} · {vadMeta.db} ({vadMeta.threshold})
                    </Badge>
                  </div>
                  <Slider
                    value={[vadIndex === -1 ? 1 : vadIndex]}
                    min={0}
                    max={2}
                    step={1}
                    disabled={pushToTalk}
                    onValueChange={([idx]) => {
                      const nextLevel = VAD_LEVELS[idx ?? 1] ?? 'medium'
                      setVadSensitivity(nextLevel)
                      updateVoicePrefs({ vadSensitivity: nextLevel })
                    }}
                    aria-label="VAD sensitivity"
                  />
                  <div className="grid grid-cols-3 gap-2 pt-0.5">
                    {VAD_LEVELS.map((lv) => {
                      const active = vadSensitivity === lv
                      const info = VAD_LEVEL_THRESHOLD[lv]
                      return (
                        <button
                          key={lv}
                          type="button"
                          disabled={pushToTalk}
                          onClick={() => {
                            setVadSensitivity(lv)
                            updateVoicePrefs({ vadSensitivity: lv })
                          }}
                          className={cn(
                            'rounded-lg border px-2 py-1.5 text-center text-[11px] transition-all duration-200',
                            active
                              ? 'border-sky-400/50 bg-sky-500/15 font-medium text-sky-300'
                              : 'border-white/[0.06] bg-white/[0.02] text-muted-foreground hover:text-[#f5f2eb]',
                          )}
                        >
                          {info.label} ({info.db})
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Voice switches + Push-to-talk toggle */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-3.5">
                    <div>
                      <p className="text-sm font-medium text-[#f5f2eb]">Push-to-talk mode</p>
                      <p className="text-xs text-muted-foreground">
                        Alternative to automatic VAD — hold mic or Spacebar to speak
                      </p>
                    </div>
                    <Switch
                      checked={pushToTalk}
                      onCheckedChange={(checked) => {
                        setPushToTalk(checked)
                        updateVoicePrefs({ pushToTalk: checked })
                      }}
                      aria-label="Push-to-talk mode"
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-3.5">
                    <div>
                      <p className="text-sm font-medium text-[#f5f2eb]">Voice mode</p>
                      <p className="text-xs text-muted-foreground">Mic input + she speaks replies out loud</p>
                    </div>
                    <Switch checked={voiceEnabled} onCheckedChange={setVoiceEnabled} aria-label="Voice mode" />
                  </div>
                  <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#0a0a0a]/60 p-3.5">
                    <div>
                      <p className="text-sm font-medium text-[#f5f2eb]">Speak replies automatically</p>
                      <p className="text-xs text-muted-foreground">Every answer, out loud - not just on play</p>
                    </div>
                    <Switch checked={autoSpeak} onCheckedChange={setAutoSpeak} aria-label="Speak replies automatically" />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button
                    onClick={() => void saveProfile()}
                    disabled={saving}
                    className="gap-1.5 rounded-xl bg-amber-500 text-zinc-950 transition-colors duration-200 hover:bg-amber-400"
                  >
                    {saving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                    Save preferences
                  </Button>
                  <Button
                    variant="outline"
                    onClick={testVoice}
                    className="gap-1.5 rounded-xl border-white/10 hover:border-amber-500/40"
                    disabled={voice.loadingVoice}
                  >
                    {voice.speaking || voice.loadingVoice ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5 text-amber-400" />}
                    {voice.speaking ? 'Stop' : voice.loadingVoice ? 'Loading...' : 'Test voice'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* ---------------- permissions ---------------- */}
        <TabsContent value="permissions" className="space-y-4">
          <PermissionsSection />
        </TabsContent>

        {/* ---------------- system ---------------- */}
        <TabsContent value="system" className="space-y-4">
          <SystemSection deviceConnected={deviceConnected} onNavigate={onNavigate} />
        </TabsContent>

        {/* ---------------- data & activity ---------------- */}
        <TabsContent value="data" className="space-y-4">
          <DataSection onNavigate={onNavigate} />
        </TabsContent>

        {/* ---------------- about ---------------- */}
        <TabsContent value="about" className="space-y-4">
          <Card className="border-white/[0.08] bg-[#111114]/90">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-[15px]">
                <Heart className="h-4 w-4 text-amber-400" /> What Aria is
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                Aria is a personal AI assistant that actually does the work: research, CRM, outreach drafts,
                lessons, reports and file tasks. She figures out the how - you decide the what.
              </p>
              <div className="rounded-2xl border border-white/[0.08] bg-[#0a0a0a]/60 p-4">
                <p className="flex items-center gap-2 text-[13px] font-semibold">
                  <ShieldCheck className="h-4 w-4 text-amber-400" /> Her hard limits
                </p>
                <ul className="mt-2 space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-muted-foreground" style={{ listStyle: 'disc' }}>
                  <li>Level 3 destructive actions never run - deletes, formatting, purchases and credential exposure are blocked in code, not just promised.</li>
                  <li>Nothing is ever sent to another person or service without your explicit approval first.</li>
                  <li>Her memories and your data stay on this machine - the only outward calls are the AI brain and the searches you asked for.</li>
                </ul>
              </div>
              <p className="text-[11.5px] text-muted-foreground">
                She is honest about what she cannot do - a broken answer beats a pretty fake one.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* device bridge quick control */}
      <BridgeRow deviceConnected={deviceConnected} onNavigate={onNavigate} onDeviceChanged={onDeviceChanged} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Permissions section                                                 */
/* ------------------------------------------------------------------ */

function PermissionsSection() {
  const { toast } = useToast()
  const [permissions, setPermissions] = useState<PermissionItem[] | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/permissions').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    setPermissions(data?.permissions ?? [])
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const setLevel = async (p: PermissionItem, level: number) => {
    if (level < p.floor || level === p.level) return
    setPermissions((prev) => (prev ? prev.map((x) => (x.action === p.action ? { ...x, level } : x)) : prev))
    const res = await fetch('/api/permissions', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: p.action, level }),
    }).catch(() => null)
    if (res?.ok) {
      toast({
        title: `${p.name}: ${LEVEL_LABEL[level] ?? level}`,
        description:
          level === 1 ? 'Aria runs this without asking now.' : level === 2 ? 'Aria will pause and ask you first.' : 'Blocked - Aria will never run this.',
      })
    } else {
      toast({ title: 'Could not change that permission', description: 'Try again in a moment.' })
    }
    await load()
  }

  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
          <ShieldCheck className="h-4 w-4" />
        </span>
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          You decide what she may do alone, what needs your OK, and what never happens. Locked actions can never be
          unlocked - by you or by Aria.
        </p>
      </div>

      {permissions === null ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-14 rounded-xl bg-white/[0.05]" />
          ))}
        </div>
      ) : (
        <Card className="border-white/[0.08] bg-[#111114]/90">
          <CardContent className="divide-y divide-white/[0.06] p-0">
            {permissions.map((p) => (
              <div key={p.action} className="flex items-center gap-3 p-3.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-[13px] font-medium text-[#f5f2eb]">
                    {p.name}
                    {p.floor === 3 && <Lock className="h-3 w-3 text-red-400" aria-label="locked" />}
                  </p>
                  <p className="text-[11.5px] leading-snug text-muted-foreground">{p.description}</p>
                </div>
                {p.floor === 3 ? (
                  <Badge variant="outline" className="shrink-0 border-0 bg-red-500/15 px-2 text-[10px] text-red-400">
                    locked
                  </Badge>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5 rounded-xl border border-white/[0.08] bg-[#0a0a0a]/80 p-0.5" role="group" aria-label={`${p.name} permission level`}>
                    {[1, 2, 3].map((lv) => {
                      const allowed = lv >= p.floor
                      const active = p.level === lv
                      return (
                        <button
                          key={lv}
                          type="button"
                          disabled={!allowed}
                          onClick={() => void setLevel(p, lv)}
                          aria-pressed={active}
                          aria-label={`${p.name}: ${LEVEL_LABEL[lv]}`}
                          title={allowed ? LEVEL_LABEL[lv] : `Cannot go below ${LEVEL_LABEL[p.floor]}`}
                          className={cn(
                            'rounded-lg px-2 py-1 text-[11px] font-medium transition-colors duration-200',
                            active
                              ? lv === 1
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : lv === 2
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-red-500/15 text-red-400'
                              : 'text-muted-foreground hover:text-[#f5f2eb]',
                            !allowed && 'cursor-not-allowed opacity-35',
                          )}
                        >
                          {LEVEL_LABEL[lv]}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* System section                                                      */
/* ------------------------------------------------------------------ */

function Gauge({ icon, label, percent, detail }: { icon: ReactNode; label: string; percent: number; detail: string }) {
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="text-sky-400">{icon}</span>
        <p className="text-xs font-medium">{label}</p>
        <span className="ml-auto font-mono text-sm font-semibold tabular-nums text-sky-300">{Math.round(percent)}%</span>
      </div>
      <Progress
        value={percent}
        className="mt-2.5 h-2 bg-white/[0.06] [&>div]:bg-gradient-to-r [&>div]:from-sky-500 [&>div]:to-amber-400 [&>div]:transition-all [&>div]:duration-500"
        aria-label={label}
      />
      <p className="mt-1.5 text-[11px] text-muted-foreground">{detail}</p>
    </div>
  )
}

function SystemSection({ deviceConnected, onNavigate }: { deviceConnected?: boolean; onNavigate?: (v: View) => void }) {
  const [stats, setStats] = useState<ServerStats | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/system/stats').catch(() => null)
    const data = res ? await res.json().catch(() => null) : null
    if (data?.stats) setStats(data.stats as ServerStats)
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
    const iv = setInterval(() => void load(), 10000)
    return () => clearInterval(iv)
  }, [load])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-muted-foreground">
          The machine running Aria - your laptop when you deploy locally.
        </p>
        <Button variant="outline" size="sm" className="gap-1.5 rounded-xl border-white/10" onClick={() => void load()} aria-label="Refresh system stats">
          <RefreshCw className="h-3 w-3" />
          Refresh
        </Button>
      </div>

      {stats === null ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl bg-white/[0.05]" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Gauge icon={<Cpu className="h-3.5 w-3.5" />} label={`CPU - ${stats.cores} cores`} percent={stats.cpuPercent} detail={`load ${stats.load}`} />
            <Gauge
              icon={<MemoryStick className="h-3.5 w-3.5" />}
              label="RAM"
              percent={stats.mem.percent}
              detail={`${gb(stats.mem.used)} of ${gb(stats.mem.total)}`}
            />
            <Gauge
              icon={<HardDrive className="h-3.5 w-3.5" />}
              label="Disk"
              percent={stats.disk?.percent ?? 0}
              detail={stats.disk ? `${gb(stats.disk.used)} of ${gb(stats.disk.total)}` : 'n/a'}
            />
          </div>

          <div className="rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Info className="h-3.5 w-3.5 text-sky-400" /> {stats.host} - {stats.platform}
              </p>
              <Badge variant="outline" className="border-sky-500/25 bg-sky-500/10 text-[10px] text-sky-300">
                up {Math.floor(stats.uptimeSeconds / 3600)}h {Math.floor((stats.uptimeSeconds % 3600) / 60)}m
              </Badge>
            </div>
            <div className="aria-scroll max-h-40 overflow-y-auto">
              <table className="w-full text-xs">
                <tbody>
                  {stats.processes.slice(0, 10).map((p) => (
                    <tr key={p.pid} className="border-b border-white/[0.05] last:border-0">
                      <td className="py-1.5 font-medium text-[#f5f2eb]">{p.name}</td>
                      <td className="py-1.5 text-right tabular-nums text-sky-300/80">{p.cpu}% cpu</td>
                      <td className="py-1.5 text-right tabular-nums text-muted-foreground">{p.mem}% mem</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4">
        <p className="flex items-center gap-2 text-[13px]">
          <MonitorSmartphone className={cn('h-4 w-4', deviceConnected ? 'text-sky-400' : 'text-muted-foreground')} />
          Laptop bridge:{' '}
          <span className={cn('font-medium', deviceConnected ? 'text-sky-300' : 'text-muted-foreground')}>
            {deviceConnected ? 'live' : 'not connected'}
          </span>
        </p>
        <Button variant="outline" size="sm" className="rounded-xl border-white/10" onClick={() => onNavigate?.('integrations')}>
          Manage bridge
        </Button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Data & activity section                                             */
/* ------------------------------------------------------------------ */

function DataSection({ onNavigate }: { onNavigate?: (v: View) => void }) {
  const [activity, setActivity] = useState<ActivityItem[] | null>(null)

  useEffect(() => {
    let alive = true
    fetch('/api/activity')
      .then((r) => r.json())
      .then((d) => {
        if (alive) setActivity(d.activity ?? [])
      })
      .catch(() => {
        if (alive) setActivity([])
      })
    return () => {
      alive = false
    }
  }, [])

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onNavigate?.('knowledge')}
          className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4 text-left transition-colors duration-200 hover:border-amber-500/40"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <Brain className="h-4.5 w-4.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-semibold text-[#f5f2eb]">What Aria remembers</span>
            <span className="block text-[11.5px] text-muted-foreground">Correct or delete anything she learned about you</span>
          </span>
        </button>
        <a
          href="/api/leads/export"
          className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#111114]/90 p-4 text-left transition-colors duration-200 hover:border-sky-500/40"
          aria-label="Export CRM as CSV"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
            <Download className="h-4.5 w-4.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-semibold text-[#f5f2eb]">Export CRM as CSV</span>
            <span className="block text-[11.5px] text-muted-foreground">All leads, one file, ready for any tool</span>
          </span>
        </a>
      </div>

      <Card className="border-white/[0.08] bg-[#111114]/90">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-[15px]">
            <ActivityIcon className="h-4 w-4 text-sky-400" /> Recent activity
          </CardTitle>
        </CardHeader>
        <CardContent>
          {activity === null ? (
            <div className="space-y-2.5">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-12 rounded-xl bg-white/[0.05]" />
              ))}
            </div>
          ) : activity.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-[12.5px] text-muted-foreground">
              Quiet so far - start a chat and every action she takes lands here.
            </p>
          ) : (
            <div className="space-y-2.5">
              {activity.slice(0, 15).map((a) => {
                const conf = KIND_ICON[a.kind] ?? KIND_ICON.chat
                const Icon = conf.icon
                return (
                  <div key={a.id} className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-[#0a0a0a]/60 px-3 py-2">
                    <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full', conf.className)}>
                      <Icon className="h-3 w-3" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium text-[#f5f2eb]">{a.title}</p>
                      <p className="text-[10.5px] text-muted-foreground">
                        {a.kind} - {timeAgo(a.createdAt)}
                      </p>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Bridge quick row                                                    */
/* ------------------------------------------------------------------ */

function BridgeRow({
  deviceConnected,
  onNavigate,
  onDeviceChanged,
}: {
  deviceConnected?: boolean
  onNavigate?: (v: View) => void
  onDeviceChanged?: (connected: boolean) => void
}) {
  const [busy, setBusy] = useState(false)

  const toggle = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (deviceConnected) {
        await fetch('/api/device', { method: 'DELETE' }).catch(() => null)
        onDeviceChanged?.(false)
      } else {
        onNavigate?.('integrations')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#111114]/70 p-4">
      <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', deviceConnected ? 'bg-sky-500/15 text-sky-400' : 'bg-white/[0.05] text-muted-foreground')}>
        <MonitorSmartphone className="h-4.5 w-4.5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-[#f5f2eb]">
          Laptop bridge {deviceConnected ? <span className="text-sky-300">- live</span> : '- not connected'}
        </p>
        <p className="text-[11px] text-muted-foreground">
          {deviceConnected ? 'Aria can drive your Windows laptop right now.' : 'Give Aria her hands - apps, files, typing, screenshots.'}
        </p>
      </div>
      <Button variant="outline" size="sm" className="rounded-xl border-white/10" disabled={busy} onClick={() => void toggle()}>
        {busy && <RefreshCw className="mr-1.5 h-3 w-3 animate-spin" />}
        {deviceConnected ? 'Disconnect' : 'Connect laptop'}
      </Button>
    </div>
  )
}
