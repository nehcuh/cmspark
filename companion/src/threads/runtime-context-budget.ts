// Runtime context budget metadata on Thread index (not Digest / not Export).
// Spec: settings-thread-compact-ux F-C4 · Wave B H1 handoff

import { createHash } from "node:crypto"
import {
  sanitizeThreadHandoff,
  scrubSecretPatterns,
  type ThreadHandoff,
} from "../llm/context-handoff"

export type RuntimeContextBudgetMode = "m1" | "m2" | "h1"

export type SummarySource = { count: number; sha256: string }
export type SummaryMemo = { scope: string; projection: SummarySource; memory: string }

/** Later appends preserve this prefix. Edits, eviction and forks invalidate it. */
export function summarySource(messages: readonly object[], count = messages.length): SummarySource | undefined {
  if (!Number.isSafeInteger(count) || count <= 0 || count > messages.length) return undefined
  const hash = createHash("sha256")
  for (let i = 0; i < count; i++) hash.update(JSON.stringify(messages[i])).update("\n")
  return { count, sha256: hash.digest("hex") }
}

export interface RuntimeContextBudgetMeta {
  last_at: string
  mode: RuntimeContextBudgetMode
  dropped_count: number
  tokens_before: number
  tokens_after: number
  /** Redacted rolling summary / formatted handoff for UI modal. */
  rolling_summary?: string
  summary_sha256?: string
  summary_bytes?: number
  summary_reuse?: "fresh" | "exact" | "incremental" | "retained"
  source?: SummarySource
  phase?: "pre_loop" | "mid_loop"
  /** H1 structured working memory (request path + chip). */
  handoff?: ThreadHandoff
}

const MAX_SUMMARY_CHARS = 2000

/** Sanitize before persist — cap size, strip control chars, no prototype junk. */
export function sanitizeRuntimeContextBudget(raw: unknown): RuntimeContextBudgetMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const mode =
    o.mode === "h1" ? "h1" : o.mode === "m2" ? "m2" : o.mode === "m1" ? "m1" : null
  if (!mode) return null
  const last_at = typeof o.last_at === "string" && o.last_at ? o.last_at : new Date().toISOString()
  const dropped_count = Math.max(0, Math.floor(Number(o.dropped_count) || 0))
  const tokens_before = Math.max(0, Math.floor(Number(o.tokens_before) || 0))
  const tokens_after = Math.max(0, Math.floor(Number(o.tokens_after) || 0))
  const out: RuntimeContextBudgetMeta = {
    last_at,
    mode,
    dropped_count,
    tokens_before,
    tokens_after,
  }
  if (typeof o.rolling_summary === "string" && o.rolling_summary.trim()) {
    out.rolling_summary = scrubSecretPatterns(o.rolling_summary.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ""))
      .trim()
      .slice(0, MAX_SUMMARY_CHARS)
  }
  if (typeof o.summary_sha256 === "string" && /^[a-f0-9]{8,64}$/i.test(o.summary_sha256)) {
    out.summary_sha256 = o.summary_sha256.toLowerCase().slice(0, 64)
  }
  if (typeof o.summary_bytes === "number" && o.summary_bytes >= 0) {
    out.summary_bytes = Math.floor(o.summary_bytes)
  }
  if (o.summary_reuse === "fresh" || o.summary_reuse === "exact" ||
      o.summary_reuse === "incremental" || o.summary_reuse === "retained") out.summary_reuse = o.summary_reuse
  if (o.phase === "pre_loop" || o.phase === "mid_loop") {
    out.phase = o.phase
  }
  if (o.source && typeof o.source === "object") {
    const source = o.source as Partial<SummarySource>
    if (typeof source.count === "number" && Number.isSafeInteger(source.count) && source.count > 0 &&
        typeof source.sha256 === "string" && /^[a-f0-9]{64}$/.test(source.sha256)) {
      out.source = { count: source.count, sha256: source.sha256 }
    }
  }
  if (o.handoff !== undefined && o.handoff !== null) {
    const h = sanitizeThreadHandoff(o.handoff)
    if (h) out.handoff = h
  }
  return out
}
