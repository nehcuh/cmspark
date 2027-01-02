import type { LlmProtocol } from "../llm/protocol"
/** Personal tasks are durable user-owned records, independent of Agent MissionBoard. */
export type ActivityModelMode = "ocr" | "vision" | "dedicated" | "qwen"
export interface ActivityVisionModel { base_url: string; model_name: string; api_key: string; protocol?: LlmProtocol; api_key_set?: boolean }
export interface ActivityRect { x: number; y: number; width: number; height: number }
export interface ActivityChatProfile {
  window_class: string
  width: number
  height: number
  logical_width?: number
  logical_height?: number
  content: ActivityRect
  title: ActivityRect
  allowed_titles: string[]
}
export interface ActivityChatScope { app_id: string; profiles: ActivityChatProfile[] }
export interface ActivityPreview {
  app_id: string; app_name: string; window_title: string; window_class: string
  logical_width?: number; logical_height?: number
  width: number; height: number; image_data_url: string
}
export interface ActivityFixedWindow { id: string; app_id: string; title: string; paused?: boolean }
export interface ActivityWindowStatus { status: string; reason?: string; display?: string; last_checked_at?: string; last_saved_at?: string }
export interface ActivityConfig {
  fixed_windows?: ActivityFixedWindow[]
  image_output_tokens?: number

  chat_scopes?: ActivityChatScope[]
  extraction_mode?: ActivityModelMode
  extraction_prompt?: string
  title_ai_enabled?: boolean
  title_ai_consent?: string
  image_ai_enabled?: boolean
  /** Backend-owned binding to the exact processing target. */
  image_ai_consent?: string
  dedicated_vision?: ActivityVisionModel
  ocr_language?: 'zh-Hans' | 'zh-Hant' | 'en-US'
  enabled: boolean
  allowed_apps: string[]
  interval_ms: number
  ocr_ai_enabled: boolean
  retention_days: number
  max_storage_mb: number
}
export interface ActivityApp { app_id: string; app_name: string; window_state?: 'visible' | 'minimized' | 'hidden' | 'none' }
export type ActivityRecognition =
  | { status: 'saved'; reason: string }
  | { status: 'queued' | 'running'; target: string; automatic?: boolean }
  | { status: 'complete'; completed_at: string; candidates: number }
  | { status: 'failed'; completed_at: string; code: string; reason: string }
export interface ActivitySource {
  binding_id?: string
  recognition?: ActivityRecognition
  /** Target that produced the drafts, retained across retries and absent on legacy sources. */
  last_completed_target?: string
  id: string
  captured_at: string
  app_id: string
  app_name: string
  window_title: string
  conversation_title?: string
  ocr_text: string
  sha256: string
  bytes: number
  origin?: 'foreground' | 'fixed_window' | 'manual_import'
  deleted?: boolean
}
export interface TaskEvidence {
  action_quote?: string
  context_quote?: string
  deadline_text?: string

  source_id: string
  app_id: string
  group: string
  sender: string
  message_time: string
  quote: string
}
export interface TodoCandidate {
  id: string
  revision: number
  created_at: string
  title: string
  owner: string
  tracker?: string
  due_at: string | null
  feedback_to: string
  feedback_required: boolean
  evidence: TaskEvidence
  status: 'pending' | 'confirmed' | 'dismissed'
  todo_id?: string
}
export interface PersonalTodo {
  id: string
  revision: number
  created_at: string
  updated_at: string
  title: string
  owner: string
  tracker?: string
  due_at: string | null
  remind_at: string | null
  feedback_to: string
  feedback_required: boolean
  kind: 'own' | 'supervise'
  handling_status: 'open' | 'done'
  feedback_status: 'pending' | 'done' | 'not_required'
  evidence: TaskEvidence
  reminder: { status: 'none' | 'scheduled' | 'attempting' | 'submitted' | 'failed' | 'unknown'; attempted_at?: string; error?: string }
}
export interface ActivityState {
  version: 1
  revision: number
  config: ActivityConfig
  sources: ActivitySource[]
  candidates: TodoCandidate[]
  todos: PersonalTodo[]
}
export interface ActivityRuntime {
  platform: string
  fixed_window_supported?: boolean
  fixed_window_status?: Record<string, ActivityWindowStatus>
  chat_scope_supported?: boolean
  capture_mode?: 'automatic' | 'manual-only'
  platform_note?: string
  supported: boolean
  running: boolean
  scanning: boolean
  last_scan_at: string | null
  last_success_at: string | null
  status: string
  error: string | null
  scope_note?: string | null
  model_target_ids?: Record<string, string>
  model_targets?: Record<string, string>
  model_target?: string
  model_target_id?: string
  /** Current processing receiver, and its strict fingerprint for one-time confirmation. */
  model_receiver?: string
  model_receiver_id?: string
  /** Why the current target cannot receive anything; never a receiver label. */
  model_unavailable?: string
  /** Purpose default for the activity image output cap when no explicit value is set. */
  image_output_tokens_default?: number
  coverage: string
}
export type ActivityWireState = Omit<ActivityState, 'sources'> & { sources: Array<Omit<ActivitySource, 'ocr_text'>>; runtime: ActivityRuntime }
export class ActivityError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'ActivityError' }
}
export const DEFAULT_ACTIVITY_CONFIG: ActivityConfig = {
  enabled: false, allowed_apps: [], ocr_language: 'zh-Hans', interval_ms: 30_000, ocr_ai_enabled: false,
  retention_days: 14, max_storage_mb: 512,
}
export const PROTECTED_APPS = /(?:keychainaccess|1password|onepassword|bitwarden|lastpass|keepass|dashlane|authy|authenticator|systempreferences|loginwindow|screenlock|securityagent|authorizationhost|passwords|wallet|metamask|ledger|exodus|secretive|logonui|credentialuibroker|lockapp|winlogon|consent\.exe|screensaver|screenlock|kscreenlocker|gnome-shell|gdm|lightdm|sddm)/i
export function isActivityAppId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{2,199}$/.test(value) &&
    (!/^(?:win|linux)\./.test(value) || /^(?:win|linux)\.[a-f0-9]{64}$/.test(value)) && !PROTECTED_APPS.test(value)
}
export const COVERAGE = '仅记录已授权且位于前台的应用窗口可见内容；不会切换聊天、滚动或读取未显示消息。提醒要求本机 Companion 运行；系统可能抑制通知。'
