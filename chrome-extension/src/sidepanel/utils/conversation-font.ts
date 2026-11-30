export const CONVERSATION_FONT_SIZES = ["small", "standard", "large"] as const
export type ConversationFontSize = typeof CONVERSATION_FONT_SIZES[number]
export const DEFAULT_CONVERSATION_FONT_SIZE: ConversationFontSize = "standard"

export const CONVERSATION_FONT_METRICS: Readonly<Record<ConversationFontSize, Readonly<{ message: number; code: number }>>> = {
  small: { message: 13, code: 12 },
  standard: { message: 15, code: 13 },
  large: { message: 17, code: 15 },
}

export function normalizeConversationFontSize(value: unknown): ConversationFontSize {
  return value === "small" || value === "standard" || value === "large" ? value : DEFAULT_CONVERSATION_FONT_SIZE
}

export function conversationFontSizeFromConfig(config: unknown): ConversationFontSize {
  if (!config || typeof config !== "object" || Array.isArray(config)) return DEFAULT_CONVERSATION_FONT_SIZE
  const summoner = (config as { summoner?: unknown }).summoner
  if (!summoner || typeof summoner !== "object" || Array.isArray(summoner)) return DEFAULT_CONVERSATION_FONT_SIZE
  return normalizeConversationFontSize((summoner as { conversation_font_size?: unknown }).conversation_font_size)
}

/** CSS variables are consumed only by message/code/composer selectors, never settings or navigation. */
export function conversationFontStyle(size: ConversationFontSize): Record<string, string> {
  const metrics = CONVERSATION_FONT_METRICS[size]
  return {
    "--cm-conversation-font-size": `${metrics.message}px`,
    "--cm-conversation-code-font-size": `${metrics.code}px`,
  }
}
