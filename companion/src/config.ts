import { isSttModelId, type SttModelId } from "./voice/local-stt-models"
import { llmProtocol, NEW_ENDPOINT_KEY, sameModelEndpoint, type LlmProtocol } from "./llm/protocol"
import type { QwenVlVariant } from "./computer/qwen-vl-catalog"
// Companion configuration management

import { isPrototypePollutionKey } from "./security/object-keys"
import * as fs from "fs"
import * as path from "path"
import * as os from "os"
import { randomUUID } from "crypto"
import { EventEmitter } from "events"
import { isDeepStrictEqual } from "node:util"
import { getBuiltinSkillsSrc } from "./paths"
import { atomicWriteJSON } from "./io"
import { DEFAULT_LOG_MAX_FILE_MB, DEFAULT_LOG_RETENTION_DAYS, pruneOldLogs } from "./log-rotation"
import { validateWildcardPattern } from "./security/domain-patterns"
import type { McpConfig, McpServerConfig } from "./mcp/types"
import { defaultFilesystemServerConfig } from "./mcp/filesystem-home"
import { sanitizeAppEntries, type AppsConfig } from "./apps/types"
import type { ObsidianExportConfig } from "./threads/markdown-export"
import { endpointsMatch, isPlaceholderVisionKey, resolveInheritedVisionApiKey } from "./llm/vision-reuse-inherit"
import { effectiveReasoningEffort, isReasoningEffort } from "./llm/reasoning-effort"
import { isChatOutputLimit, normalizeSavedChatOutputLimit } from "./llm/output-budget"
import { DEFAULT_UPLOAD_MIMES } from "./file-formats"
import { enterConfigWrite, invalidateShellReadiness, leaveConfigWrite, noteShellReady, projectShellOnto } from "./capability/shell-projection"
import { defaultVoiceExternal, type VoiceExternalConfig } from "./voice/external-asr-config"
import type { MeetingAsrConfig } from "./voice/external-asr-meeting"
import { normalizeConversationFontSize, type ConversationFontSize } from "./conversation-font"

export const configEvents = new EventEmitter()
export const CONFIG_CHANGE_EVENT = "config.change"

export const DATA_DIR = process.env.CMSPARK_DATA_DIR || path.join(os.homedir(), ".cmspark-agent")

export interface SecurityConfig {
  safety_skills_enabled: string[]
  auto_confirm_same_thread: boolean
  confirmation_timeout_seconds: number
  /**
   * When true, ALL dangerous tool calls (evaluate, osascript_eval, navigate to
   * untrusted domain, etc.) are auto-approved without showing the confirmation
   * dialog. Intended for long-running unattended agents only — bypasses the
   * primary human-in-the-loop safety gate. Defaults to false.
   */
  auto_approve_dangerous: boolean
  /**
   * GOD-MODE. When true, bypasses Layer 1 FULLY and Layer 2 PARTIALLY:
   *   - Layer 1 (scheme hard-block): non-http(s) schemes (javascript:, data:,
   *     about:, chrome:, blob:) are permitted for navigate / create_tab /
   *     set_tab_url. file: is separately path-caged + L2 unless this flag
   *     is on (Fully bypassed).
   *   - Layer 2 (confirmation gate): evaluate / osascript_eval / untrusted-
   *     domain navigation skip the human-in-the-loop dialog — EXCEPT the
   *     never-auto CRITICAL_API_GATE subset (exfil + sandbox-escape APIs:
   *     fetch / eval / Function / ...). Alone (this flag only), analyze_image
   *     IMAGE_FETCH still requires confirmation. **Three-flag full-autonomy
   *     cruise** (dangerous + enterprise + allow_all_schemes) = risk accepted:
   *     waives image-fetch confirm and allows file:// image pull; still hard-
   *     blocks suspected SSRF (cloud metadata / javascript:).
   * Strictly stronger than auto_approve_dangerous for navigation schemes.
   * Defaults to false. Enabling is intended for fully-trusted, user-supervised
   * power workflows.
   */
  allow_all_schemes: boolean
  /**
   * Plan B: skip interactive L2 for shell_exec / netsec_port_scan only after
   * module + allowlist/task-auth (or shell policy) scope passes. Does NOT skip
   * spawn_worker, host_computer critical, MCP critical, or evaluate critical APIs.
   * Default false.
   */
  /** Plan B — optional for deepMerge; default false in DEFAULT_CONFIG. */
  auto_approve_enterprise_tools?: boolean
  /**
   * #328 execution contract 护栏 shadow spike（T3 研究票）。默认 false。
   * true = 向模型 offer execution_contract_propose（登记≠授权），shell_exec
   * 执行后由确定性 checker 比对，不一致只写 capability-audit.jsonl
   * （execution_contract.shadow，含 would_stop）。SHADOW = log-only：
   * 不 STOP_THREAD、不减少任何确认、不影响 L2。不是 cruise 三 bool 之一，
   * 不在 security-arm 步进清单（该旗只加观测，不放松任何门）。
   */
  execution_contract_shadow?: boolean
  /**
   * Basenames (no extension, lowercased) of the companion's OWN UI host
   * processes — the browser that renders the sidepanel, plus the packaged
   * companion binary. The Swift tray overlay is **not** on this list (S23:
   * process-level continue would skip re-L2 when CU yields to the overlay;
   * window-rect hit-test hard-rejects clicks on companion UI instead). When the computer-use
   * FOREGROUND-YIELD detector finds the foreground was taken over by one of
   * these (the user just clicked "Allow" in the sidepanel, so the browser
   * briefly became frontmost), the executor silently re-raises the target
   * window and continues instead of pausing for a redundant re-L2. Matching is
   * by basename only (multiple Chrome windows share one exe), so this is a UX
   * heuristic, NOT a security boundary — the initial task L2 still gates every
   * task. Defaults cover the browsers CMspark supports plus the packaged agent
   * exe. Overlay/tray clicks are denied by companion-ui rects, not this list.
   */
  companion_ui_exe_basenames: string[]
}

export interface VisionConfig extends Pick<LlmConfig, "protocol" | "auth_style" | "client_header_profile" | "claude_code_compat_version" | "extra_headers" | "anthropic_version"> {
  /** Missing preserves the legacy main-model preference while vision is enabled. */
  reuse_main_model?: boolean
  use_main_auth?: boolean
  enabled: boolean
  base_url: string
  api_key: string
  model_name: string
  timeout_ms: number
  max_tokens: number
  fallback: "metadata" | "passthrough" | "error"
  prompt?: string
  cache_ttl_seconds: number
}

export interface FileUploadConfig {
  max_file_size: number
  allowed_types: string[]
  max_embedded_images: number
  enable_vision_analysis: boolean
  max_file_tokens: number
}

export interface ComputerConfig {
  /** A10 global switch — default false. Coordinate tools fail-closed when off. */
  coordinateEnabled: boolean
  /** Per-task action budget ceiling override (default 15, max 30). */
  budget?: number
  /**
   * WP5 模型下载镜像主机（https only，仅 origin 生效——镜像可配主机、哈希不可配，
   * W3 §5.2）。缺省 = manifest 占位主机（owner 定 host 前默认禁网）。
   */
  modelMirror?: string
  /** WP5 模型目录磁盘预算（MB，默认 2048；下载前检查，防塞盘 DoS）。 */
  modelDiskBudgetMB?: number
  /**
   * WP5-I4 实验层用户开关（默认 false）。true = 允许 admission 组装 locator
   * （还需 license 已接受 + 未熔断 + 磁盘复验通过）。开启走生物识别门
   * （D2，apps coordinateAllowed 先例）；手改 config.json = 显式 owner
   * opt-in（ADR-010，同 coordinateEnabled 先例），启动期打醒目 loud log（P9）。
   */
  modelEnabled?: boolean
  /** WP5-I4 许可证接受时间戳（ISO 字符串；license_response accepted:true 写入）。 */
  modelLicenseAcceptedAt?: string
  /**
   * WP5-I4 许可证接受时 LICENSE_DOOR_TEXT 的 sha256 前 12 位（P1：接受记录
   * 绑定文本版本——条款文本漂移（哈希不符）→ enable/admission 重新弹门）。
   */
  modelLicenseAcceptedTextHash?: string
  /**
   * WP5-I4 许可证已拒绝（默认 false）。true → set_enabled(true) 恒返
   * LICENSE_DECLINED（跳过；设置页可 reset_decline 复位）。
   */
  modelLicenseDeclined?: boolean
  /**
   * 实验层模型变体（Qwen3-VL）。默认 "2b"；可选 "4b" | "8b"。
   * 设置页可切换（computer.model.set_variant）；旧 hybrid/int8 启动时迁为 2b。
   */
  modelVariant?: QwenVlVariant | "hybrid" | "int8"
  /**
   * 模型下载源。auto=连通性探测（大陆常落 ModelScope）；
   * huggingface / hf-mirror / modelscope 为显式选择。
   */
  modelDownloadSource?: "auto" | "huggingface" | "hf-mirror" | "modelscope"
  /**
   * Absolute directory for model weights (contains qwen3-vl-2b/ …).
   * Default: ~/.cmspark-agent/models. User-selectable via Settings.
   */
  modelRootDir?: string
  /**
   * Python 使用方式：
   * - isolated（默认）：CMspark 独立虚拟环境 ~/.cmspark-agent/python-env
   * - system：本机全局 / 用户指定的 Python
   */
  pythonMode?: "isolated" | "system"
  /** mode=system 时可选的绝对 python 路径 */
  pythonPath?: string
  /** 若本机有 uv，创建/安装独立环境时优先使用（默认 true） */
  pythonPreferUv?: boolean
}

