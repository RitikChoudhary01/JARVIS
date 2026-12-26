'use client'

import { cn } from '@/lib/utils'

export type OrbState =
  | 'idle'
  | 'listening'
  | 'speaking'
  | 'thinking'
  | 'working'
  | 'researching'

/**
 * Aria's presence - a small ember of light that breathes when she's here,
 * spins while she thinks, and orbits while she works.
 */
export function Orb({
  size = 40,
  state = 'idle',
  hero = false,
  className,
}: {
  size?: number
  state?: OrbState
  hero?: boolean
  className?: string
}) {
  const active = state !== 'idle'
  const spinning = state === 'thinking' || state === 'working' || state === 'researching'
  const isListening = state === 'listening'
  const isResearching = state === 'researching'
  const isSpeaking = state === 'speaking'

  const glowColor = isListening || isResearching
    ? 'radial-gradient(circle, rgba(56, 189, 248, 0.45), transparent 70%)'
    : 'radial-gradient(circle, rgba(245, 158, 11, 0.52), transparent 70%)'

  const sphereGradient = isListening
    ? 'conic-gradient(from 210deg, #0284c7, #38bdf8, #f59e0b, #0284c7)'
    : isResearching
      ? 'conic-gradient(from 210deg, #0ea5e9, #fbbf24, #38bdf8, #0284c7)'
      : 'conic-gradient(from 210deg, #b45309, #fbbf24, #d97706, #92400e)'

  return (
    <div
      className={cn(
        'relative shrink-0 select-none transition-transform duration-300 ease-out',
        state === 'idle' && 'aria-float',
        className,
      )}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {/* her breath - the glow around her */}
      <div
        className={cn(
          'absolute -inset-[20%] rounded-full blur-lg transition-opacity duration-300 ease-out',
          active ? 'opacity-80' : 'aria-breathe opacity-45',
        )}
        style={{ background: glowColor }}
      />

      {/* the nearest orbit - speeds up when her mind is turning */}
      <div
        className={cn(
          'absolute -inset-[24%] rounded-full transition-all duration-300 ease-out',
          spinning && 'aria-spin-fast',
        )}
      >
        <div
          className="aria-orbit-ring absolute inset-0 transition-colors duration-300"
          style={{
            animationDuration: active ? '6s' : '16s',
            borderColor:
              isListening || isResearching
                ? 'rgba(56, 189, 248, 0.45)'
                : 'rgba(245, 158, 11, 0.38)',
          }}
        />
      </div>

      {/* hero only - the far orbits, slow and calm */}
      {hero && (
        <>
          <div className="aria-spin-slow absolute -inset-[48%] rounded-full">
            <div
              className="aria-orbit-ring absolute inset-0"
              style={{
                animationDuration: '28s',
                borderColor: 'rgba(245, 158, 11, 0.26)',
              }}
            />
          </div>
          <div
            className="aria-spin-slow absolute -inset-[82%] rounded-full"
            style={{ animationDirection: 'reverse', animationDuration: '46s' }}
          >
            <div
              className="aria-orbit-ring absolute inset-0"
              style={{
                animationDuration: '44s',
                borderColor: 'rgba(245, 158, 11, 0.22)',
              }}
            />
          </div>
        </>
      )}

      {/* the sphere - ember and amber, turning when she works */}
      <div
        className={cn(
          'absolute inset-0 overflow-hidden rounded-full transition-all duration-300 ease-out',
          spinning && 'aria-spin-slow',
        )}
        style={{
          background: sphereGradient,
          boxShadow: isListening
            ? 'inset 0 0 12px rgba(0, 0, 0, 0.4), 0 4px 20px -4px rgba(56, 189, 248, 0.48)'
            : 'inset 0 0 12px rgba(0, 0, 0, 0.4), 0 4px 20px -4px rgba(245, 158, 11, 0.45)',
        }}
      />

      {/* the still center - warm white and amber */}
      <div
        className="absolute inset-[30%] rounded-full transition-all duration-300 ease-out"
        style={{
          background: isListening
            ? 'radial-gradient(circle at 38% 32%, #f0f9ff, #38bdf8 78%)'
            : 'radial-gradient(circle at 38% 32%, #fffbeb, #f59e0b 78%)',
          boxShadow: 'inset 0 -2px 6px rgba(0, 0, 0, 0.25)',
        }}
      />

      {/* listening - she hears you */}
      {isListening && (
        <span
          className="aria-eq absolute inset-0 m-auto text-white/95"
          style={{ height: size * 0.28 }}
        >
          <span />
          <span />
          <span />
          <span />
        </span>
      )}

      {/* speaking - her voice carries */}
      {isSpeaking && (
        <div
          className="absolute inset-0 animate-pulse rounded-full"
          style={{
            boxShadow: '0 0 26px 7px rgba(245, 158, 11, 0.36)',
          }}
        />
      )}
    </div>
  )
}
