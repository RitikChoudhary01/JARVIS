'use client'

import { useEffect, useRef } from 'react'
import { VoiceState, type LivePhase } from './protocol'

/* ------------------------------------------------------------------------
   ARIA LIVE ORB - her presence on the call.

   A sphere of embers mapped directly to her 13 real-time voice states:
   soft blue breath while listening, bright pulse on speech detection,
   amber/yellow spin while processing/thinking, radiant orange-ember while
   speaking, quick flash-then-dim on barge-in, fade on cancel, dim yellow
   pulse while reconnecting, and red pulse on error.
------------------------------------------------------------------------- */

interface Particle {
  x: number
  y: number
  z: number
  lat: number
  lon: number
  hueOffset: number
  size: number
  drift: number
}

interface OrbVisual {
  rot: number
  scale: number
  glow: number
  dim: number
  flash: number
  breathSpeed: number
  pulseAmp: number
  hue: number
  sat: number
  haloR: number
  haloG: number
  haloB: number
  heartR: number
  heartG: number
  heartB: number
}

const STATE_VISUAL: Record<VoiceState, OrbVisual> = {
  [VoiceState.IDLE]: {
    rot: 0.14,
    scale: 0.98,
    glow: 0.35,
    dim: 0.48,
    flash: 0,
    breathSpeed: 0.6,
    pulseAmp: 0.015,
    hue: 16,
    sat: 48,
    haloR: 160,
    haloG: 72,
    haloB: 62,
    heartR: 185,
    heartG: 94,
    heartB: 72,
  },
  [VoiceState.CONNECTING]: {
    rot: 0.45,
    scale: 0.99,
    glow: 0.65,
    dim: 0.18,
    flash: 0,
    breathSpeed: 1.5,
    pulseAmp: 0.025,
    hue: 214,
    sat: 64,
    haloR: 84,
    haloG: 142,
    haloB: 228,
    heartR: 112,
    heartG: 168,
    heartB: 245,
  },
  [VoiceState.LISTENING]: {
    rot: 0.24,
    scale: 1.02,
    glow: 0.85,
    dim: 0.04,
    flash: 0,
    breathSpeed: 0.75,
    pulseAmp: 0.02,
    hue: 212,
    sat: 72,
    haloR: 72,
    haloG: 146,
    haloB: 242,
    heartR: 108,
    heartG: 176,
    heartB: 252,
  },
  [VoiceState.SPEECH_DETECTED]: {
    rot: 0.42,
    scale: 1.06,
    glow: 1.18,
    dim: 0,
    flash: 0,
    breathSpeed: 3.4,
    pulseAmp: 0.045,
    hue: 202,
    sat: 82,
    haloR: 96,
    haloG: 184,
    haloB: 255,
    heartR: 142,
    heartG: 212,
    heartB: 255,
  },
  [VoiceState.PROCESSING]: {
    rot: 1.48,
    scale: 0.97,
    glow: 1.08,
    dim: 0,
    flash: 0,
    breathSpeed: 2.2,
    pulseAmp: 0.024,
    hue: 40,
    sat: 82,
    haloR: 230,
    haloG: 162,
    haloB: 48,
    heartR: 246,
    heartG: 188,
    heartB: 72,
  },
  [VoiceState.THINKING]: {
    rot: 1.68,
    scale: 0.96,
    glow: 1.15,
    dim: 0,
    flash: 0,
    breathSpeed: 2.6,
    pulseAmp: 0.028,
    hue: 44,
    sat: 85,
    haloR: 240,
    haloG: 178,
    haloB: 52,
    heartR: 252,
    heartG: 204,
    heartB: 82,
  },
  [VoiceState.RESEARCHING]: {
    rot: 1.85,
    scale: 0.98,
    glow: 1.12,
    dim: 0,
    flash: 0,
    breathSpeed: 2.8,
    pulseAmp: 0.03,
    hue: 186,
    sat: 76,
    haloR: 64,
    haloG: 192,
    haloB: 214,
    heartR: 108,
    heartG: 222,
    heartB: 234,
  },
  [VoiceState.EXECUTING_TOOL]: {
    rot: 1.56,
    scale: 1.0,
    glow: 1.14,
    dim: 0,
    flash: 0,
    breathSpeed: 2.4,
    pulseAmp: 0.03,
    hue: 34,
    sat: 84,
    haloR: 235,
    haloG: 146,
    haloB: 44,
    heartR: 250,
    heartG: 176,
    heartB: 68,
  },
  [VoiceState.SPEAKING]: {
    rot: 0.55,
    scale: 1.03,
    glow: 1.25,
    dim: 0,
    flash: 0,
    breathSpeed: 1.6,
    pulseAmp: 0.032,
    hue: 14,
    sat: 72,
    haloR: 196,
    haloG: 72,
    haloB: 54,
    heartR: 224,
    heartG: 108,
    heartB: 72,
  },
  [VoiceState.INTERRUPTED]: {
    rot: 0.08,
    scale: 0.92,
    glow: 0.35,
    dim: 0.58,
    flash: 1,
    breathSpeed: 0.9,
    pulseAmp: 0.01,
    hue: 26,
    sat: 55,
    haloR: 220,
    haloG: 168,
    haloB: 120,
    heartR: 210,
    heartG: 148,
    heartB: 108,
  },
  [VoiceState.CANCELLING]: {
    rot: 0.06,
    scale: 0.88,
    glow: 0.14,
    dim: 0.84,
    flash: 0,
    breathSpeed: 0.5,
    pulseAmp: 0.008,
    hue: 16,
    sat: 35,
    haloR: 140,
    haloG: 80,
    haloB: 72,
    heartR: 140,
    heartG: 84,
    heartB: 76,
  },
  [VoiceState.RECONNECTING]: {
    rot: 0.34,
    scale: 0.98,
    glow: 0.48,
    dim: 0.36,
    flash: 0,
    breathSpeed: 2.3,
    pulseAmp: 0.04,
    hue: 48,
    sat: 70,
    haloR: 212,
    haloG: 178,
    haloB: 62,
    heartR: 224,
    heartG: 192,
    heartB: 78,
  },
  [VoiceState.ERROR]: {
    rot: 0.12,
    scale: 1.0,
    glow: 0.82,
    dim: 0.14,
    flash: 0,
    breathSpeed: 3.3,
    pulseAmp: 0.052,
    hue: 2,
    sat: 84,
    haloR: 228,
    haloG: 54,
    haloB: 54,
    heartR: 242,
    heartG: 72,
    heartB: 66,
  },
}