/**
 * Path B local STT (ADR-023) — Companion owns engine + active model + whisper disk budget.
 * Separate from computer.model* (Qwen); default engine is browser (no auto-download).
 */
export interface VoiceConfig {
  /**
   * Default browser. Companion SoT (ADR-023 L1). #259: "system" = Windows
   * SAPI fallback (win32 only; non-win32 configs fail-close to browser at load).
   */
  sttEngine: "browser" | "local" | "system" | "external"
  /** Chat-only external transcription. Absent on old files until load fills it. */
  external?: VoiceExternalConfig
  /** Independent transcription of imported meeting recordings. */
  meetingAsr?: MeetingAsrConfig
  /** Active model when engine=local; may be set only if ready (handlers enforce). */
  localModelId: SttModelId
  /** Whisper family disk budget MB (default 4096; scoped to whisper root only). */
  modelDiskBudgetMB: number
  /** Optional override root; default DATA_DIR/models/whisper. */
  modelRootDir?: string
  /**
   * engine=local 但活动模型未就绪时，本次听写自动改用浏览器引擎并显示横幅
   * （per-session，不写 sttEngine；ADR-023 非静默回退）。默认 true。
   */
  autoFallbackToBrowser?: boolean
  /**
   * 模型下载源（HF 镜像）。""/缺省 = 按清单 URL 原样下载；否则须为合法
   * https 源，仅重写 huggingface.co 主机（sha256/size 校验不变）。
   * 环境变量 CMSPARK_HF_ENDPOINT 优先于此字段（getEnvApiKey 先例）。
   */
  modelDownloadEndpoint?: string
  /**
   * Older builds wrote the previous localModelId here when they replaced it.
   * get_state, download completion, and set_engine no longer write it back
   * (#884). set_active clears it, as does deleting this model. It is not
   * consent to replace small, medium, or large-v3-turbo.
   */
  localModelAutoCorrectedFrom?: SttModelId
  /** #258 postprocess (all default off). */
  postprocessFillers?: boolean
  postprocessLowercase?: boolean
  postprocessStripPunct?: boolean
  postprocessMap?: Array<[string, string]>
  /** #258 load model at companion start (default off). */
  modelPrewarm?: boolean
}

export type { LlmProtocol } from "./llm/protocol"

/**
 * Auth header style. "auto" (default) → OpenAI: Bearer, Anthropic: x-api-key, Gemini: x-goog-api-key.
 * Override only when a gateway documents otherwise.
 */
export type LlmAuthStyle = "auto" | "bearer" | "x-api-key"

/**
 * Client identity header profile for third-party Coding Plan gateways.
 * Default "none". "claude_code_compat" injects documented gateway-compat headers
 * (UA / x-app). NEVER allowed on first-party Anthropic hosts (L7).
 */
export type LlmClientHeaderProfile = "none" | "claude_code_compat"

/** Runtime context budget mode (settings-thread-compact). Default auto when dual-truth chip ships. */
export type ContextCompactionMode = "auto" | "prompt" | "off"

export interface LlmConfig {
  /** User preference; actual wire support depends on model and endpoint. */
  reasoning_effort?: import("./llm/reasoning-effort").ReasoningEffort
  /**
   * Minutes, ASR correction, summaries and other one-shot tasks. Independent of
   * the chat effort. Absent means low; none disables thinking when the model allows it.
   */
  auxiliary_reasoning_effort?: "none" | "low"
  base_url: string
  api_key: string
  model_name: string
  temperature: number
  context_window: number
  /**
   * Chat output cap (Anthropic always sends; OpenAI when streamChat passes it).
   * Zero or unset selects the model-aware chat default. Positive values
   * bound one response within the effective model and context limits.
   * Vision calls have their own cap.
   */
  max_tokens?: number
  /**
   * Request-path context budget: auto=compact when over budget; prompt=warn only (no drop);
   * off=never compact. Omitted on disk → deepMerge fills "auto".
   */
  context_compaction?: ContextCompactionMode
  /**
   * M2: after M1 head-drop, optionally LLM-summarize dropped region (redacted).
   * Default false until stable. Request-only; never writes summary into disk messages.
   */
  context_compaction_m2?: boolean
  /**
   * Wire protocol; default "openai".
   * Omitted on disk → deepMerge fills default (legacy configs unchanged).
   */
  protocol?: LlmProtocol
  /**
   * Auth: "auto" (default) → OpenAI: Bearer, Anthropic: x-api-key, Gemini: x-goog-api-key.
   * Override only if a gateway documents otherwise.
   */
  auth_style?: LlmAuthStyle
  /**
   * default "none".
   * "claude_code_compat" = inject documented gateway-compat headers
   * (UA / x-app / optional anthropic-beta). NEVER on first-party Anthropic hosts.
   */
  client_header_profile?: LlmClientHeaderProfile
  /** Pin for UA string under claude_code_compat; default "2.1.220". */
  claude_code_compat_version?: string
  /** Allowlisted extra headers only; values never logged. */
  extra_headers?: Record<string, string>
  /** Anthropic API version header; default "2023-06-01". */
  anthropic_version?: string
  /**
   * Whether the main chat model should consume images natively.
   * auto (default) = name heuristic + last config.test probe.
   */
  native_vision?: "auto" | "on" | "off"
  /** Last image-probe result from config.test. Cleared when url/model changes. */
  native_vision_detected?: boolean
}

/**
 * Thread digest coverage engine (Thread History IA Wave B).
 * Default off — user must opt in. UI: Settings → 会话索引.
 */
export interface ThreadDigestConfig {
  /** When true, opening the thread list may lazily extract digests (capped). */
  enabled: boolean
  /** Only consider threads whose updated_at is older than this many hours (default 24). */
  on_idle_hours?: number
  /** Max auto/lazy extracts per calendar day (default 20). */
  max_per_day?: number
}

export interface CompanionConfig {
  port: number
  llm: LlmConfig
  model_center?: import("./model-profiles").ModelCenterConfig
  vision?: VisionConfig
  trusted_domains: string[]
  /**
   * Domains (with wildcard support, same matcher as trusted_domains) for which
   * high-risk tool confirmations are skipped. Distinct from trusted_domains,
   * which gates cookie/data access only — auto_approved_domains governs tool
   * execution confirmations (evaluate, navigate, etc.).
   */
  auto_approved_domains: string[]
  history_retention_days: number
  log_retention_days: number
  log_max_file_mb: number
  security: SecurityConfig
  file_upload?: FileUploadConfig
  mcp?: McpConfig
  apps?: AppsConfig
  /**
   * ACP coding-agent client (ADR-025 / 编程接力 Phase B).
   * Default enabled=false. See docs/adr/025-acp-coding-agent-client.md.
   */
  acp?: import("./acp/types").AcpConfig
  /** Phase A 编程接力 UI prefs (auto suggest offer, etc.). */
  coding_handoff?: {
    auto_suggest?: boolean
    /**
     * Mode C: after ACP/CLI session starts, also open host Terminal with
     * interactive agent (default false). Dual process — not same session.
     */
    open_local_terminal?: boolean
    /**
     * Which host terminal to open for Mode C.
     * - `auto` (default): macOS Terminal.app; Linux $TERMINAL / common;
     *   Windows `start` + PowerShell (then real Windows Terminal PE if present)
     * - Known: Terminal | iTerm | Warp | Alacritty | Kitty | Ghostty | wt | cmd
     * - Or absolute path to .app / binary
     */
    local_terminal_app?: string
  }
  /**
   * Coordinate computer-use (A10 default-deny). coordinateEnabled is the
   * GLOBAL kill-switch for host_computer: default false; enabling goes through
   * the biometric gate (computer/handlers.ts) — a hand-edited config.json is
   * treated as explicit owner opt-in (ADR-010), same as god-mode.
   */
  computer?: ComputerConfig
  /**
   * Path B local STT (ADR-023). Omitted on disk → deepMerge fills defaults
   * (sttEngine=browser, localModelId=medium, modelDiskBudgetMB=4096).
   */
  voice?: VoiceConfig
  obsidian?: ObsidianExportConfig
  /**
   * User-picked project root. Omitted/null selects the built-in ~/CMspark-project.
   * Writes go only through the native-picker project_directory handlers; generic
   * config.set deliberately does not allow this field.
   */
  project_directory?: { default_root?: string | null }
  /** Session index / digest lazy extract (Wave B). Default enabled=false. */
  thread_digest?: ThreadDigestConfig
  /**
   * #502 B archive tier. Default false: the durable thread JSON keeps tool rows
   * as stubs (tool name + success + payload length/fingerprint) instead of the
   * full params/result bodies. true restores the #255 behaviour (read-tier keeps
   * its gated release). Sensitive classes (cookies / shell / host_* / osascript /
   * MCP secrets) fold in BOTH modes — this switch never relaxes redaction.
   * Omitted on disk → deepMerge leaves it undefined = off (fail-closed).
   *
   * SCOPE (deliberate, #502 B): this key governs threads/*.json ONLY. It does NOT
   * touch history.db (`history.query` / the 操作历史 panel; 30-day retention,
   * redacted by security/redact-rules.ts) nor logs/companion-*.log. Those sinks
   * are tracked separately and keep their own redaction.
   *
   * Non-retroactive: turning it on restores nothing already compacted on disk.
   */
  persist_full_tool_history?: boolean
  /**
   * Outbound MCP (ADR-022) packaging. When require_grant is true, loopback
   * HTTP invoke/disclosure accept only CMSPARK_OUTBOUND_GRANT (cmg_…) tokens —
   * never Extension ws_secret (L4+ dual-review lock).
   */
  outbound_mcp?: {
    /**
     * When true, loopback invoke/disclosure accept only CMSPARK_OUTBOUND_GRANT.
     * Default true (MCPO-01 / ADR-022 L4) — Extension ws_secret is not a deputy.
     * Set false only for local dual-entry debugging.
     */
    require_grant?: boolean
  }
  /**
   * Distribution channel: community (CWS-friendly) vs enterprise (local install modules).
   * Companion is source of truth — extension cannot forge enterprise alone.
   */
  capability_profile?: "community" | "enterprise"
  /**
   * Enterprise capability modules (opt-in). Shell/NetSec default enabled=false.
   * See docs/superpowers/specs/2026-07-26-mission-pack-enterprise-design.md
   */
  modules?: Record<
    string,
    {
      available: boolean
      enabled: boolean
      enabled_at?: string | null
      enabled_by?: string | null
      policy?: string
      target_allowlist?: string[]
      require_task_auth?: boolean
      allowlist_commands?: string[]
    }
  >
  /**
   * OS summoner overlay (macOS spike, S11). No default hotkey — first overlay
   * open prompts a picker. Persist a canonical combo (`ctrl+alt+space`).
   * Omitted / empty = unset (tray menu still opens the overlay).
   */
  /**
   * #432 embedded PTY. Default enabled=false. Opening still requires
   * user_gesture + L2; cruise/unattended never skip that gate.
   */
  embedded_terminal?: {
    enabled?: boolean
  }
  summoner?: {
    hotkey?: string
    /** Minutes of overlay idle before the next open starts a new thread. 0=always new, -1=always resume. Default 10. */
    resume_idle_minutes?: number
    /** When true, attach CTA activates Chrome. Default false = silent background launch. */
    chrome_foreground?: boolean
    last_activity_at?: number
    last_thread_id?: string
    /** Lockstep with chrome-extension SendShortcut (Enter | Cmd+Enter | Ctrl+Enter). */
    send_shortcut?: "Enter" | "Cmd+Enter" | "Ctrl+Enter"
    /** Conversation-only typography shared by every Surface. Missing/invalid legacy values render as standard. */
    conversation_font_size?: ConversationFontSize
  }
}

