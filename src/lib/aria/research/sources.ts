/* Source quality machinery: category classification, reliability grading,
 * URL canonicalization and dedup - the engine's editorial judgment. */

import type { ResearchMode } from './types'

export type SourceCategory =
  | 'government'
  | 'company'
  | 'academic'
  | 'industry'
  | 'news'
  | 'docs'
  | 'community'
  | 'database'
  | 'web'

const GOV_DOMAINS = [
  'gov', 'gov.in', 'nic.in', 'gov.uk', 'gov.au', 'govt.nz', 'europa.eu', 'un.org', 'worldbank.org',
  'imf.org', 'oecd.org', 'who.int', 'data.gov', 'census.gov', 'rbi.org.in', 'sebi.gov.in', 'meity.gov.in',
]
const ACADEMIC_DOMAINS = [
  'arxiv.org', 'scholar.google.com', 'semanticscholar.org', 'crossref.org', 'pubmed.ncbi.nlm.nih.gov',
  'nature.com', 'springer.com', 'sciencedirect.com', 'ieee.org', 'acm.org', 'mdpi.com', 'wiley.com',
  'elsevier.com', 'ssrn.com', 'researchgate.net', 'jstor.org', 'doi.org', 'dl.acm.org', 'frontiersin.org',
  'plos.org', 'biorxiv.org', 'ncbi.nlm.nih.gov', 'sciencedirectassets.com',
]
const NEWS_DOMAINS = [
  'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'cnn.com', 'nytimes.com', 'theguardian.com',
  'ft.com', 'bloomberg.com', 'wsj.com', 'washingtonpost.com', 'economist.com', 'techcrunch.com',
  'theverge.com', 'wired.com', 'arstechnica.com', 'zdnet.com', 'engadget.com', 'cnbc.com', 'forbes.com',
  'fortune.com', 'economictimes.indiatimes.com', 'indiatoday.in', 'hindustantimes.com', 'ndtv.com',
  'livemint.com', 'business-standard.com', 'moneycontrol.com', 'thehindu.com', 'indianexpress.com',
  'thehindubusinessline.com', 'inc42.com', 'yourstory.com', 'entrackr.com', 'thestartuplab.io',
  'deccanherald.com', 'timesofindia.indiatimes.com', 'scroll.in', 'the-ken.com', 'restofworld.org',
]
const COMMUNITY_DOMAINS = [
  'reddit.com', 'quora.com', 'stackoverflow.com', 'stackexchange.com', 'news.ycombinator.com',
  'medium.com', 'substack.com', 'hashnode.dev', 'dev.to', 'devcommunity', 'discourse',
  'producthunt.com', 'g2.com', 'capterra.com', 'trustpilot.com',
]
const DATABASE_DOMAINS = [
  'statista.com', 'crunchbase.com', 'tracxn.com', 'glassdoor.com', 'ambitionbox.com',
  'zaubacorp.com', 'tofler.in', 'angellist.com', 'pitchbook.com', 'cbinsights.com',
  'ibef.org', 'ibef.in', 'mordorintelligence.com', 'grandviewresearch.com', 'marketsandmarkets.com',
  'fortunebusinessinsights.com', 'presetn.com', 'imarcgroup.com', 'kenresearch.com', 'nielsen.com',
]
const DOCS_DOMAINS = [
  'readthedocs.io', 'learn.microsoft.com', 'developer.mozilla.org', 'docs.aws.amazon.com',
  'developers.google.com', 'docs.oracle.com', 'kubernetes.io', 'reactjs.org', 'react.dev',
  'vuejs.org', 'angular.dev', 'nodejs.org', 'python.org', 'go.dev', 'rust-lang.org', 'swift.org',
  'huggingface.co', 'pytorch.org', 'tensorflow.org', 'openai.com', 'anthropic.com', 'ai.google.dev',
  'docs.n8n.io', 'n8n.io', 'zapier.com', 'make.com', 'github.com', 'gist.github.com', 'gitlab.com',
]

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