function phaseToVoiceState(phase: LivePhase): VoiceState {
  switch (phase) {
    case 'idle':
      return VoiceState.IDLE
    case 'connecting':
      return VoiceState.CONNECTING
    case 'listening':
    case 'muted':
      return VoiceState.LISTENING
    case 'user':
    case 'speech_detected':
      return VoiceState.SPEECH_DETECTED
    case 'processing':
      return VoiceState.PROCESSING
    case 'thinking':
      return VoiceState.THINKING
    case 'researching':
      return VoiceState.RESEARCHING
    case 'executing_tool':
      return VoiceState.EXECUTING_TOOL
    case 'speaking':
      return VoiceState.SPEAKING
    case 'interrupted':
      return VoiceState.INTERRUPTED
    case 'cancelling':
      return VoiceState.CANCELLING
    case 'reconnecting':
      return VoiceState.RECONNECTING
    case 'error':
      return VoiceState.ERROR
  }
}

function makeParticles(count: number): Particle[] {
  const pts: Particle[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2
    const radius = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = golden * i
    const jitter = 0.94 + Math.random() * 0.12
    const lat = Math.asin(y)
    pts.push({
      x: Math.cos(theta) * radius * jitter,
      y: y * jitter,
      z: Math.sin(theta) * radius * jitter,
      lat,
      lon: theta,
      hueOffset: (y + 1) * 0.5 * 18 + (Math.random() - 0.5) * 6,
      size: 0.7 + Math.random() * 1.1,
      drift: 0.5 + Math.random() * 1.5,
    })
  }
  return pts
}

