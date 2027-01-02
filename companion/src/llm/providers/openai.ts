import { OpenAIWireStream } from "./openai-stream"
import { IncompleteToolBatch, wireEvents, wireResult } from "./wire-error"
/**
 * OpenAI-compatible LlmProvider (SDK wrap).
 * Mirrors adapter.ts stream + complete patterns. Sends max_tokens only when a
 * positive number is supplied (StreamChatParams/CompleteParams.max_tokens or
 * config.llm.max_tokens on the complete path). Anthropic always sends a cap.
 */

import OpenAI from "openai"
import type { LlmConfig } from "../../config"
import type {
  CanonicalChatMessage,
  CanonicalStreamEvent,
  CompleteParams,
  CompleteResult,
  CompleteUsage,
  LlmProvider,
  StreamChatParams,
} from "../provider"
import { throwIfLlmEndpointBlocked } from "../../security"
import { isBenignStreamTailClose } from "../transport-error"
import { buildRequestHeaders, cleanCompanionUserAgent } from "./headers"
import { SEARCH_MCP, supportsMcpSearch } from "../deferred-mcp"
import { completeOpenAIResponses, responsesBaseUrl, streamOpenAIResponses } from "./openai-responses"
import { directProvider, reasoningParams, reasoningWireEffort, supportsTemperature } from "../reasoning-effort"
import { LLM_MAX_TOKENS_DEFAULT } from "./anthropic-convert"
import { providerModelLimits } from "../output-budget"

type ChatUsage = OpenAI.Completions.CompletionUsage & {
  prompt_cache_hit_tokens?: number
  prompt_tokens_details?: { cache_write_tokens?: number }
  magpie_cache_unknown?: boolean
}

function chatUsage(u: ChatUsage): CompleteUsage {
  const cached = u.magpie_cache_unknown ? undefined : u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens
  const written = u.magpie_cache_unknown ? undefined : u.prompt_tokens_details?.cache_write_tokens
  return {
    prompt_tokens: u.prompt_tokens,
    completion_tokens: u.completion_tokens,
    total_tokens: u.total_tokens,
    reasoning_tokens: u.completion_tokens_details?.reasoning_tokens,
    ...(typeof cached === "number" ? { cached_input_tokens: cached } : {}),
    ...(typeof written === "number" ? { cache_creation_input_tokens: written } : {}),
  }
}

export class OpenAIProvider implements LlmProvider {
  private readonly client: OpenAI
  private readonly config: LlmConfig

  constructor(config: LlmConfig) {
    this.config = config
    const responses = config.protocol === "openai-responses"
    const headers = responses ? buildRequestHeaders({
      ...config, baseUrl: config.base_url, apiKey: config.api_key || "sk-placeholder", protocol: "openai-responses",
    }) : undefined
    this.client = new OpenAI({
      baseURL: responses ? responsesBaseUrl(config.base_url) : config.base_url,
      apiKey: config.api_key || "sk-placeholder",
      timeout: 120000,
      maxRetries: 0,
      defaultHeaders: headers
        ? { ...headers, authorization: headers.authorization ?? null }
        : { "User-Agent": cleanCompanionUserAgent() },
      logLevel: "off",
    })
  }

  async *streamChat(params: StreamChatParams): AsyncIterable<CanonicalStreamEvent> {
    await throwIfLlmEndpointBlocked(this.config.base_url)
    const model = params.model ?? this.config.model_name
    const temperature = params.temperature ?? this.config.temperature
    const spec = providerModelLimits(this.config, model, params.reasoning_effort ?? this.config.reasoning_effort)
    const support = spec?.support ?? "unsupported"
    const effort = params.reasoning_effort ?? this.config.reasoning_effort
    const endpoint = directProvider(this.config.protocol, this.config.base_url)
    // A compatible gateway is not the official host, even with an identical model id.
    const promptCacheKey = endpoint === "OpenAI" ? params.promptCacheKey : undefined
    const searchMcp = supportsMcpSearch(this.config.protocol, this.config.base_url, model) && params.tools?.some(t => t.function.name === SEARCH_MCP)
    const explicit = this.config.protocol === "openai-responses"
    if (explicit || ((spec?.responsesForTools || searchMcp) && params.tools?.length)) {
      yield* streamOpenAIResponses(this.client, model, reasoningWireEffort(support, effort), {
        ...params, promptCacheKey, rejectRedirects: explicit || params.rejectRedirects,
        temperature: supportsTemperature(this.config.protocol, this.config.base_url, model) ? temperature : undefined,
        max_tokens: params.max_tokens && Math.min(params.max_tokens, spec?.output ?? Infinity) })
      return
    }
    const messages = toWireMessages(params.messages)
    const tools = params.tools as OpenAI.Chat.Completions.ChatCompletionTool[] | undefined

    const createParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
      model,
      ...(spec?.provider === "MiniMax" ? { reasoning_split: true } : {}),
      messages,
      ...(supportsTemperature(this.config.protocol ?? "openai", this.config.base_url, model) && temperature !== undefined ? { temperature } : {}),
      stream: true,
      ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
      stream_options: { include_usage: true },
    }
    Object.assign(createParams, reasoningParams(support, effort, "openai"))
    if (typeof params.max_tokens === "number" && params.max_tokens > 0) {
      const limit = Math.min(params.max_tokens, spec?.output ?? Infinity)
      if (spec?.provider === "OpenAI" || support === "kimi" || spec?.provider === "MiniMax") createParams.max_completion_tokens = limit
      else createParams.max_tokens = limit
    }
    if (tools && tools.length > 0) {
      createParams.tools = tools
      createParams.tool_choice = "auto"
    }