function endsWithAny(domain: string, list: string[]): boolean {
  return list.some((d) => domain === d || domain.endsWith(`.${d}`) || domain.endsWith(`.${d}.com`))
}

export function classify(url: string): SourceCategory {
  const domain = domainOf(url)
  if (!domain) return 'web'
  let path = ''
  try {
    path = new URL(url).pathname.toLowerCase()
  } catch {
    /* ignore */
  }

  if (endsWithAny(domain, GOV_DOMAINS) || /\.(gov|gov\.in|gov\.uk|gov\.au)(\/|$)/.test(domain)) return 'government'
  if (endsWithAny(domain, ACADEMIC_DOMAINS) || /\.edu(\.|$)/.test(domain) || /\.ac\./.test(domain) || /\.edu\./.test(domain)) return 'academic'
  if (endsWithAny(domain, DOCS_DOMAINS)) return 'docs'
  if (endsWithAny(domain, DATABASE_DOMAINS)) return 'database'
  if (endsWithAny(domain, NEWS_DOMAINS)) return 'news'
  if (endsWithAny(domain, COMMUNITY_DOMAINS)) return 'community'
  if (domain.startsWith('docs.') || domain.startsWith('developer.') || path.startsWith('/docs/') || path.startsWith('/documentation/')) return 'docs'
  return 'web'
}

/* per-mode category priority used when picking which pages to open */
const MODE_PRIORITY: Record<ResearchMode, Partial<Record<SourceCategory, number>>> = {
  quick: { news: 3, web: 3, docs: 2, government: 3, database: 3, company: 2, academic: 1 },
  deep: { government: 4, academic: 3, docs: 3, company: 3, database: 3, news: 2, industry: 2, web: 2, community: 1 },
  expert: { government: 5, database: 5, academic: 4, docs: 4, company: 4, industry: 3, news: 3, web: 2, community: 1 },
  market: { database: 4, government: 4, news: 3, company: 3, industry: 2, academic: 2, web: 2, community: 1 },
  company: { company: 4, news: 3, database: 2, web: 2, docs: 2, community: 1 },
  technical: { docs: 5, github: 4, academic: 3, company: 3, news: 2, web: 2, community: 2 },
  competitive: { company: 4, news: 3, database: 3, web: 2, docs: 2, community: 1 },
  leads: { web: 4, company: 3, news: 2, database: 2, community: 1 },
} as Record<ResearchMode, Partial<Record<SourceCategory, number>>>

export function categoryPriority(category: SourceCategory, mode: ResearchMode): number {
  const table = MODE_PRIORITY[mode] as Partial<Record<SourceCategory, number>>
  return table[category] ?? 2
}

const BASE_SCORE: Record<SourceCategory, number> = {
  government: 90,
  academic: 85,
  docs: 78,
  database: 74,
  company: 70, // official but self-interested
  news: 68,
  industry: 60,
  web: 55,
  community: 45,
}

export interface ReliabilityGrade {
  score: number
  letter: 'A' | 'B' | 'C' | 'D'
}

/** reliability = category authority + freshness signal + sample of support */
export function gradeReliability(category: SourceCategory, publishedDate: string | null, hasQuote = false): ReliabilityGrade {
  let score = BASE_SCORE[category] ?? 55
  const months = publishedDate ? monthsAgo(publishedDate) : null
  if (months !== null) {
    if (months <= 6) score += 6
    else if (months <= 18) score += 2
    else if (months > 24) score -= 10
  }
  if (hasQuote) score += 2
  score = Math.max(5, Math.min(100, score))
  const letter = score >= 82 ? 'A' : score >= 68 ? 'B' : score >= 52 ? 'C' : 'D'
  return { score, letter }
}

