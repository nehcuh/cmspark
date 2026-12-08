import { randomUUID } from "node:crypto"
import http from "node:http"
import https from "node:https"
import {
  createTextModelConfig,
  getCommittedConfigRevision,
  getConfigSnapshot,
  getModelProfileRuntimeKey,
  getStoredMainModelKey,
  isMaskedApiKey,
  saveModelCenterConfig,
  type CompanionConfig,
  type LlmConfig,
  type VisionConfig,
} from "./config"
import {
  inheritTranslationModel,
  matchesTextModel,
  snapshotTextModel,
  type ModelCenterConfig,
  type StoredReasoningWireKind,
  type TextModelProfile,
  type TranslationInheritTarget,
  type TranslationLayoutReceiver,
  type TranslationLocalConfig,
  type TranslationModelConfig,
} from "./model-profiles"
import { assertLlmEndpointUrlAllowed } from "./security"
import { visionConfigForAnalyze } from "./llm/likely-multimodal"
import { normalizeVisionBaseUrl, resolveVisionLlmConfig } from "./llm/vision-config"
import { displayModelEndpoint } from "./llm/recipient"
import { isLoopbackVisionHost, shouldBlockVisionRequest } from "./llm/vision-reuse-inherit"
import {
  auxiliaryReasoningEffort,
  effortLevels,
  isReasoningEffort,
  likelyMultimodal,
  modelSpec,
  reasoningSupport,
  reasoningWireEffort,
  remoteModelCapability,
  supportsTemperature,
  type ModelCapabilityInfo,
  type ReasoningEffort,
} from "./llm/reasoning-effort"

export { displayModelEndpoint }
export type { ModelCapabilityInfo }

const MAX_PROFILES = 32
const PROFILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const TRANSLATION_LAYOUT_TIMEOUT_MIN_MS = 10_000
export const TRANSLATION_LAYOUT_TIMEOUT_MAX_MS = 300_000
export const DEFAULT_TRANSLATION_LAYOUT_TIMEOUT_MS = 30_000

type TranslationCommonFields = {
  layout_receiver?: TranslationLayoutReceiver
  layout_timeout_ms?: number | null
}

export type ModelCenterAction =
  | { kind: "save_current"; name: string }
  | { kind: "create"; name: string; provider: { protocol: "openai" | "anthropic"; base_url: string; model_name: string; api_key?: string } }
  | { kind: "rename"; profile_id: string; name: string }
  | { kind: "remove"; profile_id: string }
  | { kind: "bind"; scope: "chat" | "meeting_minutes" | "meeting_visual"; profile_id: string | null }
  | ({ kind: "set_translation"; mode: "inherit"; inherit_target?: TranslationInheritTarget } & TranslationCommonFields)
  | ({ kind: "set_translation"; mode: "profile"; profile_id: string } & TranslationCommonFields)
  | ({
      kind: "set_translation"
      mode: "local"
      base_url: string
      model_name: string
      temperature?: number | null
      reasoning_effort?: ReasoningEffort | null
      reasoning_wire?: StoredReasoningWireKind | null
    } & TranslationCommonFields)
  | ({
      kind: "set_translation"
      mode: "custom"
      provider: {
        protocol: "openai" | "anthropic"
        base_url: string
        model_name: string
        api_key?: string
        keep_saved_key?: boolean
        temperature?: number | null
        reasoning_effort?: ReasoningEffort | null
      }
    } & TranslationCommonFields)

const endpointText = (baseUrl: unknown, modelName: unknown) =>
  typeof baseUrl === "string" && baseUrl.length > 0 && baseUrl.length <= 2048 &&
  typeof modelName === "string" && modelName.trim().length > 0 && modelName.length <= 256

const validTemperature = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 2

const validLayoutTimeoutMs = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) &&
  value >= TRANSLATION_LAYOUT_TIMEOUT_MIN_MS && value <= TRANSLATION_LAYOUT_TIMEOUT_MAX_MS

const validStoredReasoningWire = (value: unknown): value is StoredReasoningWireKind =>
  value === "catalog" || value === "reasoning_effort" || value === "enable_thinking" || value === "thinking_switch"

function translationCommonValid(value: Record<string, unknown>, mode: unknown): boolean {
  const receiverOk = value.layout_receiver === undefined ||
    value.layout_receiver === "vision" ||
    (value.layout_receiver === "local" && mode === "local")
  const timeoutOk = value.layout_timeout_ms === undefined || value.layout_timeout_ms === null || validLayoutTimeoutMs(value.layout_timeout_ms)
  return receiverOk && timeoutOk
}

function providerShape(provider: unknown, keyRequired: boolean, allowKeepSavedKey = false, allowParams = false): provider is {
  protocol: "openai" | "anthropic"
  base_url: string
  model_name: string
  api_key?: string
  keep_saved_key?: boolean
  temperature?: number | null
  reasoning_effort?: ReasoningEffort | null
} {
  if (!provider || typeof provider !== "object" || Array.isArray(provider)) return false
  const value = provider as Record<string, unknown>
  const keepSavedKey = allowKeepSavedKey && value.keep_saved_key === true
  const hasKey = typeof value.api_key === "string" && value.api_key.trim().length > 0 && value.api_key.length <= 4096
  const emptyKey = value.api_key === undefined || (typeof value.api_key === "string" && value.api_key.length <= 4096)
  const keyOk = keyRequired ? (hasKey || (keepSavedKey && emptyKey)) : emptyKey
  const tempOk = allowParams
    ? (value.temperature === undefined || value.temperature === null || validTemperature(value.temperature))
    : value.temperature === undefined
  const effortOk = allowParams
    ? (value.reasoning_effort === undefined || value.reasoning_effort === null || isReasoningEffort(value.reasoning_effort))
    : value.reasoning_effort === undefined
  const keepFlagOk = value.keep_saved_key === undefined || (allowKeepSavedKey && typeof value.keep_saved_key === "boolean")
  return (value.protocol === "openai" || value.protocol === "anthropic") && endpointText(value.base_url, value.model_name) && keyOk && tempOk && effortOk && keepFlagOk
}

