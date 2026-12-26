const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
}

export function extractReadableText(html: string): string {
  // Prefer semantic main/article regions when substantial so nav/footer clutter doesn't dilute chunks
  const mainMatch = html.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i)
  const target = mainMatch && mainMatch[1].length > 800 ? mainMatch[1] : html
  return decodeEntities(
    target
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
      .replace(/<(?:nav|footer|aside|svg)[\s\S]*?<\/(?:nav|footer|aside|svg)>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

export interface RawPage {
  ok: boolean
  url: string
  title: string
  text: string
  html: string
  error?: string
}

/** Read one URL into readable text (with fast structured GitHub repo path and tight 7.5s timeout). */
export async function readOneUrlRaw(url: string, maxChars = 200_000, signal?: AbortSignal): Promise<RawPage> {
  if (signal?.aborted) {
    return { ok: false, url, title: '', text: '', html: '', error: 'aborted' }
  }

  const ghMatch = url.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/?#]+?)(?:\.git)?\/?$/i)
  if (ghMatch) {
    const [, owner, repo] = ghMatch
    const s = signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000)
    try {
      const [metaRes, readmeRes] = await Promise.all([
        fetch(`https://api.github.com/repos/${owner}/${repo}`, {
          headers: { Accept: 'application/vnd.github+json', 'user-agent': UA },
          signal: s,
        }).catch(() => null),
        fetch(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`, {
          headers: { 'user-agent': UA },
          signal: s,
        }).catch(() => null),
      ])
      const parts: string[] = []
      let title = `${owner}/${repo} (GitHub)`
      if (metaRes && metaRes.ok) {
        const m = (await metaRes.json().catch(() => ({}))) as { full_name?: string; stargazers_count?: number; language?: string; description?: string; updated_at?: string }
        title = m.full_name || title
        parts.push(`GitHub Repository: ${title} | Stars: ${m.stargazers_count ?? 0} | Language: ${m.language || 'Unknown'} | Updated: ${m.updated_at || ''}\nDescription: ${m.description || ''}`)
      }
      if (readmeRes && readmeRes.ok) {
        parts.push((await readmeRes.text()).slice(0, maxChars))
      }
      if (parts.length > 0) {
        return { ok: true, url, title, text: parts.join('\n\n').slice(0, maxChars), html: '' }
      }
    } catch {
      /* fall through to HTML fetch */
    }
  }

  let html = ''
  let pageTitle = ''

  try {
    const fetchSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(7500)])
      : AbortSignal.timeout(7500)
    const res = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
      signal: fetchSignal,
    })
    if (!res.ok) return { ok: false, url, title: '', text: '', html: '', error: `HTTP ${res.status}` }
    html = (await res.text()).slice(0, maxChars)
    pageTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  } catch (e) {
    return {
      ok: false,
      url,
      title: '',
      text: '',
      html: '',
      error: e instanceof Error ? e.message : 'unknown error',
    }
  }

  const text = extractReadableText(html)
  return {
    ok: true,
    url,
    title: decodeEntities(pageTitle).trim(),
    text,
    html,
  }
}

/** The compact single-page read the task tools use (title + url + capped text). */
export async function readOneUrl(url: string): Promise<{ ok: boolean; text?: string; error?: string }> {
  const page = await readOneUrlRaw(url)
  if (!page.ok || !page.text) return { ok: false, error: page.error ?? 'no content' }
  return { ok: true, text: `TITLE: ${page.title}\nURL: ${url}\n\n${page.text.slice(0, 7000)}` }
}