function getEnvApiKey(protocol?: LlmProtocol): string {
  if (protocol === "openai-responses" || protocol === "gemini") return ""
  return process.env.DEEPSEEK_API_KEY || ""
}

export function getModelProfileRuntimeKey(storedKey: string, protocol?: LlmProtocol): string {
  return storedKey || getEnvApiKey(protocol)
}

export function createTextModelConfig(provider: Pick<LlmConfig, "protocol" | "base_url" | "model_name" | "api_key">): LlmConfig {
  return { ...defaultConfig.llm, ...provider }
}

/** Factory default: Agent working budget. Auto-compact triggers later; fill the model's real window. */
export const CONTEXT_WINDOW_DEFAULT = 512000
export { CONTEXT_WINDOW_TINY, CONTEXT_WINDOW_FLOOR, effectiveContextWindow } from "./llm/chat-output-policy"

export const DEFAULT_VISION_MAX_TOKENS = 1024

const defaultConfig: CompanionConfig = {
  port: 23401,
  llm: {
    base_url: "https://api.deepseek.com/v1",
    // The factory template is written to disk. Resolve environment keys only
    // when loading runtime config, never into this persistent default.
    api_key: "",
    model_name: "deepseek-v4-flash",
    temperature: 0.7,
    reasoning_effort: "medium",
    // Factory default 512k is an Agent working budget; auto-compact triggers later; fill the model's real window.
    context_window: CONTEXT_WINDOW_DEFAULT,
    // Model-aware automatic chat output budget.
    max_tokens: 0,
    context_compaction: "auto",
    // M2 on by default under auto; still fails closed to M1 omit if summary fails.
    context_compaction_m2: true,
    // Anthropic protocol P0 defaults (omit on disk → these values via deepMerge)
    protocol: "openai",
    auth_style: "auto",
    client_header_profile: "none",
    claude_code_compat_version: "2.1.220",
    anthropic_version: "2023-06-01",
    native_vision: "auto",
  },
  vision: {
    enabled: false,
    base_url: "http://localhost:11434/v1",
    api_key: "ollama",
    model_name: "llava:7b",
    timeout_ms: 30000,
    max_tokens: DEFAULT_VISION_MAX_TOKENS,
    fallback: "metadata",
    cache_ttl_seconds: 300,
  },
  trusted_domains: [],
  auto_approved_domains: [],
  history_retention_days: 30,
  log_retention_days: DEFAULT_LOG_RETENTION_DAYS,
  log_max_file_mb: DEFAULT_LOG_MAX_FILE_MB,
  thread_digest: {
    enabled: false,
    on_idle_hours: 24,
    max_per_day: 20,
  },
  // #502 B: archive tier — stubs by default. See CompanionConfig docs above.
  persist_full_tool_history: false,
  capability_profile: "community",
  outbound_mcp: {
    require_grant: true,
  },
  modules: {
    appsec: {
      available: true,
      enabled: false,
      enabled_at: null,
      enabled_by: null,
    },
    "devsec-workspace": {
      available: true,
      enabled: false,
      enabled_at: null,
      enabled_by: null,
    },
    shell: {
      available: true,
      enabled: false,
      enabled_at: null,
      enabled_by: null,
      policy: "confirm_per_command",
      allowlist_commands: [],
    },
    netsec: {
      available: true,
      enabled: false,
      enabled_at: null,
      enabled_by: null,
      target_allowlist: [],
      require_task_auth: true,
    },
  },
  security: {
    safety_skills_enabled: ["prompt-injection-defense", "jailbreak-detection", "instruction-hierarchy"],
    auto_confirm_same_thread: false,
    confirmation_timeout_seconds: 45,
    auto_approve_dangerous: false,
    allow_all_schemes: false,
    auto_approve_enterprise_tools: false,
    // #328: execution contract shadow spike — default off (log-only when on).
    execution_contract_shadow: false,
    // UX-spike 2026-07-23: browsers that host the side panel + the agent exe.
    // Lowercased basenames (no .exe) for Windows ProcessName matching.
    // macOS also matches via isCompanionUiOwner() against bundle ids
    // (com.google.Chrome etc.) — do not require the user to keep the target
    // app frontmost while authorizing in Chrome.
    companion_ui_exe_basenames: [
      "chrome", "msedge", "msedge_proxy", "firefox", "brave", "arc", "opera", "cmspark-agent",
      // macOS bundle-id last segments / full ids also accepted by isCompanionUiOwner
      "com.google.chrome", "com.microsoft.edgemac", "org.mozilla.firefox",
      "company.thebrowser.browser", "com.brave.browser",
    ],
  },
  file_upload: {
    max_file_size: 10 * 1024 * 1024,
    allowed_types: [...DEFAULT_UPLOAD_MIMES],
    max_embedded_images: 20,
    enable_vision_analysis: true,
    max_file_tokens: 50000,
  },
  // Ship official filesystem MCP with home as the default allow-dir.
  // ensureFilesystemAllowlist still injects home if a hand-edited entry omits dirs.
  // Dynamic allow-dir expand (L2) can add home *or outside-home* dirs after user confirm
  // (volume roots / system / credential paths stay hard-refused).
  mcp: {
    enabled: true,
    servers: {
      filesystem: defaultFilesystemServerConfig(),
    },
  },
  apps: {
    enabled: true,
    entries: {},
  },
  acp: {
    max_concurrent_sessions: 1,
    enabled: false,
    servers: {},
    policy: {
      require_workspace: true,
      force_confirm_session_start: true,
      default_profile: "review_readonly",
    },
  },
  coding_handoff: {
    auto_suggest: true,
    open_local_terminal: false,
    local_terminal_app: "auto",
  },
  embedded_terminal: {
    enabled: false,
  },
  summoner: {
    conversation_font_size: "standard",
  },
  computer: {
    coordinateEnabled: false,
    // WP5-I4 实验层默认形：开关默认关、许可证未拒绝、变体默认 hybrid。
    modelEnabled: false,
    modelLicenseDeclined: false,
    modelVariant: "hybrid",
  },
  // Path B M0 — voice defaults (ADR-023 L1/L13; no auto-download)
  voice: {
    sttEngine: "browser",
    localModelId: "medium",
    modelDiskBudgetMB: 4096,
    autoFallbackToBrowser: true,
    modelDownloadEndpoint: "",
  },
  obsidian: {
    name_template: "{{date}} {{first_user_line}}",
    default_frontmatter: { tags: ["cmspark"] },
    vault_path: null,
  },
}

let cachedConfig: CompanionConfig | null = null
// Stored credentials are tracked separately from runtime environment fallbacks.
// Equality to the current environment value cannot establish provenance.
let storedLlmKey = ""
let storedVisionKey = ""
let visionUsesLlm = false
/** mtimeMs of config.json when cache was loaded — hand-edits invalidate cache */
let cachedConfigMtimeMs: number | null = null
// This token detects changes observed by this process. It is not a filesystem
// lock and cannot certify concurrent edits made by a non-cooperating process.
let configRevisionEpoch = randomUUID()
let configRevisionSequence = 0
// Process-local, in-memory evidence only; never serialized or logged. The
// baseline catches observable in-place mutation, including a transient value
// seen by a snapshot consumer before a listener restores the original object.
type CommittedConfigEvidence = { revision: string; baseline: CompanionConfig | null; tainted: boolean }
const committedConfigRevisions = new WeakMap<CompanionConfig, CommittedConfigEvidence>()
function observeCommittedConfig(config: CompanionConfig): void {
  const evidence = committedConfigRevisions.get(config)
  if (!evidence || evidence.tainted || !evidence.baseline) return
  try {
    if (isDeepStrictEqual(evidence.baseline, config)) return
  } catch { /* A comparison failure is not proof. */ }
  evidence.tainted = true
  evidence.baseline = null
}

