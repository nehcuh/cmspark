import { isLlmProtocol, NEW_ENDPOINT_KEY, sameModelEndpoint } from "../../llm/protocol"
// Config / settings family WS handlers (C10-C mechanical extract from message-router).
// Zero behavior change — cases config.* + settings.* only.

import { hasPrototypePollutionKey, isPrototypePollutionKey } from "../../security/object-keys"
import { getConfig, getConfigSnapshot, getCommittedConfigRevision, saveConfig, saveConfigWithReceipt, isMaskedApiKey, type VisionConfig } from "../../config"
import { isConversationFontSize } from "../../conversation-font"
import { isReasoningEffort } from "../../llm/reasoning-effort"
import { isChatOutputLimit } from "../../llm/output-budget"
import { probeLlmConnection, probeNativeVision } from "../../llm/connection-test"
import { rememberNativeVisionProbe } from "../../llm/native-vision-probe-cache"
import { resolveNativeVision, visionConfigForAnalyze } from "../../llm/likely-multimodal"
import { probeVisionConnection } from "../../llm/vision-pipeline"
import { isPlaceholderVisionKey } from "../../llm/vision-reuse-inherit"
import {
  findArmingSecurityFlags,
  findDisarmingSecurityFlags,
  isValidSecurityArmPhrase,
  securityArmRejectedError,
  type SecurityArmFlag,
} from "../../security-arm"
import { logger } from "../../logger"
import { appendCapabilityAudit } from "../../packs/audit-log"
import { redactConfigForWire } from "../../config-redact"
import { validateAcpConcurrencyLimit } from "../../acp/types"
import { normalizeLocalTerminalApp } from "../../acp/open-local-terminal"
import { isModelCenterAction, probeLoopbackModelCapability, probeLoopbackTranslationModels, readModelCenter, saveModelCenter } from "../../model-center"
import { isChromeExtensionWsOrigin } from "../../ws/handshake-surface"
import type { WorkspaceSession } from "./personal-workspace"

export { hasPrototypePollutionKey } from "../../security/object-keys"

const MODEL_CENTER_ERRORS = new Set([
  "CONFIG_REVISION_CONFLICT", "INVALID_MODEL_CENTER_ACTION", "MODEL_PROFILE_NOT_FOUND", "MODEL_PROFILE_NAME_IN_USE",
  "MODEL_PROFILE_LIMIT", "MODEL_PROFILE_IN_USE", "MODEL_NOT_CONFIGURED", "MODEL_ENDPOINT_INVALID",
  "MODEL_VISION_UNSUPPORTED", "MODEL_REASONING_UNSUPPORTED", "MODEL_TEMPERATURE_UNSUPPORTED",
])

export function handlePairedModelCenterMessage(type: string, rest: any, session?: WorkspaceSession): Promise<any> {
  if (session?.surface !== "panel" || !isChromeExtensionWsOrigin(session.origin) || !session.panelId || session.isCurrentSession?.() !== true) {
    return Promise.resolve({ type: "error", id: rest.id, error: "MODEL_CENTER_DENIED" })
  }
  return handleConfigFamily(type, rest)
}

function sanitizeConfig(obj: Record<string, any>): Record<string, any> {
  const result = Object.create(null)
  for (const key of Object.keys(obj)) {
    if (isPrototypePollutionKey(key)) continue
    const val = obj[key]
    if (val !== null && typeof val === "object" && !Array.isArray(val)) {
      result[key] = sanitizeConfig(val)
    } else {
      result[key] = val
    }
  }
  return result
}

