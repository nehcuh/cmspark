import { OpenAIWireStream } from "./openai-stream"
import { IncompleteToolBatch, wireEvents, wireResult } from "./wire-error"
import type OpenAI from "openai"
import type { Response, ResponseInput, ResponseReasoningItem, ResponseOutputMessage, ResponseFunctionToolCall, ResponseCreateParamsStreaming, ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"
import type { CanonicalChatMessage, CanonicalStreamEvent, CompleteParams, CompleteUsage, CompleteResult, StreamChatParams } from "../provider"
import { loadedMcpTools, SEARCH_MCP } from "../deferred-mcp"
import type { CanonicalToolDefinition } from "../provider"
import type { ReasoningEffort } from "../reasoning-effort"

export const liveResponseItems = Symbol("liveResponseItems")
type ToolSearchCall = { type: "tool_search_call"; id?: string; status?: string; call_id: string; execution: "client"; arguments: { query?: string } }
export type LiveResponseItem = ResponseReasoningItem | ResponseOutputMessage | ResponseFunctionToolCall | ToolSearchCall

function functionTool({ function: fn }: CanonicalToolDefinition) {
  return { type: "function" as const, name: fn.name, description: fn.description, parameters: fn.parameters, strict: false }
}

function searchArguments(raw: string): { query?: string } {
  try { const parsed = JSON.parse(raw); return typeof parsed?.query === "string" ? { query: parsed.query } : {} }
  catch { return {} }
}

export function responsesInput(messages: CanonicalChatMessage[], catalog?: CanonicalToolDefinition[]): ResponseInput {
  // The installed SDK predates tool_search. Construct the documented wire
  // shapes here and keep them separate from ordinary function_call outputs.
  const input: Array<ResponseInput[number] | ToolSearchCall | {
    type: "tool_search_output"; call_id: string; tools: ReturnType<typeof functionTool>[]
  }> = []
  const searches = new Set<string>()
  for (const msg of messages) {
    if (msg.role === "tool") {
      if (catalog && searches.delete(msg.tool_call_id)) {
        input.push({ type: "tool_search_output", call_id: msg.tool_call_id, tools: loadedMcpTools(msg.content, catalog).map(functionTool) })
      } else input.push({ type: "function_call_output", call_id: msg.tool_call_id, output: msg.content })
    } else if (msg.role === "assistant") {
      searches.clear()
      for (const call of msg.tool_calls ?? []) if (catalog && call.function.name === SEARCH_MCP) searches.add(call.id)
      const live = msg[liveResponseItems]
      if (live) { input.push(...live); continue }
      if (msg.content) input.push({ role: "assistant", content: msg.content })
      for (const call of msg.tool_calls ?? []) {
        if (searches.has(call.id)) input.push({ type: "tool_search_call", call_id: call.id, execution: "client", arguments: searchArguments(call.function.arguments) })
        else input.push({ type: "function_call", call_id: call.id, name: call.function.name, arguments: call.function.arguments })
      }
    } else if (typeof msg.content === "string") {
      input.push({ role: msg.role, content: msg.content })
    } else {
      input.push({ role: "user", content: msg.content.map(part => part.type === "text"
        ? { type: "input_text", text: part.text } : { type: "input_image", image_url: part.image_url.url, detail: "auto" }) })
    }
  }
  return input as ResponseInput
}

/** Honor a gateway base path, and accept a pasted complete /responses endpoint. */
export function responsesBaseUrl(base: string): string {
  const url = new URL(base)
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/responses$/, "")
  if (url.hostname === "api.openai.com" && url.pathname === "/") url.pathname = "/v1"
  return url.toString().replace(/\/$/, "")
}

function responsesUsage(u: NonNullable<Response["usage"]>): CompleteUsage {
  const cached = u.input_tokens_details?.cached_tokens
  const reasoning = u.output_tokens_details?.reasoning_tokens
  return {
    prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens, total_tokens: u.total_tokens,
    ...(typeof cached === "number" ? { cached_input_tokens: cached } : {}),
    ...(typeof reasoning === "number" ? { reasoning_tokens: reasoning } : {}),
  }
}

function checkResponse(r: Response) {
  if (r.error || !Array.isArray(r.output)) throw new Error("Responses request failed or missing output")
  if (r.status === "incomplete" && r.incomplete_details?.reason === "max_output_tokens") return "max_output_tokens"
  if (r.status && r.status !== "completed") throw new Error("Responses generation stopped before completion")
  return "stop"
}