export function isModelCenterAction(action: unknown): action is ModelCenterAction {
  if (!action || typeof action !== "object" || Array.isArray(action)) return false
  const value = action as Record<string, unknown>
  const name = typeof value.name === "string" && value.name.trim().length > 0 && value.name.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value.name)
  const id = typeof value.profile_id === "string" && PROFILE_ID.test(value.profile_id)
  switch (value.kind) {
    case "save_current": return name
    case "create": return name && providerShape(value.provider, false)
    case "rename": return id && name
    case "remove": return id
    case "bind": return (value.scope === "chat" || value.scope === "meeting_minutes" || value.scope === "meeting_visual") &&
      (id || value.profile_id === null || value.scope === "meeting_visual" && value.profile_id === "configured_vision")
    case "set_translation": {
      if (!translationCommonValid(value, value.mode)) return false
      if (value.mode === "inherit") {
        return value.inherit_target === undefined || value.inherit_target === "chat" || value.inherit_target === "meeting_minutes"
      }
      if (value.mode === "profile") return id
      if (value.mode === "local") {
        const tempOk = value.temperature === undefined || value.temperature === null || validTemperature(value.temperature)
        const effortOk = value.reasoning_effort === undefined || value.reasoning_effort === null || isReasoningEffort(value.reasoning_effort)
        const wireOk = value.reasoning_wire === undefined || value.reasoning_wire === null || validStoredReasoningWire(value.reasoning_wire)
        return endpointText(value.base_url, value.model_name) && tempOk && effortOk && wireOk
      }
      return value.mode === "custom" && providerShape(value.provider, true, true, true)
    }
    default: return false
  }
}

/** Translation "local" is a loopback OpenAI-compatible server, not the vision/Whisper bundles. */
export function isTranslationLoopback(address: string): boolean {
  if (!isLoopbackVisionHost(address)) return false
  try {
    const host = new URL(address).hostname.toLowerCase().replace(/^\[|\]$/g, "")
    return host === "localhost" || host === "127.0.0.1" || host === "::1"
  } catch { return false }
}

export function effectiveTranslationLayoutTimeout(config: CompanionConfig): {
  timeout_ms: number
  source: "translation" | "vision" | "default"
  inherited_vision_timeout_ms: number
} {
  const hasVisionTimeout = typeof config.vision?.timeout_ms === "number" && Number.isFinite(config.vision.timeout_ms) && config.vision.timeout_ms > 0
  const inherited_vision_timeout_ms = hasVisionTimeout ? Math.round(config.vision!.timeout_ms) : DEFAULT_TRANSLATION_LAYOUT_TIMEOUT_MS
  const explicit = config.model_center?.translation?.layout_timeout_ms
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return { timeout_ms: Math.round(explicit), source: "translation", inherited_vision_timeout_ms }
  }
  return {
    timeout_ms: inherited_vision_timeout_ms,
    source: hasVisionTimeout ? "vision" : "default",
    inherited_vision_timeout_ms,
  }
}

function storedTranslation(raw: TranslationModelConfig | undefined): TranslationModelConfig {
  const blank = inheritTranslationModel()
  const layout_timeout_ms = typeof raw?.layout_timeout_ms === "number" && Number.isFinite(raw.layout_timeout_ms) && raw.layout_timeout_ms > 0
    ? Math.round(raw.layout_timeout_ms)
    : undefined
  const withTimeout = (value: TranslationModelConfig): TranslationModelConfig =>
    layout_timeout_ms !== undefined ? { ...value, layout_timeout_ms } : value
  if (raw?.mode === "profile") {
    return withTimeout({ ...blank, mode: "profile", profile_id: typeof raw.profile_id === "string" ? raw.profile_id : "" })
  }
  if (raw?.mode === "local") {
    const local = raw.local
    const normalizedLocal: TranslationLocalConfig = {
      base_url: typeof local?.base_url === "string" ? local.base_url : "",
      model_name: typeof local?.model_name === "string" ? local.model_name : "",
      ...(validTemperature(local?.temperature) ? { temperature: local!.temperature } : {}),
      ...(isReasoningEffort(local?.reasoning_effort) ? { reasoning_effort: local!.reasoning_effort } : {}),
      ...(validStoredReasoningWire(local?.reasoning_wire) ? { reasoning_wire: local!.reasoning_wire } : {}),
    }
    return withTimeout({
      ...blank,
      mode: "local",
      local: normalizedLocal,
      layout_receiver: raw.layout_receiver === "local" ? "local" : "vision",
    })
  }
  if (raw?.mode === "custom") {
    const custom = raw.custom
    const usable = !!custom && typeof custom.base_url === "string" && typeof custom.model_name === "string" && typeof custom.api_key === "string"
    const customParams = raw.custom_params
      ? {
          ...(validTemperature(raw.custom_params.temperature) ? { temperature: raw.custom_params.temperature } : {}),
          ...(isReasoningEffort(raw.custom_params.reasoning_effort) ? { reasoning_effort: raw.custom_params.reasoning_effort } : {}),
        }
      : null
    const hasCustomParams = customParams && (customParams.temperature !== undefined || customParams.reasoning_effort !== undefined)
    return withTimeout({ ...blank, mode: "custom", custom: usable ? custom : null, custom_params: hasCustomParams ? customParams : null })
  }
  const inherit_target = raw?.inherit_target === "chat" || raw?.inherit_target === "meeting_minutes" ? raw.inherit_target : undefined
  return withTimeout({ ...blank, ...(inherit_target ? { inherit_target } : {}) })
}

function namedEndpointAllowed(address: string): boolean {
  if (assertLlmEndpointUrlAllowed(address)) return false
  const url = new URL(address)
  return !url.username && !url.password && !url.href.includes("?") && !url.href.includes("#")
}

function currentCenter(config: CompanionConfig): ModelCenterConfig {
  const center = config.model_center
  const profiles = Array.isArray(center?.profiles) ? center.profiles.filter(profile =>
    profile && typeof profile.name === "string" && PROFILE_ID.test(profile.id) && profile.llm &&
    typeof profile.llm.base_url === "string" && typeof profile.llm.model_name === "string" && typeof profile.llm.api_key === "string",
  ) : []
  const chat = profiles.find(profile => profile.id === center?.chat_profile_id)
  return {
    profiles,
    chat_profile_id: chat && namedEndpointAllowed(chat.llm.base_url) && matchesTextModel(config.llm, getStoredMainModelKey(), chat) ? chat.id : null,
    // Keep a broken independent binding visible to the resolver so it fails closed.
    meeting_minutes_profile_id: typeof center?.meeting_minutes_profile_id === "string" ? center.meeting_minutes_profile_id : null,
    meeting_visual_profile_id: typeof center?.meeting_visual_profile_id === "string" ? center.meeting_visual_profile_id : null,
    translation: storedTranslation(center?.translation),
  }
}

function usableLlm(llm: LlmConfig | undefined): llm is LlmConfig {
  return typeof llm?.base_url === "string" && !!llm.base_url &&
    typeof llm.model_name === "string" && !!llm.model_name.trim() &&
    typeof llm.api_key === "string" && !!llm.api_key.trim() && !isMaskedApiKey(llm.api_key)
}

function profileLlm(profile: TextModelProfile): LlmConfig {
  return { ...profile.llm, api_key: getModelProfileRuntimeKey(profile.llm.api_key) }
}

