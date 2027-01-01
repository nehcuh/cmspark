import { isTinyAsrModelId, TINYASR_PACKS } from "../../shared/voice/local-stt-models"
/**
 * Voice input — pure capability detection (M0.5 spike / M1).
 * No DOM side effects beyond reading the provided global.
 */

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike

/** Minimal shape we need from the Web Speech API (browser-supplied). */
export interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start: () => void
  stop: () => void
  abort: () => void
  onstart: ((this: SpeechRecognitionLike, ev: Event) => void) | null
  onend: ((this: SpeechRecognitionLike, ev: Event) => void) | null
  onerror: ((this: SpeechRecognitionLike, ev: SpeechRecognitionErrorEventLike) => void) | null
  onresult: ((this: SpeechRecognitionLike, ev: SpeechRecognitionResultEventLike) => void) | null
}

export interface SpeechRecognitionErrorEventLike {
  error: string
  message?: string
}

export interface SpeechRecognitionResultEventLike {
  resultIndex: number
  results: ArrayLike<{
    isFinal: boolean
    0: { transcript: string; confidence: number }
    length: number
  }>
}

export type VoiceSupport =
  | { ok: true; ctorName: "SpeechRecognition" | "webkitSpeechRecognition" }
  | { ok: false; reason: "missing_ctor" }

/** Feature-detect Web Speech recognition on a window-like global. */
export function detectSpeechRecognition(g: {
  SpeechRecognition?: SpeechRecognitionCtor
  webkitSpeechRecognition?: SpeechRecognitionCtor
}): VoiceSupport {
  if (typeof g.SpeechRecognition === "function") {
    return { ok: true, ctorName: "SpeechRecognition" }
  }
  if (typeof g.webkitSpeechRecognition === "function") {
    return { ok: true, ctorName: "webkitSpeechRecognition" }
  }
  return { ok: false, reason: "missing_ctor" }
}

/** Resolve constructor or null. */
export function getSpeechRecognitionCtor(g: {
  SpeechRecognition?: SpeechRecognitionCtor
  webkitSpeechRecognition?: SpeechRecognitionCtor
}): SpeechRecognitionCtor | null {
  const d = detectSpeechRecognition(g)
  if (!d.ok) return null
  return d.ctorName === "SpeechRecognition"
    ? (g.SpeechRecognition as SpeechRecognitionCtor)
    : (g.webkitSpeechRecognition as SpeechRecognitionCtor)
}

/** Tier-1 browser heuristic (SoT: Google Chrome desktop primary). */
export function isLikelyTier1Chrome(userAgent: string): boolean {
  const ua = userAgent || ""
  // Chrome but not Edge/Opera/Chromium-only brand tricks: require Chrome/ and exclude Edg/
  if (!/Chrome\/\d+/i.test(ua)) return false
  if (/Edg\//i.test(ua)) return false
  if (/OPR\//i.test(ua)) return false
  // Electron / embedded
  if (/Electron/i.test(ua)) return false
  return true
}

/** Classic (M1) hard max listen session (ms). */
export const VOICE_MAX_LISTEN_MS = 45_000

/**
 * Dictation+ mode (SoT 2026-08-07).
 * classic = M1 45s no onend restart; continuous = opt-in long listen (browser restart).
 */
export type VoiceDictationMode = "classic" | "continuous"

export const VOICE_DICTATION_MODE_DEFAULT: VoiceDictationMode = "classic"

/** Continuous soft prompt (ms) — still listening, do not stop. */
export const VOICE_CONTINUOUS_SOFT_CAP_MS = 5 * 60_000

/** Continuous hard stop default (ms). */
export const VOICE_CONTINUOUS_HARD_CAP_MS = 15 * 60_000

/** Continuous hard stop absolute max configurable (ms). */
export const VOICE_CONTINUOUS_HARD_CAP_MAX_MS = 30 * 60_000

export const VOICE_DEFAULT_LANG = "zh-CN"
const DICTATION_LOCALES = {
  zh: ["zh-CN", "中文（普通话）"], yue: ["yue-HK", "粵語"],
  en: ["en-US", "English (US)"], es: ["es-ES", "Español"], it: ["it-IT", "Italiano"],
  pt: ["pt-BR", "Português"], ja: ["ja-JP", "日本語"], ko: ["ko-KR", "한국어"],
  fr: ["fr-FR", "Français"], de: ["de-DE", "Deutsch"],
} as const
export type ChatDictationLanguage = (typeof DICTATION_LOCALES)[keyof typeof DICTATION_LOCALES][0]

export function normalizeChatDictationLanguage(value: unknown): ChatDictationLanguage {
  return Object.values(DICTATION_LOCALES).find(([code]) => code === value)?.[0] ?? VOICE_DEFAULT_LANG
}

/** Preserve the saved choice across model switches. A new pack's default is
 * displayed in the picker and sent verbatim to the recognizer. */
export function dictationLanguages(modelId: string | undefined, saved: string) {
  const codes = isTinyAsrModelId(modelId) ? TINYASR_PACKS[modelId].languages : ["zh", "en"] as const
  const options = codes.map(code => DICTATION_LOCALES[code])
  return { options, language: options.find(([code]) => saved === code)?.[0] ?? options[0][0] }
}

export function normalizeDictationMode(v: unknown): VoiceDictationMode {
  return v === "continuous" ? "continuous" : "classic"
}

/** Max listen wall-clock for a session given mode + engine. */
export function maxListenMsForSession(
  mode: VoiceDictationMode,
  engine: "browser" | "local" | "system",
  hardCapMs: number = VOICE_CONTINUOUS_HARD_CAP_MS,
): number {
  // D1a/D1c: continuous (browser restart or local serial segments) uses hard cap.
  if (mode === "continuous") {
    const cap = Math.min(
      Math.max(hardCapMs, VOICE_MAX_LISTEN_MS),
      VOICE_CONTINUOUS_HARD_CAP_MAX_MS,
    )
    return cap
  }
  void engine
  return VOICE_MAX_LISTEN_MS
}
