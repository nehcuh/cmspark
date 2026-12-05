// Wave C: same-thread cold archive search for post-compaction recall.
// Spec: docs/superpowers/plans/2026-08-07-wave-c-thread-recall.md
// Match only public projected text: recall shares F-S5 tool classification with compaction.

import {
  isSensitiveCompactToolName,
  COMPACT_SENSITIVE_COOKIE_TOOLS,
  COMPACT_SENSITIVE_CODE_TOOLS,
} from "../llm/context-budget"
import { redactSecrets } from "./distill"
import { hasSecretShape, SENSITIVE_KEY_NAME_TEXT_RE, SENSITIVE_KEY_RE } from "../security/redact-rules"
import type { CanonicalChatMessage } from "../llm/provider"

export const RECALL_MAX_HITS_DEFAULT = 5
export const RECALL_MAX_HITS_CAP = 12
export const RECALL_TOTAL_CHARS = 4000
export const RECALL_PER_HIT_CHARS = 600
export const RECALL_QUERY_MAX_LEN = 200

export const RECALL_SCAN_PER_MESSAGE = 16_384
export const RECALL_SCAN_TOTAL = 1_048_576

export type RecallHit = {
  message_id?: string
  role: string
  /** Among returned conversation excerpts only. Larger means later in this result. */
  source_order?: number
  score: number
  excerpt: string
  /** UTF-16 offsets in the redacted searchable text. */
  excerpt_start: number
  excerpt_end: number
}

/** Persisted Message-like (thread-manager / createToolResultMessage shape). */
export type RecallSourceMessage = {
  id?: string
  role: string
  content?: string
  reasoning_content?: string
  tool_calls?: Array<{
    id?: string
    tool_name?: string
    name?: string
    function?: { name?: string; arguments?: string }
    params?: unknown
    result?: unknown
    arguments?: string
  }>
}

/** tool_name → name → function?.name */
export function resolveToolName(tc: {
  tool_name?: string
  name?: string
  function?: { name?: string }
} | null | undefined): string | null {
  if (!tc) return null
  const names = [tc.tool_name, tc.name, tc.function?.name].filter(alias => alias != null && alias !== "")
  const n = names[0]
  if (typeof n !== "string" || !/^[A-Za-z0-9_.:-]{1,180}$/.test(n.trim())) return null
  return names.every(alias => typeof alias === "string" && alias.trim() === n.trim()) ? n.trim() : null
}

/**
 * Whitespace tokens + overlapping CJK bigrams for continuous Han runs.
 */
export function tokenizeQuery(q: string): string[] {
  const raw = String(q || "").trim()
  if (!raw) return []
  const terms: string[] = []
  const seen = new Set<string>()
  const add = (t: string) => {
    const x = t.toLowerCase()
    if (!x || seen.has(x)) return
    seen.add(x)
    terms.push(x)
  }
  for (const part of raw.split(/\s+/)) {
    if (!part) continue
    add(part)
    // Han runs → bigrams
    const hans = part.match(/[\u3400-\u9fff\uf900-\ufaff]+/g)
    if (hans) {
      for (const run of hans) {
        if (run.length === 1) add(run)
        else {
          for (let i = 0; i < run.length - 1; i++) add(run.slice(i, i + 2))
        }
      }
    }
  }
  return terms
}

// Match on the original UTF-16 positions. Lowercasing the whole message would shift
// offsets for strings such as Latin capital I with dot above.
function matchTerms(text: string, patterns: RegExp[]) {
  let score = 0, at = -1, width = 0
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      score++
      if (match[0].length > width) {
        at = match.index!
        width = match[0].length
      }
    }
  }
  return { score, at, width }
}

