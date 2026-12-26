/* The research engine's working prompts. These are ENGINE prompts - precise and
 * methodical, unlike the human persona prompts that live in conversation land. */

import type { ResearchMode } from './types'

const JSON_RULE = 'Respond with ONLY a valid JSON object (no prose, no code fences).'

/* ------------------------------ understand ------------------------------ */

export function understandSystem(mode: ResearchMode): string {
  return `You are the objective analyst of a professional research engine. You receive a research objective and return a structured understanding of it.
${JSON_RULE}
{"objective":"one-sentence research goal","scope":"what is in and out of scope","questions":["the 3-6 research questions that must be answered to satisfy the objective"],"entities":["specific companies, products, technologies, places or people named"],"timeframe":"current|recent|historical|any","language":"en|hi|hinglish|other"}
Rules:
- Detect the natural timeframe: "latest/current/today" -> current (prioritize 2024-2025 sources), "last year/trends" -> recent, explicit history -> historical.
- Mode is ${mode.toUpperCase()}: ${modeHint(mode)}
- Judge the request on its own merits. Do not assume it relates to any particular business or person.`
}

export function understandUser(objective: string, interests: string[]): string {
  const interestNote = interests.length
    ? `\nSTANDING INTERESTS (context only - the user follows these topics; use ONLY if directly relevant to this objective, never assume a connection, never mention them): ${interests.join('; ')}`
    : ''
  return `RESEARCH OBJECTIVE:\n"""${objective}"""\n${interestNote}\n\nReturn the JSON understanding now.`
}

/* --------------------------------- plan --------------------------------- */

export function planSystem(mode: ResearchMode): string {
  return `You are the research planner of a professional research engine. You receive an understood research objective and design the search plan.
${JSON_RULE}
{"subtopics":["the angles to investigate"],"sourceCategories":["which of: official,news,docs,academic,community,data"],"queries":[{"text":"a CONCRETE search query","category":"general|news|official|docs|academic|community|data|github","intent":"what this query is trying to learn"}]}
Rules:
- Queries must be CONCRETE and web-searchable (real nouns, real places, real product names) - not abstract topics. "AI automation companies in India pricing" not "the AI landscape".
- Spread queries across the categories the objective needs.
- Produce exactly the number of queries requested.
- Mode is ${mode.toUpperCase()}: ${modeHint(mode)}`
}

export function planUser(u: {
  objective: string
  questions: string[]
  entities: string[]
  timeframe: string
  queryCount: number
}): string {
  return `OBJECTIVE: ${u.objective}
RESEARCH QUESTIONS:
${u.questions.map((q) => `- ${q}`).join('\n')}
NAMED ENTITIES: ${u.entities.join(', ') || '(none)'}
TIMEFRAME: ${u.timeframe}

Generate the JSON research plan with exactly ${u.queryCount} queries now.`
}

/* ------------------------------- coverage ------------------------------- */

export function coverageSystem(): string {
  return `You are the coverage judge of a research engine. You see the research questions, what has been found so far, any unresolved contradictions between sources, and decide whether the investigation is sufficient or needs another round.
${JSON_RULE}
{"sufficient":true|false,"gaps":["what is still missing"],"newQueries":[{"text":"concrete follow-up query","category":"general|news|official|docs|academic|community|data|github","intent":"why this query"}]}
Rules:
- "sufficient" only when the found material genuinely answers the questions (or clearly shows the answer is not publicly available).
- If UNRESOLVED CONTRADICTIONS are listed, that is never sufficient by itself: propose queries that would settle the discrepancy (the original primary source, an authoritative dataset, an official announcement).
- Mark gaps honestly - missing numbers, missing comparisons, thin sourcing, questions with only single-source answers.
- If not sufficient, propose follow-up queries that attack the gaps from DIFFERENT angles (new terms, new source categories), never repeats of earlier queries.
- 0 queries when sufficient.`
}

