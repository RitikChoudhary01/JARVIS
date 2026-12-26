/* ------------------------------------------------------------------------
   THE MUSIC BUS - one tiny client-side switchboard for her music.

   Voice (via the live room socket), chat quick-commands and the player
   UI all speak the same command language here. No React context - a
   module-level bus any corner of the app can emit to or hear from.
------------------------------------------------------------------------- */

export interface Track {
  id: string
  title: string
  kind: 'video' | 'playlist'
}

export type MusicCommandName =
  | 'play_search'
  | 'pause'
  | 'resume'
  | 'toggle'
  | 'next'
  | 'previous'
  | 'stop'
  | 'volume_up'
  | 'volume_down'
  | 'volume_set'
  | 'mute'
  | 'unmute'
  | 'seek_forward'
  | 'seek_back'
  | 'status'

export interface MusicCommand {
  command: MusicCommandName
  query?: string
  volume?: number
  note?: string
}

type Listener = (cmd: MusicCommand) => void

const listeners = new Set<Listener>()

export function emitMusicCommand(cmd: MusicCommand): void {
  for (const l of listeners) {
    try {
      l(cmd)
    } catch {
      /* one deaf listener never stops the music */
    }
  }
}

export function onMusicCommand(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/**
 * Does this chat message look like a music order? Returns the command if
 * yes - English and everyday Hinglish both. Used as a fast path so
 * "pause the music" never waits for a round trip to her brain.
 */
export function parseMusicCommand(text: string): MusicCommand | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,]+$/, '')
    .replace(/^(?:aria[, ]+)?(?:please|plz|bro|yaar|just)\s+/i, '')
    .replace(/\s+(?:please|plz|bro|yaar)$/i, '')
    .trim()
  if (!t || t.length > 120) return null

  // playing something
  const playMatch = t.match(
    /^(?:aria[, ]+)?(?:can you |please |plz |just )?(?:pl?ay|paly|ply|put on|start|strt|bajao|baja do|chalao|chlao|chala do)\s+(.+?)(?:\s+(?:on|in|pe)\s+(?:youtube|youtub|youtbe|yt))?(?:\s+(?:please|plz|na|yaar))?$/,
  )
  if (playMatch) {
    const what = playMatch[1]
      .trim()
      .replace(/\s+(?:for|to)\s+(?:me|us)$/i, '') // "some song for me" -> "some song"
      .replace(/\s+(?:please|plz|na|yaar)$/i, '')
      .trim()
    if (
      /^(?:musi?c|musc|s[ou]ngs?|sng|gaan[ae]?|gana|tracks?|something|anything|some|any|my favou?rite|favourites?|playlist)$/i.test(
        what,
      ) ||
      /^(?:some|any|a)\s+(?:songs?|music|musc|tracks?|gaane?|gane)$/i.test(what)
    ) {
      return { command: 'play_search', query: 'best songs playlist' }
    }
    // "play the music again" is resume, not a new search
    if (/^(the |some )?(music|musc|song|sng|gaana|gana|audio)( again)?$/i.test(what)) {
      return { command: 'resume' }
    }
    return {
      command: 'play_search',
      query: what.replace(/\b(songs?|sng|gaane?|gane|videos?)\b\s*$/i, '').trim() || what,
    }
  }

  // simple verbs (tolerate casual typos)
  if (/^(?:paus[ea]?|pusa|rok do|roko|ruko|stop the music|music rok(o| do)|pause (?:the )?(music|musc|song|gaana))$/i.test(t))
    return { command: 'pause' }
  if (/^(?:unpaus[ea]?|resum[ea]?|cont[iu]nue|wapas chalao|resume karo|continue playing)$/i.test(t))
    return { command: 'resume' }
  if (/^(?:pl?ay|paly|play it|play the music|play the song)$/i.test(t)) return { command: 'toggle' }
  if (/^(?:ne?xt|next song|agla gaana|skip|skip this)$/i.test(t)) return { command: 'next' }
  if (/^(?:prev(?:ious)?|last song|pichla gaana|go back)$/i.test(t)) return { command: 'previous' }
  if (/^(?:st[op]{2}|band karo|bnd karo|kill the music|music band)$/i.test(t)) return { command: 'stop' }
  if (/^(?:mut[ea]?|silent|awaa?z band|mute (?:the )?(music|musc|audio|song))$/i.test(t)) return { command: 'mute' }
  if (/^(?:unmut[ea]?|awaa?z on|sound on)$/i.test(t)) return { command: 'unmute' }
  if (/^(?:what'?s playing|kya chal raha hai|kaunsa gaana|current song|status)$/i.test(t))
    return { command: 'status' }

  // volume (tolerates "valume", "volum", "vol", "awaz", "awwaaz")
  const volSet = t.match(/^(?:set |make )?(?:the )?(?:v[ao]l(?:ume?|m)?|awaa?z|sound)\s*(?:to|at|pe)?\s*(\d{1,3})\s*(?:%|percent|prcnt)?$/)
  if (volSet) return { command: 'volume_set', volume: Math.max(0, Math.min(100, Number(volSet[1]))) }
  if (
    /(v[ao]l(?:ume?|m)?|awaa?z|awwaaz|sound).*(up|badhao|badha do|bdhao|louder|tez|high)/i.test(t) ||
    /^(louder|v[ao]lume? up|tez karo|badhao)$/i.test(t)
  )
    return { command: 'volume_up' }
  if (
    /(v[ao]l(?:ume?|m)?|awaa?z|awwaaz|sound).*(down|dwn|kam|km|softer|dhire|low)/i.test(t) ||
    /^(softer|v[ao]lume? down|dhire karo|kam karo)$/i.test(t)
  )
    return { command: 'volume_down' }

  // seek
  if (/(seek|skip|jump).*(forward|aage)/i.test(t) || /^forward$/i.test(t)) return { command: 'seek_forward' }
  if (/(seek|skip|jump|go).*(back|backward|piche)/i.test(t) || /^back(?:ward)?$/.test(t))
    return { command: 'seek_back' }

  return null
}
