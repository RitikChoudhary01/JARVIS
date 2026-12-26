/* ------------------------------------------------------------------------
   TAUGHT WORKFLOWS -> REAL EXECUTION PLANS

   When someone explains a way of working ("first open chrome, search youtube,
   play the song, then turn the volume down"), we keep their words (skills.ts)
   AND compile those words into a concrete, deterministic tool plan.

   Why a compiler instead of leaving it to the model every time:
     - replay is identical every time (no drift between runs)
     - zero model calls for something already taught (fast)
     - if a step cannot be mapped, we say so plainly instead of faking it

   Nothing here invents URLs, files, credentials or results.
------------------------------------------------------------------------- */

export interface CompiledStep {
  /** short human step title (they see this as progress) */
  step: string
  description: string
  tool: string
  params: Record<string, unknown>
  dependsOn: number[]
}

export interface CompiledPlan {
  steps: CompiledStep[]
  /** steps whose words we could not map to something real, kept honest */
  unmapped: string[]
}

const LAPTOP_HOME = (process.env.USERPROFILE || process.env.HOME || '').replace(/\\/g, '/')

/** app words people actually say -> the name the laptop agent should launch */
const APP_ALIASES: Record<string, string> = {
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  brave: 'Brave Browser',
  edge: 'Microsoft Edge',
  'microsoft edge': 'Microsoft Edge',
  firefox: 'Firefox',
  vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code',
  code: 'Visual Studio Code',
  'visual studio code': 'Visual Studio Code',
  notepad: 'Notepad',
  word: 'Microsoft Word',
  excel: 'Microsoft Excel',
  powerpoint: 'Microsoft PowerPoint',
  ppt: 'Microsoft PowerPoint',
  spotify: 'Spotify',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  explorer: 'File Explorer',
  'file explorer': 'File Explorer',
  terminal: 'Windows Terminal',
  powershell: 'Windows PowerShell',
  cmd: 'Command Prompt',
  'command prompt': 'Command Prompt',
  settings: 'Settings',
  calculator: 'Calculator',
  paint: 'Paint',
  discord: 'Discord',
  slack: 'Slack',
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
  obs: 'OBS Studio',
  steam: 'Steam',
}

/** strip politeness + filler so the verbs are easy to spot */
function clean(step: string): string {
  return step
    .toLowerCase()
    .replace(/^(first|then|next|after that|afterwards|finally|lastly|and then|step \d+[:.)]?)\b[,:]?\s*/i, '')
    .replace(/^(please|kindly|just|simply|now|ok|okay)\b[,:]?\s*/i, '')
    .replace(/\b(for me|for us|please)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function youtubeUrl(query: string): string {
  return query
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
    : 'https://www.youtube.com'
}

/** pull the thing after a verb: "search youtube for arijit singh" -> "arijit singh" */
function after(text: string, ...markers: string[]): string {
  for (const m of markers) {
    const i = text.indexOf(m)
    if (i >= 0) {
      return text
        .slice(i + m.length)
        .replace(/^(for|about|on|the|a|an|song|songs|video|videos|music|track|some|something|anything)\b\s*/i, '')
        .replace(/^["'“”]|["'“”]$/g, '')
        .trim()
    }
  }
  return ''
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 2) return 3
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, dp[i - 2][j - 2] + 1)
      }
      dp[i][j] = v
    }
  }
  return dp[m][n]
}

function resolveApp(text: string): string | null {
  const keys = Object.keys(APP_ALIASES).sort((a, b) => b.length - a.length)
  for (const k of keys) {
    const re = new RegExp(`(^|\\b)${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|$)`, 'i')
    if (re.test(text)) return APP_ALIASES[k]
  }
  // Typo fallback: match words >= 4 chars within edit distance <= 2 (e.g. "chorme", "notpad")
  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4)
  for (const w of words) {
    let bestKey: string | null = null
    let bestDist = 3
    for (const k of keys) {
      if (k.includes(' ') || k.length < 4) continue
      const d = editDistance(w, k)
      if (d <= (k.length >= 6 ? 2 : 1) && d < bestDist) {
        bestDist = d
        bestKey = k
      }
    }
    if (bestKey) return APP_ALIASES[bestKey]
  }
  return null
}