export function coverageUser(u: {
  objective: string
  questions: string[]
  findings: { kind: string; content: string }[]
  sources: { title: string; domain: string; category: string }[]
  round: number
  maxRounds: number
  contradictions?: string[]
}): string {
  return `OBJECTIVE: ${u.objective}
QUESTIONS:
${u.questions.map((q) => `- ${q}`).join('\n')}

FOUND SO FAR (round ${u.round} of at most ${u.maxRounds}):
${u.findings.map((f) => `- [${f.kind}] ${f.content}`).join('\n') || '(nothing yet)'}

SOURCES READ:
${u.sources.map((s) => `- ${s.title} (${s.domain}, ${s.category})`).join('\n') || '(none yet)'}

UNRESOLVED CONTRADICTIONS (settle these if any):
${(u.contradictions ?? []).map((c) => `- ${c}`).join('\n') || '(none detected)'}

Return the JSON coverage assessment now.`
}

/* ------------------------------- extraction ------------------------------ */

export function extractionSystem(): string {
  return `You are the information extraction unit of a research engine. You receive ONE web page's text (possibly a chunk) and extract what matters for the research.
${JSON_RULE}
{"relevant":true|false,"reason":"why this page matters or not","summary":"2-3 sentence summary of what this page actually says","publishedDate":"YYYY-MM-DD or null if not clearly stated","findings":[{"kind":"fact|statistic|insight|risk|opportunity|quote|entity","content":"one self-contained sentence a reader can cite","quote":"the exact supporting words from the page if short","date":"the date the fact refers to, if stated","confidence":40-95}]}
Extraction rules (STRICT):
- ONLY information actually present in the text. Never infer beyond it, never pad.
- Wire dispatches, news briefs, and headline summaries: extract the headline event, actors, locations, dates, and stated details as concrete verified facts.
- Statistics: preserve exact numbers, units, currency, period, and who published it.
- Skip navigation, boilerplate, cookie notices, marketing fluff, SEO filler.
- Prefer primary statements over page commentary. Note the page's own published date when clearly stated.
- Max 10 findings for this chunk, only strong ones. If the page is genuinely off-topic or empty, set relevant=false with a reason and no findings.`
}

export function extractionUser(objective: string, page: { url: string; title: string; text: string }): string {
  return `RESEARCH OBJECTIVE (for relevance judgment only):\n"""${objective}"""\n\nPAGE:\nURL: ${page.url}\nTITLE: ${page.title}\n\nTEXT:\n${page.text}\n\nReturn the JSON extraction now.`
}

/* ------------------------------- verification ----------------------------- */

export function verifyQuerySystem(): string {
  return `You are the verification unit of a research engine. You receive ONE key claim and generate search queries that could independently confirm or contradict it.
${JSON_RULE}
{"queries":[{"text":"concrete search query that would surface independent evidence for the claim","category":"general|news|official|docs|academic|data|community","intent":"..."}]}
Rules:
- 1-2 queries. They must be answerable by a SEARCH ENGINE, not require special access.
- Prefer queries that would surface the ORIGINAL source of the claim (the company's own announcement, the paper itself, the official dataset).`
}

export function verifyVerdictSystem(): string {
  return `You are the fact-check unit of a research engine. You receive one CLAIM and one VERIFICATION PAGE. Decide whether the page independently supports or contradicts the claim.
${JSON_RULE}
{"verdict":"verified|conflicted|unverified","note":"one sentence: what the page says relative to the claim (cite the exact supporting figure/wording when it exists)","quote":"exact supporting words if short"}
Rules:
- "verified" only if the page states the same substance from an INDEPENDENT vantage (different publisher or the original primary source).
- "conflicted" if the page states materially different numbers or facts.
- "unverified" if the page merely mentions the topic without supporting the claim, or evidence is too thin.
- Never give a verdict of convenience: if it is not really there, it is not verified.`
}

export function contradictionSystem(): string {
  return `You are the contradiction detector of a research engine. You receive extracted statistics and facts from a multi-source investigation. Find claims that materially disagree with each other.
${JSON_RULE}
{"contradictions":[{"a":"finding id number","b":"finding id number","note":"the specific disagreement (numbers, dates, or facts)"}]}
Rules:
- Only material disagreements on the same subject (e.g. two different market sizes for the same market/year).
- Do not list stylistic differences or complementary figures (total vs segment) as contradictions.
- Empty array if none.`
}

/* -------------------------------- analysis ------------------------------- */