function isLegacyMinutesInherit(center: ModelCenterConfig): boolean {
  const translation = center.translation
  return (!translation || translation.mode === "inherit") &&
    translation?.inherit_target !== "chat" &&
    center.meeting_minutes_profile_id !== null
}

export type EffectiveTranslationWireParams = {
  temperature: number | null
  temperature_capped_from?: number
  reasoning_effort: ReasoningEffort | null
  reasoning_source: "auxiliary" | "omitted_unsupported" | "omitted_unknown"
  auxiliary_setting: "none" | "low"
}

/**
 * Authoritative wire parameters for referenced translation modes ("inherit" and "profile").
 * Shared by both publicState (UI display) and resolveTranslationTextModel (HTTP send) so
 * display, storage and final wire payload stay 100% aligned without mutating main chat settings.
 */
export function effectiveReferencedTranslationParams(
  llm: LlmConfig,
  auxiliarySetting: LlmConfig["auxiliary_reasoning_effort"],
): EffectiveTranslationWireParams {
  const protocol = llm.protocol === "anthropic" ? "anthropic" as const : "openai" as const
  const cap = remoteModelCapability(protocol, llm.base_url, llm.model_name)
  const aux = auxiliaryReasoningEffort(auxiliarySetting)
  let temperature: number | null = null
  let temperature_capped_from: number | undefined
  if (cap.temperature_supported) {
    const raw = typeof llm.temperature === "number" && Number.isFinite(llm.temperature) ? llm.temperature : 0.7
    const effective = Math.min(raw, 0.3)
    temperature = effective
    if (raw > 0.3) temperature_capped_from = raw
  }
  let reasoning_effort: ReasoningEffort | null = null
  let reasoning_source: EffectiveTranslationWireParams["reasoning_source"] = "omitted_unknown"
  if (cap.reasoning_mode === "levels" || cap.reasoning_mode === "toggle") {
    const wire = reasoningWireEffort(reasoningSupport(protocol, llm.base_url, llm.model_name), aux) ?? null
    reasoning_effort = wire
    reasoning_source = wire ? "auxiliary" : "omitted_unsupported"
  } else if (cap.reasoning_mode === "unsupported") {
    reasoning_source = "omitted_unsupported"
  }
  return {
    temperature,
    ...(temperature_capped_from !== undefined ? { temperature_capped_from } : {}),
    reasoning_effort,
    reasoning_source,
    auxiliary_setting: aux,
  }
}

type PublicModelCenter = {
  config_revision: string
  model_center: {
    chat_profile_id: string | null
    meeting_minutes_profile_id: string | null
    meeting_visual_profile_id?: string | null
    main_model?: {
      model_name: string
      base_url: string
      has_key: boolean
      profile_name: string | null
    } | null
    translation?: {
      mode: "inherit" | "profile" | "local" | "custom"
      inherit_target?: TranslationInheritTarget
      legacy_inherit_minutes?: boolean
      profile_id: string | null
      local: {
        model_name: string
        base_url: string
        temperature: number | null
        reasoning_effort: ReasoningEffort | null
        reasoning_wire: StoredReasoningWireKind | null
      } | null
      custom: {
        model_name: string
        base_url: string
        protocol: "openai" | "anthropic"
        has_key: boolean
        temperature: number | null
        reasoning_effort: ReasoningEffort | null
      } | null
      layout_receiver: TranslationLayoutReceiver
      layout_timeout_ms: number | null
      effective_layout_timeout_ms: number
      inherited_vision_timeout_ms: number
      main_translation_params?: EffectiveTranslationWireParams | null
      profile_translation_params?: Record<string, EffectiveTranslationWireParams>
    }
    configured_vision: { model_name: string; base_url: string } | null
    profiles: { id: string; name: string; model_name: string; base_url: string; has_key: boolean }[]
  }
}

function publicState({ config, revision }: ReturnType<typeof getConfigSnapshot>): PublicModelCenter {
  const center = currentCenter(config)
  // Offer exactly the service the resolver would run: with「复用主模型」active
  // this is the main model, otherwise the preserved independent vision service.
  const configuredVision = visionConfigForAnalyze(config.llm, config.vision)
  const chatProfile = center.profiles.find(profile => profile.id === center.chat_profile_id)
  const mainModel = config.llm.model_name?.trim() && config.llm.base_url
    ? {
        model_name: config.llm.model_name,
        base_url: displayModelEndpoint(config.llm.base_url),
        has_key: usableLlm(config.llm),
        profile_name: chatProfile?.name ?? null,
      }
    : null
  const mainTranslationParams = mainModel
    ? effectiveReferencedTranslationParams(config.llm, config.llm.auxiliary_reasoning_effort)
    : null
  const profileTranslationParams: Record<string, EffectiveTranslationWireParams> = {}
  for (const profile of center.profiles) {
    profileTranslationParams[profile.id] = effectiveReferencedTranslationParams(profileLlm(profile), config.llm.auxiliary_reasoning_effort)
  }
  const legacyMinutes = isLegacyMinutesInherit(center)
  const timeoutInfo = effectiveTranslationLayoutTimeout(config)
  return {
    config_revision: revision,
    model_center: {
      chat_profile_id: center.chat_profile_id,
      meeting_minutes_profile_id: center.meeting_minutes_profile_id,
      meeting_visual_profile_id: center.meeting_visual_profile_id,
      main_model: mainModel,
      translation: {
        mode: center.translation?.mode ?? "inherit",
        inherit_target: legacyMinutes ? "meeting_minutes" : "chat",
        legacy_inherit_minutes: legacyMinutes,
        profile_id: center.translation?.mode === "profile" ? center.translation.profile_id : null,
        local: center.translation?.mode === "local" && center.translation.local
          ? {
              model_name: center.translation.local.model_name,
              base_url: displayModelEndpoint(center.translation.local.base_url),
              temperature: center.translation.local.temperature ?? null,
              reasoning_effort: center.translation.local.reasoning_effort ?? null,
              reasoning_wire: center.translation.local.reasoning_wire ?? null,
            } : null,
        custom: center.translation?.mode === "custom" && center.translation.custom
          ? {
            model_name: center.translation.custom.model_name,
            base_url: displayModelEndpoint(center.translation.custom.base_url),
            protocol: center.translation.custom.protocol === "anthropic" ? "anthropic" as const : "openai" as const,
            has_key: usableLlm(center.translation.custom),
            temperature: center.translation.custom_params?.temperature ?? null,
            reasoning_effort: center.translation.custom_params?.reasoning_effort ?? null,
          } : null,
        layout_receiver: center.translation?.mode === "local" && center.translation.layout_receiver === "local" ? "local" : "vision",
        layout_timeout_ms: center.translation?.layout_timeout_ms ?? null,
        effective_layout_timeout_ms: timeoutInfo.timeout_ms,
        inherited_vision_timeout_ms: timeoutInfo.inherited_vision_timeout_ms,
        main_translation_params: mainTranslationParams,
        profile_translation_params: profileTranslationParams,
      },
      configured_vision: configuredVision && namedEndpointAllowed(configuredVision.base_url)
        ? { model_name: configuredVision.model_name, base_url: displayModelEndpoint(configuredVision.base_url) } : null,
      profiles: center.profiles.map(profile => ({
        id: profile.id,
        name: profile.name,
        model_name: profile.llm.model_name,
        base_url: displayModelEndpoint(profile.llm.base_url),
        has_key: !!profileLlm(profile).api_key,
      })),
    },
  }
}

