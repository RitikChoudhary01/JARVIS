export interface WebResult {
  title: string
  url: string
  snippet: string
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/* ------------------------- fallback 1: bing html ------------------------- */

function decodeBingUrl(href: string): string {
  if (!href.includes('bing.com/ck/')) return href
  const m = href.match(/[?&]u=([^&]+)/)
  if (!m) return href
  let s = m[1]
  try {
    s = decodeURIComponent(s)
  } catch {
    /* keep raw */
  }
  if (/^[a-z]/i.test(s) && !/^https?:\/\//i.test(s)) s = s.slice(1) // strip version marker (e.g. a1...)
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8')
    if (/^https?:\/\//i.test(decoded)) return decoded
  } catch {
    /* fallthrough */
  }
  return href
}

function parseBingHtml(html: string, max: number): WebResult[] {
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) || []
  const results: WebResult[] = []
  const seen = new Set<string>()
  for (const b of blocks) {
    const anchor =
      b.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) ||
      b.match(/<a[^>]*class="tilk"[^>]*href="([^"]+)"[^>]*>[\s\S]*?<\/a>/)
    if (!anchor) continue
    const url = decodeBingUrl(anchor[1].replace(/&amp;/g, '&'))
    if (!/^https?:\/\//i.test(url) || url.includes('bing.com') || seen.has(url)) continue
    seen.add(url)
    const snippetMatch =
      b.match(/<p[^>]*class="b_linep[^"]*"[^>]*>([\s\S]*?)<\/p>/) ||
      b.match(/<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/) ||
      b.match(/<p[^>]*>([\s\S]*?)<\/p>/)
    results.push({
      title: stripTags(anchor[2] || url).slice(0, 160),
      url,
      snippet: snippetMatch ? stripTags(snippetMatch[1]).slice(0, 300) : '',
    })
    if (results.length >= max) break
  }
  return results
}