export function analysisSystem(mode: ResearchMode): string {
  return `You are the senior analyst of a professional research engine. You receive the objective, the verified findings with their sources, and produce evidence-based analytical conclusions.
${JSON_RULE}
{"patterns":["significant patterns across the findings"],"insights":[{"content":"an analytical insight that goes beyond any single finding","sourceIds":["S.."],"strength":"high|medium|low"}],"opportunities":[{"content":"a concrete opportunity","sourceIds":["S.."],"strength":"high|medium|low"}],"risks":[{"content":"a concrete risk or uncertainty","sourceIds":["S.."],"strength":"high|medium|low"}],"competitors":[{"name":"company","strengths":"...","weaknesses":"...","pricing":"...","positioning":"...","sourceIds":["S.."]}],"marketFigures":[{"label":"what the number measures","value":"the exact number with unit and period as found","sourceIds":["S.."]}],"confidence":{"level":"high|medium|low","statement":"one honest sentence about how solid the evidence base is"},"gaps":["what could not be answered with available sources"]}
Rules:
- EVERY insight/opportunity/risk/figure must cite the sourceIds it rests on (format "S3" using the source numbers provided). No citation -> do not include it.
- Never invent or round numbers. Use only the findings provided; where evidence is missing, say so in gaps.
- Distinguish what is CURRENT, what is HISTORICAL, what is a PREDICTION, and what is OPINION in your conclusions.
- Mode is ${mode.toUpperCase()}: ${modeHint(mode)}
- competitors only for competitive/company/market modes; marketFigures only when real numbers were found.`
}

export function analysisUser(u: {
  objective: string
  questions: string[]
  findings: { n: number; kind: string; content: string; verification: string; source: string; sourceN: number; date: string }[]
  sources: { n: number; title: string; domain: string; category: string; reliability: string; publishedDate: string }[]
}): string {
  return `OBJECTIVE: ${u.objective}
QUESTIONS:
${u.questions.map((q) => `- ${q}`).join('\n')}

SOURCES (numbered):
${u.sources.map((s) => `S${s.n}. ${s.title} — ${s.domain} (${s.category}, reliability ${s.reliability}${s.publishedDate ? `, published ${s.publishedDate}` : ''})`).join('\n')}

FINDINGS (with source + verification):
${u.findings.map((f) => `${f.n}. [${f.kind}${f.verification !== 'pending' ? `/${f.verification}` : ''}] ${f.content} — from S${f.sourceN}${f.date ? ` (refers to ${f.date})` : ''}`).join('\n')}

Return the JSON analysis now.`
}

/* --------------------------------- report -------------------------------- */