export function readModelCenter() {
  return publicState(getConfigSnapshot())
}

export function resolveMeetingVisualModel({ config }: ReturnType<typeof getConfigSnapshot>) {
  const center = currentCenter(config)
  const profileId = center.meeting_visual_profile_id
  if (!profileId) return null
  const profile = center.profiles.find(item => item.id === profileId)
  // Same selection as the screenshot rail: an enabled「复用主模型」preference
  // follows the natively multimodal main model; opting out (or a text-only
  // main) keeps the preserved independent vision service.
  const source = profileId === "configured_vision"
    ? visionConfigForAnalyze(config.llm, config.vision) ?? undefined
    : profile && profileLlm(profile)
  if (!source || !source.model_name?.trim() || !namedEndpointAllowed(source.base_url) ||
    isMaskedApiKey(source.api_key) || shouldBlockVisionRequest({ baseUrl: source.base_url, apiKey: source.api_key }).block) return null
  const vision: VisionConfig = {
    ...source, enabled: true, cache_ttl_seconds: 0, timeout_ms: 30_000, max_tokens: 4096, fallback: "error",
  }
  Object.assign(vision, resolveVisionLlmConfig(vision, config.llm), { use_main_auth: false })
  return { vision, profileId, profileName: profile?.name ?? "已配置的视觉服务" }
}

export function resolveMeetingTextModel({ config }: ReturnType<typeof getConfigSnapshot>) {
  const center = currentCenter(config)
  const profile = center.profiles.find(item => item.id === (center.meeting_minutes_profile_id ?? center.chat_profile_id))
  let llm = config.llm
  if (center.meeting_minutes_profile_id !== null) {
    if (!profile || !namedEndpointAllowed(profile.llm.base_url)) return null
    llm = profileLlm(profile)
  }
  return usableLlm(llm) ? { llm, profileId: profile?.id ?? null, profileName: profile?.name ?? null } : null
}

export type ResolvedTranslationTextModel = {
  llm: LlmConfig
  profileId: string | null
  profileName: string | null
  sourceMode: "inherit" | "profile" | "local" | "custom"
  legacyMinutesInherited?: boolean
  temperatureOverride?: number | "model_default"
  reasoningEffortOverride?: ReasoningEffort | "model_default"
  reasoningWire?: StoredReasoningWireKind
}

export function resolveTranslationTextModel({ config }: ReturnType<typeof getConfigSnapshot>): ResolvedTranslationTextModel | null {
  const center = currentCenter(config)
  const selection = center.translation ?? inheritTranslationModel()
  if (selection.mode === "inherit") {
    if (isLegacyMinutesInherit(center)) {
      const inherited = resolveMeetingTextModel({ config, revision: "" })
      if (!inherited) return null
      const wire = effectiveReferencedTranslationParams(inherited.llm, config.llm.auxiliary_reasoning_effort)
      return {
        ...inherited,
        profileName: inherited.profileName ? `${inherited.profileName}（旧版沿用会议纪要）` : "旧版沿用会议纪要",
        sourceMode: "inherit",
        legacyMinutesInherited: true,
        temperatureOverride: wire.temperature === null ? "model_default" : wire.temperature,
        reasoningEffortOverride: wire.reasoning_effort === null ? "model_default" : wire.reasoning_effort,
        reasoningWire: wire.reasoning_effort !== null ? "catalog" : undefined,
      }
    }
    const chatProfile = center.profiles.find(item => item.id === center.chat_profile_id)
    if (!usableLlm(config.llm)) return null
    const wire = effectiveReferencedTranslationParams(config.llm, config.llm.auxiliary_reasoning_effort)
    return {
      llm: config.llm,
      profileId: chatProfile?.id ?? null,
      profileName: chatProfile?.name ?? "主对话模型",
      sourceMode: "inherit",
      temperatureOverride: wire.temperature === null ? "model_default" : wire.temperature,
      reasoningEffortOverride: wire.reasoning_effort === null ? "model_default" : wire.reasoning_effort,
      reasoningWire: wire.reasoning_effort !== null ? "catalog" : undefined,
    }
  }
  if (selection.mode === "profile") {
    const profile = center.profiles.find(item => item.id === selection.profile_id)
    if (!profile || !namedEndpointAllowed(profile.llm.base_url)) return null
    const llm = profileLlm(profile)
    if (!usableLlm(llm)) return null
    const wire = effectiveReferencedTranslationParams(llm, config.llm.auxiliary_reasoning_effort)
    return {
      llm,
      profileId: profile.id,
      profileName: profile.name,
      sourceMode: "profile",
      temperatureOverride: wire.temperature === null ? "model_default" : wire.temperature,
      reasoningEffortOverride: wire.reasoning_effort === null ? "model_default" : wire.reasoning_effort,
      reasoningWire: wire.reasoning_effort !== null ? "catalog" : undefined,
    }
  }
  if (selection.mode === "local") {
    const local = selection.local
    if (!local?.model_name.trim() || !namedEndpointAllowed(local.base_url) || !isTranslationLoopback(local.base_url)) return null
    const normalizedBase = normalizeVisionBaseUrl(local.base_url)
    const modelName = local.model_name.trim()
    const llm = createTextModelConfig({ protocol: "openai", base_url: normalizedBase, model_name: modelName, api_key: "ollama" })
    const spec = modelSpec("openai", normalizedBase, modelName)
    const tempSupported = supportsTemperature("openai", normalizedBase, modelName)
    const temperatureOverride = tempSupported && validTemperature(local.temperature) ? local.temperature : "model_default"
    let reasoningEffortOverride: ReasoningEffort | "model_default" = "model_default"
    let reasoningWire: StoredReasoningWireKind | undefined
    if (isReasoningEffort(local.reasoning_effort)) {
      if (spec && spec.support !== "unsupported") {
        const levels: readonly ReasoningEffort[] = effortLevels[spec.support]
        if (levels.includes(local.reasoning_effort)) {
          reasoningEffortOverride = local.reasoning_effort
          reasoningWire = "catalog"
        }
      } else if (validStoredReasoningWire(local.reasoning_wire) && local.reasoning_wire !== "catalog") {
        reasoningEffortOverride = local.reasoning_effort
        reasoningWire = local.reasoning_wire
      }
    }
    return {
      llm,
      profileId: null,
      profileName: "本地模型",
      sourceMode: "local",
      temperatureOverride,
      reasoningEffortOverride,
      reasoningWire,
    }
  }
  const custom = selection.custom
  if (!custom || !namedEndpointAllowed(custom.base_url)) return null
  if (!usableLlm(custom)) return null
  const protocol = custom.protocol === "anthropic" ? "anthropic" as const : "openai" as const
  const cap = remoteModelCapability(protocol, custom.base_url, custom.model_name)
  const rawTemp = selection.custom_params?.temperature
  const temperatureOverride = cap.temperature_supported && validTemperature(rawTemp) ? rawTemp : "model_default"
  const rawEffort = selection.custom_params?.reasoning_effort
  const reasoningEffortOverride = isReasoningEffort(rawEffort) && cap.reasoning_levels.includes(rawEffort) ? rawEffort : "model_default"
  return {
    llm: custom,
    profileId: null,
    profileName: "翻译专用模型",
    sourceMode: "custom",
    temperatureOverride,
    reasoningEffortOverride,
    reasoningWire: reasoningEffortOverride !== "model_default" ? "catalog" : undefined,
  }
}

