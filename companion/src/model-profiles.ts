import { isDeepStrictEqual } from "node:util"
import type { LlmConfig } from "./config"
import type { LocalReasoningWireKind, ReasoningEffort } from "./llm/reasoning-effort"

export interface TextModelProfile {
  id: string
  name: string
  /** Empty api_key means the existing runtime environment fallback. */
  llm: LlmConfig
}

export type TranslationInheritTarget = "chat" | "meeting_minutes"
export type TranslationLayoutReceiver = "vision" | "local"
export type StoredReasoningWireKind = Exclude<LocalReasoningWireKind, "none">

export interface TranslationLocalConfig {
  base_url: string
  model_name: string
  /** Absent means "use model default" (omit temperature on wire). Explicit 0 is preserved. */
  temperature?: number
  /** Absent means "use model default" (omit reasoning params on wire). */
  reasoning_effort?: ReasoningEffort
  /** Verified wire protocol for the saved local reasoning_effort. */
  reasoning_wire?: StoredReasoningWireKind
}

export interface TranslationCustomParams {
  /** Absent means "use model default" (omit temperature on wire). Explicit 0 is preserved. */
  temperature?: number
  /** Absent means "use model default" (omit reasoning params on wire). */
  reasoning_effort?: ReasoningEffort
}

/** Translation model & screenshot layout settings. Absent means follow main chat (legacy keeps meeting minutes if bound). */
export interface TranslationModelConfig {
  mode: "inherit" | "profile" | "local" | "custom"
  /** Explicit follow target when mode === "inherit". Absent on legacy configs before the 2-tier setting. */
  inherit_target?: TranslationInheritTarget
  profile_id: string | null
  /** Loopback OpenAI-compatible server. No credential is stored; runtime uses a placeholder key. */
  local: TranslationLocalConfig | null
  /** Dedicated provider. The key stays in this snapshot and is never returned to the panel. */
  custom: LlmConfig | null
  /** Explicit user parameter overrides for custom translation model. Absent = "use model default". */
  custom_params?: TranslationCustomParams | null
  /** Receiver for Mini screenshot "保留版式": "vision" (default) or "local" (multimodal local model). */
  layout_receiver?: TranslationLayoutReceiver
  /** Independent timeout (ms) for Mini screenshot "保留版式" image calls. Absent = inherit vision timeout. */
  layout_timeout_ms?: number
}

export function inheritTranslationModel(inheritTarget?: TranslationInheritTarget): TranslationModelConfig {
  return {
    mode: "inherit",
    ...(inheritTarget ? { inherit_target: inheritTarget } : {}),
    profile_id: null,
    local: null,
    custom: null,
    custom_params: null,
    layout_receiver: "vision",
  }
}

export interface ModelCenterConfig {
  profiles: TextModelProfile[]
  chat_profile_id: string | null
  meeting_minutes_profile_id: string | null
  /** Absent in older configurations. An explicit configured_vision binding reuses the vision service. */
  meeting_visual_profile_id?: string | null
  /** Absent in older configurations. Inherit keeps today's meeting/chat text model. */
  translation?: TranslationModelConfig
}

const MODEL_FIELDS = [
  "base_url", "model_name", "temperature", "context_window", "max_tokens", "reasoning_effort",
  "protocol", "auth_style", "client_header_profile", "claude_code_compat_version", "extra_headers", "anthropic_version",
] as const
const MODEL_IDENTITY_FIELDS = [
  "base_url", "model_name", "protocol", "auth_style", "client_header_profile", "claude_code_compat_version", "extra_headers", "anthropic_version",
] as const

function textModelFields(llm: LlmConfig, storedKey: string): LlmConfig {
  const entries = MODEL_FIELDS.filter(field => llm[field] !== undefined).map(field => [field, llm[field]])
  return { ...Object.fromEntries(entries), api_key: storedKey } as LlmConfig
}

export function snapshotTextModel(llm: LlmConfig, storedKey: string): LlmConfig {
  return structuredClone(textModelFields(llm, storedKey))
}

export function matchesTextModel(current: LlmConfig, storedKey: string, profile: TextModelProfile): boolean {
  return storedKey === profile.llm.api_key && MODEL_IDENTITY_FIELDS.every(field => isDeepStrictEqual(current[field], profile.llm[field]))
}