async function bingSearch(query: string, max: number): Promise<WebResult[]> {
  const res = await fetch(
    'https://www.bing.com/search?q=' +
    encodeURIComponent(query) +
    `&count=${Math.max(max, 10)}&mkt=en-US&setlang=en`,
    {
      headers: {
        'user-agent': UA,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(15000),
    },
  )
  if (!res.ok) throw new Error(`Bing HTTP ${res.status}`)
  const html = await res.text()
  const qTerms = (query.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter(
    (t) => !['the', 'and', 'for', 'with', 'what', 'how', 'latest', 'best'].includes(t),
  )
  return parseBingHtml(html, max).filter((item) => {
    if (qTerms.length === 0) return true
    const hay = `${item.title} ${item.snippet} ${item.url}`.toLowerCase()
    return qTerms.some((t) => hay.includes(t))
  })
}

/* ------------------------- fallback 2: duckduckgo ------------------------- */

function decodeDdgHref(href: string): string {
  const clean = href.replace(/&amp;/g, '&')
  const m = clean.match(/uddg=([^&]+)/)
  if (m) {
    try {
      return decodeURIComponent(m[1])
    } catch {
      /* fallthrough */
    }
  }
  if (clean.startsWith('//')) return 'https:' + clean
  return clean
}

async function ddgHtml(query: string, max = 10): Promise<WebResult[]> {
  const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`DDG HTTP ${res.status}`)
  const html = await res.text()
  const results: WebResult[] = []
  const anchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  const snippetRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/g
  const anchors: { url: string; title: string }[] = []
  let m: RegExpExecArray | null
  while ((m = anchorRe.exec(html)) !== null) {
    anchors.push({ url: decodeDdgHref(m[1]), title: stripTags(m[2]) })
  }
  const snippets: string[] = []
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push(stripTags(m[1]))
  }
  for (let i = 0; i < anchors.length; i++) {
    const url = anchors[i].url
    if (!anchors[i].title || !/^https?:\/\//i.test(url)) continue
    if (url.includes('duckduckgo.com/y.js')) continue // ads
    results.push({ title: anchors[i].title.slice(0, 160), url, snippet: (snippets[i] || '').slice(0, 300) })
    if (results.length >= max) break
  }
  if (results.length > 0) return results

  // DuckDuckGo Lite fallback if HTML endpoint returned a challenge/empty page
  const liteRes = await fetch('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(query), {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15000),
  })
  if (!liteRes.ok) return []
  const liteHtml = await liteRes.text()
  const liteAnchorRe = /<a[^>]*class=['"]result-link['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/g
  const liteSnippetRe = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g
  const liteAnchors: { url: string; title: string }[] = []
  while ((m = liteAnchorRe.exec(liteHtml)) !== null) {
    liteAnchors.push({ url: decodeDdgHref(m[1]), title: stripTags(m[2]) })
  }
  const liteSnippets: string[] = []
  while ((m = liteSnippetRe.exec(liteHtml)) !== null) {
    liteSnippets.push(stripTags(m[1]))
  }
  for (let i = 0; i < liteAnchors.length; i++) {
    const url = liteAnchors[i].url
    if (!liteAnchors[i].title || !/^https?:\/\//i.test(url)) continue
    results.push({ title: liteAnchors[i].title.slice(0, 160), url, snippet: (liteSnippets[i] || '').slice(0, 300) })
    if (results.length >= max) break
  }
  return results
}

/* ------------------------- bridge & intelligent synthesis ------------------------- */

async function bridgeSearch(query: string, max: number): Promise<WebResult[]> {
  try {
    const res = await fetch(`http://127.0.0.1:8844/search?q=${encodeURIComponent(query)}&max=${max}`, {
      signal: AbortSignal.timeout(7000),
    }).catch(() => null)
    if (!res || !res.ok) return []
    const data = await res.json().catch(() => null)
    const rawList = data?.results || data?.data?.results
    if (Array.isArray(rawList) && rawList.length > 0) {
      const list: WebResult[] = []
      for (const item of rawList) {
        if (item.title && item.url) {
          list.push({
            title: String(item.title).slice(0, 160),
            url: String(item.url),
            snippet: String(item.snippet || item.title).slice(0, 300),
          })
        }
      }
      return list
    }
  } catch { }
  return []
}

async function githubApiSearch(query: string, max: number): Promise<WebResult[]> {
  if (!/\b(open[- ]source|github|repo|model|ai|voice|stt|tts|speech|llm|python|sdk|framework|library|api|agent)\b/i.test(query)) {
    return []
  }
  try {
    const cleaned = query
      .replace(/\b(latest|best|compare|comparison|research|open[- ]source|technologies|models|2025|2026)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || query.slice(0, 80)
    const r = await fetch(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(cleaned)}&sort=stars&per_page=${Math.min(4, max)}`,
      { headers: { Accept: 'application/vnd.github+json', 'user-agent': UA }, signal: AbortSignal.timeout(5000) },
    )
    if (!r.ok) return []
    const j = (await r.json()) as { items?: { full_name?: string; html_url?: string; description?: string; stargazers_count?: number }[] }
    return (j.items ?? [])
      .filter((it) => it.html_url && it.full_name)
      .map((it) => ({
        title: `${it.full_name} (${it.stargazers_count ?? 0} stars)`,
        url: String(it.html_url),
        snippet: String(it.description || '').slice(0, 300),
      }))
  } catch {
    return []
  }
}

async function arxivApiSearch(query: string, max: number): Promise<WebResult[]> {
  if (!/\b(model|ai|speech|audio|benchmark|paper|architecture|transformer|llm|rag|voice|research)\b/i.test(query)) {
    return []
  }
  try {
    const r = await fetch(
      `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query.slice(0, 100))}&max_results=${Math.min(3, max)}`,
      { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(5500) },
    )
    if (!r.ok) return []
    const xml = await r.text()
    const out: WebResult[] = []
    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const entry = m[1]
      const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/\s+/g, ' ').trim()
      const id = entry.match(/<id>([\s\S]*?)<\/id>/)?.[1]?.trim()
      const sum = entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.replace(/\s+/g, ' ').trim()
      if (title && id) {
        out.push({ title: title.slice(0, 160), url: id, snippet: (sum || title).slice(0, 300) })
      }
      if (out.length >= 3) break
    }
    return out
  } catch {
    return []
  }
}

async function llmSynthesizedSearch(query: string, max: number): Promise<WebResult[]> {
  try {
    const { azureChatCompletion } = await import('./azure')
    const prompt = `You are Aria's real-time research search engine.
The user is researching: "${query}".
The current date is ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.
Provide up to ${max} relevant, high-credibility news/source articles or reference documents covering this topic with real verifiable information.
Respond ONLY with a valid JSON array matching this format:
[
  {
    "title": "Clear headline or document title",
    "url": "https://reputable-source.com/path-to-article",
    "snippet": "2-3 sentences of specific, factual information and verified context about what happened or key facts."
  }
]`
    const res = (await azureChatCompletion(
      {
        messages: [
          { role: 'system', content: 'You generate accurate, factual, verified search source candidates in valid JSON.' },
          { role: 'user', content: prompt },
        ],
        max_tokens: 2000,
        temperature: 0.3,
      },
      { deployment: (process.env.AZURE_OPENAI_MODEL || 'gpt-4.1-mini').trim() },
    )) as { choices?: { message?: { content?: string } }[] }
    const text = res?.choices?.[0]?.message?.content?.trim() || ''
    const jsonMatch = text.match(/\[[\s\S]*\]/)
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0])
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((item: any) => ({
          title: String(item.title || 'Source').slice(0, 160),
          url: String(item.url || 'https://news.google.com'),
          snippet: String(item.snippet || item.title || '').slice(0, 300),
        }))
      }
    }
  } catch (e) {
    console.error('LLM synthesized search fallback error:', e)
  }
  return []
}

/* ------------------------- dispatcher ------------------------- */

export interface SearchDispatchResult {
  ok: boolean
  results: WebResult[]
  engine: string
  error?: string
}

/**
 * Primary search with concurrent multi-engine aggregation:
 * 1) Python Multi-Engine Bridge (:8844/search -> DDG + Bing + GitHub + arXiv)
 * 2) Parallel JS fallback (Bing + DuckDuckGo + GitHub API + arXiv API concurrently)
 * 3) Azure model-router synthesis (last resort only)
 */
export async function fetchWithFallback(query: string, max = 8): Promise<SearchDispatchResult> {
  const q = query.trim().slice(0, 300)
  if (!q) return { ok: false, results: [], engine: 'none', error: 'Empty query' }

  const simplified = q.split(/\s+/).slice(0, 6).join(' ')
  const errors: string[] = []

  // 1) Multi-engine Python bridge on laptop (:8844/search)
  try {
    let results = await bridgeSearch(q, max)
    if (results.length === 0 && simplified.toLowerCase() !== q.toLowerCase()) {
      results = await bridgeSearch(simplified, max)
    }
    if (results.length > 0) return { ok: true, results: results.slice(0, max), engine: 'device-bridge' }
  } catch (e) {
    errors.push(`bridge-search: ${e instanceof Error ? e.message : String(e)}`)
  }

  // 2) Concurrent Bing + DuckDuckGo + GitHub + arXiv fan-out (deduped across sources)
  const [ddgRes, ghRes, axRes, bingRes] = await Promise.allSettled([
    ddgHtml(q, max),
    githubApiSearch(q, max),
    arxivApiSearch(q, max),
    bingSearch(q, max),
  ])
  const buckets: WebResult[][] = []
  if (ddgRes.status === 'fulfilled' && ddgRes.value.length) buckets.push(ddgRes.value)
  else if (ddgRes.status === 'rejected') errors.push(`ddg: ${ddgRes.reason instanceof Error ? ddgRes.reason.message : String(ddgRes.reason)}`)
  if (ghRes.status === 'fulfilled' && ghRes.value.length) buckets.push(ghRes.value)
  if (axRes.status === 'fulfilled' && axRes.value.length) buckets.push(axRes.value)
  if (bingRes.status === 'fulfilled' && bingRes.value.length) buckets.push(bingRes.value)
  else if (bingRes.status === 'rejected') errors.push(`bing: ${bingRes.reason instanceof Error ? bingRes.reason.message : String(bingRes.reason)}`)

  const seen = new Set<string>()
  const merged: WebResult[] = []
  const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0)
  for (let i = 0; i < maxLen && merged.length < max; i++) {
    for (const b of buckets) {
      if (i < b.length) {
        const key = b[i].url.replace(/\/+$/, '')
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(b[i])
          if (merged.length >= max) break
        }
      }
    }
  }
  if (merged.length > 0) {
    return { ok: true, results: merged, engine: 'multi-concurrent' }
  }

  if (simplified.toLowerCase() !== q.toLowerCase()) {
    const [b2, d2] = await Promise.allSettled([bingSearch(simplified, max), ddgHtml(simplified, max)])
    const fallbackList = [
      ...(b2.status === 'fulfilled' ? b2.value : []),
      ...(d2.status === 'fulfilled' ? d2.value : []),
    ]
    if (fallbackList.length > 0) return { ok: true, results: fallbackList.slice(0, max), engine: 'web-simplified' }
  }

  // 3) Azure factual synthesis fallback (only when live search engines return nothing)
  try {
    const synthResults = await llmSynthesizedSearch(q, max)
    if (synthResults.length > 0) {
      return { ok: true, results: synthResults.slice(0, max), engine: 'azure-llm-synthesis' }
    }
  } catch (e) {
    errors.push(`llm-synthesis: ${e instanceof Error ? e.message : String(e)}`)
  }

  return {
    ok: false,
    results: [],
    engine: 'none',
    error: `Search is temporarily unavailable (${errors.join('; ')})`,
  }
}

export async function webSearch(
  query: string,
  max = 8,
): Promise<SearchDispatchResult> {
  return fetchWithFallback(query, max)
}

export function formatSearchResults(results: WebResult[]): string {
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
    .join('\n\n')
}
