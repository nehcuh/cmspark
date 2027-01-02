import type { CompleteUsage } from "./provider"

export interface PromptCacheReceipt {
  requests: number
  /** Only attempts with a valid pair contribute to the token totals. */
  reported: number
  input_tokens?: number
  cached_input_tokens?: number
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

/** One request may end with a snapshot, a partial delta or a repeated tail.
 * Never combine a read count with a different input amount. */
export function mergeChatUsage(prior: CompleteUsage | undefined, next: CompleteUsage): CompleteUsage {
  const merged = { ...prior }
  if (count(next.prompt_tokens) && prior?.prompt_tokens !== undefined && prior.prompt_tokens !== next.prompt_tokens) {
    delete merged.cached_input_tokens
    delete merged.cache_creation_input_tokens
  }
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens", "reasoning_tokens",
    "cached_input_tokens", "cache_creation_input_tokens"] as const) {
    if (count(next[key])) merged[key] = next[key]
  }
  return merged
}

/** Aggregate actual chat attempts only. Do not conflate local history reuse,
 * system prefix estimates, title generation or worker usage with provider reads. */
export function addChatAttempt(prior: PromptCacheReceipt, usage: CompleteUsage): PromptCacheReceipt {
  const next = { ...prior, requests: prior.requests + 1 }
  const { prompt_tokens: input, cached_input_tokens: read } = usage
  if (!count(input) || !input || !count(read) || read > input) return next
  const total = (prior.input_tokens ?? 0) + input
  if (!count(total)) return next
  return { ...next, reported: prior.reported + 1, input_tokens: total, cached_input_tokens: (prior.cached_input_tokens ?? 0) + read }
}