function requestLimitedJson(url: URL, method: "GET" | "POST", payload?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http
    const body = payload !== undefined ? Buffer.from(JSON.stringify(payload), "utf8") : undefined
    const req = lib.request(url, {
      method,
      signal: AbortSignal.timeout(2500),
      headers: {
        Authorization: "Bearer ollama",
        ...(body ? { "Content-Type": "application/json", "Content-Length": String(body.length) } : {}),
      },
    }, (res) => {
      res.on("error", reject)
      const status = res.statusCode ?? 0
      if (status < 200 || status >= 300) { res.destroy(); reject(new Error("status")); return }
      const chunks: Buffer[] = []
      let size = 0
      res.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > 65_536) { req.destroy(); reject(new Error("size")); return }
        chunks.push(chunk)
      })
      res.on("end", () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))) }
        catch (error) { reject(error) }
      })
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

function readLimitedJson(url: URL): Promise<unknown> {
  return requestLimitedJson(url, "GET")
}

type RawServerCapabilityHints = {
  vision?: "supported" | "unsupported"
  reasoning_mode?: "levels" | "toggle" | "unsupported"
  reasoning_levels?: ReasoningEffort[]
  reasoning_wire?: StoredReasoningWireKind | "none"
  temperature_supported?: boolean
}

function normalizeWireHint(raw: unknown): StoredReasoningWireKind | undefined {
  if (raw === "enable_thinking") return "enable_thinking"
  if (raw === "thinking" || raw === "thinking_switch") return "thinking_switch"
  if (raw === "reasoning_effort") return "reasoning_effort"
  return undefined
}

function parseServerModelRow(row: Record<string, unknown>, modelName: string): RawServerCapabilityHints {
  const out: RawServerCapabilityHints = {}
  const caps = row.capabilities
  if (Array.isArray(caps)) {
    const tokens = caps.filter((c): c is string => typeof c === "string").map(c => c.toLowerCase())
    out.vision = tokens.some(t => t === "vision" || t === "image" || t === "images" || t === "multimodal") ? "supported" : "unsupported"
    if (tokens.some(t => t === "thinking" || t === "reasoning")) {
      const isGptOss = /^gpt-oss(?:[:/-]|$)/i.test(modelName)
      out.reasoning_mode = isGptOss ? "levels" : "toggle"
      out.reasoning_levels = isGptOss ? ["low", "medium", "high"] : ["none", "high"]
      out.reasoning_wire = normalizeWireHint(row.reasoning_parameter ?? row.thinking_parameter) ?? "reasoning_effort"
    } else {
      out.reasoning_mode = "unsupported"
      out.reasoning_levels = []
      out.reasoning_wire = "none"
    }
  } else if (caps && typeof caps === "object" && !Array.isArray(caps)) {
    const capObj = caps as Record<string, unknown>
    if (typeof capObj.vision === "boolean") out.vision = capObj.vision ? "supported" : "unsupported"
    if (typeof capObj.temperature === "boolean") out.temperature_supported = capObj.temperature
    if (typeof capObj.thinking === "boolean") {
      out.reasoning_mode = capObj.thinking ? "toggle" : "unsupported"
      out.reasoning_levels = capObj.thinking ? ["none", "high"] : []
      out.reasoning_wire = capObj.thinking ? (normalizeWireHint(capObj.thinking_parameter ?? row.thinking_parameter ?? row.reasoning_parameter) ?? "reasoning_effort") : "none"
    } else if (typeof capObj.reasoning === "boolean") {
      out.reasoning_mode = capObj.reasoning ? "toggle" : "unsupported"
      out.reasoning_levels = capObj.reasoning ? ["none", "high"] : []
      out.reasoning_wire = capObj.reasoning ? (normalizeWireHint(capObj.reasoning_parameter ?? row.reasoning_parameter ?? row.thinking_parameter) ?? "reasoning_effort") : "none"
    }
  }
  if (out.vision === undefined) {
    const modalities = row.modalities as Record<string, unknown> | undefined
    if (modalities && typeof modalities === "object" && typeof modalities.vision === "boolean") {
      out.vision = modalities.vision ? "supported" : "unsupported"
    } else if (Array.isArray(row.input_modalities)) {
      const inputs = row.input_modalities.filter((v): v is string => typeof v === "string").map(v => v.toLowerCase())
      out.vision = inputs.some(v => v === "image" || v === "vision") ? "supported" : "unsupported"
    } else if (typeof row.vision === "boolean") {
      out.vision = row.vision ? "supported" : "unsupported"
    } else if (row.type === "vlm") {
      out.vision = "supported"
    } else if (row.type === "llm") {
      out.vision = "unsupported"
    }
  }
  const rawLevels = row.reasoning_efforts ?? row.supported_reasoning_efforts ??
    (caps && typeof caps === "object" && !Array.isArray(caps) ? (caps as Record<string, unknown>).reasoning_efforts : undefined) ??
    (row.thinking && typeof row.thinking === "object" && !Array.isArray(row.thinking) ? (row.thinking as Record<string, unknown>).levels : undefined)
  if (Array.isArray(rawLevels)) {
    const levels = rawLevels.filter(isReasoningEffort)
    const wire = normalizeWireHint(row.reasoning_parameter ?? row.thinking_parameter ?? (row.thinking && typeof row.thinking === "object" ? (row.thinking as Record<string, unknown>).parameter : undefined)) ?? "reasoning_effort"
    if (levels.length === 0) {
      out.reasoning_mode = "unsupported"
      out.reasoning_levels = []
      out.reasoning_wire = "none"
    } else if (row.reasoning_mode === "toggle" || (levels.length === 2 && levels.includes("none") && levels.includes("high"))) {
      out.reasoning_mode = "toggle"
      out.reasoning_levels = ["none", "high"]
      out.reasoning_wire = wire
    } else {
      out.reasoning_mode = "levels"
      out.reasoning_levels = [...new Set(levels)]
      out.reasoning_wire = wire
    }
  } else if (out.reasoning_mode === undefined) {
    const boolFlag = typeof row.supports_thinking === "boolean" ? row.supports_thinking
      : typeof row.supports_reasoning === "boolean" ? row.supports_reasoning
      : typeof row.thinking === "boolean" ? row.thinking
      : typeof row.reasoning === "boolean" ? row.reasoning
      : undefined
    if (boolFlag !== undefined) {
      out.reasoning_mode = boolFlag ? "toggle" : "unsupported"
      out.reasoning_levels = boolFlag ? ["none", "high"] : []
      out.reasoning_wire = boolFlag ? (normalizeWireHint(row.thinking_parameter ?? row.reasoning_parameter) ?? "reasoning_effort") : "none"
    }
  }
  if (typeof row.supports_temperature === "boolean") out.temperature_supported = row.supports_temperature
  return out
}