export function LiveOrb({
  size,
  phase,
  voiceState,
  levels,
  onTap,
}: {
  size: number
  phase: LivePhase
  voiceState?: VoiceState
  levels: () => { mic: number; speak: number; wave: number[] }
  onTap: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const phaseRef = useRef<LivePhase>(phase)
  const stateRef = useRef<VoiceState>(voiceState ?? phaseToVoiceState(phase))
  const levelsRef = useRef(levels)

  useEffect(() => {
    phaseRef.current = phase
    stateRef.current = voiceState ?? phaseToVoiceState(phase)
    levelsRef.current = levels
  }, [phase, voiceState, levels])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = size * dpr
    canvas.height = size * dpr
    ctx.scale(dpr, dpr)

    const particles = makeParticles(340)
    let raf = 0
    let t = 0
    let last = performance.now()
    let prevState: VoiceState = stateRef.current
    let interruptFlash = 0
    const vis: OrbVisual = { ...STATE_VISUAL[prevState] }
    let micEma = 0
    let speakEma = 0
    const wave = new Array(48).fill(0)
    const R = size * 0.31 // sphere radius in css px

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      t += dt
      const lv = levelsRef.current()
      micEma = micEma * 0.8 + (lv.mic || 0) * 0.2
      speakEma = speakEma * 0.75 + (lv.speak || 0) * 0.25
      for (let i = 0; i < wave.length; i++) {
        const v = lv.wave?.[i] ?? 0
        wave[i] = wave[i] * 0.82 + v * 0.18
      }

      const activeState = stateRef.current
      if (activeState !== prevState) {
        if (activeState === VoiceState.INTERRUPTED) {
          interruptFlash = 1
        }
        prevState = activeState
      }

      const baseTarget = STATE_VISUAL[activeState] ?? STATE_VISUAL[VoiceState.IDLE]
      const isMuted = phaseRef.current === 'muted' && activeState === VoiceState.LISTENING
      const targetDim = isMuted ? 0.44 : baseTarget.dim
      const targetGlow = isMuted ? 0.28 : baseTarget.glow
      const targetRot = isMuted ? 0.1 : baseTarget.rot

      const ease = 1 - Math.pow(0.0015, dt) // frame-rate independent smoothing
      vis.rot += (targetRot - vis.rot) * ease * 0.75
      vis.scale += (baseTarget.scale - vis.scale) * ease
      vis.glow += (targetGlow - vis.glow) * ease
      vis.dim += (targetDim - vis.dim) * ease
      vis.breathSpeed += (baseTarget.breathSpeed - vis.breathSpeed) * ease
      vis.pulseAmp += (baseTarget.pulseAmp - vis.pulseAmp) * ease
      vis.hue += (baseTarget.hue - vis.hue) * ease
      vis.sat += (baseTarget.sat - vis.sat) * ease
      vis.haloR += (baseTarget.haloR - vis.haloR) * ease
      vis.haloG += (baseTarget.haloG - vis.haloG) * ease
      vis.haloB += (baseTarget.haloB - vis.haloB) * ease
      vis.heartR += (baseTarget.heartR - vis.heartR) * ease
      vis.heartG += (baseTarget.heartG - vis.heartG) * ease
      vis.heartB += (baseTarget.heartB - vis.heartB) * ease

      // Quick flash decay on barge-in
      interruptFlash *= Math.pow(0.015, dt)
      vis.flash = interruptFlash

      const cx = size / 2
      const cy = size / 2
      ctx.clearRect(0, 0, size, size)

      const breathe = Math.sin(t * vis.breathSpeed) * vis.pulseAmp
      const micPulse = micEma * 0.09
      const speakPulse = speakEma * 0.05
      const baseR = R * (vis.scale + breathe + micPulse + speakPulse)
      const brightness = Math.max(0.06, (0.55 + vis.glow * 0.5) * (1 - vis.dim))

      const hr = Math.round(vis.haloR)
      const hg = Math.round(vis.haloG)
      const hb = Math.round(vis.haloB)
      const cr = Math.round(vis.heartR)
      const cg = Math.round(vis.heartG)
      const cb = Math.round(vis.heartB)

      /* ---------- her halo ---------- */
      const haloR = baseR * (1.65 + micEma * 0.22 + speakEma * 0.3)
      const halo = ctx.createRadialGradient(cx, cy, baseR * 0.6, cx, cy, haloR)
      halo.addColorStop(0, `rgba(${hr}, ${hg}, ${hb}, ${0.36 * brightness})`)
      halo.addColorStop(0.55, `rgba(${Math.round(hr * 0.78)}, ${Math.round(hg * 0.72)}, ${Math.round(hb * 0.78)}, ${0.14 * brightness})`)
      halo.addColorStop(1, `rgba(${Math.round(hr * 0.6)}, ${Math.round(hg * 0.55)}, ${Math.round(hb * 0.6)}, 0)`)
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2)
      ctx.fill()

      /* ---------- the orb heart ---------- */
      const heart = ctx.createRadialGradient(
        cx - baseR * 0.22,
        cy - baseR * 0.28,
        baseR * 0.05,
        cx,
        cy,
        baseR * 0.92,
      )
      heart.addColorStop(
        0,
        `rgba(${Math.min(255, cr + 30)}, ${Math.min(255, cg + 35)}, ${Math.min(255, cb + 35)}, ${Math.min(1, 0.9 * brightness + speakEma * 0.35)})`,
      )
      heart.addColorStop(0.28, `rgba(${cr}, ${cg}, ${cb}, ${0.85 * brightness})`)
      heart.addColorStop(
        0.62,
        `rgba(${Math.round(hr * 0.68)}, ${Math.round(hg * 0.58)}, ${Math.round(hb * 0.62)}, ${0.72 * brightness})`,
      )
      heart.addColorStop(1, 'rgba(20, 10, 14, 0.06)')
      ctx.fillStyle = heart
      ctx.beginPath()
      ctx.arc(cx, cy, baseR * 0.92, 0, Math.PI * 2)
      ctx.fill()

      /* ---------- the still center ---------- */
      ctx.fillStyle = `rgba(${Math.min(255, cr + 45)}, ${Math.min(255, cg + 45)}, ${Math.min(255, cb + 45)}, ${0.16 * brightness + speakEma * 0.1})`
      ctx.beginPath()
      ctx.arc(cx - baseR * 0.1, cy - baseR * 0.14, baseR * 0.16, 0, Math.PI * 2)
      ctx.fill()

      /* ---------- her particles - additive light ---------- */
      ctx.globalCompositeOperation = 'lighter'
      const spin = t * vis.rot
      const isSpeaking = activeState === VoiceState.SPEAKING
      const isSpinning =
        activeState === VoiceState.PROCESSING ||
        activeState === VoiceState.THINKING ||
        activeState === VoiceState.RESEARCHING ||
        activeState === VoiceState.EXECUTING_TOOL

      for (const p of particles) {
        const a = p.lon + spin * p.drift
        const wob = isSpinning ? Math.sin(t * 2.4 + p.lat * 5) * 0.05 : Math.sin(t * 0.7 + p.lat * 3) * 0.02
        let r = 1
        if (isSpeaking) {
          r += Math.sin(p.lat * 6 + t * 9) * (0.05 + speakEma * 0.16)
          r += Math.sin(a * 5 + t * 12) * (0.03 + speakEma * 0.1)
        }
        const px = Math.cos(a) * Math.cos(p.lat + wob) * r
        const py = Math.sin(p.lat + wob) * r
        const pz = Math.sin(a) * Math.cos(p.lat + wob) * r
        const persp = 2.6 / (2.6 + pz)
        const sx = cx + px * baseR * persp
        const sy = cy + py * baseR * persp
        const depth = (pz + 1) / 2
        const alpha = (0.12 + depth * 0.55) * brightness * (0.5 + persp * 0.5)
        const sz = p.size * (0.55 + persp * 0.75) * (1 + speakEma * 0.35)
        const hue = vis.hue + p.hueOffset + (isSpeaking ? speakEma * 10 : 0)
        const sat = Math.max(15, vis.sat - vis.dim * 22)
        const light = 42 + depth * 22 + speakEma * 14 + vis.flash * 34
        ctx.fillStyle = `hsla(${hue}, ${sat}%, ${Math.min(92, light)}%, ${alpha})`
        ctx.beginPath()
        ctx.arc(sx, sy, sz, 0, Math.PI * 2)
        ctx.fill()
      }

      /* ---------- her voice ring ---------- */
      const ringR = baseR * 1.22
      const ringA = Math.min(1, speakEma * 2.2) * (isSpeaking ? 1 : 0)
      if (ringA > 0.02) {
        for (let i = 0; i < wave.length; i++) {
          const ang = (i / wave.length) * Math.PI * 2 - Math.PI / 2
          const h = 2 + wave[i] * baseR * 0.24
          const grad = `hsla(${8 + (i / wave.length) * 22}, 78%, ${58 + wave[i] * 20}%, ${0.24 + wave[i] * 0.5})`
          ctx.strokeStyle = grad
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.moveTo(cx + Math.cos(ang) * ringR, cy + Math.sin(ang) * ringR)
          ctx.lineTo(cx + Math.cos(ang) * (ringR + h), cy + Math.sin(ang) * (ringR + h))
          ctx.stroke()
        }
      }

      /* ---------- listening / speech ripple ---------- */
      if (
        (activeState === VoiceState.LISTENING && !isMuted) ||
        activeState === VoiceState.SPEECH_DETECTED
      ) {
        const speed = activeState === VoiceState.SPEECH_DETECTED ? 1.7 : 0.9
        const ripplePhase = (t * speed) % 1
        const rr = baseR * (1.15 + ripplePhase * 0.5)
        ctx.strokeStyle = `rgba(${hr}, ${hg}, ${hb}, ${(1 - ripplePhase) * 0.28 * (0.4 + micEma)})`
        ctx.lineWidth = activeState === VoiceState.SPEECH_DETECTED ? 1.5 : 1
        ctx.beginPath()
        ctx.arc(cx, cy, rr, 0, Math.PI * 2)
        ctx.stroke()
      }

      /* ---------- cut-in flash ---------- */
      if (vis.flash > 0.03) {
        ctx.fillStyle = `rgba(255, 240, 222, ${vis.flash * 0.34})`
        ctx.beginPath()
        ctx.arc(cx, cy, baseR * 0.95, 0, Math.PI * 2)
        ctx.fill()
      }

      ctx.globalCompositeOperation = 'source-over'
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [size])

  return (
    <button
      type="button"
      onClick={onTap}
      aria-label="Aria - tap to stop her voice"
      className="live-orb-btn block cursor-pointer border-0 bg-transparent p-0 outline-none"
      style={{ width: size, height: size }}
    >
      <canvas ref={canvasRef} style={{ width: size, height: size }} aria-hidden />
    </button>
  )
}
