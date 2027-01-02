import { imageUnsupported, modelWireError, wireResult } from "./wire-error"
import { mergeChatUsage } from "../chat-usage"
import { randomUUID } from "node:crypto"
import type { LlmConfig } from "../../config"
import { throwIfLlmEndpointBlocked } from "../../security"
import { LLM_MAX_TOKENS_DEFAULT } from "../chat-output-policy"
import { providerModelLimits } from "../output-budget"
import type {
  CanonicalStreamEvent, CompleteParams, CompleteResult, CompleteUsage, LlmProvider, StreamChatParams,
} from "../provider"
import { geminiThinkingConfig, reasoningWireEffort, supportsTemperature } from "../reasoning-effort"
import { geminiInput, geminiUrl, type LiveGeminiPart } from "./gemini-convert"
import { buildRequestHeaders } from "./headers"
import { readSse } from "./sse"

interface UsageMetadata {
  promptTokenCount?: number
  cachedContentTokenCount?: number
  candidatesTokenCount?: number
  thoughtsTokenCount?: number
  totalTokenCount?: number
}
interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: LiveGeminiPart[] }; finishReason?: string; index?: number }>
  usageMetadata?: UsageMetadata
  promptFeedback?: { blockReason?: string }
  error?: { code?: number }
}

function usage(u: UsageMetadata): CompleteUsage {
  const result: CompleteUsage = {}
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
  if (count(u.promptTokenCount)) result.prompt_tokens = u.promptTokenCount
  if (count(u.thoughtsTokenCount)) result.reasoning_tokens = u.thoughtsTokenCount
  if (count(u.candidatesTokenCount)) result.completion_tokens = u.candidatesTokenCount + (result.reasoning_tokens ?? 0)
  if (count(u.totalTokenCount)) result.total_tokens = u.totalTokenCount
  if (count(u.cachedContentTokenCount)) result.cached_input_tokens = u.cachedContentTokenCount
  return result
}

function candidate(chunk: GeminiChunk) {
  if (chunk.error) throw new Error("Gemini generation failed")
  if (chunk.promptFeedback?.blockReason) throw new Error("Gemini 拒绝了本次输入")
  const item = chunk.candidates?.[0]
  if ((item?.index ?? 0) !== 0 || (chunk.candidates?.length ?? 0) > 1) throw new Error("Unexpected Gemini candidate")
  const finish = item?.finishReason
  if (finish && finish !== "STOP" && finish !== "MAX_TOKENS") {
    throw new Error(finish === "SAFETY" ? "Gemini 安全策略已阻止本次输出" : "Gemini generation stopped before completion")
  }
  return item
}

function finishReason(reason?: string) {
  if (reason === "STOP") return "stop"
  if (reason === "MAX_TOKENS") return "max_output_tokens"
  throw new Error("Gemini response closed before completion")
}

/** No server body in exception messages. Gateways may echo credentials, images or prior conversation. */
export class GeminiHttpError extends Error {
  constructor(readonly status: number, readonly imageUnsupported: boolean) {
    super(`Gemini HTTP ${status}`)
  }
}

export class GeminiProvider implements LlmProvider {
  constructor(private readonly config: LlmConfig) {}