function monthsAgo(dateStr: string): number | null {
  const t = Date.parse(dateStr)
  if (Number.isNaN(t)) return null
  return Math.max(0, Math.round((Date.now() - t) / (30.44 * 24 * 3600 * 1000)))
}

/* ------------------------------- URL hygiene ------------------------------ */

const UTM = /[?&](utm_[a-z]+|ref|source|fbclid|gclid|mc_[a-z]+|igshid)=[^&]*/gi

export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url)
    u.hash = ''
    u.protocol = 'https:'
    let s = u.toString()
    s = s.replace(UTM, '')
    s = s.replace(/[?&]+$/, '').replace(/\?+$/, '')
    return s
  } catch {
    return url.split('#')[0]
  }
}

export function looksLikeJunk(url: string): boolean {
  const domain = domainOf(url)
  if (!domain) return true
  if (/\.(pdf|zip|rar|exe|dmg|pkg|mp4|mp3|avi|mov)(\?|$)/i.test(url)) return true
  const junk = [
    'youtube.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'pinterest.com', 'x.com', 'twitter.com',
    'linkedin.com/posts', 'amazon.com', 'flipkart.com', 'wikipedia.org', 'wikimedia.org',
  ]
  return junk.some((d) => domain === d || domain.endsWith(`.${d}`))
}

/* ------------------------------ date sniffing ------------------------------ */

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec'

/** best-effort publication date from search result metadata, the URL path, or snippet text. */
export function sniffDate(raw: Record<string, unknown>, url: string, snippet: string): string | null {
  // 1) explicit metadata fields search engines sometimes return
  for (const key of ['date', 'publish_date', 'publishDate', 'published', 'publish_time', 'time', 'datePublished']) {
    const v = raw[key]
    if (typeof v === 'string' && /\d{4}/.test(v)) {
      const parsed = normalizeDate(v)
      if (parsed) return parsed
    }
  }
  // 2) /2025/03/21/ style URLs
  const m = url.match(/\/(\d{4})[-/](\d{1,2})[-/](\d{1,2})\//)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  const y = url.match(/\/(\d{4})\//)
  if (y) return `${y[1]}`
  // 3) snippet text: "Mar 12, 2025" / "12 March 2025" / "2025-03-12"
  const patterns = [
    new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2}),?\\s+(20\\d{2})\\b`, 'i'),
    new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS})\\s+(20\\d{2})\\b`, 'i'),
    /\b(20\d{2})-(\d{2})-(\d{2})\b/,
    /\b(\d{2})\/(\d{2})\/(20\d{2})\b/,
  ]
  for (const p of patterns) {
    const mm = snippet.match(p)
    if (mm) {
      const norm = normalizeDate(mm[0])
      if (norm) return norm
    }
  }
  return null
}

function normalizeDate(v: string): string | null {
  const t = Date.parse(v)
  if (!Number.isNaN(t) && /\d{4}/.test(v)) {
    const d = new Date(t)
    if (d.getFullYear() >= 2005 && d.getFullYear() <= new Date().getFullYear() + 1) {
      return d.toISOString().slice(0, 10)
    }
  }
  const y = v.match(/\b(20\d{2})\b/)
  if (y) return y[1]
  return null
}

/* ------------------------------ relevance --------------------------------- */

/** cheap lexical relevance of a search result to the query's intent */
export function lexicalRelevance(query: string, title: string, snippet: string): number {
  const stop = new Set([
    'the', 'a', 'an', 'of', 'in', 'for', 'and', 'or', 'to', 'on', 'with', 'at', 'by', 'is', 'are',
    'what', 'which', 'who', 'how', 'best', 'top', 'list', 'latest', 'current', 'new', '2024', '2025', '2026',
  ])
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !stop.has(t))
  if (terms.length === 0) return 1
  const hay = `${title} ${snippet}`.toLowerCase()
  let hits = 0
  for (const t of terms) if (hay.includes(t)) hits++
  return Math.round((hits / terms.length) * 10) / 10
}