/** Process-local evidence only; not a filesystem lock or a cross-process CAS.
 * The caller must consume the proof in a finally block after every peek. */
export function peekCommittedConfigRevision(written: CompanionConfig): string | undefined {
  observeCommittedConfig(written)
  const evidence = committedConfigRevisions.get(written)
  return evidence && !evidence.tainted ? evidence.revision : undefined
}

/** Consume the short-lived proof, including when inspection throws. */
export function getCommittedConfigRevision(written: CompanionConfig): string | undefined {
  try { return peekCommittedConfigRevision(written) }
  finally { committedConfigRevisions.delete(written) }
}

function advanceConfigRevision(): void {
  if (configRevisionSequence >= Number.MAX_SAFE_INTEGER) {
    configRevisionEpoch = randomUUID()
    configRevisionSequence = 0
  } else {
    configRevisionSequence += 1
  }
}

/** Opaque, process-scoped token; a restart intentionally invalidates old tokens. */
export function getConfigRevision(): string {
  return getConfigSnapshot().revision
}

/** Pair the snapshot and token after one cache refresh within this process. */
export function getConfigSnapshot(): { config: CompanionConfig; revision: string } {
  const config = getConfig()
  observeCommittedConfig(config)
  return { config, revision: `${configRevisionEpoch}:${configRevisionSequence}` }
}

/** Clear the in-memory config cache. Intended for tests only. */
export function clearConfigCache(): void {
  advanceConfigRevision()
  cachedConfig = null
  cachedConfigMtimeMs = null
  invalidateShellReadiness()
  storedLlmKey = ""
  storedVisionKey = ""
  visionUsesLlm = false
}

function refreshRuntimeCredentials(config: CompanionConfig): void {
  config.llm.api_key = storedLlmKey || getEnvApiKey(config.llm.protocol)
  if (config.vision && visionUsesLlm) {
    config.vision.api_key = resolveInheritedVisionApiKey({
      llmBaseUrl: config.llm.base_url, llmModelName: config.llm.model_name,
      llmApiKey: config.llm.api_key, llmProtocol: config.llm.protocol,
      visionBaseUrl: config.vision.base_url, visionModelName: config.vision.model_name,
      visionApiKey: storedVisionKey, visionProtocol: config.vision.protocol,
    }) ?? storedVisionKey
  }
}

/** Call after reading the current snapshot. Its LLM API key may include the environment fallback. */
export function getStoredMainModelKey(): string {
  return storedLlmKey
}

function saveConfigSnapshot(updated: CompanionConfig, llmKey = storedLlmKey, visionKey = storedVisionKey, inherited = visionUsesLlm, captureReceipt = false): CompanionConfig {
  const toSave = JSON.parse(JSON.stringify(updated)) as CompanionConfig
  toSave.llm.api_key = llmKey
  if (toSave.vision) toSave.vision.api_key = visionKey
  atomicWriteJSON(path.join(getConfigDir(), "config.json"), toSave)
  advanceConfigRevision()
  storedLlmKey = llmKey
  storedVisionKey = visionKey
  visionUsesLlm = inherited
  cachedConfig = updated
  cachedConfigMtimeMs = configFileMtimeMs()
  noteShellReady(updated)
  if (captureReceipt) {
    try {
      committedConfigRevisions.set(updated, { revision: `${configRevisionEpoch}:${configRevisionSequence}`, baseline: structuredClone(updated), tainted: false })
    } catch {
      // Snapshotting is auxiliary: preserve the write/event contract without proof.
      committedConfigRevisions.delete(updated)
    }
  }
  try { configEvents.emit(CONFIG_CHANGE_EVENT, updated) }
  catch (error) { committedConfigRevisions.delete(updated); throw error }
  return updated
}

function configFileMtimeMs(): number | null {
  try {
    return fs.statSync(path.join(getConfigDir(), "config.json")).mtimeMs
  } catch {
    return null
  }
}

export async function initDataDir(): Promise<void> {
  const root = getConfigDir()
  const dirs = [
    root,
    path.join(root, "skills"),
    path.join(root, "builtin-skills"),
    path.join(root, "threads"),
    path.join(root, "logs"),
    path.join(root, "cache"),
    path.join(root, "knowledge", "global"),
    path.join(root, "knowledge", "sites"),
    path.join(root, "builtin-skills", "security"),
    path.join(root, "mcp"),
    path.join(root, "mcp", "logs"),
    path.join(root, "obsidian"),
    path.join(root, "packs", "installed"),
    path.join(root, "cache"),
  ]
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  // Ensure data directory itself has restricted permissions
  try {
    fs.chmodSync(root, 0o700)
  } catch {
    // Ignore if we don't have permission to chmod
  }

  const configPath = path.join(getConfigDir(), "config.json")
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2), { mode: 0o600 })
  }
  // P0-3 (audit H1): tighten config.json to owner-only — it holds llm.api_key / vision.api_key.
  // Covers newly-created files (mode above) AND pre-existing ones (previously 0o644 because
  // writeFileSync had no mode arg). Mirrors history.db 0o600 in history/store.ts.
  try { fs.chmodSync(configPath, 0o600) } catch { /* best-effort */ }

  // Copy builtin skills if they don't exist
  const builtinSkillsSrc = getBuiltinSkillsSrc()
  const builtinSkillsDest = path.join(root, "builtin-skills")
  if (fs.existsSync(builtinSkillsSrc)) {
    for (const file of fs.readdirSync(builtinSkillsSrc)) {
      const dest = path.join(builtinSkillsDest, file)
      if (file.endsWith(".md")) {
        const src = path.join(builtinSkillsSrc, file)
        try {
          if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue
          fs.copyFileSync(src, dest)
        } catch {
          /* skip missing/unreadable builtin copies — tests isolate HOME */
        }
      }
    }
  }

  // M8: prune stale log files after directories exist so retention never blocks startup.
  try {
    pruneOldLogs(root, getConfig().log_retention_days)
  } catch { /* best-effort */ }
}

// H4 (audit): a truncated/garbage config.json must NOT silently reset to defaults (that would
// wipe llm.api_key / trusted_domains / mcp servers with zero signal). Validate the root is a
// JSON object; on any parse/validation failure the caller preserves the corrupt file for
// inspection and logs loudly, then falls back to defaults so the companion still starts.
function loadConfigFile(configPath: string): CompanionConfig {
  let raw: string
  try {
    raw = fs.readFileSync(configPath, "utf-8")
  } catch {
    // Deep-clone (not shallow spread): getConfig() mutates `cachedConfig.llm.api_key` with the
    // env var, and a shallow `{...defaultConfig}` would alias the nested `llm`/`security` objects
    // and let that mutation leak into `defaultConfig` itself.
    return structuredClone(defaultConfig) // file doesn't exist yet — normal first-run path
  }
  const parsed = JSON.parse(raw) // throws on truncated/garbage JSON
  // Reject non-object roots (e.g. a bare `[1,2,3]`, `"string"`, `42`, `null`) that would
  // otherwise be silently deep-merged into garbage. (Full field-level zod schema is future work.)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("config root is not a JSON object")
  }
  // Runtime key injection mutates the loaded config, so no nested defaults may
  // alias the persistent factory template when the on-disk block is missing.
  const merged = deepMerge(structuredClone(defaultConfig), parsed) as CompanionConfig
  if (!merged.llm || typeof merged.llm !== "object" || Array.isArray(merged.llm)) {
    console.warn("[cmspark-agent] invalid saved LLM configuration; using defaults")
    // Resolve environment credentials later, using the current environment.
    merged.llm = { ...structuredClone(defaultConfig.llm), api_key: "" }
  } else if (!isReasoningEffort(merged.llm.reasoning_effort)) {
    console.warn("[cmspark-agent] invalid saved reasoning effort; using medium")
    merged.llm.reasoning_effort = "medium"
  }
  merged.llm.max_tokens = normalizeSavedChatOutputLimit(merged.llm.max_tokens) ?? 0
  // mcp.servers is a named map (same idea as replaceMcpServers): if the key exists on disk,
  // the file is the full map — deepMerge must NOT resurrect default "filesystem" after the
  // user deletes it or clears the map. Product default FS@home only applies when:
  //   - brand-new config (initDataDir writes defaultConfig), or
  //   - the entire `mcp` block is missing (deepMerge fills defaultConfig.mcp).
  // Explicit `servers: {}` means intentional empty — keep it (do not re-seed on every load).
  if (parsed.mcp && Object.prototype.hasOwnProperty.call(parsed.mcp, "servers")) {
    const diskServers = parsed.mcp.servers
    const productDefaultMcp: McpConfig = defaultConfig.mcp ?? {
      enabled: true,
      servers: { filesystem: defaultFilesystemServerConfig() },
    }
    const diskEnabled = parsed.mcp.enabled
    const serversObj =
      diskServers && typeof diskServers === "object" && !Array.isArray(diskServers)
        ? (diskServers as Record<string, McpServerConfig>)
        : {}
    merged.mcp = {
      enabled: typeof diskEnabled === "boolean" ? diskEnabled : productDefaultMcp.enabled,
      servers: { ...serversObj },
    }
  }
  // ACP config sanitize (ADR-025) — force review_readonly defaults on tamper
  try {
    const { sanitizeAcpConfig } = require("./acp/types") as typeof import("./acp/types")
    merged.acp = sanitizeAcpConfig(merged.acp ?? parsed.acp)
  } catch {
    merged.acp = {
      enabled: false,
      servers: {},
      policy: {
        require_workspace: true,
        force_confirm_session_start: true,
        default_profile: "review_readonly",
      },
    }
  }
  // P1 SEC-06: re-filter domain wildcards on load (hand-edited config.json bypass)
  return stripCompanionUiProcessContinueDeny(sanitizeDomainPatternsOnLoad(merged))
}

