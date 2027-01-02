// Generated from companion/src/voice/local-stt-models.ts by companion/scripts/generate-client-contracts.mjs.
/** The local voice model registry is shared by Companion, Mini, and the extension. */
export const WHISPER_MODEL_IDS = ["small", "medium", "large-v3-turbo"] as const
export type WhisperModelId = (typeof WHISPER_MODEL_IDS)[number]

export const TINYASR_PACKS = {
  "tinyasr-zh": { label: "普通话", languages: ["zh"] },
  "tinyasr-yue": { label: "粤语", languages: ["yue"] },
  "tinyasr-en-es-it-pt": { label: "英语、西班牙语、意大利语、葡萄牙语", languages: ["en", "es", "it", "pt"] },
  "tinyasr-ja": { label: "日语", languages: ["ja"] },
  "tinyasr-ko": { label: "韩语", languages: ["ko"] },
  "tinyasr-fr-de": { label: "法语、德语", languages: ["fr", "de"] },
} as const

export type TinyAsrModelId = keyof typeof TINYASR_PACKS
export const TINYASR_MODEL_IDS = Object.keys(TINYASR_PACKS) as TinyAsrModelId[]
export const STT_MODEL_IDS = [...WHISPER_MODEL_IDS, ...TINYASR_MODEL_IDS] as const
export type SttModelId = (typeof STT_MODEL_IDS)[number]

export function isWhisperModelId(value: unknown): value is WhisperModelId {
  return typeof value === "string" && (WHISPER_MODEL_IDS as readonly string[]).includes(value)
}

export function isTinyAsrModelId(value: unknown): value is TinyAsrModelId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TINYASR_PACKS, value)
}

export function isSttModelId(value: unknown): value is SttModelId {
  return isWhisperModelId(value) || isTinyAsrModelId(value)
}

export function localModelLabel(id: string): string {
  return isTinyAsrModelId(id) ? "TinyASR · " + TINYASR_PACKS[id].label : id
}

/** Each TinyASR session decodes exactly one language. Only implicit selections can use the pack default. */
export function tinyAsrLanguage(id: TinyAsrModelId, language?: string, systemLanguage?: string): string | undefined {
  const codes: readonly string[] = TINYASR_PACKS[id].languages
  const implicit = !language || language === "auto" || language === "system"
  const code = (implicit ? systemLanguage : language)?.split(/[-_]/)[0].toLowerCase()
  return code && codes.includes(code) ? code : implicit ? codes[0] : undefined
}
