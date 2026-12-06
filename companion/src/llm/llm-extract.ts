// One-shot (non-streaming) structured LLM extraction helper.
//
// Consolidates createProvider().complete for skill-craft / summary / vault profile etc.
// Callers bring their own system prompt + parser; this just returns the raw text.
// Image jobs use vision-pipeline and the same protocol-aware providers.

import type {
  LlmAuthStyle,
  LlmClientHeaderProfile,
  LlmConfig,
  LlmProtocol,
} from "../config"
import { createProvider, type CompleteUsage } from "./provider"
import { auxiliaryReasoningEffort, type ReasoningEffort } from "./reasoning-effort"
import { stripLoneSurrogates } from "./text-sanitize"

export interface LlmExtractConfig {
  base_url: string
  api_key: string
  model_name: string
  temperature: number
  reasoning_effort?: import("../config").LlmConfig["reasoning_effort"]
  auxiliary_reasoning_effort?: "none" | "low"
  /** Optional; default openai. When callers pass full getConfig().llm these flow through. */
  protocol?: LlmProtocol
  auth_style?: LlmAuthStyle
  client_header_profile?: LlmClientHeaderProfile
  claude_code_compat_version?: string
  extra_headers?: Record<string, string>
  anthropic_version?: string
  context_window?: number
  /** Output cap for the extraction call; forwarded so a tiny context_window cannot recap it. */
  max_tokens?: number
  rejectRedirects?: boolean
}

export interface LlmExtractParams {
  systemPrompt: string
  userContent: string
  config: LlmExtractConfig
  /** Cap temperature for deterministic extraction (default 0.3, like skill-craft). */
  temperatureCap?: number
  /** Request timeout ms (default 60s). */
  timeout?: number
  /** Explicit override. Ordinary tasks otherwise use auxiliary_reasoning_effort, default low. */
  reasoningEffort?: ReasoningEffort
  /** Recheck the caller and approved recipient after asynchronous endpoint validation. */
  beforeSend?: () => void
  /** Optional parent abort (chat.stop) — combined with timeout when available. */
  signal?: AbortSignal
}

export interface LlmExtractMetaResult {
  content: string
  usage?: CompleteUsage
  finish_reason?: string | null
}

export type LlmExtractErrorClassification = {
  kind: "aborted" | "timeout" | "unavailable" | "auth" | "error"
  status?: number
}

/**
 * Authoritative classifier for one-shot auxiliary LLM errors (minutes, assist, etc.).
 * Status decides first: gateway 502/503/504 is unavailable even if the body says "timed out";
 * 408 and SDK/transport timeouts stay timeout; 401/403 is auth.
 */
export function classifyLlmExtractError(
  e: unknown,
  opts?: { parentAborted?: boolean },
): LlmExtractErrorClassification {
  const err = e as any
  const status =
    typeof err?.status === "number" && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599
      ? err.status
      : undefined
  if (opts?.parentAborted) return { kind: "aborted", status }
  if (status === 502 || status === 503 || status === 504) return { kind: "unavailable", status }
  const isTimeout =
    status === 408 ||
    err?.name === "AbortError" ||
    err?.name === "TimeoutError" ||
    err?.constructor?.name === "APIUserAbortError" ||
    /^Request was aborted\.?$/i.test(String(err?.message || "")) ||
    err?.code === "ETIMEDOUT" ||
    err?.cause?.code === "ETIMEDOUT" ||
    /request timeout|timed out|timeout/i.test(String(err?.message || ""))
  if (isTimeout) return { kind: "timeout", status }
  if (status === 401 || status === 403) return { kind: "auth", status }
  return { kind: "error", status }
}

function toLlmConfig(config: LlmExtractConfig): LlmConfig {
  return {
    base_url: config.base_url,
    api_key: config.api_key,
    model_name: config.model_name,
    temperature: config.temperature,
    reasoning_effort: config.reasoning_effort,
    context_window: config.context_window ?? 100_000,
    max_tokens: config.max_tokens,
    protocol: config.protocol ?? "openai",
    auth_style: config.auth_style,
    client_header_profile: config.client_header_profile,
    claude_code_compat_version: config.claude_code_compat_version,
    extra_headers: config.extra_headers,
    anthropic_version: config.anthropic_version,
  }
}

export async function llmExtractWithMeta(params: LlmExtractParams): Promise<LlmExtractMetaResult> {
  const {
    systemPrompt,
    userContent,
    config,
    temperatureCap = 0.3,
    timeout = 60000,
    signal: parentSignal,
  } = params
  const provider = createProvider(toLlmConfig(config))
  const timeoutSignal = AbortSignal.timeout(timeout)
  const signal =
    parentSignal && typeof (AbortSignal as any).any === "function"
      ? (AbortSignal as any).any([parentSignal, timeoutSignal])
      : parentSignal?.aborted
        ? parentSignal
        : timeoutSignal
  const result = await provider.complete({
    reasoning_effort: params.reasoningEffort ?? auxiliaryReasoningEffort(config.auxiliary_reasoning_effort),
    temperature: Math.min(config.temperature, temperatureCap),
    model: config.model_name,
    signal,
    // The openai SDK enforces its own client timeout (120s) on top of the abort signal; a
    // longer caller budget (e.g. minutes at 180s) must be forwarded or the SDK aborts first.
    timeoutMs: timeout,
    rejectRedirects: config.rejectRedirects,
    beforeSend: params.beforeSend,
    messages: [
      { role: "system", content: systemPrompt },
      // Strip lone surrogates from user content — vault notes / thread text can contain them
      // (corrupt files or a slice() that split a surrogate pair), and they make strict server
      // JSON parsers reject the body as a malformed \u escape.
      { role: "user", content: stripLoneSurrogates(userContent) },
    ],
  })
  return {
    content: result.content.trim() || "",
    usage: result.usage,
    finish_reason: result.finish_reason,
  }
}

export async function llmExtract(params: LlmExtractParams): Promise<string> {
  return (await llmExtractWithMeta(params)).content
}