    const stream = await wireResult(this.client.chat.completions.create(createParams, {
      __streamClass: OpenAIWireStream,
      signal: params.signal,
      ...(params.rejectRedirects || promptCacheKey || (spec?.provider === "Grok" && params.promptCacheKey) ? { fetchOptions: { redirect: "error" } } : {}),
      ...(spec?.provider === "Grok" && params.promptCacheKey ? { headers: { "x-grok-conv-id": params.promptCacheKey } } : {}),
    }))

    const streamed = new Map<number, { id?: string; named?: boolean; hasArguments?: boolean }>()
    const ids = new Set<string>()
    let streamedReasoning = ""
    let finishReason: string | null | undefined

    try {
      for await (const chunk of wireEvents(stream)) {
        if (!Array.isArray(chunk.choices) || chunk.choices.length > 1 ||
            (chunk.choices.length === 1 && !chunk.choices[0])) throw new IncompleteToolBatch()
        const choice = chunk.choices[0]
        if (choice && choice.index !== undefined && choice.index !== 0) throw new IncompleteToolBatch()
        const delta = choice?.delta as
          | (OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & {
              reasoning_content?: string
            })
          | undefined

        if ((chunk as { usage?: OpenAI.Completions.CompletionUsage }).usage) {
          const u = (chunk as { usage: OpenAI.Completions.CompletionUsage }).usage
          yield { type: "usage", ...chatUsage(u) }
        }

        if (delta?.content) {
          yield { type: "token", text: delta.content }
        }

        // A delta may legitimately repeat prior text. Only a full message is a snapshot.
        if (delta?.reasoning_content) {
          streamedReasoning += delta.reasoning_content
          yield { type: "reasoning", text: delta.reasoning_content }
        }
        const snapshot = (choice as { message?: { reasoning_content?: unknown } } | undefined)?.message?.reasoning_content
        if (typeof snapshot === "string" && snapshot !== streamedReasoning) {
          const replace = !snapshot.startsWith(streamedReasoning)
          const text = replace ? snapshot : snapshot.slice(streamedReasoning.length)
          streamedReasoning = snapshot
          yield { type: "reasoning", text, ...(replace ? { replace: true } : {}) }
        }

        if (delta?.tool_calls != null) {
          if (!Array.isArray(delta.tool_calls) || (finishReason != null && delta.tool_calls.length)) throw new IncompleteToolBatch()
          for (const tc of delta.tool_calls) {
            // Never skip a malformed middle fragment. A missing digit can
            // leave syntactically valid JSON with an entirely different ID.
            const fn = tc?.function
            if (!tc || !Number.isSafeInteger(tc.index) || tc.index < 0 || tc.index > 1023 ||
                tc.type != null && tc.type !== "function" ||
                tc.id != null && typeof tc.id !== "string" ||
                fn != null && (typeof fn !== "object" || Array.isArray(fn)) ||
                fn?.name != null && typeof fn.name !== "string" ||
                fn?.arguments !== undefined && typeof fn.arguments !== "string" ||
                !tc.id && !fn?.name && typeof fn?.arguments !== "string") throw new IncompleteToolBatch()
            const slot = streamed.get(tc.index) ?? {}
            if (slot.hasArguments && typeof fn?.arguments !== "string") throw new IncompleteToolBatch()
            if (tc.id) {
              if (slot.id ? slot.id !== tc.id : ids.has(tc.id)) throw new IncompleteToolBatch()
              slot.id = tc.id
              ids.add(tc.id)
            }
            if (fn?.name) slot.named = true
            if (fn?.arguments) slot.hasArguments = true
            streamed.set(tc.index, slot)
            const ev: CanonicalStreamEvent = {
              type: "tool_call_delta",
              index: tc.index,
            }
            if (tc.id) ev.id = tc.id
            if (tc.function?.name) ev.name = tc.function.name
            if (tc.function?.arguments) ev.arguments = tc.function.arguments
            yield ev
          }
        }

        if (choice?.finish_reason) {
          if (finishReason && finishReason !== choice.finish_reason) throw new IncompleteToolBatch()
          finishReason = choice.finish_reason
        }
      }
    } catch (err) {
      // DeepSeek-class gateways often deliver finish_reason and then RST
      // the socket instead of `data: [DONE]`. The round is complete; throwing
      // here discards the tool calls and surfaces "Premature close".
      if (finishReason == null || !isBenignStreamTailClose(err)) throw err
    }