async function testVision(config: VisionConfig) {
  try {
    await probeVisionConnection(config)
    return { ok: true, model: config.model_name }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Handle config.get / config.set / config.test / settings.test / config.testVision /
 * settings.get / settings.set. Returns null if type is not in this family.
 */
export async function handleConfigFamily(type: string, rest: any): Promise<any | null> {
  const stampSettingsSaveId = (message: Record<string, unknown>) => {
    const id = rest?.id
    return typeof id === "string" && /^settings-save:[A-Za-z0-9_-]{1,70}$/.test(id) ? { ...message, id } : message
  }
  switch (type) {
    case "model.center.get":
      return { type: "model.center.state", id: rest.id, ...readModelCenter() }
    case "model.translation.models": {
      const base = typeof rest.base_url === "string" ? rest.base_url : ""
      const modelName = typeof rest.model_name === "string" && rest.model_name.trim() ? rest.model_name.trim() : undefined
      try {
        const result = await probeLoopbackTranslationModels(base, modelName)
        return { type: "model.translation.models", id: rest.id, models: result.models, capabilities: result.capabilities }
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : ""
        return { type: "error", id: rest.id, error: error === "MODEL_ENDPOINT_INVALID" ? error : "MODEL_ENDPOINT_INVALID" }
      }
    }
    case "model.center.save": {
      const fail = (error: string) => ({ type: "error", id: rest.id, error })
      if (typeof rest.config_revision !== "string" || !rest.config_revision || rest.config_revision.length > 128) return fail("INVALID_CONFIG_REVISION")
      if (hasPrototypePollutionKey(rest.action) || !isModelCenterAction(rest.action)) return fail("INVALID_MODEL_CENTER_ACTION")
      try {
        const needsLocalProbe = rest.action.kind === "set_translation" && rest.action.mode === "local" && (
          rest.action.layout_receiver === "local" ||
          (rest.action.reasoning_effort !== undefined && rest.action.reasoning_effort !== null) ||
          (rest.action.temperature !== undefined && rest.action.temperature !== null)
        )
        const localCap = needsLocalProbe
          ? await probeLoopbackModelCapability(rest.action.base_url, rest.action.model_name)
          : undefined
        return { type: "model.center.state", id: rest.id, ...saveModelCenter(rest.action, rest.config_revision, localCap) }
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : ""
        return fail(MODEL_CENTER_ERRORS.has(error) ? error : "MODEL_CENTER_SAVE_FAILED")
      }
    }
    case "config.get": {
      // SoT: same redaction as config.updated broadcast (MCP env/headers + llm keys).
      // #230 切片 A：读回同样是 companion 自己发出的权威快照，必须带 source: "companion"。
      // 扩展只在 source === "companion" 时注水 companionConfig；缺了它，首次加载与关页重开
      // 都读不到 mcp_enabled，面板把全局 MCP 显示成关闭并给正文加 pointer-events: none，
      // 「撤销本会话授权」因此点不中（要靠点一次全局开关收到广播才恢复，等于用切换掩盖）。
      const snapshot = getConfigSnapshot()
      return {
        type: "config.updated",
        config: redactConfigForWire(snapshot.config),
        source: "companion",
        config_revision: snapshot.revision,
      }
    }
    case "config.set": {
      const cfg = rest.config
      if (rest.config_revision !== undefined &&
          (typeof rest.config_revision !== "string" || rest.config_revision.length === 0 || rest.config_revision.length > 128)) {
        return stampSettingsSaveId( { type: "error", error: "INVALID_CONFIG_REVISION" })
      }
      // Reject prototype pollution keys (P0)
      if (hasPrototypePollutionKey(cfg)) {
        return stampSettingsSaveId( { type: "error", error: "Invalid config keys detected" })
      }
      if (cfg && typeof cfg === "object" && Object.prototype.hasOwnProperty.call(cfg, "project_directory")) {
        return stampSettingsSaveId({ type: "error", error: "PROJECT_DIRECTORY_PICKER_REQUIRED" })
      }
      const explicitShell = cfg.modules && typeof cfg.modules === "object" && !Array.isArray(cfg.modules)
        && cfg.modules.shell && typeof cfg.modules.shell === "object" && !Array.isArray(cfg.modules.shell)
        && Object.prototype.hasOwnProperty.call(cfg.modules.shell, "enabled")
      if (explicitShell) {
        const current = getConfig()
        const derived = current.capability_profile === "enterprise" && current.modules?.shell?.available === true
        return stampSettingsSaveId({ type: "error", error: `shell_switch_removed — shell availability follows capability_profile; derived_enabled=${derived}` })
      }
      if ([cfg.protocol, cfg.vision_protocol, cfg.llm?.protocol, cfg.vision?.protocol].some(p => p !== undefined && !isLlmProtocol(p))) {
        return stampSettingsSaveId({ type: "error", error: "INVALID_LLM_PROTOCOL" })
      }
      const hasNestedEffort = cfg.llm != null && Object.prototype.hasOwnProperty.call(cfg.llm, "reasoning_effort")
      const hasFlatEffort = Object.prototype.hasOwnProperty.call(cfg, "reasoning_effort")
      if ((hasNestedEffort && !isReasoningEffort(cfg.llm.reasoning_effort)) || (hasFlatEffort && !isReasoningEffort(cfg.reasoning_effort))) return stampSettingsSaveId( { type: "error", error: "INVALID_REASONING_EFFORT" })
      const auxiliary = cfg.llm?.auxiliary_reasoning_effort ?? cfg.auxiliary_reasoning_effort
      if (auxiliary !== undefined && auxiliary !== "none" && auxiliary !== "low") return stampSettingsSaveId({ type: "error", error: "INVALID_AUXILIARY_REASONING_EFFORT" })
      const hasNestedLimit = cfg.llm != null && Object.prototype.hasOwnProperty.call(cfg.llm, "max_tokens")
      const hasFlatLimit = Object.prototype.hasOwnProperty.call(cfg, "max_tokens")
      if ((hasNestedLimit && !isChatOutputLimit(cfg.llm.max_tokens)) || (hasFlatLimit && !isChatOutputLimit(cfg.max_tokens))) {
        return stampSettingsSaveId({ type: "error", error: "INVALID_CHAT_OUTPUT_LIMIT" })
      }
      // Normalize: if caller sends flat LLM fields, nest them under llm
      const normalized: any = {}
      if (cfg.summoner !== undefined) {
        const summoner = cfg.summoner
        if (!summoner || typeof summoner !== "object" || Array.isArray(summoner)) {
          return stampSettingsSaveId({ type: "error", error: "INVALID_SUMMONER_CONFIG" })
        }
        const patch: Record<string, unknown> = {}
        if (Object.prototype.hasOwnProperty.call(summoner, "send_shortcut")) {
          const shortcut = summoner.send_shortcut
          if (shortcut !== "Enter" && shortcut !== "Cmd+Enter" && shortcut !== "Ctrl+Enter") {
            return stampSettingsSaveId({ type: "error", error: "INVALID_SEND_SHORTCUT" })
          }
          patch.send_shortcut = shortcut
        }
        if (Object.prototype.hasOwnProperty.call(summoner, "conversation_font_size")) {
          const fontSize = summoner.conversation_font_size
          if (!isConversationFontSize(fontSize)) {
            return stampSettingsSaveId({ type: "error", error: "INVALID_CONVERSATION_FONT_SIZE" })
          }
          patch.conversation_font_size = fontSize
        }
        // Narrow per-field projection: a font-only save never requires send_shortcut,
        // and unrelated summoner runtime state is preserved without becoming writable here.
        normalized.summoner = { ...getConfig().summoner, ...patch }
      }
      if (cfg.llm) {
        normalized.llm = sanitizeConfig({ ...cfg.llm })
        if (isMaskedApiKey(normalized.llm.api_key)) delete normalized.llm.api_key
      } else if (
        typeof cfg.base_url === "string" ||
        cfg.api_key ||
        cfg.model_name ||
        cfg.temperature !== undefined ||
        cfg.context_window !== undefined ||
        cfg.reasoning_effort !== undefined ||
        cfg.auxiliary_reasoning_effort !== undefined ||
        hasFlatLimit ||
        cfg.context_compaction !== undefined ||
        typeof cfg.context_compaction_m2 === "boolean" ||
        cfg.native_vision === "auto" || cfg.native_vision === "on" || cfg.native_vision === "off" ||
        cfg.protocol !== undefined ||
        cfg.client_header_profile !== undefined ||
        cfg.auth_style !== undefined
      ) {
        normalized.llm = {}
        if (typeof cfg.base_url === "string") normalized.llm.base_url = cfg.base_url
        if (cfg.api_key && !isMaskedApiKey(cfg.api_key)) normalized.llm.api_key = cfg.api_key
        if (cfg.model_name) normalized.llm.model_name = cfg.model_name
        if (cfg.temperature !== undefined) normalized.llm.temperature = cfg.temperature
        if (cfg.reasoning_effort !== undefined) normalized.llm.reasoning_effort = cfg.reasoning_effort
        if (cfg.auxiliary_reasoning_effort !== undefined) normalized.llm.auxiliary_reasoning_effort = cfg.auxiliary_reasoning_effort
        if (hasFlatLimit) normalized.llm.max_tokens = cfg.max_tokens
        if (cfg.context_window !== undefined) normalized.llm.context_window = cfg.context_window
        if (
          cfg.context_compaction === "auto" ||
          cfg.context_compaction === "prompt" ||
          cfg.context_compaction === "off"
        ) {
          normalized.llm.context_compaction = cfg.context_compaction
        }
        if (typeof cfg.context_compaction_m2 === "boolean") {
          normalized.llm.context_compaction_m2 = cfg.context_compaction_m2
        }
        // Anthropic P1: protocol + Coding Plan gateway-compat profile (flat UI fields)
        if (isLlmProtocol(cfg.protocol)) {
          normalized.llm.protocol = cfg.protocol
        }
        if (cfg.client_header_profile === "none" || cfg.client_header_profile === "claude_code_compat") {
          normalized.llm.client_header_profile = cfg.client_header_profile
        }
        if (cfg.auth_style === "auto" || cfg.auth_style === "bearer" || cfg.auth_style === "x-api-key") {
          normalized.llm.auth_style = cfg.auth_style
        }
        if (typeof cfg.claude_code_compat_version === "string" && cfg.claude_code_compat_version.trim()) {
          normalized.llm.claude_code_compat_version = cfg.claude_code_compat_version.trim()
        }
        if (typeof cfg.anthropic_version === "string" && cfg.anthropic_version.trim()) {
          normalized.llm.anthropic_version = cfg.anthropic_version.trim()
        }
        if (cfg.native_vision === "auto" || cfg.native_vision === "on" || cfg.native_vision === "off") {
          normalized.llm.native_vision = cfg.native_vision
        }
      }
      if (cfg.port) normalized.port = cfg.port
      if (Array.isArray(cfg.trusted_domains)) normalized.trusted_domains = cfg.trusted_domains
      if (Array.isArray(cfg.auto_approved_domains)) normalized.auto_approved_domains = cfg.auto_approved_domains
      if (cfg.history_retention_days) normalized.history_retention_days = cfg.history_retention_days
      // #502 B archive tier. TOP-LEVEL boolean — this handler is an explicit
      // allow-list, so without this branch the Settings toggle is a silent no-op
      // (same class of bug as the ACP / coding_handoff keys documented above).
      // Booleans only: truthy junk from the wire must never arm the switch.
      if (typeof cfg.persist_full_tool_history === "boolean") {
        normalized.persist_full_tool_history = cfg.persist_full_tool_history
      }
      if (cfg.embedded_terminal && typeof cfg.embedded_terminal === "object" && !Array.isArray(cfg.embedded_terminal)) {
        const src = cfg.embedded_terminal as Record<string, unknown>
        if (typeof src.enabled === "boolean") {
          const current = getConfig()
          normalized.embedded_terminal = {
            ...(current.embedded_terminal || { enabled: false }),
            enabled: src.enabled,
          }
        }
      }
      // `!== undefined` (not truthy) so the UI can disable retention/rotation by sending 0,
      // which the backend treats as "off" (pruneOldLogs / rotateLogFileIfNeeded early-return on <=0).
      if (cfg.log_retention_days !== undefined) normalized.log_retention_days = cfg.log_retention_days
      if (cfg.log_max_file_mb !== undefined) normalized.log_max_file_mb = cfg.log_max_file_mb
      // Security config: normalize flat security_* fields into nested security object.
      // The extension UI sends flattened fields (auto_approve_dangerous, allow_all_schemes)
      // at the top level; re-nest them under `security`, preserving the rest of the
      // current security block (deepMerge fills the partner field from current config).
      if (cfg.security && typeof cfg.security === "object") {
        normalized.security = { ...cfg.security }
      } else if (
        cfg.auto_approve_dangerous !== undefined ||
        cfg.allow_all_schemes !== undefined ||
        cfg.auto_approve_enterprise_tools !== undefined
      ) {
        const current = getConfig()
        normalized.security = { ...(current.security || {}) }
        if (cfg.auto_approve_dangerous !== undefined) {
          normalized.security.auto_approve_dangerous = !!cfg.auto_approve_dangerous
        }
        if (cfg.allow_all_schemes !== undefined) {
          normalized.security.allow_all_schemes = !!cfg.allow_all_schemes
        }
        if (cfg.auto_approve_enterprise_tools !== undefined) {
          normalized.security.auto_approve_enterprise_tools = !!cfg.auto_approve_enterprise_tools
        }
      }
      // P1-1 Trust step-up: false→true for dangerous security flags requires
      // top-level confirmation_phrase (Design A). Gate both flat and nested paths.
      // Disarm and already-true resend (handleSave snapshot) need no phrase.
      // Does not touch CU L2 / shell forceConfirm invariants (server.ts).
      let armingFlags: SecurityArmFlag[] = []
      let disarmingFlags: SecurityArmFlag[] = []
      if (normalized.security) {
        const currentSec = getConfig().security || {}
        armingFlags = findArmingSecurityFlags(
          normalized.security as Record<string, unknown>,
          currentSec as unknown as Record<string, unknown>,
        )
        disarmingFlags = findDisarmingSecurityFlags(
          normalized.security as Record<string, unknown>,
          currentSec as unknown as Record<string, unknown>,
        )
        if (armingFlags.length > 0) {
          if (!isValidSecurityArmPhrase(rest.confirmation_phrase)) {
            const reason =
              rest.confirmation_phrase == null || rest.confirmation_phrase === ""
                ? "missing_phrase"
                : "wrong_phrase"
            logger.warn("security.arm_rejected", {
              flags: armingFlags,
              reason,
              source: "ws_config_set",
            })
            return stampSettingsSaveId( { type: "error", error: securityArmRejectedError(armingFlags) })
          }
        }
      }
      // Vision config: normalize flat vision_* fields into nested vision object
      const hasLegacyVisionFields = cfg.vision_protocol !== undefined || cfg.vision_use_main_auth !== undefined || cfg.vision_reuse_main_model !== undefined || cfg.vision_enabled !== undefined || typeof cfg.vision_base_url === "string" || typeof cfg.vision_model_name === "string" || !!cfg.vision_api_key
      const hasValidVisionTimeout = typeof cfg.vision_timeout_ms === "number" && Number.isFinite(cfg.vision_timeout_ms)
      const hasValidVisionFallback = cfg.vision_fallback === "metadata" || cfg.vision_fallback === "passthrough" || cfg.vision_fallback === "error"
      if (cfg.vision) {
        normalized.vision = { ...cfg.vision }
        if (isMaskedApiKey(normalized.vision.api_key)) delete normalized.vision.api_key
      } else if (
        hasLegacyVisionFields || hasValidVisionTimeout || hasValidVisionFallback
      ) {
        // Submit only explicit fields: current vision credentials may be inherited.
        normalized.vision = {}
        if (isLlmProtocol(cfg.vision_protocol)) normalized.vision.protocol = cfg.vision_protocol
        if (typeof cfg.vision_use_main_auth === "boolean") normalized.vision.use_main_auth = cfg.vision_use_main_auth
        if (typeof cfg.vision_reuse_main_model === "boolean") normalized.vision.reuse_main_model = cfg.vision_reuse_main_model
        if (cfg.vision_enabled !== undefined) normalized.vision.enabled = !!cfg.vision_enabled
        if (cfg.vision_api_key && !isMaskedApiKey(cfg.vision_api_key)) normalized.vision.api_key = cfg.vision_api_key
        if (typeof cfg.vision_base_url === "string") normalized.vision.base_url = cfg.vision_base_url
        if (typeof cfg.vision_model_name === "string") normalized.vision.model_name = cfg.vision_model_name
        if (cfg.vision_timeout_ms !== undefined && (hasLegacyVisionFields || hasValidVisionTimeout)) {
          normalized.vision.timeout_ms = cfg.vision_timeout_ms
        }
        if (cfg.vision_fallback && (hasLegacyVisionFields || hasValidVisionFallback)) {
          normalized.vision.fallback = cfg.vision_fallback
        }
      }
      // File upload config: normalize flat file_upload_* fields into nested file_upload object
      if (cfg.file_upload) {
        normalized.file_upload = { ...cfg.file_upload }
      } else if (cfg.file_upload_max_size !== undefined || cfg.file_upload_max_tokens !== undefined || cfg.file_upload_vision !== undefined) {
        const current = getConfig()
        normalized.file_upload = { ...(current.file_upload || {}) }
        if (cfg.file_upload_max_size !== undefined) normalized.file_upload.max_file_size = cfg.file_upload_max_size
        if (cfg.file_upload_max_tokens !== undefined) normalized.file_upload.max_file_tokens = cfg.file_upload_max_tokens
        if (cfg.file_upload_vision !== undefined) normalized.file_upload.enable_vision_analysis = !!cfg.file_upload_vision
      }
      // The side panel edits this flat field. Preserve the rest of the vault
      // configuration, and treat an empty input as an explicit clear.
      if (cfg.obsidian_vault_path !== undefined) {
        if (typeof cfg.obsidian_vault_path !== "string" || cfg.obsidian_vault_path.includes("\0")) {
          return stampSettingsSaveId( { type: "error", error: "INVALID_OBSIDIAN_VAULT_PATH" })
        }
        normalized.obsidian = { ...getConfig().obsidian, vault_path: cfg.obsidian_vault_path || null }
      }
      // Thread History IA Wave B: thread_digest coverage engine (default off)
      if (cfg.thread_digest && typeof cfg.thread_digest === "object") {
        const current = getConfig()
        const cur = current.thread_digest || { enabled: false, on_idle_hours: 24, max_per_day: 20 }
        const src = cfg.thread_digest as Record<string, unknown>
        normalized.thread_digest = {
          enabled: typeof src.enabled === "boolean" ? src.enabled : !!cur.enabled,
          on_idle_hours:
            typeof src.on_idle_hours === "number" && src.on_idle_hours >= 0
              ? Math.min(720, Math.floor(src.on_idle_hours))
              : (cur.on_idle_hours ?? 24),
          max_per_day:
            typeof src.max_per_day === "number" && src.max_per_day >= 0
              ? Math.min(100, Math.floor(src.max_per_day))
              : (cur.max_per_day ?? 20),
        }
      } else if (
        cfg.thread_digest_enabled !== undefined ||
        cfg.thread_digest_on_idle_hours !== undefined ||
        cfg.thread_digest_max_per_day !== undefined
      ) {
        const current = getConfig()
        const cur = current.thread_digest || { enabled: false, on_idle_hours: 24, max_per_day: 20 }
        normalized.thread_digest = {
          enabled:
            cfg.thread_digest_enabled !== undefined
              ? !!cfg.thread_digest_enabled
              : !!cur.enabled,
          on_idle_hours:
            typeof cfg.thread_digest_on_idle_hours === "number" && cfg.thread_digest_on_idle_hours >= 0
              ? Math.min(720, Math.floor(cfg.thread_digest_on_idle_hours))
              : (cur.on_idle_hours ?? 24),
          max_per_day:
            typeof cfg.thread_digest_max_per_day === "number" && cfg.thread_digest_max_per_day >= 0
              ? Math.min(100, Math.floor(cfg.thread_digest_max_per_day))
              : (cur.max_per_day ?? 20),
        }
      }
      // ACP / coding handoff — previously dropped by this allow-list (silent no-op).
      // UI "启用 ACP" / in-panel first-start depend on these keys surviving config.set.
      // Narrow allow-list: enabled plus bounded execution capacity; never servers/policy.
      if (cfg.acp && typeof cfg.acp === "object" && !Array.isArray(cfg.acp)) {
        const src = cfg.acp as Record<string, unknown>
        const hasCapacity = Object.prototype.hasOwnProperty.call(src, "max_concurrent_sessions")
        if (hasCapacity) {
          try { validateAcpConcurrencyLimit(src.max_concurrent_sessions) }
          catch { return stampSettingsSaveId( { type: "error", error: "acp.max_concurrent_sessions must be a numeric integer from 1 through 4" }) }
        }
        if (typeof src.enabled === "boolean" || hasCapacity) {
          const current = getConfig()
          const cur = current.acp || { enabled: false, servers: {}, policy: {} }
          normalized.acp = {
            ...cur,
            ...(typeof src.enabled === "boolean" ? { enabled: src.enabled } : {}),
            ...(hasCapacity ? { max_concurrent_sessions: validateAcpConcurrencyLimit(src.max_concurrent_sessions) } : {}),
          }
        }
      }
      if (cfg.coding_handoff && typeof cfg.coding_handoff === "object" && !Array.isArray(cfg.coding_handoff)) {
        const current = getConfig()
        const cur = current.coding_handoff || {
          auto_suggest: true,
          open_local_terminal: false,
          local_terminal_app: "auto",
        }
        const src = cfg.coding_handoff as Record<string, unknown>
        // Sanitize terminal pref (ids or absolute path; reject metachar)
        let local_terminal_app = cur.local_terminal_app || "auto"
        if (typeof src.local_terminal_app === "string") {
          local_terminal_app = normalizeLocalTerminalApp(src.local_terminal_app)
        }
        normalized.coding_handoff = {
          ...cur,
          ...(typeof src.auto_suggest === "boolean" ? { auto_suggest: src.auto_suggest } : {}),
          ...(typeof src.open_local_terminal === "boolean"
            ? { open_local_terminal: src.open_local_terminal }
            : {}),
          local_terminal_app,
        }
      }
      if (normalized.llm) {
        delete normalized.llm.native_vision_detected
      }
      const currentSnapshot = getConfigSnapshot()
      if (rest.config_revision !== undefined && rest.config_revision !== currentSnapshot.revision) {
        return stampSettingsSaveId( {
          type: "config.conflict",
          config: redactConfigForWire(currentSnapshot.config),
          config_revision: currentSnapshot.revision,
        })
      }
      const correlated = typeof rest.id === "string" && /^settings-save:[A-Za-z0-9_-]{1,70}$/.test(rest.id)
        && typeof rest.config_revision === "string"
      if (normalized.llm?.base_url !== undefined && !sameModelEndpoint(currentSnapshot.config.llm.base_url, normalized.llm.base_url)
          && !normalized.llm.api_key && currentSnapshot.config.llm.api_key && rest.config_revision !== undefined) {
        return stampSettingsSaveId({ type: "error", error: NEW_ENDPOINT_KEY })
      }
      let written
      try {
        written = (correlated ? saveConfigWithReceipt : saveConfig)(normalized, {
          llmKey: Object.prototype.hasOwnProperty.call(normalized.llm ?? {}, "api_key"),
          visionKey: Object.prototype.hasOwnProperty.call(normalized.vision ?? {}, "api_key"),
        }, rest.config_revision)
      } catch (error) {
        // Older clients may omit the revision. Return the same actionable
        // response when the writer refuses to redirect a stored credential.
        if (error instanceof Error && error.message === NEW_ENDPOINT_KEY) {
          return stampSettingsSaveId({ type: "error", error: NEW_ENDPOINT_KEY })
        }
        throw error
      }
      try {
        if (armingFlags.length > 0) {
          logger.warn("security.flag_armed", {
            flags: armingFlags,
            source: "ws_phrase_confirmed",
          })
          appendCapabilityAudit({
            type: "security.flag_armed",
            at: new Date().toISOString(),
            flags: armingFlags,
            source: "ws_config_set",
          })
        }
        if (disarmingFlags.length > 0) {
          logger.info("security.flag_disarmed", {
            flags: disarmingFlags,
            source: "ws_config_set",
          })
          appendCapabilityAudit({
            type: "security.flag_disarmed",
            at: new Date().toISOString(),
            flags: disarmingFlags,
            source: "ws_config_set",
          })
        }
        const savedSnapshot = getConfigSnapshot()
        // Confirm only explicit credentials that this write actually retained.
        // A synchronous listener may have written again before this reply.
        const committedRevision = getCommittedConfigRevision(written)
        const appliedRevision = committedRevision && savedSnapshot.config === written && savedSnapshot.revision === committedRevision
          ? committedRevision : undefined
        const appliedSecretFields: string[] = []
        if (appliedRevision || (!correlated && savedSnapshot.config === written)) {
          const llmKey = normalized.llm?.api_key
          if (typeof llmKey === "string" && llmKey && llmKey === written.llm.api_key) appliedSecretFields.push("api_key")
          const visionKey = normalized.vision?.api_key
          if (typeof visionKey === "string" && !isPlaceholderVisionKey(visionKey) && visionKey === written.vision?.api_key) appliedSecretFields.push("vision_api_key")
        }
        return stampSettingsSaveId( {
          type: "config.updated",
          config: redactConfigForWire(savedSnapshot.config),
          config_revision: savedSnapshot.revision,
          ...(appliedRevision ? { config_applied_revision: appliedRevision } : {}),
          ...(appliedSecretFields.length ? { config_applied_secret_fields: appliedSecretFields } : {}),
        })
      } finally { getCommittedConfigRevision(written) }
    }

    case "config.test":
    case "settings.test": {
      const config = getConfig()
      // Extension may send llm_override for unsaved UI fields (protocol/profile/url/key).
      // Merge field-by-field: key only from override when non-masked; protocol always may override.
      const override = rest.llm_override as Record<string, unknown> | undefined
      if (override?.protocol !== undefined && !isLlmProtocol(override.protocol)) return { type: "error", error: "INVALID_LLM_PROTOCOL" }
      const hasOverrideKey = !!(override?.api_key && !isMaskedApiKey(override.api_key as string))
      // S41 multi-adv P0: empty-string override must not clobber stored URL/model
      // (Coding Plan 中继 preset sets base_url:"" intentionally).
      const nonBlank = (v: unknown, fallback: string): string => {
        const s = v == null ? "" : String(v).trim()
        return s || fallback
      }
      const base = nonBlank(override?.base_url, config.llm.base_url)
      const sameEndpoint = sameModelEndpoint(config.llm.base_url, base)
      const testConfig = {
        api_key: hasOverrideKey
          ? String(override!.api_key)
          : config.llm.api_key,
        base_url: base,
        model_name: nonBlank(override?.model_name, config.llm.model_name),
        protocol: (override?.protocol as string | undefined) ?? config.llm.protocol ?? "openai",
        client_header_profile:
          (override?.client_header_profile as string | undefined) ??
          config.llm.client_header_profile ??
          "none",
        auth_style:
          (override?.auth_style as string | undefined) ?? config.llm.auth_style ?? "auto",
        claude_code_compat_version:
          (override?.claude_code_compat_version as string | undefined) ??
          config.llm.claude_code_compat_version,
        anthropic_version:
          (override?.anthropic_version as string | undefined) ?? config.llm.anthropic_version,
        extra_headers: sameEndpoint ? config.llm.extra_headers : undefined,
      }

      if (!testConfig.api_key || testConfig.api_key === "sk-placeholder" || isMaskedApiKey(testConfig.api_key)) {
        return { type: "config.testResult", ok: false, error: "API Key 未配置" }
      }
      // LLM endpoint: allow intranet/loopback (user-configured). Still block IMDS.
      if (testConfig.base_url) {
        const { assertLlmEndpointAllowedAsync } = await import("../../security")
        const blocked = await assertLlmEndpointAllowedAsync(String(testConfig.base_url))
        if (blocked) {
          return { type: "config.testResult", ok: false, error: blocked }
        }
      }
      if (!sameEndpoint && !hasOverrideKey) return { type: "config.testResult", ok: false, error: NEW_ENDPOINT_KEY }
      const probe = await probeLlmConnection(testConfig)
      if (probe.ok) {
        const nativeVision = await probeNativeVision(testConfig)
        if (nativeVision !== null) rememberNativeVisionProbe(testConfig.base_url, testConfig.model_name, nativeVision, testConfig.protocol)
        const overrideMode = override?.native_vision
        const nativeMode = overrideMode === "auto" || overrideMode === "on" || overrideMode === "off"
          ? overrideMode : config.llm.native_vision
        const useMainVision = resolveNativeVision({ protocol: testConfig.protocol, baseUrl: testConfig.base_url, modelName: testConfig.model_name, mode: nativeMode })
        const visionFallback = rest.test_vision_fallback === true && config.vision?.enabled && (!useMainVision || config.vision.reuse_main_model === false)
          ? await testVision(config.vision)
          : undefined
        return {
          type: "config.testResult",
          ok: true,
          message: probe.message,
          native_vision: nativeVision,
          // Echo the tested key so the panel can cache the probe bit under
          // {base_url, model_name} — its preflight/destHost then route exactly
          // like the companion probe cache (panel M1).
          base_url: testConfig.base_url,
          model_name: testConfig.model_name,
          protocol: testConfig.protocol,
          ...(visionFallback ? { vision_fallback: visionFallback } : {}),
        }
      }
      return { type: "config.testResult", ok: false, error: probe.error || "连接失败" }
    }

    case "config.testVision": {
      const config = getConfig()
      if (!config.vision?.enabled) {
        return { type: "config.testVisionResult", ok: false, error: "Vision not enabled" }
      }
      return { type: "config.testVisionResult", ...await testVision(visionConfigForAnalyze(config.llm, config.vision) as VisionConfig) }
    }

    case "settings.get": {
      const config = getConfig()
      return {
        type: "settings.result",
        settings: {
          api_key: config.llm.api_key ? "***" : "",
          base_url: config.llm.base_url,
          model_name: config.llm.model_name,
          temperature: config.llm.temperature,
          context_window: config.llm.context_window,
          reasoning_effort: isReasoningEffort(config.llm.reasoning_effort) ? config.llm.reasoning_effort : "medium",
          auxiliary_reasoning_effort: config.llm.auxiliary_reasoning_effort === "none" ? "none" : "low",
          context_compaction: config.llm.context_compaction ?? "auto",
          context_compaction_m2: config.llm.context_compaction_m2 !== false,
          protocol: config.llm.protocol ?? "openai",
          client_header_profile: config.llm.client_header_profile ?? "none",
          auth_style: config.llm.auth_style ?? "auto",
        },
      }
    }
    case "settings.set": {
      const cfg = rest.settings || {}
      if (cfg.protocol !== undefined && !isLlmProtocol(cfg.protocol)) return { type: "error", error: "INVALID_LLM_PROTOCOL" }
      // Reject prototype pollution keys (P0)
      if (hasPrototypePollutionKey(cfg)) {
        return { type: "error", error: "Invalid config keys detected" }
      }
      if (Object.prototype.hasOwnProperty.call(cfg, "reasoning_effort") && !isReasoningEffort(cfg.reasoning_effort)) return { type: "error", error: "INVALID_REASONING_EFFORT" }
      if (cfg.auxiliary_reasoning_effort !== undefined && cfg.auxiliary_reasoning_effort !== "none" && cfg.auxiliary_reasoning_effort !== "low") return { type: "error", error: "INVALID_AUXILIARY_REASONING_EFFORT" }
      const normalized: any = { llm: {} }
      if (cfg.api_key && !isMaskedApiKey(cfg.api_key)) normalized.llm.api_key = cfg.api_key
      if (cfg.base_url) normalized.llm.base_url = cfg.base_url
      if (cfg.model_name) normalized.llm.model_name = cfg.model_name
      if (cfg.temperature !== undefined) normalized.llm.temperature = cfg.temperature
      if (cfg.reasoning_effort !== undefined) normalized.llm.reasoning_effort = cfg.reasoning_effort
      if (cfg.context_window !== undefined) normalized.llm.context_window = cfg.context_window
      if (
        cfg.context_compaction === "auto" ||
        cfg.context_compaction === "prompt" ||
        cfg.context_compaction === "off"
      ) {
        normalized.llm.context_compaction = cfg.context_compaction
      }
      if (typeof cfg.context_compaction_m2 === "boolean") {
        normalized.llm.context_compaction_m2 = cfg.context_compaction_m2
      }
      if (isLlmProtocol(cfg.protocol)) {
        normalized.llm.protocol = cfg.protocol
      }
      if (cfg.client_header_profile === "none" || cfg.client_header_profile === "claude_code_compat") {
        normalized.llm.client_header_profile = cfg.client_header_profile
      }
      if (cfg.auth_style === "auto" || cfg.auth_style === "bearer" || cfg.auth_style === "x-api-key") {
        normalized.llm.auth_style = cfg.auth_style
      }

      // Validate temperature
      if (normalized.llm.temperature !== undefined) {
        const t = parseFloat(normalized.llm.temperature)
        if (isNaN(t) || t < 0 || t > 2) {
          return { type: "error", error: "temperature 应为 0.0 - 2.0 之间的数字" }
        }
      }
      // Validate context_window
      if (normalized.llm.context_window !== undefined) {
        const cw = parseInt(normalized.llm.context_window, 10)
        if (isNaN(cw) || cw < 1000 || cw > 10000000) {
          return { type: "error", error: "context_window 应为 1000 - 10000000 之间的整数" }
        }
      }
      // Validate base_url
      if (normalized.llm.base_url) {
        try { new URL(normalized.llm.base_url) } catch {
          return { type: "error", error: "无效的 base_url" }
        }
      }

      let updated
      try {
        updated = saveConfig(normalized, {
          llmKey: Object.prototype.hasOwnProperty.call(normalized.llm ?? {}, "api_key"),
        })
      } catch (error) {
        if (error instanceof Error && error.message === NEW_ENDPOINT_KEY) return { type: "error", error: NEW_ENDPOINT_KEY }
        throw error
      }
      return {
        type: "settings.saved",
        settings: {
          api_key: updated.llm.api_key ? "***" : "",
          base_url: updated.llm.base_url,
          model_name: updated.llm.model_name,
          temperature: updated.llm.temperature,
          context_window: updated.llm.context_window,
          reasoning_effort: isReasoningEffort(updated.llm.reasoning_effort) ? updated.llm.reasoning_effort : "medium",
          auxiliary_reasoning_effort: updated.llm.auxiliary_reasoning_effort === "none" ? "none" : "low",
          context_compaction: updated.llm.context_compaction ?? "auto",
          context_compaction_m2: updated.llm.context_compaction_m2 !== false,
        },
      }
    }

    default:
      return null
  }
}