function literalPatterns(terms: string[]) {
  return terms.filter(Boolean).map(term => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"))
}

export function scoreMessage(text: string, terms: string[]): number {
  return matchTerms(text, literalPatterns(terms)).score
}

/** Legacy rows may only carry a structured result. Abort serialization at the same limit. */
function legacyToolBody(result: unknown, budget: number): string | undefined {
  if (result == null) return ""
  if (typeof result === "string") return result
  let units = 0
  try {
    return JSON.stringify(result, (key, value) => {
      units += key.length + (typeof value === "string" ? value.length : 1) + 1
      if (units > budget) throw new RangeError("result outside recall budget")
      return value
    })
  } catch { return undefined }
}

/** Resolve the two tool-name receipts before inspecting any payload. Missing or conflicting
 * attribution never turns an opaque result into readable text. Never search call arguments. */
export function toCanonicalForRedact(msg: RecallSourceMessage, prevAssistant?: RecallSourceMessage | null,
  budget = RECALL_SCAN_PER_MESSAGE): CanonicalChatMessage[] {
  if (msg.role === "user") return [{ role: "user", content: msg.content ?? "" }]
  if (msg.role === "assistant") {
    const calls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).slice(0, 64).flatMap(tc => {
      const name = resolveToolName(tc)
      return tc?.id && name ? [{ id: tc.id, type: "function" as const, function: { name, arguments: "" } }] : []
    })
    return [{ role: "assistant", content: msg.content ?? "", tool_calls: calls }]
  }
  if (msg.role !== "tool") return []
  const tc = msg.tool_calls?.[0]
  const name = resolveToolName(tc)
  if (!tc?.id || !name) return []
  const calls = prevAssistant?.tool_calls
  const paired = Array.isArray(calls) ? calls.find(call => call?.id === tc.id) : undefined
  if (paired && resolveToolName(paired) !== name) return []
  const content = isSensitiveCompactToolName(name) ? "" : msg.content || legacyToolBody(tc.result, budget)
  if (content === undefined) return []
  return [
    { role: "assistant", content: null, tool_calls: [{ id: tc.id, type: "function", function: { name, arguments: "" } }] },
    { role: "tool", tool_call_id: tc.id, name, content },
  ]
}

const sensitiveAssignment = new RegExp(`${SENSITIVE_KEY_RE.source}[A-Za-z0-9_.-]*["']?\\s*[:=]`, "i")