export async function completeOpenAIResponses(client: OpenAI, model: string, effort: ReasoningEffort | undefined,
  params: CompleteParams): Promise<CompleteResult> {
  const body: ResponseCreateParamsNonStreaming = {
    model, input: responsesInput(params.messages), stream: false, store: false,
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    ...(params.max_tokens && params.max_tokens > 0 ? { max_output_tokens: params.max_tokens } : {}),
  }
  if (effort) Object.assign(body, { reasoning: { effort } })
  params.beforeSend?.()
  const response = await wireResult(client.responses.create(body, {
    signal: params.signal, fetchOptions: { redirect: "error" },
    ...(params.timeoutMs ? { timeout: params.timeoutMs } : {}),
  }))
  const finish_reason = checkResponse(response)
  let content = "", reasoning = ""
  for (const item of response.output) {
    if (item.type === "message") {
      for (const part of item.content) content += part.type === "output_text" ? part.text : part.refusal
    } else if (item.type === "reasoning") {
      for (const part of item.summary ?? []) reasoning += part.text
    }
  }
  return { content: content.trim(), finish_reason, ...(reasoning ? { reasoning } : {}),
    ...(response.usage ? { usage: responsesUsage(response.usage) } : {}) }
}

/** Preserve ordered opaque items for the current tool loop only. */
type OutputItem = Response["output"][number] | ToolSearchCall
type SeenOutput = {
  type: string
  itemId?: string
  callId?: string
  name?: string
  initial?: string
  delta: string
  argumentsDone?: string
  closed: boolean
}

/** Gateways can send only the terminal output. Every streamed item we did
 * receive must agree with the same final position before the batch runs. */
class ResponseOutputs {
  private seen = new Map<number, SeenOutput>()
  private itemIds = new Map<string, number>()

  private bind(index: number, slot: SeenOutput, id?: string) {
    if (id === undefined) return
    if (typeof id !== "string" || !id || (slot.itemId !== undefined && slot.itemId !== id) ||
        (this.itemIds.has(id) && this.itemIds.get(id) !== index)) throw new IncompleteToolBatch()
    slot.itemId = id
    this.itemIds.set(id, index)
  }

  item(index: number, item: OutputItem, stage: "added" | "done" | "final") {
    const prior = this.seen.get(index)
    if (!Number.isSafeInteger(index) || index < 0 || !item || typeof item.type !== "string" ||
        prior && (stage === "added" || prior.type !== item.type || stage === "done" && prior.closed)) throw new IncompleteToolBatch()
    const slot: SeenOutput = prior ?? { type: item.type, delta: "", closed: false }
    const id = "id" in item ? item.id : undefined
    if (slot.itemId && id === undefined && slot.callId) throw new IncompleteToolBatch()
    this.bind(index, slot, id)
    if (item.type === "function_call" || item.type === "tool_search_call") {
      const name = item.type === "function_call" ? item.name : SEARCH_MCP
      const args = item.type === "function_call" ? item.arguments : JSON.stringify(item.arguments)
      if (typeof name !== "string" || !name || typeof item.call_id !== "string" || !item.call_id ||
          (item.type === "tool_search_call" && item.execution !== "client") ||
          (item.status !== undefined && item.status !== "completed" && !(stage === "added" && item.status === "in_progress")) ||
          (prior && (prior.name !== name || prior.callId !== item.call_id))) throw new IncompleteToolBatch()
      slot.name = name
      slot.callId = item.call_id
      if (stage === "added") {
        if (args !== undefined && typeof args !== "string") throw new IncompleteToolBatch()
        slot.initial = args
      } else this.finishArguments(slot, args)
    }
    if (stage === "done") slot.closed = true
    if (stage === "final") this.seen.delete(index)
    else this.seen.set(index, slot)
  }

  private finishArguments(slot: SeenOutput, args: string) {
    if (typeof args !== "string" || (slot.initial && slot.initial !== args) ||
        !args.startsWith(slot.delta) || (slot.argumentsDone !== undefined && slot.argumentsDone !== args))
      throw new IncompleteToolBatch()
    slot.argumentsDone = args
  }

  fragment(index: number, id: string, delta: string | undefined, done?: { name?: string; arguments: string }) {
    const slot = this.seen.get(index)
    if (!slot || slot.type !== "function_call" || slot.closed || slot.argumentsDone !== undefined) throw new IncompleteToolBatch()
    this.bind(index, slot, id)
    if (done) {
      if (done.name !== undefined && done.name !== slot.name) throw new IncompleteToolBatch()
      this.finishArguments(slot, done.arguments)
    } else {
      if (typeof delta !== "string") throw new IncompleteToolBatch()
      slot.delta += delta
    }
  }