  private async request(params: CompleteParams & Pick<StreamChatParams, "tools">, stream: boolean) {
    const model = (params.model ?? this.config.model_name).trim().replace(/^models\//, "")
    const url = geminiUrl(this.config.base_url, model, stream)
    const headers = buildRequestHeaders({
      ...this.config, baseUrl: this.config.base_url, apiKey: this.config.api_key, protocol: "gemini",
    })
    const temperature = params.temperature ?? (params.omitDefaultTemperature ? undefined : this.config.temperature)
    const effort = params.reasoning_effort ?? (params.omitDefaultReasoning ? undefined : this.config.reasoning_effort)
    const spec = providerModelLimits(this.config, model, effort)
    const max = params.max_tokens ?? (this.config.max_tokens === 0 ? LLM_MAX_TOKENS_DEFAULT : this.config.max_tokens)
    const level = !params.omitDefaultReasoning || effort !== undefined
      ? reasoningWireEffort(spec?.support ?? "unsupported", effort) : undefined
    const thinkingConfig = geminiThinkingConfig(spec, level)
    const body = JSON.stringify({
      ...geminiInput(params.messages, params.tools),
      generationConfig: {
        ...(temperature !== undefined && supportsTemperature("gemini", this.config.base_url, model) ? { temperature } : {}),
        ...(max && max > 0 ? { maxOutputTokens: Math.min(max, spec?.output ?? Infinity) } : {}),
        ...(thinkingConfig ? { thinkingConfig } : {}),
      },
    })
    const timeout = params.timeoutMs ? AbortSignal.timeout(params.timeoutMs) : undefined
    const signal = timeout && params.signal ? AbortSignal.any([timeout, params.signal]) : timeout ?? params.signal
    signal?.throwIfAborted()
    await throwIfLlmEndpointBlocked(url)
    signal?.throwIfAborted()
    params.beforeSend?.()
    const response = await fetch(url, { method: "POST", headers, body, redirect: "error", signal })
    if (!response.ok) {
      const { status } = response
      let unsupported = false
      if ([400, 415, 422].includes(status)) {
        const reader = response.body?.getReader()
        const first = await reader?.read().catch(() => undefined)
        const sample = new TextDecoder().decode(first?.value?.subarray(0, 4096))
        unsupported = imageUnsupported(sample)
        await reader?.cancel().catch(() => {})
      } else await response.body?.cancel().catch(() => {})
      throw new GeminiHttpError(status, unsupported)
    }
    return response
  }

  async complete(params: CompleteParams): Promise<CompleteResult> {
    const response = await this.request(params, false)
    const chunk = await wireResult(response.json()) as GeminiChunk
    if (!chunk || typeof chunk !== "object" || (chunk.candidates && !Array.isArray(chunk.candidates)))
      throw modelWireError(null)
    const item = candidate(chunk)
    const finish_reason = finishReason(item?.finishReason)
    const parts = item?.content?.parts ?? []
    if (!Array.isArray(parts) || parts.some(p => !p || typeof p !== "object")) throw modelWireError(null)
    const content = parts.filter(p => !p.thought && typeof p.text === "string").map(p => p.text).join("").trim()
    if (parts.some(p => p.functionCall)) throw new Error("Unexpected Gemini function call")
    return { content, finish_reason, ...(chunk.usageMetadata ? { usage: usage(chunk.usageMetadata) } : {}) }
  }

  async *streamChat(params: StreamChatParams): AsyncGenerator<CanonicalStreamEvent> {
    const response = await this.request(params, true)
    if (!response.body) throw new Error("Missing Gemini response stream")
    const parts: LiveGeminiPart[] = []
    const calls: Array<Extract<CanonicalStreamEvent, { type: "tool_call_delta" }>> = []
    const ids = new Set<string>()
    let totals: CompleteUsage | undefined
    let candidateTokens: number | undefined
    let finish: string | undefined
    for await (const { data } of readSse(response.body, params.signal)) {
      if (!data || data === "[DONE]") continue
      let chunk: GeminiChunk
      try { chunk = JSON.parse(data) } catch { throw new Error("Invalid Gemini SSE data") }
      const item = candidate(chunk)
      if (chunk.usageMetadata) {
        const next = usage(chunk.usageMetadata)
        if (next.completion_tokens !== undefined) candidateTokens = next.completion_tokens - (next.reasoning_tokens ?? 0)
        totals = mergeChatUsage(totals, next)
        // Candidate and thought totals can arrive on separate frames.
        if (candidateTokens !== undefined) totals.completion_tokens = candidateTokens + (totals.reasoning_tokens ?? 0)
      }
      if (!item) continue
      if (finish) throw new Error("Gemini sent more content after completion")
      finish = item.finishReason
      for (const part of item.content?.parts ?? []) {
        if (part.functionCall) {
          const call = part.functionCall
          const id = call.id ?? `gemini_${randomUUID()}`
          const args = call.args ?? {}
          if (!call.name || typeof call.name !== "string" || typeof id !== "string" || !id || ids.has(id)
            || typeof args !== "object" || Array.isArray(args) || "partialArgs" in call || "willContinue" in call && call.willContinue) {
            throw new Error("Invalid or incomplete Gemini tool call")
          }
          ids.add(id)
          calls.push({ type: "tool_call_delta", index: calls.length, id, name: call.name, arguments: JSON.stringify(args) })
        } else if (typeof part.text === "string" && !part.thought && part.text) {
          yield { type: "token", text: part.text }
        }
        // Preserve placement even for empty text carrying a signature. No thought text in UI/history.
        if (part.text !== undefined || part.functionCall || part.thoughtSignature) parts.push(part)
      }
    }
    params.signal?.throwIfAborted()
    if (totals) yield { type: "usage", ...totals }
    const reason = finishReason(finish)
    if (calls.length && reason === "stop") {
      // Do not dispatch a partial, blocked or aborted tool batch.
      yield* calls
      yield { type: "done", finish_reason: "tool_calls", geminiParts: parts }
    } else yield { type: "done", finish_reason: reason }
  }
}