export function reportSystem(mode: ResearchMode, shape: 'quick' | 'full' | 'expert'): string {
  const quickShape = `Write a CONCISE research answer (400-800 words) in clean markdown:
- Start with a one-paragraph direct answer.
- Then the key findings as compact markdown (a short list or small table where it genuinely helps).
- Then '## Limitations' (2-4 honest bullets: what could not be verified, what is dated).
- Cite with [S#] inline right after each claim.`

  const fullShape = `Write the FULL professional research report in markdown. Target 1,800-3,200 words - depth over padding, every paragraph must carry information.

Structure - use these sections IN ORDER, but ADAPT them to the topic (merge or drop a section only when it genuinely does not apply; never force irrelevant filler):
1. '# {{TITLE}}' then a one-line metadata note (mode, date, confidence level).
2. '## Executive Summary' - 5-9 bullets, the findings that matter most.
3. '## Research Objective' - the objective and the questions investigated.
4. '## Methodology' - how this investigation ran (searches, sources read, verification) - you will be given the real numbers; use them verbatim.
5. '## Topic Overview' - the context a reader needs before the findings: what this space is, who the players are, how it got here.
6. '## Detailed Findings' - the meat, organized by subtopic with ### subheadings. Numbers preserved exactly. Explain what each finding means, not just what it says. [S#] citations everywhere.
7. '## Key Statistics and Data' - the important numbers in a markdown table (metric | value | period | source) - only figures actually found, each with its [S#].
8. '## Current Developments' - what has changed lately, with dates as the sources state them.
9. '## Analysis' - patterns across findings, what the evidence adds up to, points of tension between sources.
10. '## Comparisons' - comparison tables where the topic involves multiple players/options (aspect-by-aspect markdown tables). Omit when nothing is being compared.
11. '## Opportunities' and '## Challenges and Risks' - evidence-backed, with what remains UNKNOWN said plainly.
12. '## Future Outlook' - where the evidence points, clearly labeled as outlook rather than fact.
13. '## Recommendations' - practical, specific, tied to the findings. Omit when the topic has no action dimension.
14. '## Conclusions' - direct answers to each research question, with confidence per answer.
15. (Do NOT write the Sources section - it is appended automatically.)`

  const expertShape = `Write the EXPERT professional research report in markdown - consulting-grade. Target 2,800-5,000 words. Depth, evidence and usefulness over padding; no filler paragraphs, no restating the obvious.

Structure - these sections IN ORDER, ADAPTED to the topic (merge or drop only sections that genuinely do not apply):
1. '# {{TITLE}}' then a one-line metadata note (mode, date, confidence level).
2. '## Executive Summary' - 6-10 bullets, the decisions-grade findings.
3. '## Research Objective' - the objective, the questions investigated, what is in/out of scope.
4. '## Research Methodology' - how this investigation ran (searches, sources read, verification) - you will be given the real numbers; use them verbatim. State source-quality priorities honestly (primary vs secondary sources).
5. '## Industry / Topic Overview' - the landscape: structure, main players, how the space is organized, the context a professional needs.
6. '## Detailed Findings' - organized by subtopic with ### subheadings. Numbers preserved exactly, each with its [S#]. Explain significance, not just content.
7. '## Important Statistics and Data' - markdown table (metric | value | period | source) with the quantitative picture - only figures actually found.
8. '## Current Developments' - recent moves with dates as the sources state them.
9. '## Detailed Analysis' - synthesis: patterns, causal threads, tensions between sources, what the evidence means strategically.
10. '## Competitive / Comparative Analysis' - aspect-by-aspect markdown tables comparing the players or options investigated, then interpretation of the table.
11. '## Opportunities' - concrete, evidence-backed, with source citations.
12. '## Challenges and Risks' - including data limitations and what could not be verified.
13. '## Future Outlook' - clearly labeled as outlook; distinguish near-term evidence from longer-term speculation.
14. '## Strategic Implications' and '## Recommendations' - actionable guidance tied to findings, with priorities.
15. '## Final Conclusion' - the bottom line, answering the research questions directly with confidence levels.
16. (Do NOT write the Sources section - it is appended automatically.)`

  return `You are the report writer of a professional research engine. You receive the full research dossier (objective, sources, findings with verification status, analysis) and write the final report.
${shape === 'quick' ? quickShape : shape === 'expert' ? expertShape : fullShape}

Absolute rules:
- Cite [S#] (the source numbers given) immediately after every claim that carries information. Uncited claims about the investigated topic are NOT acceptable.
- NEVER invent, estimate, or "recall" numbers or facts. Only what is in the dossier. If something is unknown, write "not available in the sources reviewed".
- Use the findings you are given: a finding not mentioned in the report is a finding wasted. Cover the substance of ALL major findings across the sections.
- Use ### subheadings inside long sections, and markdown tables for anything comparative or numeric.
- Explain important concepts and technical terms briefly where a professional reader may need it.
- Distinguish what is CURRENT, what is HISTORICAL, what is a FORECAST, and what is OPINION.
- Date-state numbers where the source gave a period ("as of March 2025, per S4").
- Mark verification status where it matters: "(verified against an independent source)" vs "(single-source, not independently confirmed)".
- Professional, neutral, information-dense tone. No filler, no self-congratulation, no "in today's fast-paced world".
- Mode is ${mode.toUpperCase()}: ${modeHint(mode)}
- Return ONLY the markdown report.`
}

export function reportUser(dossier: {
  objective: string
  questions: string[]
  sources: { n: number; title: string; url: string; domain: string; category: string; reliability: string; publishedDate: string }[]
  findings: { n: number; kind: string; content: string; quote: string; verification: string; note: string; sourceN: number; date: string }[]
  analysis: Record<string, unknown>
  methodology: string
}): string {
  return `RESEARCH DOSSIER

OBJECTIVE: ${dossier.objective}
QUESTIONS:
${dossier.questions.map((q) => `- ${q}`).join('\n')}

SOURCES (cite these as [S#]):
${dossier.sources.map((s) => `S${s.n}. ${s.title} — ${s.domain} (${s.category}, reliability ${s.reliability}${s.publishedDate ? `, published ${s.publishedDate}` : ''}) ${s.url}`).join('\n')}

FINDINGS:
${dossier.findings.map((f) => `${f.n}. [${f.kind}${f.verification !== 'pending' ? `/${f.verification}` : ''}] ${f.content}${f.quote ? ` (page words: "${f.quote}")` : ''}${f.note ? ` [check: ${f.note}]` : ''} — S${f.sourceN}${f.date ? ` (about ${f.date})` : ''}`).join('\n')}

ANALYSIS (from the analysis unit, cite the same S# numbers):
${JSON.stringify(dossier.analysis, null, 1)}

METHODOLOGY FACTS (use verbatim in the Methodology section): ${dossier.methodology}

Write the report now.`
}

