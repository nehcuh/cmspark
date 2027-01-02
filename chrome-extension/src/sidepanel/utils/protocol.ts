// Generated from companion/src/llm/protocol.ts by companion/scripts/generate-client-contracts.mjs.
/** One wire format per saved endpoint. The base URL and model are editable independently. */
export const LLM_PROTOCOLS = [
  { id: "openai", label: "OpenAI Compatible", path: "/chat/completions",
    base: "https://api.openai.com/v1", model: "gpt-4.1", auth: "Bearer" },
  { id: "openai-responses", label: "OpenAI Responses", path: "/responses",
    base: "https://api.openai.com/v1", model: "gpt-5.4", auth: "Bearer" },
  { id: "anthropic", label: "Anthropic Messages", path: "/messages",
    base: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6", auth: "x-api-key" },
  { id: "gemini", label: "Gemini", path: "/models/{model}:generateContent",
    base: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.5-flash-lite", auth: "x-goog-api-key" },
] as const

export type LlmProtocol = (typeof LLM_PROTOCOLS)[number]["id"]

export function isLlmProtocol(value: unknown): value is LlmProtocol {
  return LLM_PROTOCOLS.some(entry => entry.id === value)
}

export function protocolInfo(value: unknown) {
  if (value === undefined) return LLM_PROTOCOLS[0]
  const entry = LLM_PROTOCOLS.find(item => item.id === value)
  if (!entry) throw new Error("INVALID_LLM_PROTOCOL: 不支持的模型消息格式，请检查 protocol 设置")
  return entry
}

export function llmProtocol(value: unknown): LlmProtocol {
  return protocolInfo(value).id
}

/** Normalize the authority, preserving case-sensitive tenant paths and queries. */
export function normalizeEndpointUrl(raw: string | undefined | null): string {
  const value = raw?.trim() ?? ""
  if (!value) return ""
  try {
    const url = new URL(value)
    url.pathname = url.pathname.replace(/\/+$/, "")
    return url.href.replace(/^([a-z]+:\/\/[^/?#]+)\/$/, "$1")
  } catch { return value.replace(/\/+$/, "") }
}

/** Never carry a masked key or hidden gateway headers to a different recipient. */
export function sameModelEndpoint(saved: string | undefined, next: string | undefined): boolean {
  return normalizeEndpointUrl(saved) === normalizeEndpointUrl(next)
}

export const NEW_ENDPOINT_KEY = "服务地址已更改，请为新地址输入 API Key。本地免密服务可填 ollama。"


/** Presets deliberately set endpoint and model together. Changing the format alone never does. */
export const LLM_PRESETS = [
  { id: "openai", label: "DeepSeek", base: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" },
  ...LLM_PROTOCOLS,
] as const
