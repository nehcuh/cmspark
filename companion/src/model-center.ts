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
import { inheritTranslationModel, matchesTextModel, snapshotTextModel, type ModelCenterConfig, type TextModelProfile, type TranslationModelConfig } from "./model-profiles"
import { assertLlmEndpointUrlAllowed } from "./security"
import { visionConfigForAnalyze } from "./llm/likely-multimodal"
import { resolveVisionLlmConfig } from "./llm/vision-config"
import { displayModelEndpoint } from "./llm/recipient"
import { isLoopbackVisionHost, shouldBlockVisionRequest } from "./llm/vision-reuse-inherit"

export { displayModelEndpoint }

const MAX_PROFILES = 32
const PROFILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export type ModelCenterAction =
  | { kind: "save_current"; name: string }
  | { kind: "create"; name: string; provider: { protocol: "openai" | "anthropic"; base_url: string; model_name: string; api_key?: string } }
  | { kind: "rename"; profile_id: string; name: string }
  | { kind: "remove"; profile_id: string }
  | { kind: "bind"; scope: "chat" | "meeting_minutes" | "meeting_visual"; profile_id: string | null }
  | { kind: "set_translation"; mode: "inherit" }
  | { kind: "set_translation"; mode: "profile"; profile_id: string }
  | { kind: "set_translation"; mode: "local"; base_url: string; model_name: string }
  | { kind: "set_translation"; mode: "custom"; provider: { protocol: "openai" | "anthropic"; base_url: string; model_name: string; api_key: string } }

const endpointText = (baseUrl: unknown, modelName: unknown) =>
  typeof baseUrl === "string" && baseUrl.length > 0 && baseUrl.length <= 2048 &&
  typeof modelName === "string" && modelName.trim().length > 0 && modelName.length <= 256