    if (finishReason === "tool_calls") {
      for (const slot of streamed.values()) if (!slot.id || !slot.named) throw new IncompleteToolBatch()
    }
    yield { type: "done", finish_reason: finishReason ?? null }
  }

  async complete(params: CompleteParams): Promise<CompleteResult> {
    await throwIfLlmEndpointBlocked(this.config.base_url)
    const model = params.model ?? this.config.model_name
    const temperature = params.omitDefaultTemperature
      ? params.temperature
      : (params.temperature ?? this.config.temperature)
    const effort = params.omitDefaultReasoning
      ? params.reasoning_effort
      : (params.reasoning_effort ?? this.config.reasoning_effort)
    const spec = providerModelLimits(this.config, model, effort)
    const support = spec?.support ?? "unsupported"
    const sendTemperature = temperature !== undefined && supportsTemperature(this.config.protocol ?? "openai", this.config.base_url, model)

    const completeMax = params.max_tokens ?? (this.config.max_tokens === 0 ? LLM_MAX_TOKENS_DEFAULT : this.config.max_tokens)
    if (this.config.protocol === "openai-responses") {
      const wireEffort = effort === undefined && params.omitDefaultReasoning ? undefined : reasoningWireEffort(support, effort)
      return completeOpenAIResponses(this.client, model, wireEffort, {
        ...params, temperature: sendTemperature ? temperature : undefined,
        max_tokens: completeMax && Math.min(completeMax, spec?.output ?? Infinity),
      })
    }
    const messages = toWireMessages(params.messages)
    const createParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model,
      ...(spec?.provider === "MiniMax" ? { reasoning_split: true } : {}),
      ...(sendTemperature ? { temperature } : {}),
      messages,
    }
    if (effort !== undefined) {
      if (params.reasoningWireOverride === "enable_thinking") {
        Object.assign(createParams, { enable_thinking: effort !== "none" })
      } else if (params.reasoningWireOverride === "thinking_switch") {
        Object.assign(createParams, { thinking: { type: effort === "none" ? "disabled" : "enabled" } })
      } else if (params.reasoningWireOverride === "reasoning_effort") {
        Object.assign(createParams, { reasoning_effort: effort })
      } else if (spec) {
        Object.assign(createParams, reasoningParams(support, effort, "openai"))
      } else if (!params.omitDefaultReasoning) {
        // The explicit non-chat vision probe also serves legacy compatible gateways.
        if (params.reasoning_effort === "none") Object.assign(createParams, { reasoning_effort: "none" })
        else if (params.reasoning_effort === "low") Object.assign(createParams, { reasoning_effort: "low" })
      }
    }
    // Same policy as streamChat: send a cap only when explicitly requested.
    if (typeof completeMax === "number" && completeMax > 0) {
      const limit = Math.min(completeMax, spec?.output ?? Infinity)
      if (spec?.provider === "OpenAI" || support === "kimi" || spec?.provider === "MiniMax") createParams.max_completion_tokens = limit
      else createParams.max_tokens = limit
    }

    params.beforeSend?.()
    // The SDK's environment-controlled debug logger prints complete message bodies.
    // Recipient-bound calls carry private material and already emit application metadata.
    const client = params.rejectRedirects ? this.client.withOptions({ logLevel: "off" }) : this.client
    const response = await wireResult(client.chat.completions.create(createParams, {
      signal: params.signal,
      // Per-request budget: otherwise the SDK's own 120s client timeout undercuts a longer caller deadline.
      ...(params.timeoutMs ? { timeout: params.timeoutMs } : {}),
      ...(params.rejectRedirects ? { fetchOptions: { redirect: "error" } } : {}),
    }))

    if (!Array.isArray(response?.choices)) {
      // Some compatible engines wrap a media loader error inside a 2xx
      // response. Preserve the known category without echoing any wire text.
      const error = (response as { error?: unknown } | null)?.error
      if (typeof error === "string" && /Failed to load image or audio file/i.test(error)) {
        throw new Error("Failed to load image or audio file")
      }
      throw new Error("Model endpoint returned an error or missing choices")
    }
    const choice = response.choices[0]
    const content = choice?.message?.content?.trim() || ""
    const reasoning = (choice?.message as { reasoning_content?: string } | undefined)
      ?.reasoning_content

    const result: CompleteResult = {
      content,
      finish_reason: choice?.finish_reason ?? null,
    }
    if (reasoning) {
      result.reasoning = reasoning
    }
    if (response.usage) result.usage = chatUsage(response.usage)
    return result
  }
}

/** Re-export for tests that need to type-narrow messages without pulling OpenAI types. */
export type { CanonicalChatMessage }

/**
 * Map canonical messages to OpenAI wire-safe params.
 * The tool variant's internal `name` (fail-closed shrink labeling) is not in
 * ChatCompletionToolMessageParam — strict OpenAI-compatible gateways 400 on it.
 */
function toWireMessages(
  messages: CanonicalChatMessage[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  return messages.map((m) => {
    if (m.role === "tool") {
      const { name: _internalName, ...wire } = m
      return wire
    }
    return m
  }) as OpenAI.Chat.Completions.ChatCompletionMessageParam[]
}
