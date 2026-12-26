/**
 * Robust JSON extraction from LLM output.
 * Handles code fences, surrounding prose, and trailing commas.
 */
export function extractJson<T = unknown>(text: string): T | null {
  if (!text) return null
  let t = text.trim()
  // strip markdown code fences if present
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  const start = t.search(/[{[]/)
  if (start === -1) return null
  const open = t[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inStr = false
  let esc = false
  let end = -1
  for (let i = start; i < t.length; i++) {
    const ch = t[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') {
      inStr = true
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  const candidate = end === -1 ? t.slice(start) : t.slice(start, end + 1)
  try {
    return JSON.parse(candidate) as T
  } catch {
    try {
      // fix trailing commas before } or ]
      return JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1')) as T
    } catch {
      return null
    }
  }
}
