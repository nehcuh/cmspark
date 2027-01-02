import { createHash } from "node:crypto"
import type { HandbackPayload, HandbackFactDraft } from "../board/schema"
import { archiveToolPayload } from "../security/tool-persistence-redact"
import { hasSecretShape, readReleaseBlocked } from "../security/redact-rules"
import type { ThreadManager } from "../threads/thread-manager"

type Message = ReturnType<ThreadManager["getMessages"]>[number]
type Draft = NonNullable<HandbackFactDraft["evidence"][number]["observation"]>
type ToolRow = { message: Message; callId: string; name: string }
export type Observation = Draft & {
  ref: string
  verification: "traced" | "unknown"
  observed_at?: string
  tool_call_id?: string
  tool_name?: string
  literal_matched?: boolean
  quote_hash: string
  origin_hash?: string
  record_hash?: string
}
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex")
const normalize = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()

/** A disk tool row belongs to the immediately preceding assistant's batch.
 * A provider may repeat a call id across executions, or even within a run. */
export function observationRows(messages: Message[], source: Message): ToolRow[] {
  const rows: ToolRow[] = []
  let requested = new Map<string, string>()
  for (const message of messages) {
    if (message === source) break
    if (message.role !== "tool") {
      requested = new Map()
      if (message.role !== "assistant" || !source.execution_id || message.execution_id !== source.execution_id ||
          message.execution_thread_id !== source.thread_id || message.thread_id !== source.thread_id || message.incomplete_tools) continue
      for (const request of message.tool_calls ?? []) {
        if (typeof request?.id === "string" && request.id) {
          requested.set(request.id, requested.has(request.id) ? "" : request.function?.name)
        }
      }
      continue
    }
    const call = message.tool_calls?.[0]
    if (!call || message.thread_id !== source.thread_id || message.effect_receipt === "unconfirmed" ||
        message.tool_calls?.length !== 1 || (message.execution_id && message.execution_id !== source.execution_id) ||
        (message.execution_thread_id && message.execution_thread_id !== source.thread_id) ||
        !requested.get(call.id) || requested.get(call.id) !== call.tool_name) continue
    rows.push({ message, callId: call.id, name: call.tool_name })
  }
  return rows
}

/** Persist the identity of the rows consulted, never their contents or the
 * live mirror. An edit to a trace must also invalidate the approved report. */
export function traceDigest(rows: ToolRow[]) {
  const h = createHash("sha256")
  for (const row of rows) h.update(JSON.stringify([row.message.id, row.message.created_at, row.callId,
    row.name, row.message.effect_receipt, row.message.tool_calls?.[0]?.result]))
  return h.digest("hex")
}

type Trace = { records: string[]; origin?: string; row: ToolRow }

function traceFor(tm: ThreadManager, row: ToolRow): Trace | undefined {
  const { name, message, callId } = row
  const isPage = name === "get_page_text" || name === "get_page_html"
  if (!isPage && name !== "get_element_info" && !name.startsWith("mcp__")) return
  const archived = message.tool_calls?.[0]?.result
  if (archived?.success !== true || !tm.isToolAllowed(message.thread_id, name)) return
  let result = archived
  if (archived.redacted === true) {
    const live = tm.getLiveMirror(message.thread_id)?.toolResults.get(message.id)
    if (archived.omission !== "archive" || !live || live.tool_call_id !== callId || live.tool_name !== name) return
    const replica = archiveToolPayload(name, undefined, live.result, false).result
    if (JSON.stringify(replica) !== JSON.stringify(archived)) return
    result = isPage ? live.result : archiveToolPayload(name, undefined, live.result, true).result
  }
  const data = result?.data
  if (result?.success !== true || data == null || data.redacted || data.truncated || result.error || result.error_code) return
  if (isPage && (data.provenance?.capture_status !== "eligible" || data.provenance?.truncated ||
      data.threats_removed?.length || !data.provenance?.target?.origin)) return
  const raw = JSON.stringify(data)
  if (!raw || raw.length > 256_000 || readReleaseBlocked(name, undefined, raw)) return
  const records: string[] = []
  // Never join separate hits, table rows, history items or page lines.
  function collect(value: unknown, depth: number) {
    if (depth > 6 || records.length > 4096 || !value) return
    if (typeof value === "string") {
      for (const line of value.split(/[\r\n\u2028\u2029]/, 4097)) {
        if (line && line.length <= 2048 && records.length < 4096) records.push(line)
      }
    } else if (Array.isArray(value)) {
      for (const item of value) collect(item, depth + 1)
    } else if (typeof value === "object") {
      const fields = Object.values(value)
      if (fields.every(v => ["string", "number", "boolean"].includes(typeof v) && !/[\r\n]/.test(String(v)))) {
        const line = fields.join(" ")
        if (line.length <= 2048) records.push(line)
      } else for (const item of fields) collect(item, depth + 1)
    }
  }
  collect(isPage ? data.text ?? data.html : data, 0)
  return { records, origin: isPage ? data.provenance.target.origin : undefined, row }
}