function isYouTube(text: string): boolean {
  return /\b(youtube|youtub|youtbe|yotube|yt)\b/i.test(text)
}

function openYoutubeStep(raw: string, text: string): CompiledStep {
  // "play X on youtube", "youtube pe X chalao", "search X on youtube"
  // A bare "open/search youtube" has no song - it just opens YouTube.
  const rawQuery =
    after(text, 'play', 'chalao', 'bajao', 'lagao', 'sunao') ||
    after(text, 'search', 'dhoondo', 'find') ||
    after(text, 'youtube pe', 'youtube par', 'on youtube', 'youtube')
  // guard: the site's own name is never a search term, and neither are
  // generic words people use for "some music"
  const generic = /^(youtube|yt|music|song|songs|video|videos|something|anything|stuff|it|that|this|some|more)$/i
  const cleaned = (rawQuery || '')
    .replace(/\b(on|at|from)\s+(youtube|yt)\b.*$/i, '')
    .replace(/\b(youtube|yt)\s+(pe|par|se)\b.*$/i, '')
    .replace(/^the\s+/i, '')
    .trim()
  const song = cleaned && !generic.test(cleaned) ? cleaned : ''
  const target = youtubeUrl(song)
  return {
    step: song ? `Play "${song}" on YouTube` : 'Open YouTube',
    description: song ? `Open YouTube and play "${song}"` : 'Open YouTube on the laptop',
    tool: 'laptop_open',
    params: { target },
    dependsOn: [],
  }
}