function validateModelProtocols(config: CompanionConfig): void {
  llmProtocol(config.llm?.protocol)
  llmProtocol(config.vision?.protocol)
  const center = config.model_center
  if (Array.isArray(center?.profiles)) for (const profile of center.profiles) llmProtocol(profile?.llm?.protocol)
  llmProtocol(center?.translation?.custom?.protocol)
}

export function getConfig(): CompanionConfig {
  // Hand-edits to ~/.cmspark-agent/config.json (e.g. netsec.target_allowlist)
  // must take effect without a full process restart — reload when mtime changes.
  if (cachedConfig) {
    const mtime = configFileMtimeMs()
    if (mtime != null && cachedConfigMtimeMs != null && mtime !== cachedConfigMtimeMs) {
      advanceConfigRevision()
      cachedConfig = null
      cachedConfigMtimeMs = null
      invalidateShellReadiness()
    }
  }
  if (cachedConfig) {
    refreshRuntimeCredentials(cachedConfig)
    return cachedConfig
  }
  const configPath = path.join(getConfigDir(), "config.json")
  try {
    const loaded = loadConfigFile(configPath)
    validateModelProtocols(loaded)
    cachedConfig = loaded
    cachedConfigMtimeMs = configFileMtimeMs()
  } catch (err: any) {
    // A newer format is not a corrupt file. Never rename it or silently send via defaults.
    if (err?.message?.startsWith("INVALID_LLM_PROTOCOL")) throw err
    // Corrupt config: preserve it for inspection + log loudly, then use defaults so the
    // companion still starts. Previously this was a silent reset that wiped keys/domains.
    const backup = `${configPath}.corrupt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    console.error(
      `[cmspark-agent] config.json corrupt/unreadable — backing up to ${path.basename(backup)} and starting with defaults. Cause: ${err?.message || err}`,
    )
    try { fs.renameSync(configPath, backup) } catch { /* best-effort preservation */ }
    cachedConfig = structuredClone(defaultConfig)
    cachedConfigMtimeMs = configFileMtimeMs()
  }
  storedLlmKey = cachedConfig.llm.api_key && !isMaskedApiKey(cachedConfig.llm.api_key) ? cachedConfig.llm.api_key : ""
  storedVisionKey = cachedConfig.vision?.api_key && !isMaskedApiKey(cachedConfig.vision.api_key) ? cachedConfig.vision.api_key : ""
  visionUsesLlm = !!cachedConfig.vision && storedVisionKey === "" && (cachedConfig.llm.protocol ?? "openai") === (cachedConfig.vision.protocol ?? "openai") &&
    endpointsMatch(cachedConfig.llm, cachedConfig.vision)
  refreshRuntimeCredentials(cachedConfig)
  // Ensure mcp config exists with sane defaults (older config.json may not have it)
  if (!cachedConfig.mcp) {
    cachedConfig.mcp = structuredClone(defaultConfig.mcp)
  }
  // Mission Pack / capability modules (older config may lack these)
  if (cachedConfig.capability_profile !== "community" && cachedConfig.capability_profile !== "enterprise") {
    cachedConfig.capability_profile = "community"
  }
  // Inline module defaults (avoid circular import with capability/modules.ts)
  if (!cachedConfig.modules || typeof cachedConfig.modules !== "object") {
    cachedConfig.modules = { ...defaultConfig.modules }
  } else {
    for (const id of ["appsec", "devsec-workspace", "shell", "netsec"] as const) {
      if (!cachedConfig.modules[id]) {
        cachedConfig.modules[id] = { ...(defaultConfig.modules as any)[id] }
      }
    }
  }
  // Ensure apps config exists with sane defaults (older config.json may not have
  // it), then validate + normalize entries on load: direct config.json edits follow
  // ADR-010 tampering semantics (design §6) — unknown policy → "manual", schema
  // failure → entry disabled, policy clamped to the signer/user-writable cap —
  // and must never crash startup (H4 philosophy). Runs once per cache miss, so
  // tamper logs are not re-emitted on every getConfig() call.
  if (!cachedConfig.apps) {
    cachedConfig.apps = { enabled: true, entries: {} }
  }
  cachedConfig.apps.entries = sanitizeAppEntries(cachedConfig.apps.entries)
  // Ensure computer block exists (A10 default-deny: absent/false = off). A
  // non-boolean hand-edit coerces to false with a loud log — the flag may only
  // be TRUE by explicit owner action (gated UI write or deliberate file edit).
  if (!cachedConfig.computer || typeof cachedConfig.computer !== "object") {
    cachedConfig.computer = { coordinateEnabled: false }
  }
  if (typeof cachedConfig.computer.coordinateEnabled !== "boolean") {
    console.error(
      `[cmspark-agent] computer.coordinateEnabled is not a boolean — coercing to false (config tampering?)`,
    )
    cachedConfig.computer.coordinateEnabled = false
  }
  // WP5 模型下载字段（ADR-010 normalize 惯例）：非法值 coerce 为未配置/默认并 loud
  // log——手改 config 不得绕过镜像 https 约束或关闭磁盘预算。scheme 白名单本身在
  // resolveDownloadUrl 下载时强制执行（这里只保证类型），双层防线。
  if (cachedConfig.computer.modelMirror !== undefined) {
    const v = cachedConfig.computer.modelMirror
    if (typeof v !== "string" || v.trim() === "") {
      console.error(
        `[cmspark-agent] computer.modelMirror 非法（须为非空 https 主机字符串）——按未配置处理 (config tampering?)`,
      )
      delete cachedConfig.computer.modelMirror
    }
  }
  if (cachedConfig.computer.modelDiskBudgetMB !== undefined) {
    const v = cachedConfig.computer.modelDiskBudgetMB
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      console.error(
        `[cmspark-agent] computer.modelDiskBudgetMB 非法（须为正数 MB）——回退默认 2048 (config tampering?)`,
      )
      delete cachedConfig.computer.modelDiskBudgetMB
    }
  }
  // WP5-I4 WI-4.1 实验层五字段 normalize（ADR-010 惯例；只防篡改形状，不撤销
  // 合法布尔——手改 config.json = 显式 owner opt-in，裁决 3）。
  if (cachedConfig.computer.modelEnabled !== undefined && typeof cachedConfig.computer.modelEnabled !== "boolean") {
    console.error(
      `[cmspark-agent] computer.modelEnabled 非布尔——coerce false (config tampering?)`,
    )
    cachedConfig.computer.modelEnabled = false
  }
  // Pre-908 opt-in was for the retired on-device click locator.
  cachedConfig.computer.modelEnabled = false
  if (cachedConfig.computer.modelLicenseDeclined !== undefined && typeof cachedConfig.computer.modelLicenseDeclined !== "boolean") {
    console.error(
      `[cmspark-agent] computer.modelLicenseDeclined 非布尔——coerce false (config tampering?)`,
    )
    cachedConfig.computer.modelLicenseDeclined = false
  }
  cachedConfig.computer.modelLicenseDeclined = cachedConfig.computer.modelLicenseDeclined === true
  if (cachedConfig.computer.modelLicenseAcceptedAt !== undefined) {
    const v = cachedConfig.computer.modelLicenseAcceptedAt
    if (typeof v !== "string" || v.trim() === "" || Number.isNaN(Date.parse(v))) {
      console.error(
        `[cmspark-agent] computer.modelLicenseAcceptedAt 非法（须为 ISO 时间戳字符串）——按未接受处理 (config tampering?)`,
      )
      delete cachedConfig.computer.modelLicenseAcceptedAt
    }
  }
  // P1：文本版本绑定哈希——形状非法即 delete（比对漂移重门在 enable/admission 侧）。
  if (cachedConfig.computer.modelLicenseAcceptedTextHash !== undefined) {
    const v = cachedConfig.computer.modelLicenseAcceptedTextHash
    if (typeof v !== "string" || !/^[0-9a-f]{12}$/.test(v)) {
      console.error(
        `[cmspark-agent] computer.modelLicenseAcceptedTextHash 非法（须为 sha256 前 12 位小写 hex）——按未接受处理 (config tampering?)`,
      )
      delete cachedConfig.computer.modelLicenseAcceptedTextHash
    }
  }
  // Qwen3-VL variants; migrate legacy TinyClick hybrid/int8 → 2b
  if (cachedConfig.computer.modelVariant === "hybrid" || cachedConfig.computer.modelVariant === "int8") {
    console.error(
      `[cmspark-agent] computer.modelVariant=${cachedConfig.computer.modelVariant} 已弃用（TinyClick）——迁移为 Qwen3-VL "2b"`,
    )
    cachedConfig.computer.modelVariant = "2b"
  }
  if (
    cachedConfig.computer.modelVariant !== undefined &&
    cachedConfig.computer.modelVariant !== "2b" &&
    cachedConfig.computer.modelVariant !== "4b" &&
    cachedConfig.computer.modelVariant !== "8b"
  ) {
    console.error(
      `[cmspark-agent] computer.modelVariant 非法（须为 "2b"|"4b"|"8b"）——回退 2b (config tampering?)`,
    )
    cachedConfig.computer.modelVariant = "2b"
  }
  cachedConfig.computer.modelVariant = cachedConfig.computer.modelVariant ?? "2b"
  const src = cachedConfig.computer.modelDownloadSource
  if (
    src !== undefined &&
    src !== "auto" &&
    src !== "huggingface" &&
    src !== "hf-mirror" &&
    src !== "modelscope"
  ) {
    console.error(
      `[cmspark-agent] computer.modelDownloadSource 非法——回退 auto`,
    )
    cachedConfig.computer.modelDownloadSource = "auto"
  }
  cachedConfig.computer.modelDownloadSource = cachedConfig.computer.modelDownloadSource ?? "auto"
  // Path B voice (ADR-023): ensure block + coerce illegal hand-edits to safe defaults.
  // deepMerge fills defaults for omitted keys; shape/value validation is load-time only.
  if (!cachedConfig.voice || typeof cachedConfig.voice !== "object") {
    cachedConfig.voice = {
      sttEngine: "browser",
      localModelId: "medium",
      modelDiskBudgetMB: 4096,
      autoFallbackToBrowser: true,
      modelDownloadEndpoint: "",
    }
  } else {
    const voice = cachedConfig.voice
    // #259: "system" is win32-only — fail closed elsewhere (spec §3.1)
    if (voice.sttEngine === "system" && process.platform !== "win32") {
      console.warn(
        `[cmspark-agent] voice.sttEngine="system" 仅 Windows 可用——非 win32 平台回退 browser`,
      )
      voice.sttEngine = "browser"
    } else if (
      voice.sttEngine !== "browser" &&
      voice.sttEngine !== "local" &&
      voice.sttEngine !== "system" &&
      voice.sttEngine !== "external"
    ) {
      console.warn(
        `[cmspark-agent] voice.sttEngine 非法（须为 "browser"|"local"|"system"|"external"）——回退 browser (config tampering?)`,
      )
      voice.sttEngine = "browser"
    }
    if (!voice.external || typeof voice.external !== "object") {
      voice.external = defaultVoiceExternal()
    }
    if (
      !isSttModelId(voice.localModelId)
    ) {
      console.warn(
        `[cmspark-agent] voice.localModelId 非法（请使用本机模型列表中的标识）——回退 medium (config tampering?)`,
      )
      voice.localModelId = "medium"
    }
    if (
      typeof voice.modelDiskBudgetMB !== "number" ||
      !Number.isFinite(voice.modelDiskBudgetMB) ||
      voice.modelDiskBudgetMB <= 0
    ) {
      console.warn(
        `[cmspark-agent] voice.modelDiskBudgetMB 非法（须为正数 MB）——回退默认 4096 (config tampering?)`,
      )
      voice.modelDiskBudgetMB = 4096
    }
    if (voice.modelRootDir !== undefined) {
      const root = voice.modelRootDir
      if (typeof root !== "string" || root.trim() === "") {
        console.warn(
          `[cmspark-agent] voice.modelRootDir 非法（须为非空路径字符串）——按未配置处理 (config tampering?)`,
        )
        delete voice.modelRootDir
      }
    }
    if (
      voice.autoFallbackToBrowser !== undefined &&
      typeof voice.autoFallbackToBrowser !== "boolean"
    ) {
      console.warn(
        `[cmspark-agent] voice.autoFallbackToBrowser 非布尔——回退默认 true (config tampering?)`,
      )
      voice.autoFallbackToBrowser = true
    }
    if (voice.modelDownloadEndpoint !== undefined) {
      const ep = voice.modelDownloadEndpoint
      if (typeof ep !== "string") {
        console.warn(
          `[cmspark-agent] voice.modelDownloadEndpoint 非法（须为字符串，"" 表示默认源）——按未配置处理 (config tampering?)`,
        )
        delete voice.modelDownloadEndpoint
      } else if (ep.trim() !== "") {
        // Load-time fail-closed: 非合法 https origin 按未配置处理（下载路径另有 normalize 兜底）
        let ok = false
        try {
          ok = new URL(ep.trim()).protocol === "https:"
        } catch {
          ok = false
        }
        if (!ok) {
          console.warn(
            `[cmspark-agent] voice.modelDownloadEndpoint 非法（须为 https 源，如 https://hf-mirror.com）——按未配置处理 (config tampering?)`,
          )
          delete voice.modelDownloadEndpoint
        }
      }
    }
    if (voice.localModelAutoCorrectedFrom !== undefined) {
      const m = voice.localModelAutoCorrectedFrom
      if (!isSttModelId(m)) {
        console.warn(
          `[cmspark-agent] voice.localModelAutoCorrectedFrom 非法（请使用本机模型列表中的标识）——按未配置处理 (config tampering?)`,
        )
        delete voice.localModelAutoCorrectedFrom
      }
    }
  }
  if (!cachedConfig.summoner || typeof cachedConfig.summoner !== "object" || Array.isArray(cachedConfig.summoner)) {
    cachedConfig.summoner = { conversation_font_size: "standard" }
  } else {
    const s = cachedConfig.summoner
    const idle = s.resume_idle_minutes
    if (idle !== undefined && idle !== -1 && idle !== 0 && idle !== 5 && idle !== 10 && idle !== 30) {
      s.resume_idle_minutes = 10
    }
    if (s.chrome_foreground !== undefined && typeof s.chrome_foreground !== "boolean") {
      s.chrome_foreground = false
    }
    if (s.last_activity_at !== undefined && (typeof s.last_activity_at !== "number" || !Number.isFinite(s.last_activity_at))) {
      delete s.last_activity_at
    }
    if (s.last_thread_id !== undefined && (typeof s.last_thread_id !== "string" || !s.last_thread_id)) {
      delete s.last_thread_id
    }
    // Hand-edited legacy values affect rendering only; do not rewrite config.json during load.
    s.conversation_font_size = normalizeConversationFontSize(s.conversation_font_size)
  }
  const projectDirectory = cachedConfig.project_directory
  if (projectDirectory !== undefined) {
    const record = projectDirectory && typeof projectDirectory === "object" && !Array.isArray(projectDirectory)
      ? projectDirectory : null
    const root = record?.default_root
    const usable = typeof root === "string" && root.trim() && !root.includes("\0") && path.isAbsolute(root)
    if (!record || (root !== undefined && root !== null && !usable)) delete cachedConfig.project_directory
    else cachedConfig.project_directory = { default_root: usable ? path.resolve(root.trim()) : null }
  }
  return cachedConfig
}