  assertComplete() {
    for (const slot of this.seen.values()) if (slot.callId) throw new IncompleteToolBatch()
  }
}

export async function* streamOpenAIResponses(client: OpenAI, model: string, effort: ReasoningEffort | undefined,
  params: StreamChatParams): AsyncGenerator<CanonicalStreamEvent> {
  const search = params.tools?.find(t => t.function.name === SEARCH_MCP)
  const regular = params.tools?.filter(t => !search || (t !== search && !t.function.name.startsWith("mcp__"))).map(functionTool)
  const wireTools = search ? [...regular ?? [], { type: "tool_search", execution: "client", description: search.function.description, parameters: search.function.parameters }] : regular
  const body: ResponseCreateParamsStreaming = {
    model, input: responsesInput(params.messages, search ? params.tools : undefined), stream: true, store: false,
    ...(wireTools?.length && (effort || search) ? { include: ["reasoning.encrypted_content" as const] } : {}),
    ...(params.promptCacheKey ? { prompt_cache_key: params.promptCacheKey } : {}),
    ...(wireTools?.length ? { tools: wireTools as ResponseCreateParamsStreaming["tools"] } : {}),
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    ...(params.max_tokens && params.max_tokens > 0 ? { max_output_tokens: params.max_tokens } : {}),
  }
  // The installed SDK predates xhigh and max. The model catalog validates the wire value.
  if (effort) Object.assign(body, { reasoning: { effort } })
  const stream = await wireResult(client.responses.create(body, {
    __streamClass: OpenAIWireStream,
    signal: params.signal,
    ...(params.rejectRedirects || params.promptCacheKey ? { fetchOptions: { redirect: "error" } } : {}),
  }))
  const observed = new ResponseOutputs()
  let response: Response | undefined
  let visibleText = ""
  for await (const event of wireEvents(stream)) {
    if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
      visibleText += event.delta
      yield { type: "token", text: event.delta }
    } else if (event.type === "response.reasoning_summary_text.delta" || event.type === "response.reasoning_text.delta") {
      yield { type: "reasoning", text: event.delta }
    } else if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
      observed.item(event.output_index, event.item, event.type === "response.output_item.added" ? "added" : "done")
    } else if (event.type === "response.function_call_arguments.delta") {
      observed.fragment(event.output_index, event.item_id, event.delta)
    } else if (event.type === "response.function_call_arguments.done") {
      observed.fragment(event.output_index, event.item_id, undefined, event)
    } else if (event.type === "response.completed" || event.type === "response.incomplete") {
      if (event.response?.status !== (event.type === "response.completed" ? "completed" : "incomplete")) {
        throw new IncompleteToolBatch()
      }
      response = event.response
      break
    } else if (event.type === "error" || event.type === "response.failed") {
      throw new Error("Responses request failed")
    }
  }
  if (!response) observed.assertComplete()
  if (!response) throw new Error("Responses stream closed before completion")
  if (response.usage) yield { type: "usage", ...responsesUsage(response.usage) }
  const finish = checkResponse(response)
  const output = response.output as OutputItem[]
  const items: LiveResponseItem[] = []
  for (const item of output) {
    if (item.type === "tool_search_call" && search) {
      items.push({ type: item.type, call_id: item.call_id, execution: "client", arguments: item.arguments })
    } else if (item.type === "reasoning" || item.type === "message" || item.type === "function_call") items.push(item)
  }
  const text = items.flatMap(item => item.type === "message"
    ? item.content.map(part => part.type === "output_text" ? part.text : part.refusal) : []).join("")
  if (text && !text.startsWith(visibleText)) throw new Error("Responses text changed after streaming")
  if (text.length > visibleText.length) yield { type: "token", text: text.slice(visibleText.length) }
  if (finish === "max_output_tokens") {
    yield { type: "done", finish_reason: finish }
    return
  }
  const ids = new Set<string>()
  const batch: CanonicalStreamEvent[] = []
  for (const [position, item] of output.entries()) {
    observed.item(position, item, "final")
    if (item.type !== "function_call" && !(item.type === "tool_search_call" && search)) continue
    const name = item.type === "function_call" ? item.name : SEARCH_MCP
    const args = item.type === "function_call" ? item.arguments : JSON.stringify(item.arguments)
    if (ids.has(item.call_id)) throw new IncompleteToolBatch()
    ids.add(item.call_id)
    batch.push({ type: "tool_call_delta", index: batch.length, id: item.call_id, name, arguments: args })
  }
  observed.assertComplete()
  yield* batch
  yield { type: "done", finish_reason: batch.length ? "tool_calls" : "stop", ...(batch.length ? { responseItems: items } : {}) }
}
