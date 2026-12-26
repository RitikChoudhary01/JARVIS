import { NextRequest, NextResponse } from 'next/server'
import { webSearch } from '@/lib/aria/search'

export const dynamic = 'force-dynamic'

interface FoundTrack {
  id: string
  title: string
  kind: 'video' | 'playlist'
}

const YT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function decodeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch {
    return raw
  }
}

/** Read the ytInitialData JSON blob out of the page without trusting its length. */
function readYtInitialData(html: string): unknown {
  const marker = html.indexOf('ytInitialData')
  if (marker < 0) return null
  const start = html.indexOf('{', marker)
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < html.length; i++) {
    const c = html[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/** Walk the renderer tree and collect playable videos (skips playlists/shelves). */
function collectVideos(node: unknown, out: FoundTrack[], seen: Set<string>, want: number): void {
  if (!node || out.length >= want) return
  if (Array.isArray(node)) {
    for (const child of node) {
      collectVideos(child, out, seen, want)
      if (out.length >= want) return
    }
    return
  }
  if (typeof node !== 'object') return
  const obj = node as Record<string, unknown>
  const vr = obj.videoRenderer as Record<string, any> | undefined
  if (vr && typeof vr === 'object') {
    const id = typeof vr.videoId === 'string' ? vr.videoId : ''
    const title = String(vr.title?.runs?.[0]?.text ?? vr.title?.simpleText ?? '').trim()
    if (/^[A-Za-z0-9_-]{11}$/.test(id) && title && !seen.has(id)) {
      seen.add(id)
      out.push({ id, title: title.slice(0, 160), kind: 'video' })
      if (out.length >= want) return
    }
  }
  for (const key of Object.keys(obj)) {
    const child = obj[key]
    if (child && typeof child === 'object') collectVideos(child, out, seen, want)
    if (out.length >= want) return
  }
}

/**
 * Direct YouTube results-page search - no API key, no third-party search
 * provider. YouTube embeds its result data as ytInitialData JSON in the HTML;
 * we parse that JSON and walk it for videoRenderer entries. (A regex over the
 * raw HTML used to miss results when thumbnail payloads grew past its window.)
 */
async function searchYouTubeDirect(query: string, want: number): Promise<FoundTrack[]> {
  // sp=EgIQAQ%3D%3D = "Videos" filter (playable videos, not channels/shelves)
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US&sp=EgIQAQ%3D%3D`
  let res: Response
  try {
    res = await fetch(url, {
      headers: {
        'user-agent': YT_UA,
        'accept-language': 'en-US,en;q=0.9',
        accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(9000),
      cache: 'no-store',
    })
  } catch {
    return []
  }
  if (!res.ok) return []
  const html = await res.text()

  const tracks: FoundTrack[] = []
  const seen = new Set<string>()
  const data = readYtInitialData(html)
  if (data) collectVideos(data, tracks, seen, want)
  if (tracks.length > 0) return tracks

  // Fallback if the JSON shape ever changes: bounded regex over the HTML
  const re = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"[\s\S]{0,20000}?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null && tracks.length < want) {
    const id = m[1]
    if (seen.has(id)) continue
    seen.add(id)
    const title = decodeJsonString(m[2]).replace(/\s+/g, ' ').trim()
    if (!title) continue
    tracks.push({ id, title: title.slice(0, 160), kind: 'video' })
  }
  return tracks
}

/** Old path, kept as fallback: provider web search for youtube.com URLs. */
async function searchViaWebSearch(query: string): Promise<{ tracks: FoundTrack[]; error?: string }> {
  const { ok, results, error } = await webSearch(`${query} site:youtube.com`, 10)
  if (!ok) return { tracks: [], error: error ?? 'search failed' }

  const seen = new Set<string>()
  const tracks: FoundTrack[] = []
  for (const r of results) {
    const vm = r.url.match(/(?:youtube\.com\/watch\?[^ ]*v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/)
    const pm = r.url.match(/youtube\.com\/playlist\?[^ ]*list=([A-Za-z0-9_-]{12,})/)
    const id = vm?.[1] ?? pm?.[1]
    if (!id || seen.has(id)) continue
    seen.add(id)
    const title = r.title
      .replace(/\s*[-–|]\s*YouTube\s*$/i, '')
      .replace(/^YouTube\s*[-–|]\s*/i, '')
      .trim()
    tracks.push({ id, title: title || r.title || 'YouTube video', kind: vm ? 'video' : 'playlist' })
    if (tracks.length >= 6) break
  }
  tracks.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : 1))
  return { tracks }
}

/**
 * GET /api/music/search?q=arijit+singh
 * Real YouTube search without an API key. Primary: YouTube's own results
 * page (fast, reliable). Fallback: the configured web search provider.
 */
export async function GET(req: NextRequest) {
  try {
    const q = (req.nextUrl.searchParams.get('q') ?? '').trim()
    if (!q) return NextResponse.json({ tracks: [], error: 'Nothing to search for.' })

    // 1) direct YouTube results (typically < 1.5 s)
    const direct = await searchYouTubeDirect(q, 6)
    if (direct.length > 0) {
      return NextResponse.json({ tracks: direct, source: 'youtube' })
    }

    // 2) provider web search (slower; bounded so the player never hangs)
    const fallback = await Promise.race([
      searchViaWebSearch(q).catch(() => ({ tracks: [] as FoundTrack[], error: 'search failed' })),
      new Promise<{ tracks: FoundTrack[]; error?: string }>((resolve) =>
        setTimeout(() => resolve({ tracks: [], error: 'Search timed out' }), 14000),
      ),
    ])
    if (fallback.tracks.length > 0) {
      return NextResponse.json({ tracks: fallback.tracks, source: 'web-search' })
    }
    return NextResponse.json({
      tracks: [],
      error: fallback.error ?? `Could not find ${q} on YouTube right now.`,
    })
  } catch (e) {
    console.error('[api/music/search]', e)
    return NextResponse.json({ tracks: [], error: 'search failed' }, { status: 500 })
  }
}