/**
 * Replace the entire `mcp.servers` map. Unlike saveConfig's deepMerge (which would
 * preserve stale server entries), this performs a wholesale swap so removed servers
 * actually disappear from the persisted config. Triggers CONFIG_CHANGE_EVENT.
 */
export function replaceMcpServers(servers: McpConfig["servers"], options?: Readonly<{ enabled: boolean }>): CompanionConfig {
  // Internal commit option: persist a confirmed servers/global-enable mutation
  // with the existing single atomic writer. Original callers keep the old flag.
  if (options !== undefined && (options === null || typeof options !== "object" ||
      Array.isArray(options) || Object.keys(options).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(options, "enabled") || typeof options.enabled !== "boolean")) {
    throw new Error("MCP_COMMIT_OPTIONS_INVALID")
  }
  const current = getConfig()
  // Bypass deepMerge for the servers map: deepMerge(target.servers, source.servers)
  // preserves keys when source.servers is {} (empty object has no keys to overwrite).
  // We build the full config object explicitly so the atomic write is exact.
  const updated: CompanionConfig = {
    ...current,
    mcp: {
      enabled: options?.enabled ?? current.mcp?.enabled ?? false,
      servers: { ...servers },
    },
  }
  return saveConfigSnapshot(updated)
}

/**
 * Set the MCP-enabled flag without touching the servers map.
 */
export function setMcpEnabled(enabled: boolean): CompanionConfig {
  const current = getConfig()
  const mcp: McpConfig = {
    enabled,
    servers: current.mcp?.servers ?? {},
  }
  return saveConfig({ mcp })
}

/**
 * Replace the entire `apps.entries` map. Mirrors replaceMcpServers: unlike
 * saveConfig's deepMerge (which would preserve stale entries), this performs a
 * wholesale swap so removed apps actually disappear from the persisted config.
 * Triggers CONFIG_CHANGE_EVENT. Validation/normalization of entries is the
 * caller's job (mirrors mcp.add → validateMcpServerConfig → replaceMcpServers);
 * the getConfig() load path re-sanitizes whatever lands on disk.
 */
export function replaceAppsEntries(entries: AppsConfig["entries"]): CompanionConfig {
  const current = getConfig()
  const updated: CompanionConfig = {
    ...current,
    apps: {
      enabled: current.apps?.enabled ?? true,
      entries: { ...entries },
    },
  }
  return saveConfigSnapshot(updated)
}

/**
 * A10 — flip the global coordinate computer-use switch without touching any
 * other config. Callers must run the biometric gate BEFORE enabling
 * (computer/handlers.ts); disabling is always free (fail-closed direction).
 */
export function setComputerCoordinateEnabled(enabled: boolean): CompanionConfig {
  const current = getConfig()
  const updated: CompanionConfig = {
    ...current,
    computer: {
      ...(current.computer ?? {}),
      coordinateEnabled: enabled === true,
    },
  }
  return saveConfigSnapshot(updated)
}

/**
 * WP5-I4 WI-4.2：实验层四字段原子写入（model-handlers 四 case 唯一持久化通道，
 * setComputerCoordinateEnabled 先例）。只允许白名单键；调用方负责语义
 * （license_response 写时间戳+文本哈希；set_enabled 写 modelEnabled）。
 */