function providerShape(provider: unknown, keyRequired: boolean): provider is { protocol: "openai" | "anthropic"; base_url: string; model_name: string; api_key?: string } {
  if (!provider || typeof provider !== "object" || Array.isArray(provider)) return false
  const value = provider as Record<string, unknown>
  const keyOk = keyRequired
    ? typeof value.api_key === "string" && value.api_key.trim().length > 0 && value.api_key.length <= 4096
    : value.api_key === undefined || typeof value.api_key === "string" && value.api_key.length <= 4096
  return (value.protocol === "openai" || value.protocol === "anthropic") && endpointText(value.base_url, value.model_name) && keyOk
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
    case "set_translation":
      if (value.mode === "inherit") return true
      if (value.mode === "profile") return id
      if (value.mode === "local") return endpointText(value.base_url, value.model_name)
      return value.mode === "custom" && providerShape(value.provider, true)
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

function storedTranslation(raw: TranslationModelConfig | undefined): TranslationModelConfig {
  const blank = inheritTranslationModel()
  if (raw?.mode === "profile") return { ...blank, mode: "profile", profile_id: typeof raw.profile_id === "string" ? raw.profile_id : "" }
  if (raw?.mode === "local") {
    const local = raw.local
    return { ...blank, mode: "local", local: {
      base_url: typeof local?.base_url === "string" ? local.base_url : "",
      model_name: typeof local?.model_name === "string" ? local.model_name : "",
    } }
  }
  if (raw?.mode === "custom") {
    const custom = raw.custom
    const usable = !!custom && typeof custom.base_url === "string" && typeof custom.model_name === "string" && typeof custom.api_key === "string"
    return { ...blank, mode: "custom", custom: usable ? custom : null }
  }
  return blank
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

type PublicModelCenter = {
  config_revision: string
  model_center: {
    chat_profile_id: string | null
    meeting_minutes_profile_id: string | null
    meeting_visual_profile_id?: string | null
    translation?: {
      mode: "inherit" | "profile" | "local" | "custom"
      profile_id: string | null
      local: { model_name: string; base_url: string } | null
      custom: { model_name: string; base_url: string; protocol: "openai" | "anthropic"; has_key: boolean } | null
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
  return {
    config_revision: revision,
    model_center: {
      chat_profile_id: center.chat_profile_id,
      meeting_minutes_profile_id: center.meeting_minutes_profile_id,
      meeting_visual_profile_id: center.meeting_visual_profile_id,
      translation: {
        mode: center.translation?.mode ?? "inherit",
        profile_id: center.translation?.mode === "profile" ? center.translation.profile_id : null,
        local: center.translation?.mode === "local" && center.translation.local
          ? { model_name: center.translation.local.model_name, base_url: displayModelEndpoint(center.translation.local.base_url) } : null,
        custom: center.translation?.mode === "custom" && center.translation.custom
          ? {
            model_name: center.translation.custom.model_name,
            base_url: displayModelEndpoint(center.translation.custom.base_url),
            protocol: center.translation.custom.protocol === "anthropic" ? "anthropic" as const : "openai" as const,
            has_key: !!profileLlm({ id: "", name: "", llm: center.translation.custom }).api_key,
          } : null,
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

export function resolveTranslationTextModel({ config }: ReturnType<typeof getConfigSnapshot>) {
  const center = currentCenter(config)
  const selection = center.translation ?? inheritTranslationModel()
  if (selection.mode === "inherit") {
    const inherited = resolveMeetingTextModel({ config, revision: "" })
    return inherited ? { ...inherited, profileName: inherited.profileName ?? "当前文本模型" } : null
  }
  if (selection.mode === "profile") {
    const profile = center.profiles.find(item => item.id === selection.profile_id)
    if (!profile || !namedEndpointAllowed(profile.llm.base_url)) return null
    const llm = profileLlm(profile)
    return usableLlm(llm) ? { llm, profileId: profile.id, profileName: profile.name } : null
  }
  if (selection.mode === "local") {
    const local = selection.local
    if (!local?.model_name.trim() || !namedEndpointAllowed(local.base_url) || !isTranslationLoopback(local.base_url)) return null
    const llm = createTextModelConfig({ protocol: "openai", base_url: local.base_url.trim(), model_name: local.model_name.trim(), api_key: "ollama" })
    return { llm, profileId: null, profileName: "本地模型" }
  }
  const custom = selection.custom
  if (!custom || !namedEndpointAllowed(custom.base_url)) return null
  const llm = { ...custom, api_key: getModelProfileRuntimeKey(custom.api_key) }
  return usableLlm(llm) ? { llm, profileId: null, profileName: "翻译专用模型" } : null
}

function readLimitedJson(url: URL): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http
    const req = lib.get(url, { timeout: 2500, headers: { Authorization: "Bearer ollama" } }, (res) => {
      const status = res.statusCode ?? 0
      if (status < 200 || status >= 300) { res.resume(); reject(new Error("status")); return }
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
    req.on("timeout", () => req.destroy(new Error("timeout")))
  })
}

function modelNames(body: unknown): string[] {
  if (!body || typeof body !== "object") return []
  const value = body as { models?: unknown; data?: unknown }
  const rows = [...(Array.isArray(value.models) ? value.models : []), ...(Array.isArray(value.data) ? value.data : [])]
  return rows.flatMap(row => {
    if (!row || typeof row !== "object") return []
    const name = (row as { name?: unknown; id?: unknown }).name ?? (row as { id?: unknown }).id
    return typeof name === "string" && name.trim() && name.length <= 256 ? [name.trim()] : []
  })
}

/** Read model ids from a loopback server. Redirects are not followed. */
export async function listLoopbackTranslationModels(baseUrl: string): Promise<string[]> {
  const trimmed = baseUrl.trim()
  if (!namedEndpointAllowed(trimmed) || !isTranslationLoopback(trimmed)) throw new Error("MODEL_ENDPOINT_INVALID")
  const root = new URL(trimmed)
  const origin = `${root.protocol}//${root.host}`
  const names = new Set<string>()
  for (const path of ["/api/tags", "/v1/models"]) {
    try {
      for (const name of modelNames(await readLimitedJson(new URL(path, origin)))) names.add(name)
    } catch { /* the other listing route may still succeed */ }
  }
  return [...names].slice(0, 64)
}

export function saveModelCenter(action: ModelCenterAction, expectedRevision: string) {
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
      const clear = inheritTranslationModel()
      if (action.mode === "inherit") { center.translation = clear; break }
      if (action.mode === "profile") {
        if (!profile || !usableLlm(profileLlm(profile))) throw new Error("MODEL_NOT_CONFIGURED")
        if (!namedEndpointAllowed(profile.llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
        center.translation = { ...clear, mode: "profile", profile_id: profile.id }
        break
      }
      if (action.mode === "local") {
        const base_url = action.base_url.trim()
        const model_name = action.model_name.trim()
        if (!namedEndpointAllowed(base_url) || !isTranslationLoopback(base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
        center.translation = { ...clear, mode: "local", local: { base_url, model_name } }
        break
      }
      const llm = createTextModelConfig({
        protocol: action.provider.protocol,
        base_url: action.provider.base_url.trim(),
        model_name: action.provider.model_name.trim(),
        api_key: action.provider.api_key.trim(),
      })
      if (!usableLlm(llm)) throw new Error("MODEL_NOT_CONFIGURED")
      if (!namedEndpointAllowed(llm.base_url)) throw new Error("MODEL_ENDPOINT_INVALID")
      center.translation = { ...clear, mode: "custom", custom: snapshotTextModel(llm, llm.api_key) }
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