function mergeHints(base: RawServerCapabilityHints, next: RawServerCapabilityHints): RawServerCapabilityHints {
  return {
    vision: base.vision ?? next.vision,
    reasoning_mode: base.reasoning_mode ?? next.reasoning_mode,
    reasoning_levels: base.reasoning_levels ?? next.reasoning_levels,
    reasoning_wire: base.reasoning_wire ?? next.reasoning_wire,
    temperature_supported: base.temperature_supported ?? next.temperature_supported,
  }
}

export function fallbackLocalModelCapability(baseUrl: string, modelName: string): ModelCapabilityInfo {
  const trimmed = modelName.trim()
  const normalizedBase = normalizeVisionBaseUrl(baseUrl)
  const spec = modelSpec("openai", normalizedBase, trimmed)
  const temperature_supported = supportsTemperature("openai", normalizedBase, trimmed)
  const visionSupported = spec?.imageInput ? true : likelyMultimodal(trimmed, normalizedBase)
  const vision: ModelCapabilityInfo["vision"] = visionSupported ? "supported" : "unsupported"
  const vision_source: ModelCapabilityInfo["vision_source"] = spec?.imageInput ? "catalog" : "heuristic"
  if (spec) {
    if (spec.support === "unsupported") {
      return { model_name: trimmed, vision, vision_source, reasoning_mode: "unsupported", reasoning_levels: [], reasoning_wire: "none", reasoning_source: "catalog", temperature_supported }
    }
    if (spec.support === "switch" || spec.support === "adaptive-switch") {
      return { model_name: trimmed, vision, vision_source, reasoning_mode: "toggle", reasoning_levels: ["none", "high"], reasoning_wire: "catalog", reasoning_source: "catalog", temperature_supported }
    }
    return { model_name: trimmed, vision, vision_source, reasoning_mode: "levels", reasoning_levels: [...effortLevels[spec.support]], reasoning_wire: "catalog", reasoning_source: "catalog", temperature_supported }
  }
  return {
    model_name: trimmed,
    vision,
    vision_source,
    reasoning_mode: "unknown",
    reasoning_levels: [],
    reasoning_wire: "none",
    reasoning_source: "unknown",
    temperature_supported,
  }
}

function finalizeLocalCapability(baseUrl: string, modelName: string, hints?: RawServerCapabilityHints): ModelCapabilityInfo {
  const fallback = fallbackLocalModelCapability(baseUrl, modelName)
  if (!hints) return fallback
  const vision = hints.vision ?? fallback.vision
  const vision_source = hints.vision ? "server" : fallback.vision_source
  const reasoning_mode = hints.reasoning_mode ?? fallback.reasoning_mode
  const reasoning_levels = hints.reasoning_mode ? (hints.reasoning_levels ?? []) : fallback.reasoning_levels
  const reasoning_wire = hints.reasoning_mode ? (hints.reasoning_wire ?? "none") : fallback.reasoning_wire
  const reasoning_source = hints.reasoning_mode ? "server" : fallback.reasoning_source
  const temperature_supported = hints.temperature_supported ?? fallback.temperature_supported
  return {
    model_name: modelName.trim(),
    vision,
    vision_source,
    reasoning_mode,
    reasoning_levels,
    reasoning_wire,
    reasoning_source,
    temperature_supported,
  }
}

function extractModelRows(body: unknown): Array<{ name: string; hints: RawServerCapabilityHints }> {
  if (!body || typeof body !== "object") return []
  const value = body as { models?: unknown; data?: unknown }
  const rows = [...(Array.isArray(value.models) ? value.models : []), ...(Array.isArray(value.data) ? value.data : [])]
  return rows.flatMap(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return []
    const rec = row as Record<string, unknown>
    const name = rec.name ?? rec.id ?? rec.key
    if (typeof name !== "string" || !name.trim() || name.length > 256) return []
    const trimmed = name.trim()
    return [{ name: trimmed, hints: parseServerModelRow(rec, trimmed) }]
  })
}