export function setComputerModelFields(
  patch: Partial<
    Pick<
      ComputerConfig,
      | "modelEnabled"
      | "modelLicenseAcceptedAt"
      | "modelLicenseAcceptedTextHash"
      | "modelLicenseDeclined"
      | "modelVariant"
      | "modelDownloadSource"
      | "modelRootDir"
      | "pythonMode"
      | "pythonPath"
      | "pythonPreferUv"
    >
  >,
): CompanionConfig {
  const current = getConfig()
  const updated: CompanionConfig = {
    ...current,
    computer: {
      ...(current.computer ?? { coordinateEnabled: false }),
      ...patch,
      coordinateEnabled: current.computer?.coordinateEnabled === true,
    },
  }
  return saveConfigSnapshot(updated)
}

/**
 * Path B M0：voice 字段原子写入（whisper-handlers 唯一持久化通道，
 * setComputerModelFields 先例）。只 merge `voice.*`；调用方负责语义门禁
 * （set_engine local 须 ready model 等）。
 */
export function setVoiceFields(partial: Partial<VoiceConfig>): CompanionConfig {
  const current = getConfig()
  const updated: CompanionConfig = {
    ...current,
    voice: {
      sttEngine: "browser",
      localModelId: "medium",
      modelDiskBudgetMB: 4096,
      autoFallbackToBrowser: true,
      modelDownloadEndpoint: "",
      ...(current.voice ?? {}),
      ...partial,
    },
  }
  return saveConfigSnapshot(updated)
}

/**
 * Check if an API key is masked (i.e., a placeholder like "***" or "sk-****xyz").
 * This prevents accidentally overwriting a real key with a masked placeholder.
 *
 * A masked key matches the output of `maskApiKey()` in settings-web.ts:
 * - short keys (<= 8 chars) become "***"
 * - longer keys become prefix(4) + "****" + suffix(4), total length >= 12
 *
 * Also accepts "...." dot-masking used by some UIs.
 */
export function isMaskedApiKey(key: string | undefined | null): boolean {
  if (!key || typeof key !== "string") return false
  if (key === "***") return true
  // Any occurrence of 4+ consecutive asterisks indicates masking.
  // Covers maskApiKey() output (prefix(4) + "****" + suffix(4)) as well as
  // shorter UI forms like "sk-****xyz".
  if (key.includes("****")) return true
  // Some UIs use dots instead of asterisks
  if (key.includes("....") && key.length >= 10) return true
  return false
}

/** Shared domain-pattern filter (saveConfig + loadConfig P1 SEC-06). */
function filterDomainPatterns(
  arr: string[] | undefined,
  label: string,
  logLabel = "rejecting",
): string[] {
  if (!Array.isArray(arr)) return []
  const kept: string[] = []
  for (const p of arr) {
    if (typeof p !== "string") continue
    const v = validateWildcardPattern(p)
    if (v.ok) {
      kept.push(p)
    } else {
      console.warn(
        `[cmspark-agent] WARNING: ${logLabel} dangerous ${label} pattern '${p}' — ${v.reason}.`,
      )
    }
  }
  return kept
}

/** S23: overlay binary must not silently continue computer-use FG yield. */
function stripCompanionUiProcessContinueDeny(cfg: CompanionConfig): CompanionConfig {
  const names = cfg.security?.companion_ui_exe_basenames
  if (!Array.isArray(names)) return cfg
  cfg.security.companion_ui_exe_basenames = names.filter((n) => {
    const s = String(n || "").toLowerCase().replace(/\\/g, "/")
    const last = (s.split("/").pop() || s).replace(/\.exe$/, "")
    return last !== "cmspark-tray" &&
      s !== "com.cmspark.agent" && !s.startsWith("com.cmspark.agent.") &&
      s !== "com.cmspark.host" && !s.startsWith("com.cmspark.host.") &&
      s !== "com.cmspark.tray" && !s.startsWith("com.cmspark.tray.")
  })
  return cfg
}

/** P1 SEC-06: drop dangerous wildcards when loading hand-edited config.json. */
function sanitizeDomainPatternsOnLoad(cfg: CompanionConfig): CompanionConfig {
  if (Array.isArray(cfg.trusted_domains)) {
    cfg.trusted_domains = filterDomainPatterns(cfg.trusted_domains, "trusted_domains", "load-dropping")
  }
  if (Array.isArray(cfg.auto_approved_domains)) {
    cfg.auto_approved_domains = filterDomainPatterns(
      cfg.auto_approved_domains,
      "auto_approved_domains",
      "load-dropping",
    )
  }
  return cfg
}

/** Persist settings; credential updates require explicit intent from the input boundary.
 * Without it, keys in the patch are treated as runtime snapshots and never stored.
 * Empty or masked values retain the existing credential.
 */
export function saveConfig(config: Partial<CompanionConfig>, intent?: CredentialIntent, expectedRevision?: string): CompanionConfig {
  return saveConfigInternal(config, intent, expectedRevision, false)
}

/** Capture provenance only for the synchronous config.set reply. */
export function saveConfigWithReceipt(config: Partial<CompanionConfig>, intent?: { llmKey?: boolean; visionKey?: boolean }, expectedRevision?: string): CompanionConfig {
  return saveConfigInternal(config, intent, expectedRevision, true)
}

interface CredentialIntent {
  llmKey?: boolean
  visionKey?: boolean
  /** Set only by the non-interactive local CLI, never by WS/web payloads. */
  allowEnvironmentEndpoint?: boolean
}
interface ConfigWriteIntent extends CredentialIntent { replaceLlm?: boolean; replaceModelCenter?: boolean }

/** Commit an optional replacement main provider and its profile binding in one write. */
export function saveModelCenterConfig(center: NonNullable<CompanionConfig["model_center"]>, llm: LlmConfig | undefined, expectedRevision: string): CompanionConfig {
  return saveConfigInternal({ model_center: center, ...(llm ? { llm } : {}) }, { replaceLlm: !!llm, replaceModelCenter: true }, expectedRevision, true)
}

function saveConfigInternal(config: Partial<CompanionConfig>, intent?: ConfigWriteIntent, expectedRevision?: string, captureReceipt = false): CompanionConfig {
  enterConfigWrite()
  try {
  return saveConfigInternalBody(config, intent, expectedRevision, captureReceipt)
  } finally { leaveConfigWrite() }
}