/* ---------------------------------------------------------------------------
   compileStep: one taught sentence -> one real action.
   Returns null when the words describe something we genuinely cannot do yet.
--------------------------------------------------------------------------- */
function compileStep(rawStep: string, index: number): CompiledStep | null {
  const text = clean(rawStep)
  if (!text) return null

  /* ---- screen perception (needs two real steps) ---- */
  if (/\b(see|look at|check|read)\b.*\b(screen|display)\b/.test(text) || /\b(screen dekho|screen dikhao)\b/.test(text)) {
    return {
      step: 'Look at the screen',
      description: 'Capture the screen and understand what is open',
      tool: 'laptop_screenshot',
      params: {},
      dependsOn: [],
    }
  }

  /* ---- media keys ---- */
  if (/\b(pause|resume|play|next|skip|previous|prev)\b/.test(text) && /\b(song|track|music|video)\b/.test(text) && !isYouTube(text)) {
    const action = /\bpause\b/.test(text) ? 'play_pause' : /\bnext|skip\b/.test(text) ? 'next' : /\bprev/.test(text) ? 'previous' : /\bresume\b/.test(text) ? 'play_pause' : 'play_pause'
    return {
      step: 'Control playback',
      description: `Send the ${action} media key`,
      tool: 'laptop_media',
      params: { action },
      dependsOn: [],
    }
  }

  /* ---- volume ---- */
  if (/\b(volume|sound|awaaz|awaaj|awaz)\b/.test(text)) {
    const pct = text.match(/(\d{1,3})\s*%?/)
    const level = pct ? Math.max(0, Math.min(100, Number(pct[1]))) : null
    let action: 'set' | 'up' | 'down' | 'mute' | 'unmute' = 'set'
    if (/\bunmute\b/.test(text)) action = 'unmute'
    else if (/\bmute\b/.test(text)) action = 'mute'
    else if (/\b(up|badhao|increase|louder)\b/.test(text)) action = 'up'
    else if (/\b(down|kam karo|decrease|quieter|lower)\b/.test(text)) action = 'down'
    return {
      step: level !== null ? `Set volume to ${level}%` : 'Adjust volume',
      description: level !== null ? `Set laptop volume to ${level}%` : `Turn volume ${action}`,
      tool: 'laptop_volume',
      params: action === 'set' && level !== null ? { action, level } : { action: action === 'set' ? 'up' : action },
      dependsOn: [],
    }
  }

  /* ---- brightness ---- */
  if (/\b(brightness|screen light|roshni)\b/.test(text)) {
    const pct = text.match(/(\d{1,3})\s*%?/)
    const level = pct ? Math.max(0, Math.min(100, Number(pct[1]))) : null
    return {
      step: level !== null ? `Set brightness to ${level}%` : 'Adjust brightness',
      description: level !== null ? `Set screen brightness to ${level}%` : 'Adjust screen brightness',
      tool: 'laptop_brightness',
      params: level !== null ? { action: 'set', level } : { action: 'up' },
      dependsOn: [],
    }
  }

  /* ---- YouTube / music ---- */
  if (isYouTube(text)) return openYoutubeStep(rawStep, text)

  /* ---- web search (real search engine, no browser session) ---- */
  if (/\b(search|google|look up|find out|dhundo|dhoondo)\b/.test(text) && !/\b(file|folder|app|install)\b/.test(text)) {
    const query =
      after(text, 'search for', 'search', 'google', 'look up', 'find out about', 'find out', 'dhoondo', 'dhundo') ||
      after(text, 'for')
    if (query) {
      return {
        step: `Search "${query}"`,
        description: `Search the web for "${query}"`,
        tool: 'web_search',
        params: { query },
        dependsOn: [],
      }
    }
  }

  /* ---- open a URL / site ---- */
  const urlMatch = text.match(/https?:\/\/[^\s"']+/i)
  const siteMatch = text.match(/\b([a-z0-9-]+\.(com|in|org|net|io|co|ai|dev|app))\b/i)
  if (urlMatch || (siteMatch && /\b(open|go to|visit|kholo|browser)\b/.test(text))) {
    const url = urlMatch ? urlMatch[0] : `https://${siteMatch![0]}`
    const automate = /\b(fill|click|login|log in|sign in|form|submit|type into)\b/.test(text)
    return {
      step: `Open ${url.replace(/^https?:\/\//, '')}`,
      description: `Open ${url}`,
      tool: automate ? 'browser_launch' : 'laptop_browser',
      params: automate ? { url } : { url },
      dependsOn: [],
    }
  }

  /* ---- open an app (Chrome, VS Code, ...) ---- */
  const app = resolveApp(text)
  if (app && /\b(open|launch|start|kholo|khol)\b/.test(text)) {
    return {
      step: `Open ${app}`,
      description: `Open ${app} on the laptop`,
      tool: 'laptop_open',
      params: { target: app },
      dependsOn: [],
    }
  }

  /* ---- files ---- */
  if (/\b(find|search)\b.*\b(file|folder)\b/.test(text)) {
    const query = after(text, 'named', 'called', 'file', 'folder') || text.replace(/[^a-z0-9 ]/gi, '').trim()
    return {
      step: 'Find the file',
      description: `Find files matching "${query}"`,
      tool: 'laptop_file_search',
      params: { query },
      dependsOn: [],
    }
  }
  if (/\b(create|make|new)\b.*\b(folder|directory)\b/.test(text)) {
    const name = after(text, 'named', 'called') || 'New Folder'
    return {
      step: `Create folder ${name}`,
      description: `Create a folder called "${name}" on the Desktop`,
      tool: 'laptop_file_mkdir',
      params: { path: `${LAPTOP_HOME || '~'}/Desktop/${name}` },
      dependsOn: [],
    }
  }

  /* ---- documents ---- */
  if (/\b(save|make|create|write|export)\b.*\b(excel|sheet|spreadsheet|xlsx)\b/.test(text)) {
    return {
      step: 'Build the spreadsheet',
      description: 'Create an Excel workbook from the gathered data',
      tool: 'create_xlsx',
      params: { title: after(text, 'called', 'named') || 'Sheet', from_steps: true },
      dependsOn: [],
    }
  }
  if (/\b(save|make|create|write|export)\b.*\b(word|docx|document)\b/.test(text)) {
    return {
      step: 'Write the document',
      description: 'Create a Word document from the gathered material',
      tool: 'create_docx',
      params: { title: after(text, 'called', 'named') || 'Document', from_steps: true },
      dependsOn: [],
    }
  }
  if (/\b(save|make|create|write|export)\b.*\b(pdf)\b/.test(text)) {
    return {
      step: 'Write the PDF',
      description: 'Create a PDF from the gathered material',
      tool: 'create_pdf',
      params: { title: after(text, 'called', 'named') || 'Report', from_steps: true },
      dependsOn: [],
    }
  }
  if (/\b(save|make|create|write|export)\b.*\b(slide|presentation|ppt|powerpoint)\b/.test(text)) {
    return {
      step: 'Build the presentation',
      description: 'Create a PowerPoint deck from the gathered material',
      tool: 'create_pptx',
      params: { title: after(text, 'called', 'named') || 'Presentation', from_steps: true },
      dependsOn: [],
    }
  }

  /* ---- keyboard / mouse ---- */
  if (/\btype\b/.test(text)) {
    const content = after(text, 'type') || ''
    if (content) {
      return {
        step: 'Type the text',
        description: `Type "${content.slice(0, 80)}" into the focused window`,
        tool: 'laptop_type',
        params: { text: content },
        dependsOn: [],
      }
    }
  }
  if (/\bpress\b/.test(text) && /\b(enter|tab|escape|ctrl|alt|space|backspace|delete)\b/.test(text)) {
    const key = text.match(/\b(enter|tab|escape|space|backspace|delete)\b/)?.[1] ?? 'enter'
    return {
      step: `Press ${key}`,
      description: `Press the ${key} key`,
      tool: 'laptop_press',
      params: { key },
      dependsOn: [],
    }
  }
  if (/\bclick\b/.test(text) && /\b(button|link|element)\b/.test(text)) {
    const label = after(text, 'click on', 'click', 'the') || ''
    return {
      step: 'Click it',
      description: label ? `Click "${label}" on the page` : 'Click the element on the page',
      tool: 'browser_click',
      params: label ? { text: label } : {},
      dependsOn: [],
    }
  }

  /* ---- read a page ---- */
  if (/\b(read|open|check|extract)\b.*\b(page|article|site|website|results?)\b/.test(text)) {
    return {
      step: 'Read the page',
      description: 'Read the page text to gather the real content',
      tool: 'browser_extract',
      params: {},
      dependsOn: [],
    }
  }

  /* ---- generic "open X" fallback: treat X as an app or URL ---- */
  if (/\b(open|launch|kholo|khol)\b/.test(text)) {
    const target = after(text, 'open', 'launch', 'kholo', 'khol')
    if (target) {
      return {
        step: `Open ${target}`,
        description: `Open "${target}"`,
        tool: 'laptop_open',
        params: { target },
        dependsOn: [],
      }
    }
  }

  return null
}

/** Compile a taught skill's steps into an executable plan. */
export function compileSkillPlan(steps: string[]): CompiledPlan {
  const out: CompiledStep[] = []
  const unmapped: string[] = []
  for (const raw of steps) {
    const compiled = compileStep(raw, out.length)
    if (!compiled) {
      unmapped.push(raw)
      continue
    }
    // a taught procedure is sequential: each step waits for the previous one
    if (out.length > 0) compiled.dependsOn = [out.length - 1]
    out.push(compiled)
  }
  return { steps: out.slice(0, 12), unmapped }
}

/* ---------------------------------------------------------------------------
   matchSkill: does this request belong to a way they already taught her?
   Conservative on purpose - a wrong match is worse than asking.
--------------------------------------------------------------------------- */

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'to', 'for', 'of', 'in', 'on', 'at', 'is', 'it', 'me', 'my', 'i',
  'you', 'your', 'that', 'this', 'with', 'from', 'do', 'does', 'can', 'will', 'please', 'just',
  'then', 'first', 'next', 'kar', 'karo', 'ke', 'ka', 'ko', 'hai', 'mujhe', 'mera', 'some',
  'want', 'wants', 'need', 'them', 'they', 'him', 'her', 'put', 'get', 'give', 'make', 'when',
  'pe', 'par', 'mein', 'se', 'de', 'do', 'na', 'yaar', 'ya', 'abhi', 'bilkul', 'ok', 'okay',
])

