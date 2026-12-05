// M2 rolling summary for runtime context budget (optional, default off).
// Uses fixed system prompt + redacted transcript only (F-S5).

import { llmExtract, type LlmExtractConfig } from "./llm-extract"
import { scrubSecretPatterns } from "./context-handoff"
import {
  M2_ROLLING_SUMMARY_SYSTEM,
  buildRedactedTranscript,
  shortSha256,
} from "./context-budget"
import type { CanonicalChatMessage } from "./provider"

export type M2SummaryResult = {
  summary: string
  summarySha256: string
  summaryBytes: number
  ok: boolean
  error?: string
}

/**
 * Generate a short rolling summary of dropped messages for the omit notice.
 * Failures return ok:false — caller keeps M1 omit notice only.
 */
export async function generateRollingSummary(opts: {
  droppedMessages: CanonicalChatMessage[]
  config: LlmExtractConfig
  signal?: AbortSignal
}): Promise<M2SummaryResult> {
  const { droppedMessages, config } = opts
  if (!droppedMessages.length) {
    return { summary: "", summarySha256: "", summaryBytes: 0, ok: false, error: "empty" }
  }
  if (!config.api_key) {
    return { summary: "", summarySha256: "", summaryBytes: 0, ok: false, error: "no_api_key" }
  }

  const transcript = buildRedactedTranscript(droppedMessages, 2500)
  if (!transcript.trim()) {
    return { summary: "", summarySha256: "", summaryBytes: 0, ok: false, error: "empty_transcript" }
  }

  try {
    const summary = await llmExtract({
      systemPrompt: M2_ROLLING_SUMMARY_SYSTEM,
      userContent: `Summarize these earlier turns:\n\n${transcript}`,
      config,
      temperatureCap: 0.2,
      timeout: 45_000,
      signal: opts.signal,
    })
    const cleaned = scrubSecretPatterns(summary)
      .replace(/\r\n/g, "\n")
      .trim()
      .slice(0, 2000)
    if (!cleaned) {
      return { summary: "", summarySha256: "", summaryBytes: 0, ok: false, error: "empty_summary" }
    }
    return {
      summary: cleaned,
      summarySha256: shortSha256(cleaned),
      summaryBytes: Buffer.byteLength(cleaned, "utf8"),
      ok: true,
    }
  } catch (e: any) {
    return {
      summary: "",
      summarySha256: "",
      summaryBytes: 0,
      ok: false,
      error: e?.message || String(e),
    }
  }
}

export { shouldSummarizeCompaction as shouldRunM2 } from "./context-budget"