function saveConfigInternalBody(config: Partial<CompanionConfig>, intent?: ConfigWriteIntent, expectedRevision?: string, captureReceipt = false): CompanionConfig {
  if (config.llm && Object.prototype.hasOwnProperty.call(config.llm, "max_tokens") &&
      !isChatOutputLimit(config.llm.max_tokens)) throw new Error("INVALID_CHAT_OUTPUT_LIMIT")
  if (config.llm && Object.prototype.hasOwnProperty.call(config.llm, "reasoning_effort")) {
    const { isReasoningEffort } = require("./llm/reasoning-effort") as typeof import("./llm/reasoning-effort")
    if (!isReasoningEffort(config.llm.reasoning_effort)) throw new Error("INVALID_REASONING_EFFORT")
  }
  // S-P0-4 (2026-07-24): previously these were advisory warnings. Now we
  // FILTER OUT dangerous patterns at saveConfig time — `*`, `*.com`, `*.cn`,
  // `*.co.uk`, etc. The runtime matchDomain still handles them (for legacy
  // configs loaded directly from disk via deepMerge), but saveConfig refuses
  // to persist them. This closes the "edit config.json directly" bypass.
  const filterPatterns = (arr: string[] | undefined, label: string): string[] =>
    filterDomainPatterns(arr, label, "rejecting")
  if (config.trusted_domains) {
    config.trusted_domains = filterPatterns(config.trusted_domains, "trusted_domains")
  }
  if (config.auto_approved_domains) {
    config.auto_approved_domains = filterPatterns(config.auto_approved_domains, "auto_approved_domains")
  }
  // Warn when dangerous auto-approve is enabled — it bypasses the human-in-the-loop gate.
  if (config.security?.auto_approve_dangerous === true) {
    console.warn("[cmspark-agent] WARNING: security.auto_approve_dangerous is enabled — all dangerous tool calls will be auto-approved without user confirmation. Use only for trusted unattended workflows.")
  }
  // Warn when GOD-MODE / protocol unlock is enabled (navigation schemes + partial L2).
  // Alone: analyze_image IMAGE_FETCH still confirms. Three-flag cruise: image fetch
  // confirm waived + file:// allowed (risk accepted); cloud-metadata SSRF still hard-blocked.
  if (config.security?.allow_all_schemes === true) {
    console.warn(
      "[cmspark-agent] WARNING: security.allow_all_schemes (protocol unlock) is enabled — bypasses non-http(s) navigate schemes and some L2 confirms. Alone, analyze_image IMAGE_FETCH still confirms. Full three-flag cruise waives image-fetch confirm and allows file:// (risk accepted); cloud-metadata SSRF remains hard-blocked. Use only for fully-trusted workflows.",
    )
  }
  if (config.security?.auto_approve_enterprise_tools === true) {
    console.warn(
      "[cmspark-agent] WARNING: security.auto_approve_enterprise_tools is enabled — shell_exec / netsec_port_scan skip interactive L2 when module+allowlist/task-auth (or shell policy) pass. Alone it does NOT waive MCP critical confirms; full-autonomy cruise (this + auto_approve_dangerous + allow_all_schemes) does. spawn_worker / host_computer critical still require confirmation unless that three-flag cruise is on. Use only for trusted enterprise lab workflows.",
    )
  }
  // ── H5 invariant: saveConfig is SYNCHRONOUS by design ──────────────────
  // The read-modify-write below (getConfig → deepMerge → atomicWriteJSON) has
  // no `await` anywhere, and atomicWriteJSON is writeFileSync+renameSync+chmodSync
  // (all synchronous). Under Node's single-threaded event loop this means the
  // whole body runs to completion before any other code — two saveConfig calls
  // CANNOT interleave, and a caller like server.ts's whitelist append (which
  // reads auto_approved_domains then writes the full array) is race-free as
  // long as it does not await between its read and its saveConfig call.
  //
  // The 2026-07-09 audit (H5) proposed a promise-queue mutex here; that would
  // be a no-op, because there is no yield point to serialize. Instead this
  // invariant is locked in by tests/config.test.ts ("H5: saveConfig is
  // synchronous + atomic read-modify-write"). DO NOT introduce an `await`
  // (e.g. switching to fs.promises, or a better-sqlite3 async path) in this
  // function without first adding serialization — otherwise the whitelist
  // append and concurrent settings writes will silently lose data.
  const current = getConfig()
  if (expectedRevision !== undefined && expectedRevision !== `${configRevisionEpoch}:${configRevisionSequence}`) {
    throw new Error("CONFIG_REVISION_CONFLICT")
  }
  // Credential projection must not mutate the cached snapshot before the
  // atomic write succeeds, including when a section is absent from the patch.
  const updated = stripCompanionUiProcessContinueDeny(deepMerge(structuredClone(current), config) as CompanionConfig)
  if (intent?.replaceLlm && config.llm) updated.llm = structuredClone(config.llm)
  // Model-center writes own the whole object. Nested merge would keep a previous
  // translation key after the user switches back to inherit or another profile.
  if (intent?.replaceModelCenter && config.model_center) updated.model_center = structuredClone(config.model_center)

  validateModelProtocols(updated)

  // ACP: re-sanitize after deepMerge so hand-edited/partial writes cannot skip
  // profile coercion (review_readonly) that load-time sanitize already enforces.
  // Use require() like loadConfig to avoid circular ESM import edges.
  if (updated.acp != null || config.acp != null) {
    // Invalid explicit N must reject before any write; do not swallow it and
    // persist empty servers. Disk loading retains its independent fail-closed catch.
    const { sanitizeAcpConfig } = require("./acp/types") as typeof import("./acp/types")
    updated.acp = sanitizeAcpConfig(updated.acp)
  }

  // A configuration snapshot cannot prove credential provenance: even a
  // detached clone can contain an earlier environment fallback. Only callers
  // that received an explicit user credential may request a key change.
  const explicitLlm = intent?.llmKey === true && config.llm?.api_key && !isMaskedApiKey(config.llm.api_key)
    ? config.llm.api_key : undefined
  const explicitVision = intent?.visionKey === true && config.vision?.api_key && !isMaskedApiKey(config.vision.api_key)
    ? config.vision.api_key : undefined
  const changedMain = !sameModelEndpoint(current.llm.base_url, updated.llm.base_url)
  const changedVision = !sameModelEndpoint(current.vision?.base_url, updated.vision?.base_url)
  const cliProxy = intent?.allowEnvironmentEndpoint === true && expectedRevision === undefined &&
    (updated.llm.protocol ?? "openai") === (current.llm.protocol ?? "openai")
  const clearOnMove = changedMain && cliProxy && intent?.llmKey === true && config.llm?.api_key === ""
  if (!intent?.replaceLlm && changedMain) {
    // Missing revision is also valid legacy WS syntax. Only the explicit
    // non-interactive CLI intent can bind a proxy to an environment key.
    // A later protocol-only edit (or reload) can re-enable the fallback.
    // Guard the destination change even while the selected wire ignores it.
    if (!explicitLlm && ((!clearOnMove && storedLlmKey) || (!cliProxy && getEnvApiKey()))) throw new Error(NEW_ENDPOINT_KEY)
    // Deep-merge must not bring back values masked out by the UI for the previous service.
    delete updated.llm.extra_headers
    if (config.llm?.extra_headers) updated.llm.extra_headers = structuredClone(config.llm.extra_headers)
  }
  if (changedVision && updated.vision) {
    delete updated.vision.extra_headers
    if (config.vision?.extra_headers) updated.vision.extra_headers = structuredClone(config.vision.extra_headers)
  }
  const nextLlmKey = intent?.replaceLlm ? (config.llm?.api_key ?? "") : explicitLlm ?? (clearOnMove ? "" : storedLlmKey)
  let nextVisionKey = explicitVision ?? (changedVision ? "" : storedVisionKey)
  updated.llm.api_key = nextLlmKey || getEnvApiKey(updated.llm.protocol)
  const center = updated.model_center
  if (center?.chat_profile_id) {
    const { matchesTextModel } = require("./model-profiles") as typeof import("./model-profiles")
    const selected = Array.isArray(center.profiles) && center.profiles.find(profile => profile?.id === center.chat_profile_id && profile.llm)
    if (!selected || !matchesTextModel(updated.llm, nextLlmKey, selected)) center.chat_profile_id = null
  }
  let inherited = false
  if (updated.vision) {
    updated.vision.api_key = nextVisionKey
    const candidate = resolveInheritedVisionApiKey({
      llmBaseUrl: updated.llm.base_url, llmModelName: updated.llm.model_name,
      llmApiKey: updated.llm.api_key, llmProtocol: updated.llm.protocol,
      visionBaseUrl: updated.vision.base_url, visionModelName: updated.vision.model_name,
      visionApiKey: nextVisionKey, visionProtocol: updated.vision.protocol,
    })
    if (isPlaceholderVisionKey(nextVisionKey) && (updated.llm.protocol ?? "openai") === (updated.vision.protocol ?? "openai") && endpointsMatch(updated.llm, updated.vision)) {
      updated.vision.api_key = candidate ?? ""
      inherited = true
      // Inherited credentials are runtime-only, not a stored vision key.
      nextVisionKey = ""
    }
  }
  projectShellOnto(updated)
  return saveConfigSnapshot(updated, nextLlmKey, nextVisionKey, inherited, captureReceipt)
}

/**
 * Deprecated DeepSeek chat model ids and their V4 successors.
 *
 * Per the official DeepSeek API changelog (2026-04-24), `deepseek-chat` and
 * `deepseek-reasoner` are retired on 2026-07-24 15:59 UTC. During the transition
 * BOTH legacy names resolve to `deepseek-v4-flash` (chat = non-thinking mode,
 * reasoner = thinking mode) — so `deepseek-v4-flash` is the behavior-preserving
 * target and also CMspark's default. Users who want the higher-tier model can set
 * `deepseek-v4-pro` manually.
 */
const DEPRECATED_MODEL_MAP: Readonly<Record<string, string>> = {
  "deepseek-chat": "deepseek-v4-flash",
  "deepseek-reasoner": "deepseek-v4-flash",
}

export interface ModelMigration {
  migrated: boolean
  from?: string
  to?: string
}

/**
 * Migrate a deprecated DeepSeek chat model id to its V4 successor.
 *
 * If the configured `llm.model_name` is a legacy id, rewrite it in place via the
 * atomic saveConfig path (H3: tmp+rename, 0o600) so a legacy config keeps working
 * past the 2026-07-24 retirement without a hard break, and return what changed so
 * the caller can log it. Idempotent — a no-op once the model is already a V4 id.
 * Only EXACT-match legacy ids are rewritten; custom/other models (and the higher-
 * tier `deepseek-v4-pro`) are left untouched. An invalid saved reasoning effort is
 * normalized to its default so it cannot block migration; other settings are preserved
 * by deepMerge. Runs at startup before the model-validity probe
 * so the probe validates the migrated name.
 */
export function migrateLegacyModelName(): ModelMigration {
  const cfg = getConfig()
  const target = DEPRECATED_MODEL_MAP[cfg.llm.model_name]
  if (!target) return { migrated: false }
  // Submit only the changed fields; the runtime key may be an environment fallback.
  saveConfig({ llm: { model_name: target, reasoning_effort: effectiveReasoningEffort(cfg.llm.reasoning_effort) } as LlmConfig })
  return { migrated: true, from: cfg.llm.model_name, to: target }
}

function deepMerge(target: any, source: any): any {
  const result = { ...target }
  for (const key of Object.keys(source)) {
    if (isPrototypePollutionKey(key)) continue
    if (source[key] && typeof source[key] === "object" && !Array.isArray(source[key])) {
      result[key] = deepMerge(target[key] || {}, source[key])
    } else {
      result[key] = source[key]
    }
  }
  return result
}

export function getConfigDir(): string {
  // Honor live CMSPARK_DATA_DIR so tests can retarget without reloading this module.
  // Production sets the env before process start; DATA_DIR remains the import-time default.
  return process.env.CMSPARK_DATA_DIR || DATA_DIR
}

export function getLogDir(): string {
  return path.join(getConfigDir(), "logs")
}

export function getLockFilePath(): string {
  if (os.platform() === "win32") {
    // Windows named pipe.  Must NOT be a filesystem path.
    return "\\\\?\\pipe\\cmspark-agent-lock"
  }
  return path.join(getConfigDir(), "daemon.sock")
}

/**
 * Live-resolve the daemon PID file path under getConfigDir() (#406).
 * Callers are all daemon lifecycle / tray status (index.ts, menu-bar-agent.ts,
 * ws/lifecycle.ts) — a daemon run keeps CMSPARK_DATA_DIR constant for the whole
 * process, so live == frozen in production; live keeps tests that retarget the
 * data dir after import consistent with getConfigDir()/getLogDir().
 */
export function getPidFilePath(): string {
  return path.join(getConfigDir(), "daemon.pid")
}