/**
 * Everyday words people use for the same thing - English, Hindi and Hinglish
 * kept together so a taught skill learned in one phrasing still matches the
 * other. Values are canonical concept tokens.
 */
const SYNONYMS: Record<string, string> = {
  music: 'music', song: 'music', songs: 'music', gaana: 'music', gana: 'music', gane: 'music',
  track: 'music', audio: 'music', playlist: 'music',
  play: 'play', played: 'play', playing: 'play', chalao: 'play', bajao: 'play', lagao: 'play',
  sunao: 'play', baje: 'play', chala: 'play', start: 'play',
  youtube: 'youtube', yt: 'youtube',
  report: 'report', reports: 'report', summary: 'report', brief: 'report', overview: 'report',
  recap: 'report', digest: 'report', roundup: 'report',
  daily: 'daily', everyday: 'daily', roz: 'daily', rozana: 'daily',
  email: 'email', mail: 'email', gmail: 'email', inbox: 'email',
  open: 'open', launch: 'open', kholo: 'open', khol: 'open', start2: 'open', run: 'open',
  volume: 'volume', sound: 'volume', awaaz: 'volume', awaz: 'volume', awaaj: 'volume', loudness: 'volume',
  brightness: 'brightness', screen: 'screen', display: 'screen',
  pause: 'pause', stop: 'pause', ruko: 'pause', rok: 'pause',
  search: 'search', google: 'search', dhundo: 'search', dhoondo: 'search', khojo: 'search', find: 'search',
  file: 'file', files: 'file', folder: 'file', folders: 'file', document: 'file', documents: 'file',
  excel: 'spreadsheet', spreadsheet: 'spreadsheet', sheet: 'spreadsheet', xlsx: 'spreadsheet',
  word: 'doc', document2: 'doc', docx: 'doc',
  slides: 'slides', slide: 'slides', presentation: 'slides', deck: 'slides', ppt: 'slides', powerpoint: 'slides',
}