export async function probeLoopbackTranslationModels(baseUrl: string, targetModel?: string): Promise<{
  models: string[]
  capabilities: Record<string, ModelCapabilityInfo>
}> {
  const trimmed = baseUrl.trim()
  if (!namedEndpointAllowed(trimmed) || !isTranslationLoopback(trimmed)) throw new Error("MODEL_ENDPOINT_INVALID")
  const normalizedBase = normalizeVisionBaseUrl(trimmed)
  const base = new URL(normalizedBase + "/")
  const isV1 = base.pathname.endsWith("/v1/")
  const primaryPaths = isV1 ? ["../api/tags", "models"] : ["models"]
  const names = new Set<string>()
  const hintMap = new Map<string, RawServerCapabilityHints>()
  let ollamaTagsResponded = false
  let serverReachable = false
  let exactShowResponded = false
  for (const relPath of primaryPaths) {
    try {
      const body = await readLimitedJson(new URL(relPath, base))
      serverReachable = true
      if (relPath === "../api/tags" && body && typeof body === "object" && Array.isArray((body as { models?: unknown }).models)) {
        ollamaTagsResponded = true
      }
      for (const entry of extractModelRows(body)) {
        names.add(entry.name)
        hintMap.set(entry.name, mergeHints(hintMap.get(entry.name) ?? {}, entry.hints))
      }
    } catch { /* another listing route may still succeed */ }
  }
  const exactTarget = typeof targetModel === "string" && targetModel.trim() ? targetModel.trim() : undefined
  if (isV1 && (exactTarget || names.size === 0)) {
    const existing = exactTarget ? (hintMap.get(exactTarget) ?? {}) : {}
    const complete = !!exactTarget && existing.vision !== undefined && existing.reasoning_mode !== undefined
    if (exactTarget && ollamaTagsResponded && !complete) {
      try {
        const shown = await requestLimitedJson(new URL("../api/show", base), "POST", { model: exactTarget, name: exactTarget })
        if (shown && typeof shown === "object" && !Array.isArray(shown)) {
          serverReachable = true
          exactShowResponded = true
          hintMap.set(exactTarget, mergeHints(existing, parseServerModelRow(shown as Record<string, unknown>, exactTarget)))
        }
      } catch { /* ignore if /api/show is unavailable */ }
    }
    const afterShow = exactTarget ? (hintMap.get(exactTarget) ?? {}) : {}
    const needSecondary = !exactTarget || afterShow.vision === undefined || afterShow.reasoning_mode === undefined
    if (!ollamaTagsResponded && needSecondary) {
      for (const relPath of ["../api/v0/models", "../api/v1/models"]) {
        try {
          const body = await readLimitedJson(new URL(relPath, base))
          serverReachable = true
          for (const entry of extractModelRows(body)) {
            names.add(entry.name)
            hintMap.set(entry.name, mergeHints(hintMap.get(entry.name) ?? {}, entry.hints))
          }
          if (exactTarget) {
            const cur = hintMap.get(exactTarget)
            if (cur?.vision !== undefined && cur?.reasoning_mode !== undefined) break
          }
        } catch { /* server may not be LM Studio */ }
      }
    }
    const afterLmStudio = exactTarget ? (hintMap.get(exactTarget) ?? {}) : {}
    if (exactTarget && !ollamaTagsResponded && afterLmStudio.vision === undefined) {
      try {
        const props = await readLimitedJson(new URL("../props", base))
        if (props && typeof props === "object" && !Array.isArray(props)) {
          serverReachable = true
          const rec = props as Record<string, unknown>
          const alias = typeof rec.model_alias === "string" ? rec.model_alias.trim() : ""
          const modalities = rec.modalities as Record<string, unknown> | undefined
          if ((!alias || alias === exactTarget) && modalities && typeof modalities.vision === "boolean") {
            exactShowResponded = true
            hintMap.set(exactTarget, mergeHints(afterLmStudio, { vision: modalities.vision ? "supported" : "unsupported" }))
          }
        }
      } catch { /* server may not be llama.cpp */ }
    }
  }
  const models = [...names].slice(0, 64)
  const capabilities: Record<string, ModelCapabilityInfo> = {}
  for (const name of models) {
    capabilities[name] = {
      ...finalizeLocalCapability(normalizedBase, name, hintMap.get(name)),
      server_reachable: serverReachable,
      model_listed: true,
    }
  }
  if (exactTarget) {
    capabilities[exactTarget] = {
      ...finalizeLocalCapability(normalizedBase, exactTarget, hintMap.get(exactTarget)),
      server_reachable: serverReachable,
      model_listed: names.has(exactTarget) || exactShowResponded,
    }
  }
  return { models, capabilities }
}

export async function probeLoopbackModelCapability(baseUrl: string, modelName: string): Promise<ModelCapabilityInfo> {
  const trimmed = modelName.trim()
  try {
    const { capabilities } = await probeLoopbackTranslationModels(baseUrl, trimmed)
    return capabilities[trimmed] ?? { ...fallbackLocalModelCapability(baseUrl, trimmed), server_reachable: false, model_listed: false }
  } catch {
    return { ...fallbackLocalModelCapability(baseUrl, trimmed), server_reachable: false, model_listed: false }
  }
}

/** Read model ids from a loopback server. Redirects are not followed. */
export async function listLoopbackTranslationModels(baseUrl: string): Promise<string[]> {
  return (await probeLoopbackTranslationModels(baseUrl)).models
}