function token(record: string, value: string) {
  let from = 0
  const word = /[\p{L}\p{N}._+-]/u
  for (;;) {
    const i = record.indexOf(value, from)
    if (i < 0) return false
    if (!word.test(record[i - 1] ?? "") && !word.test(record[i + value.length] ?? "")) return true
    from = i + 1
  }
}

/** Trace proves an exact quotation and provenance, never the interpretation
 * of prose. Missing, redacted and ambiguous records cannot satisfy a gate. */
export function traceObservations(tm: ThreadManager, rows: ToolRow[], payload: HandbackPayload,
  reportFingerprint: string, criteria: Map<string, string | undefined>): Observation[] {
  const drafts = payload.facts.flatMap(f => f.evidence.filter(e => e.observation && criteria.has(e.observation.criterion_id)))
  if (!drafts.length || drafts.length > 12 || rows.length > 128) return []
  const traces = rows.map(row => traceFor(tm, row)).filter((t): t is Trace => !!t)
  const observations: Observation[] = []
  for (const evidence of drafts) {
    const candidate = evidence.observation!
    const { source_locator, source_version, provenance_group } = candidate
    const quote = evidence.value.trim()
    if (hasSecretShape(JSON.stringify(candidate)) || !quote || quote.length > 512) return []
    const required = criteria.get(candidate.criterion_id)
    // Bind to one physical record. A worker may quote two fragments of the
    // same row under unrelated locator/group labels, including on mirrors.
    let match: { trace: Trace; record: string } | undefined
    search: for (const trace of traces) {
      if (evidence.tool_call_id && evidence.tool_call_id !== trace.row.callId) continue
      for (const record of trace.records) {
        if (!(required ? token(record, quote) : record.includes(quote)) || !token(record, source_version) ||
            (trace.origin !== source_locator && !token(record, source_locator)) || (provenance_group && !token(record, provenance_group))) continue
        if (match) { match = undefined; break search }
        match = { trace, record }
      }
    }
    const trace = match?.trace
    const quote_hash = hash(normalize(quote))
    const ref = "observation:" + hash([reportFingerprint, candidate, quote_hash, trace?.row.message.id])
    if (observations.some(o => o.ref === ref)) continue
    observations.push({ ...candidate, ref, quote_hash, verification: trace ? "traced" : "unknown",
      ...(required ? { literal_matched: !!trace && required === quote } : {}),
      ...(trace && match ? { record_hash: hash(normalize(match.record)), tool_call_id: trace.row.callId, tool_name: trace.row.name, observed_at: trace.row.message.created_at,
        ...(trace.origin ? { origin_hash: hash(normalize(trace.origin)) } : {}) } : {}) })
  }
  return observations
}

/** Count connected components. One mirror may connect two previously
 * separate aliases. Unknown origins never count as additional independent sources. */
export function independentSources(receipts: Observation[], cited: Observation[]) {
  const groups: Set<string>[] = []
  const included = new Set(cited.map(o => "ref:" + o.ref))
  for (const o of receipts) {
    const keys = new Set(["ref:" + o.ref, "locator:" + normalize(o.source_locator), "quote:" + o.quote_hash])
    if (o.record_hash) keys.add("record:" + o.record_hash)
    if (o.origin_hash) keys.add("origin:" + o.origin_hash)
    if (o.provenance_group) keys.add("group:" + normalize(o.provenance_group))
    if (!o.origin_hash || !o.record_hash) keys.add("unknown")
    for (let i = groups.length - 1; i >= 0; i--) {
      if (![...groups[i]].some(key => keys.has(key))) continue
      for (const key of groups.splice(i, 1)[0]) keys.add(key)
    }
    groups.push(keys)
  }
  const credited = groups.filter(group => [...group].some(key => included.has(key)))
  return Math.max(credited.length ? 1 : 0, credited.filter(g => !g.has("unknown")).length)
}