function visibleText(msg: RecallSourceMessage, previous: RecallSourceMessage | undefined, budget: number) {
  const canonical = toCanonicalForRedact(msg, previous, budget).at(-1)
  if (!canonical) {
    const tc = msg.role === "tool" ? msg.tool_calls?.[0] : undefined
    const omittedLegacy = !!tc?.id && !!resolveToolName(tc) && !msg.content && tc.result != null
    return { text: "", scanned: omittedLegacy ? budget : 0, limited: omittedLegacy }
  }
  const name = canonical.role === "tool" ? canonical.name : undefined
  if (name && isSensitiveCompactToolName(name)) return { text: `[${name}: redacted]`, scanned: 0, limited: false }
  const body = typeof canonical.content === "string" ? canonical.content : ""
  const scanned = Math.min(body.length, budget)
  const limited = scanned < body.length
  let prefix = body.slice(0, scanned)
  // A cropped token/credential is unsafe to classify. Only complete lines of an
  // oversized message participate. redactSecrets also removes an unclosed PEM through EOF.
  if (limited) prefix = prefix.slice(0, Math.max(0, prefix.lastIndexOf("\n")))
  let text = redactSecrets(prefix).text
  // Other known credential forms and structured secret-bearing legacy results fail closed.
  if (hasSecretShape(text) || SENSITIVE_KEY_NAME_TEXT_RE.test(text) || sensitiveAssignment.test(text)) text = ""
  if (canonical.role === "assistant" && canonical.tool_calls?.length) {
    text += `\n[tools: ${canonical.tool_calls.map(call => call.function.name).join(",")}]`
  }
  if (name) text = `[${name}]\n${text}`
  return { text: text.trim(), scanned, limited }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
function excerptAround(text: string, at: number, width: number, limit: number) {
  const parts = graphemes.segment(text)
  let start = Math.max(0, Math.min(at - Math.floor((limit - width) / 2), text.length - limit))
  const leading = parts.containing(start)
  if (leading && leading.index < start) start = leading.index + leading.segment.length
  let end = Math.min(start + limit, text.length)
  if (end < text.length) end = parts.containing(end)!.index
  if (start > at || end < at + width || end <= start) return null
  return { excerpt: text.slice(start, end), excerpt_start: start, excerpt_end: end }
}

export function redactHitExcerpt(msg: RecallSourceMessage, allMessages: RecallSourceMessage[], index: number): string | null {
  const prev = msg.role === "tool" ? allMessages.slice(0, index).reverse().find(m => m.role === "assistant") : undefined
  const { text } = visibleText(msg, prev, RECALL_SCAN_PER_MESSAGE)
  return excerptAround(text, 0, 0, RECALL_PER_HIT_CHARS)?.excerpt || null
}

export function clampMaxHits(raw: unknown): number {
  const n = Math.floor(Number(raw))
  if (!Number.isFinite(n) || n < 1) return RECALL_MAX_HITS_DEFAULT
  return Math.min(RECALL_MAX_HITS_CAP, n)
}

export function searchThreadArchive(messages: RecallSourceMessage[], query: string, maxHits = RECALL_MAX_HITS_DEFAULT) {
  const hits: RecallHit[] = []
  let scanned = 0, totalScanned = 0, limited = false
  const patterns = literalPatterns(tokenizeQuery(query.slice(0, RECALL_QUERY_MAX_LEN)))
  if (patterns.length) {
    const previous = new Map<number, RecallSourceMessage>()
    let assistant: RecallSourceMessage | undefined
    for (const [index, msg] of messages.entries()) {
      if (msg.role === "assistant") assistant = msg
      else if (msg.role === "tool" && assistant) previous.set(index, assistant)
    }
    const candidates = []
    for (let i = messages.length - 1; i >= 0; i--) {
      if (scanned >= RECALL_SCAN_TOTAL) { limited = true; break }
      const available = Math.min(RECALL_SCAN_PER_MESSAGE, RECALL_SCAN_TOTAL - scanned)
      const projection = visibleText(messages[i], previous.get(i), available)
      scanned += projection.scanned
      totalScanned++
      limited ||= projection.limited
      const match = matchTerms(projection.text, patterns)
      if (match.score) candidates.push({ index: i, text: projection.text, ...match })
    }
    candidates.sort((a, b) => b.score - a.score || b.index - a.index)
    let room = RECALL_TOTAL_CHARS
    const cap = clampMaxHits(maxHits)
    const ordered: { index: number; hit: RecallHit }[] = []
    for (const candidate of candidates) {
      if (hits.length >= cap || room < 40) break
      const window = excerptAround(candidate.text, candidate.at, candidate.width, Math.min(RECALL_PER_HIT_CHARS, room))
      if (!window) continue
      const m = messages[candidate.index]
      const hit = { message_id: m.id, role: m.role, score: candidate.score, ...window }
      hits.push(hit)
      if (m.role === "user" || m.role === "assistant") ordered.push({ index: candidate.index, hit })
      room -= window.excerpt.length
    }
    ordered.sort((a, b) => a.index - b.index).forEach(({ hit }, index) => { hit.source_order = index + 1 })
  }
  return { hits, total_scanned: totalScanned, scan_limited: limited }
}

/** Array-only compatibility for existing local callers. */
export function searchAndRedact(messages: RecallSourceMessage[], query: string, maxHits = RECALL_MAX_HITS_DEFAULT): RecallHit[] {
  return searchThreadArchive(messages, query, maxHits).hits
}

export { COMPACT_SENSITIVE_COOKIE_TOOLS, COMPACT_SENSITIVE_CODE_TOOLS }
