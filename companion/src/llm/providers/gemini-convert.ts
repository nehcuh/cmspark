import { decodeDataUrlImage } from "../../image-data-url"
import type { CanonicalChatMessage, CanonicalToolDefinition, UserContentPart } from "../provider"

/** Opaque signed parts belong to a single live tool loop. Symbols never reach persisted history. */
export const liveGeminiParts = Symbol("liveGeminiParts")
interface FunctionCall { name: string; args?: Record<string, unknown>; id?: string }
export interface LiveGeminiPart {
  text?: string
  thought?: boolean
  thoughtSignature?: string
  functionCall?: FunctionCall
}
type Part = LiveGeminiPart | { inlineData: { mimeType: string; data: string } }
  | { functionResponse: { name: string; response: { output: string }; id?: string } }
interface Content { role: "user" | "model"; parts: Part[] }

export function geminiUrl(base: string, modelName: string, stream: boolean): string {
  const model = modelName.trim().replace(/^models\//, "")
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(model)) throw new Error("Invalid Gemini model name")
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash) throw new Error("Gemini Base URL 不能包含密钥、查询或片段")
  let path = url.pathname.replace(/\/+$/, "").replace(/\/models$/, "")
  if (!path) path = "/v1beta"
  url.pathname = `${path}/models/${model}:${stream ? "streamGenerateContent" : "generateContent"}`
  if (stream) url.searchParams.set("alt", "sse")
  return url.href
}

function userPart(part: UserContentPart): Part {
  if (part.type === "text") return { text: part.text }
  const decoded = decodeDataUrlImage(part.image_url.url)
  if (!decoded.ok || !decoded.byte_len) throw new Error("Gemini 需要内嵌的有效图片，无法发送外部图片链接")
  return { inlineData: { mimeType: decoded.mime, data: decoded.base64 } }
}

function restoredArguments(input: string): Record<string, unknown> {
  // Old sessions can contain abbreviated tool inputs. Never turn stored text into instructions.
  try {
    const args = JSON.parse(input)
    if (args && typeof args === "object" && !Array.isArray(args)) return args
  } catch { /* abbreviated by history retention */ }
  return {}
}

export function geminiInput(messages: CanonicalChatMessage[], tools?: CanonicalToolDefinition[]) {
  const system: { text: string }[] = []
  const contents: Content[] = []
  const calls = new Map<string, { name: string; id?: string; position: number }>()
  let responses: Part[] | undefined
  for (const message of messages) {
    if (message.role === "system") {
      if (message.content) system.push({ text: message.content })
      continue
    }
    if (message.role === "tool") {
      const call = calls.get(message.tool_call_id)
      if (!call) throw new Error("Gemini tool result has no matching call")
      calls.delete(message.tool_call_id)
      if (!responses) {
        responses = []
        contents.push({ role: "user", parts: responses })
      }
      // Gemini expects one turn for parallel responses, in the model's original order.
      responses[call.position] = { functionResponse: {
        name: call.name, ...(call.id ? { id: call.id } : {}), response: { output: message.content },
      } }
      continue
    }
    if (calls.size) throw new Error("Gemini tool batch is missing results")
    responses = undefined
    if (message.role === "user") {
      const parts = typeof message.content === "string" ? [{ text: message.content }] : message.content.map(userPart)
      contents.push({ role: "user", parts })
      continue
    }

    const live = message[liveGeminiParts]
    const nativeCalls = live?.flatMap(p => p.functionCall ? [p.functionCall] : [])
    const toolCalls = message.tool_calls ?? []
    if (nativeCalls && nativeCalls.length !== toolCalls.length) throw new Error("Gemini tool batch changed")
    const parts: Part[] = live ?? (message.content ? [{ text: message.content }] : [])
    for (const [position, { id, function: fn }] of toolCalls.entries()) {
      const native = nativeCalls?.[position]
      if (calls.has(id) || (native && native.name !== fn.name)) throw new Error("Gemini tool identity mismatch")
      calls.set(id, { name: fn.name, id: native?.id, position })
      if (!live) parts.push({ functionCall: { name: fn.name, args: restoredArguments(fn.arguments) } })
    }
    if (parts.length) contents.push({ role: "model", parts })
  }
  if (calls.size) throw new Error("Gemini tool batch is missing results")
  const declarations = tools?.map(({ function: fn }) => ({
    name: fn.name, description: fn.description, parametersJsonSchema: fn.parameters,
  }))
  return {
    ...(system.length ? { systemInstruction: { parts: system } } : {}),
    contents, ...(declarations?.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
  }
}