function tokens(s: string): string[] {
  const out: string[] = []
  for (const raw of s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)) {
    if (raw.length < 2 || STOP.has(raw)) continue
    out.push(SYNONYMS[raw] ?? raw)
  }
  return out
}

export interface MatchableSkill {
  id: string
  name: string
  description: string
  steps: string[]
}

export interface SkillMatch {
  skill: MatchableSkill
  score: number
}

/**
 * Score how well a message matches a taught skill.
 * Name/description carry the intent; steps only add supporting signal.
 * A score of 0 means "not this one".
 */
export function matchSkill(message: string, skills: MatchableSkill[]): SkillMatch | null {
  // Never hijack screen-relative follow-ups or dynamic YouTube song playback
  // (those belong to computer_use so it can search, pick, play, and verify real playback)
  if (
    /\b(screen|niche|neeche|upar|uppar|below|above|click|tap|scroll|this\s+one|that\s+one|ye\s+wala|wo\s+wala|uske|iske|dikh\s+rah|dikhnge)\b/i.test(
      message,
    ) ||
    /\b(youtube|yt|song|songs|gaana|gane|music)\b/i.test(message)
  ) {
    return null
  }
  const msg = tokens(message)
  if (msg.length === 0 || skills.length === 0) return null
  const msgSet = new Set(msg)

  let best: SkillMatch | null = null
  for (const skill of skills) {
    const intent = tokens(`${skill.name} ${skill.description}`)
    if (intent.length === 0) continue
    const intentSet = new Set(intent)

    // symmetric overlap with typo tolerance (edit distance <= 1 for words >= 5 chars)
    const tokenMatches = (needle: string, haystack: Set<string>): boolean => {
      if (haystack.has(needle)) return true
      if (needle.length < 5) return false
      for (const h of haystack) {
        const maxEd = needle.length >= 7 && h.length >= 7 ? 2 : 1
        if (h.length >= 5 && editDistance(needle, h) <= maxEd) return true
      }
      return false
    }
    let hit = 0
    for (const t of intentSet) if (tokenMatches(t, msgSet)) hit++
    const coverSkill = hit / intentSet.size
    let msgHit = 0
    for (const t of msgSet) if (tokenMatches(t, intentSet)) msgHit++
    const coverMsg = msg.length ? msgHit / msgSet.size : 0
    let score = 0.65 * coverSkill + 0.35 * coverMsg

    // exact-ish name mention is a strong signal
    const nameLower = skill.name.toLowerCase()
    if (nameLower.length > 3 && message.toLowerCase().includes(nameLower)) score = 1

    // small bonus when the request shares distinctive step vocabulary
    const stepWords = new Set(tokens(skill.steps.join(' ')))
    let stepHit = 0
    for (const t of msgSet) if (stepWords.has(t)) stepHit++
    if (stepWords.size > 0) score += Math.min(0.15, (stepHit / stepWords.size) * 0.5)

    score = Math.min(1, score)
    if (!best || score > best.score) best = { skill, score }
  }

  // need a real signal: a solid share of intent, not one lucky shared word
  return best && best.score >= 0.35 ? best : null
}