export function saveModelCenter(action: ModelCenterAction, expectedRevision: string, verifiedLocalCapability?: ModelCapabilityInfo) {
  if (!isModelCenterAction(action)) throw new Error("INVALID_MODEL_CENTER_ACTION")
  const snapshot = getConfigSnapshot()
  if (snapshot.revision !== expectedRevision) throw new Error("CONFIG_REVISION_CONFLICT")
  const { config } = snapshot
  const center = currentCenter(config)
  const profile = "profile_id" in action ? center.profiles.find(item => item.id === action.profile_id) : undefined
  const configuredVision = action.kind === "bind" && action.scope === "meeting_visual" && action.profile_id === "configured_vision"
  if ("profile_id" in action && action.profile_id !== null && !profile && !configuredVision) throw new Error("MODEL_PROFILE_NOT_FOUND")
  let replacement: LlmConfig | undefined
  switch (action.kind) {
    case "create":
    case "save_current":
    case "rename": {
      const name = action.name.trim()
      if (center.profiles.some(item => item.id !== profile?.id && item.name.toLowerCase() === name.toLowerCase())) throw new Error("MODEL_PROFILE_NAME_IN_USE")
      if (action.kind === "rename") {
        center.profiles = center.profiles.map(item => item.id === profile?.id ? { ...item, name } : item)
        break
      }
      if (center.profiles.length >= MAX_PROFILES) throw new Error("MODEL_PROFILE_LIMIT")
      const llm = action.kind === "create" ? createTextModelConfig({
        protocol: action.provider.protocol,
        base_url: action.provider.base_url.trim(),
        model_name: action.provider.model_name.trim(),
        api_key: action.provider.api_key?.trim() ?? "",
      }) : config.llm
      if (!usableLlm(llm)) throw new Error("MODEL_NOT_CONFIGURED")
      if (!namedEndpointAllowed(llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
      center.profiles.push({ id: randomUUID(), name, llm: snapshotTextModel(llm, action.kind === "create" ? llm.api_key : getStoredMainModelKey()) })
      break
    }
    case "remove":
      if ([center.chat_profile_id, center.meeting_minutes_profile_id, center.meeting_visual_profile_id, center.translation?.mode === "profile" ? center.translation.profile_id : null].includes(action.profile_id)) throw new Error("MODEL_PROFILE_IN_USE")
      center.profiles = center.profiles.filter(item => item.id !== action.profile_id)
      break
    case "set_translation": {
      const previousTimeout = center.translation?.layout_timeout_ms
      const nextTimeout = action.layout_timeout_ms === null
        ? undefined
        : action.layout_timeout_ms !== undefined
          ? action.layout_timeout_ms
          : previousTimeout
      const withCommon = (next: TranslationModelConfig): TranslationModelConfig =>
        nextTimeout !== undefined ? { ...next, layout_timeout_ms: nextTimeout } : next
      const clear = inheritTranslationModel()
      if (action.mode === "inherit") {
        const inherit_target: TranslationInheritTarget = action.inherit_target ?? "chat"
        center.translation = withCommon({ ...clear, mode: "inherit", inherit_target })
        break
      }
      if (action.mode === "profile") {
        if (!profile || !usableLlm(profileLlm(profile))) throw new Error("MODEL_NOT_CONFIGURED")
        if (!namedEndpointAllowed(profile.llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
        center.translation = withCommon({ ...clear, mode: "profile", profile_id: profile.id })
        break
      }
      if (action.mode === "local") {
        const base_url = action.base_url.trim()
        const model_name = action.model_name.trim()
        if (!namedEndpointAllowed(base_url) || !isTranslationLoopback(base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
        const cap = verifiedLocalCapability ?? fallbackLocalModelCapability(base_url, model_name)
        const existingLocal = center.translation?.mode === "local" ? center.translation.local : null
        const sameSavedLocal = !!existingLocal &&
          displayModelEndpoint(existingLocal.base_url) === displayModelEndpoint(base_url) &&
          existingLocal.model_name === model_name
        const offlineUnrefuted = cap.server_reachable === false
        const layout_receiver: TranslationLayoutReceiver = action.layout_receiver === "local" ? "local" : "vision"
        if (layout_receiver === "local" && cap.vision !== "supported") {
          if (!(offlineUnrefuted && sameSavedLocal && center.translation?.layout_receiver === "local")) {
            throw new Error("MODEL_VISION_UNSUPPORTED")
          }
        }
        const temperature = action.temperature === null || action.temperature === undefined ? undefined : action.temperature
        if (temperature !== undefined && !cap.temperature_supported) {
          if (!(offlineUnrefuted && sameSavedLocal && existingLocal?.temperature === temperature)) {
            throw new Error("MODEL_TEMPERATURE_UNSUPPORTED")
          }
        }
        let reasoning_effort: ReasoningEffort | undefined
        let reasoning_wire: StoredReasoningWireKind | undefined
        if (action.reasoning_effort !== null && action.reasoning_effort !== undefined) {
          if (cap.reasoning_levels.includes(action.reasoning_effort) && cap.reasoning_wire !== "none") {
            reasoning_effort = action.reasoning_effort
            reasoning_wire = cap.reasoning_wire
          } else if (
            offlineUnrefuted &&
            sameSavedLocal &&
            existingLocal?.reasoning_effort === action.reasoning_effort &&
            validStoredReasoningWire(existingLocal.reasoning_wire)
          ) {
            reasoning_effort = existingLocal.reasoning_effort
            reasoning_wire = existingLocal.reasoning_wire
          } else {
            throw new Error("MODEL_REASONING_UNSUPPORTED")
          }
        }
        center.translation = withCommon({
          ...clear,
          mode: "local",
          layout_receiver,
          local: {
            base_url,
            model_name,
            ...(temperature !== undefined ? { temperature } : {}),
            ...(reasoning_effort !== undefined ? { reasoning_effort, reasoning_wire } : {}),
          },
        })
        break
      }
      const base_url = action.provider.base_url.trim()
      const model_name = action.provider.model_name.trim()
      const protocol = action.provider.protocol
      let api_key = action.provider.api_key?.trim() ?? ""
      if (!api_key && action.provider.keep_saved_key) {
        const existingCustom = center.translation?.mode === "custom" ? center.translation.custom : null
        if (
          existingCustom &&
          usableLlm(existingCustom) &&
          existingCustom.base_url === base_url &&
          (existingCustom.protocol ?? "openai") === protocol
        ) {
          api_key = existingCustom.api_key
        } else {
          throw new Error("MODEL_NOT_CONFIGURED")
        }
      }
      const llm = createTextModelConfig({ protocol, base_url, model_name, api_key })
      if (!usableLlm(llm)) throw new Error("MODEL_NOT_CONFIGURED")
      if (!namedEndpointAllowed(llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
      const cap = remoteModelCapability(protocol, base_url, model_name)
      const temperature = action.provider.temperature === null || action.provider.temperature === undefined ? undefined : action.provider.temperature
      if (temperature !== undefined && !cap.temperature_supported) {
        throw new Error("MODEL_TEMPERATURE_UNSUPPORTED")
      }
      const reasoning_effort = action.provider.reasoning_effort === null || action.provider.reasoning_effort === undefined ? undefined : action.provider.reasoning_effort
      if (reasoning_effort !== undefined && !cap.reasoning_levels.includes(reasoning_effort)) {
        throw new Error("MODEL_REASONING_UNSUPPORTED")
      }
      const custom_params = temperature !== undefined || reasoning_effort !== undefined
        ? {
            ...(temperature !== undefined ? { temperature } : {}),
            ...(reasoning_effort !== undefined ? { reasoning_effort } : {}),
          }
        : null
      center.translation = withCommon({
        ...clear,
        mode: "custom",
        custom: snapshotTextModel(llm, llm.api_key),
        custom_params,
      })
      break
    }
    case "bind":
      if (action.scope === "meeting_visual") {
        center.meeting_visual_profile_id = action.profile_id
        if (action.profile_id && !resolveMeetingVisualModel({ ...snapshot, config: { ...config, model_center: center } })) throw new Error("MODEL_NOT_CONFIGURED")
        break
      }
      if (profile) {
        if (!usableLlm(profileLlm(profile))) throw new Error("MODEL_NOT_CONFIGURED")
        if (!namedEndpointAllowed(profile.llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
      }
      if (action.scope === "chat") {
        center.chat_profile_id = action.profile_id
        if (profile) {
          const { context_compaction, context_compaction_m2, native_vision, native_vision_detected } = config.llm
          replacement = { ...profile.llm, context_compaction, context_compaction_m2, native_vision }
          if (profile.llm.base_url === config.llm.base_url && profile.llm.model_name === config.llm.model_name && profile.llm.protocol === config.llm.protocol) {
            replacement.native_vision_detected = native_vision_detected
          }
        }
      } else {
        center.meeting_minutes_profile_id = action.profile_id
      }
      break
  }

  const written = saveModelCenterConfig(center, replacement, expectedRevision)
  try {
    const saved = getConfigSnapshot()
    if (saved.config !== written || getCommittedConfigRevision(written) !== saved.revision) throw new Error("CONFIG_REVISION_CONFLICT")
    return publicState(saved)
  } finally { getCommittedConfigRevision(written) }
}