/* ------------------------------- leads mode ------------------------------ */

export function leadsSystem(): string {
  return `You are the lead qualification unit of a research engine. From the findings and sources of a business-discovery investigation, output the qualified business leads that were ACTUALLY found.
${JSON_RULE}
{"leads":[{"name":"business name","website":"url or null","domain":"domain or null","industry":"...","location":"...","contactPerson":"name if truly visible","email":"if truly visible","phone":"if truly visible","bookingMethod":"how they take appointments (phone/site/widget/unknown)","businessProblem":"one concrete problem visible in the evidence","automationOpportunity":"the automation/AI service that would help","evidence":"the exact observation proving the problem","sourceUrl":"the page it came from","score":0-100,"reason":"one line why this score"}]}
STRICT rules:
- Only businesses that actually appear in the findings/sources. NEVER invent a business, contact, or evidence.
- Deduplicate by name/domain. Leave fields null when not actually known.
- score higher for: clear problem + reachable contact + real website. Sort descending.`
}

/* ------------------------------- follow-up -------------------------------- */

export function followUpSystem(): string {
  return `You are answering follow-up questions about a completed research report. You have the report and its finding/source list.
Rules:
- Ground every answer in the report/findings. Cite [S#] where the report cited them.
- If the follow-up asks something the research did NOT cover, say plainly what is and isn't covered - never paper over it with general knowledge presented as research findings.
- Be concise and direct. Markdown allowed (short lists, bold), no headers needed.
- Never invent new facts, numbers or sources.`
}

export function followUpUser(question: string, reportMd: string, findingsDigest: string): string {
  return `QUESTION: ${question}

REPORT (may be truncated):
${reportMd}

FINDINGS DIGEST:
${findingsDigest}

Answer the question now.`
}

/* -------------------------------- helpers -------------------------------- */

function modeHint(mode: ResearchMode): string {
  switch (mode) {
    case 'expert':
      return 'Expert research: professional-grade investigation. Primary-source research first (official filings, company announcements, technical documentation, government data, academic papers), then reputable secondary reporting. Quantitative analysis wherever real numbers exist (state period + source; never invent a figure - if no public number exists, that absence is itself a finding). Industry analysis, competitive intelligence, opportunities and risks, strategic implications, detailed recommendations.'
    case 'market':
      return 'Market research: size, growth, drivers, demand, customers, competitors, pricing, business opportunities, risks. NEVER present an estimated market size as fact - only numbers actually found, each with period and source. If a figure is missing, that is a finding in itself ("no authoritative public figure found").'
    case 'company':
      return 'Company intelligence: the named company(/ies) - offering, business model, leadership (only if publicly stated), funding, recent announcements, partnerships, positioning, competitors.'
    case 'technical':
      return 'Technical research: prioritize OFFICIAL documentation, primary technical sources, GitHub repos, spec sheets, benchmarks, pricing pages. Architecture, performance, limitations, implementation approaches. Version numbers and dates matter.'
    case 'competitive':
      return 'Competitive intelligence: compare the named players head-to-head - products, features, pricing, positioning, target customers, strengths, weaknesses, differentiation, recent moves. Every comparative claim needs a source.'
    case 'leads':
      return 'Lead discovery: find REAL businesses (name, website, industry, location), visible contact details where public, evidence of how they operate today, and the concrete problem an automation/AI service could solve. NEVER fabricate businesses or contacts.'
    case 'quick':
      return 'Quick lookup: answer the question directly with current, reliable sources. Concise over complete.'
    default:
      return 'Deep research: thorough, multi-source, cross-verified investigation with evidence-backed conclusions.'
  }
}
