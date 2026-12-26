/* Standalone check for her new voice. Runs the real provider chain and
   writes the audio to disk so it can be listened to. Not part of the app.
   Usage: bun tts-check.ts */

import { writeFileSync } from 'node:fs'
import { describeProvider, synthesize, availableVoices, voiceForText, activeProvider } from './tts.ts'

const CASES: { label: string; text: string; voice: string; style: 'general' | 'friendly' | 'calm' }[] = [
  { label: 'english', text: 'Good morning. All systems are online and ready for your instructions.', voice: 'jarvis', style: 'calm' },
  { label: 'hinglish', text: 'Theek hai, main abhi Chrome khol raha hoon. Research shuru karoon?', voice: 'jarvis', style: 'general' },
  { label: 'hindi', text: 'नमस्ते, मैं आपकी मदद के लिए तैयार हूँ। बताइए, क्या करना है?', voice: 'madhur', style: 'general' },
]

async function main() {
  console.log(`provider: ${activeProvider()} -> ${describeProvider()}`)
  console.log(`voices: ${availableVoices().map((v) => v.id).join(', ')}`)
  let failed = 0
  for (const c of CASES) {
    const pick = voiceForText(c.text, { voice: c.voice, speed: 1, style: c.style })
    const t0 = performance.now()
    try {
      const out = await synthesize(c.text, { voice: c.voice, speed: 1, style: c.style })
      const ms = Math.round(performance.now() - t0)
      const file = `./tts-check-${c.label}.${out.mime === 'audio/mpeg' ? 'mp3' : 'wav'}`
      writeFileSync(file, out.audio)
      console.log(`PASS ${c.label}: ${ms}ms, ${out.audio.length} bytes, voice=${out.voice} (picked ${pick.voice}), provider=${out.provider} -> ${file}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${c.label}: ${e instanceof Error ? e.message : e}`)
    }
  }
  process.exit(failed ? 1 : 0)
}

void main()
