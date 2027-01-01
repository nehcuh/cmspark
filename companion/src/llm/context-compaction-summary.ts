import { attachHandoffNoticeToMessages, attachRollingSummaryToMessages, type CompactResult } from "./context-budget"
import { generateRollingSummary } from "./context-budget-m2"
import type { ThreadHandoff } from "./context-handoff"
import { generateThreadHandoff } from "./context-handoff-generator"
import type { LlmExtractConfig } from "./llm-extract"
import { summarySource, type RuntimeContextBudgetMeta, type SummaryMemo, type SummarySource } from "../threads/runtime-context-budget"
import type { CanonicalChatMessage } from "./provider"

export interface CompactionSummary {
  mode: "m1" | "m2" | "h1"
  messages: CanonicalChatMessage[]
  rollingSummary?: string
  summarySha?: string
  summaryBytes?: number
  handoff?: ThreadHandoff
  h1Error?: string
}

/** The mirror holds only fingerprints. Source text and working memory remain
 * owned by the normal, retention-aware thread records. */
export function summaryRecordKey(meta: RuntimeContextBudgetMeta): string {
  return summarySource([{ source: meta.source, mode: meta.mode, text: meta.rolling_summary,
    handoff: meta.handoff, digest: meta.summary_sha256 }])!.sha256
}

export function matchSummaryPrefix(compact: CompactResult, scope: string,
  prior: RuntimeContextBudgetMeta | undefined, memo: SummaryMemo | undefined): {
    projection: SummarySource; skip: number; prior?: ThreadHandoff; cached?: CompactionSummary
  } {
  const rows = compact.droppedMessages
  const projection = summarySource(rows)!
  const fresh = { projection, skip: 0 }
  if (!prior?.source || prior.mode === "m1") return fresh
  // A cold start can still merge a source-verified handoff, but must request a
  // fresh extraction. Matching disk rows alone cannot prove live tool fidelity.
  if (!memo) return { ...fresh, prior: prior.handoff }
  const old = memo.projection
  if (scope !== memo.scope || memo.memory !== summaryRecordKey(prior) || old.count > rows.length) return fresh
  const prefix = old.count === projection.count ? projection : summarySource(rows, old.count)
  if (prefix?.sha256 !== old.sha256) return fresh
  if (old.count < rows.length) {
    // An incremental handoff always begins at a complete previous batch
    // boundary. The prose fallback still needs the entire dropped input.
    if (prior.mode !== "h1" || !prior.handoff || rows[old.count]?.role === "tool") return fresh
    return { projection, skip: old.count, prior: prior.handoff }
  }
  const text = prior.rolling_summary
  if (!text || !prior.summary_sha256 || (prior.mode === "h1" && !prior.handoff)) return fresh
  const attach = prior.mode === "h1" ? attachHandoffNoticeToMessages : attachRollingSummaryToMessages
  return { ...fresh, cached: { mode: prior.mode, messages: attach(compact.messages, rows.length, text),
    rollingSummary: text, summarySha: prior.summary_sha256, summaryBytes: prior.summary_bytes, handoff: prior.handoff } }
}

/** Generate one structured handoff, falling back to prose only on a fast failure. */
export async function summarizeDroppedContext(
  compact: CompactResult,
  config: LlmExtractConfig,
  priorHandoff: unknown,
  signal?: AbortSignal,
  assertCurrentRun?: () => void,
  alreadySummarized = 0,
): Promise<CompactionSummary> {
  const input = { droppedMessages: compact.droppedMessages, config, signal }
  const omitted: CompactionSummary = { mode: "m1", messages: compact.messages }
  try {
    assertCurrentRun?.()
    const h1 = await generateThreadHandoff({
      ...input,
      droppedMessages: alreadySummarized ? input.droppedMessages.slice(alreadySummarized) : input.droppedMessages,
      priorHandoff: priorHandoff && typeof priorHandoff === "object" ? priorHandoff as ThreadHandoff : null,
    })
    if (h1.ok) {
      return {
        mode: "h1", messages: attachHandoffNoticeToMessages(compact.messages, compact.droppedCount, h1.formatted),
        handoff: h1.handoff, rollingSummary: h1.formatted, summarySha: h1.sha256, summaryBytes: h1.bytes,
      }
    }
    omitted.h1Error = h1.error
    if (h1.slow) return omitted
  } catch (error: any) {
    omitted.h1Error = error?.message || String(error)
  }
  if (signal?.aborted) return omitted
  try {
    assertCurrentRun?.()
    const m2 = await generateRollingSummary(input)
    if (m2.ok && m2.summary) {
      return {
        mode: "m2", messages: attachRollingSummaryToMessages(compact.messages, compact.droppedCount, m2.summary),
        rollingSummary: m2.summary, summarySha: m2.summarySha256, summaryBytes: m2.summaryBytes,
        h1Error: omitted.h1Error,
      }
    }
  } catch {
    /* Keep the original omit notice if prose generation fails too. */
  }
  return omitted
}
