// Keep a fresh, host-projected archive answer available to the immediately following model step.
import { RECALL_MAX_HITS_CAP, RECALL_PER_HIT_CHARS, RECALL_TOTAL_CHARS } from "../threads/thread-recall"
import { compactMessagesTurnSafe, computeReserve, estimateTokens, type CompactResult } from "./context-budget"
import type { CanonicalChatMessage, CanonicalToolDefinition } from "./provider"

type ToolMessage = Extract<CanonicalChatMessage, { role: "tool" }>

export function isCurrentArchiveRead(name: string, result: { success: boolean; data?: any }, threadId: string): boolean {
  if (name !== "thread_recall" || !result.success || result.data?.thread_id !== threadId) return false
  const hits = result.data.hits
  if (!Array.isArray(hits) || !hits.length || hits.length > RECALL_MAX_HITS_CAP) return false
  let chars = 0
  return hits.every(hit => {
    if (typeof hit?.message_id !== "string" || !hit.message_id) return false
    if (typeof hit.excerpt !== "string" || !hit.excerpt.length || hit.excerpt.length > RECALL_PER_HIT_CHARS) return false
    chars += hit.excerpt.length
    return chars <= RECALL_TOTAL_CHARS
  })
}

export function fitCurrentArchiveRead(messages: CanonicalChatMessage[], ordinary: CompactResult,
  live: ToolMessage, catalog: CanonicalToolDefinition[], window: number, output: number) {
  // Imported history and stale tool names cannot set live. Preserve the exact wrapped result.
  const retains = (result: CompactResult) => result.messages.some(m =>
    m.role === "tool" && m.tool_call_id === live.tool_call_id && m.content === live.content)
  if (retains(ordinary)) return
  const recall = catalog.find(t => t.function.name === "thread_recall")
  if (!recall) return

  // The message estimate already includes every system message. First try every offered
  // schema with the actual output allowance, then only the currently allowed recall schema.
  for (const definitions of [catalog, [recall]]) {
    const reserve = computeReserve({ contextWindow: window, systemPromptTokens: 0,
      toolsJsonTokens: estimateTokens(JSON.stringify(definitions)), outputTokens: output })
    const budget = window - reserve
    if (budget <= 0) continue
    const compact = compactMessagesTurnSafe(messages, budget, { phase: "mid_loop" })
    if (compact.tokensAfter <= budget && retains(compact)) {
      return { compact, recallOnly: definitions !== catalog }
    }
  }
}
