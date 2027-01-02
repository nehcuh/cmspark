import { validReviewRequest } from "../orchestrator/fleet-review"
import { isSttModelId } from "../voice/local-stt-models"
import { validMiniTranslationRequest } from "../mini/translation-contract"
import { taskWindowNonce, validTaskWindowTurn } from "../llm/task-window"
import { validChatContext } from "../llm/chat-context"
import { validCockpitIdleRequest } from "./cockpit-idle"
import { validCockpitBridgeMessage } from "./cockpit-native-bridge"
// WS message shape validation (layer 1 fail-closed fence).
// Extracted from server.ts (C10-A mechanical split) — zero behavior change.
// Re-exported from server.ts for test/public API stability.
//
// FREEZE: NEW client→server message types MUST register a validator key here
// (keep lockstep with message-router case arms — see ws-router-validator-lockstep.test).

import { validateSiteCounterMessage } from "../message-router/handlers/site-counter"
import { STT_MAX_CHUNK_BYTES, STT_MAX_RECORD_MS } from "../voice/session-caps"
import { validateProjectRequest } from "../threads/project-store"
import { hasMeetingPcmFields, validMeetingPcmMessage } from "../voice/meeting-pcm-schema"
import { validMeetingAsrMessage } from "../voice/external-asr-meeting"
import { validMeetingLiveMessage } from "../meeting/meeting-live-schema"
import { validTranslationRequest } from "../meeting/meeting-translation"
import { validMeetingAssistMessage } from "../meeting/meeting-assist-schema"
import { validMinutesEdit } from "../meeting/meeting-minutes-edit"
import { validVisualMessage } from "../meeting/meeting-visual-schema"
import { validRecordingRead } from "../meeting/meeting-recordings"
import { isSafeMeetingId } from "../meeting/meeting-paths"
import { validBinaryDriftMessage } from "../apps/binary-drift-state"
import { validateActivityMessage } from "../activity"
import { validateSettingsAssistantMessage } from "../settings-assistant"
import { isModelCenterAction } from "../model-center"
function personalWorkspaceSchema(message: any): WsValidationResult {
  const valid = message.type.startsWith("settings.assistant.") ? validateSettingsAssistantMessage(message) : validateActivityMessage(message)
  return valid ? { valid: true } : { valid: false, error: "Invalid personal workspace request" }
}
function projectSchema(message: any): WsValidationResult {
  const { type, id, ...rest } = message
  if (id !== undefined && (typeof id !== "string" || id.length > 200)) return { valid: false, error: "Invalid project correlation" }
  try { validateProjectRequest(type, rest); return { valid: true } }
  catch { return { valid: false, error: "Invalid project metadata" } }
}

// --- WS message validation ---

export interface WsValidationResult {
  valid: boolean
  error?: string
}

function meetingAsrSchema(message: any): WsValidationResult {
  return validMeetingAsrMessage(message) ? { valid: true } : { valid: false, error: "Invalid meeting ASR request" }
}

function translationSchema(message: any): WsValidationResult {
  return validTranslationRequest(message) ? { valid: true } : { valid: false, error: "Invalid translation request" }
}

function validMeetingBaseRevision(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}

function meetingKnowledgeExportSchema(m: any): WsValidationResult {
  if (m.v !== 1) return { valid: false, error: `${m.type} requires v:1` }
  const hasMeeting = (typeof m.meeting_id === "string" && m.meeting_id.length > 0 && m.meeting_id.length <= 80) ||
    (typeof m.id === "string" && m.id.length > 0 && m.id.length <= 80)
  if (!hasMeeting) return { valid: false, error: `${m.type} requires meeting_id` }
  if (m.meeting_id !== undefined && (typeof m.meeting_id !== "string" || m.meeting_id.length > 80)) {
    return { valid: false, error: "Invalid meeting id" }
  }
  if (m.id !== undefined && (typeof m.id !== "string" || m.id.length > 200)) {
    return { valid: false, error: "Invalid request id" }
  }
  if (m.type === "meeting.export_knowledge") {
    if (typeof m.consent_token !== "string" || m.consent_token.length !== 36) {
      return { valid: false, error: "Invalid minutes consent token" }
    }
  } else if (m.consent_token !== undefined) {
    return { valid: false, error: "Invalid minutes consent token" }
  }
  return { valid: true }
}

function videoCommand(m: any, offset: boolean): WsValidationResult {
  if (m.v !== 1) return { valid: false, error: `${m.type} requires v:1` }
  if (typeof m.id !== "string" || !m.id.startsWith("mtg_") || m.id.length > 80) return { valid: false, error: `${m.type} requires meeting id` }
  if (typeof m.capture_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(m.capture_id)) {
    return { valid: false, error: `${m.type} requires capture_id` }
  }
  if (offset && (!Number.isSafeInteger(m.offset) || m.offset < 0)) return { valid: false, error: `${m.type} requires offset` }
  return { valid: true }
}

function meetingMinutesSchema(m: any): WsValidationResult {
  if (m.v !== 1) return { valid: false, error: `${m.type} requires v:1` }
  if (!validMeetingBaseRevision(m.expected_revision)) {
    return { valid: false, error: "Invalid minutes revision" }
  }
  if (m.reference_notes !== undefined && (typeof m.reference_notes !== "string" || m.reference_notes.length > 100_000)) {
    return { valid: false, error: "参考笔记必须为文本，且不能超过 100000 字" }
  }
  if (m.reference_name !== undefined && (typeof m.reference_name !== "string" || m.reference_name.length > 255)) {
    return { valid: false, error: "参考文件名无效或过长" }
  }
  if (m.text !== undefined && (typeof m.text !== "string" || m.text.length > 200_000)) {
    return { valid: false, error: "转写必须为文本，且不能超过 200000 字" }
  }
  const hasId = (typeof m.id === "string" && m.id) || (typeof m.meeting_id === "string" && m.meeting_id)
  if (!hasId && !m.text?.trim()) return { valid: false, error: `${m.type} requires id and/or text` }
  if (m.template_md !== undefined && (typeof m.template_md !== "string" || m.template_md.length > 16_384)) {
    return { valid: false, error: "纪要模板必须为文本，且不能超过 16384 字" }
  }
  if (m.include_visual !== undefined && typeof m.include_visual !== "boolean") {
    return { valid: false, error: "include_visual must be a boolean" }
  }
  if (m.consent_token !== undefined && (m.type !== "meeting.generate_minutes" || typeof m.consent_token !== "string" || m.consent_token.length !== 36)) {
    return { valid: false, error: "Invalid minutes consent token" }
  }
  if (m.selected_confirmed !== undefined && (!Number.isSafeInteger(m.selected_confirmed) || m.selected_confirmed < 1 || m.selected_confirmed > 16)) return { valid: false, error: "Invalid selected material count" }
  if (m.visual_frames_confirmed !== undefined && (m.type !== "meeting.generate_minutes" ||
      !Number.isSafeInteger(m.visual_frames_confirmed) || m.visual_frames_confirmed < 1 || m.visual_frames_confirmed > 240)) {
    return { valid: false, error: "Invalid confirmed visual frame count" }
  }
  return { valid: true }
}

export function validateWsMessage(msg: any, rawBytes?: number): WsValidationResult {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return { valid: false, error: "Message must be an object" }
  }
  if (typeof msg.type !== "string" || !msg.type) {
    return { valid: false, error: "Message type must be a non-empty string" }
  }
  if (msg.queue_contract !== undefined || (hasMeetingPcmFields(msg) && (msg.type.startsWith("voice.stt.") || msg.type === "meeting.start" || msg.type === "meeting.end"))) {
    if (!validMeetingPcmMessage(msg)) return { valid: false, error: "Invalid continuous meeting PCM message" }
    if (msg.type !== "voice.stt.start" || msg.engine === "meeting-external") return { valid: true }
  }

  if (["chat.create", "chat.regenerate", "file.upload"].includes(msg.type) && msg.context_tab_id !== undefined) {
    if (!Number.isSafeInteger(msg.context_tab_id) || msg.context_tab_id < 0) {
      return { valid: false, error: "context_tab_id must be a non-negative safe integer" }
    }
  }

  if (["chat.create", "chat.regenerate", "file.upload"].includes(msg.type) &&
      msg.chat_context !== undefined && !validChatContext(msg.chat_context)) {
    return { valid: false, error: "Invalid chat_context selection" }
  }

  if ((msg.task_window !== undefined && (msg.type !== "chat.create" || !validTaskWindowTurn(msg))) ||
      (msg.task_window_nonce !== undefined && (msg.type !== "chat.abort" || !taskWindowNonce(msg.task_window_nonce)))) {
    return { valid: false, error: "Invalid background window request" }
  }
  // Known message types with required field validation
  const visualSchema = (m: any): WsValidationResult => validVisualMessage(m, rawBytes)
    ? { valid: true } : { valid: false, error: "Invalid meeting visual request" }
  const liveSchema = (m: any): WsValidationResult => validMeetingLiveMessage(m)
    ? { valid: true } : { valid: false, error: "Invalid meeting assistant request" }
  const validators: Record<string, (m: any) => WsValidationResult> = {
    "meeting.visual.prepare": (m) => visualSchema(m),
    "meeting.visual.execute": (m) => visualSchema(m),
    "meeting.visual.cancel": (m) => visualSchema(m),
    "meeting.visual.list": (m) => visualSchema(m),
    "meeting.visual.remove": (m) => visualSchema(m),
    "meeting.visual.recover": (m) => visualSchema(m),
    "activity.state": (m) => personalWorkspaceSchema(m),
    "activity.apps": (m) => personalWorkspaceSchema(m),
    "activity.bind_window": (m) => personalWorkspaceSchema(m),
    "activity.unbind_window": (m) => personalWorkspaceSchema(m),
    "activity.pause_window": (m) => personalWorkspaceSchema(m),
    "activity.preview": (m) => personalWorkspaceSchema(m),
    "activity.preview_ocr": (m) => personalWorkspaceSchema(m),
    "activity.configure": (m) => personalWorkspaceSchema(m),
    "activity.import": (m) => personalWorkspaceSchema(m),
    "activity.scan": (m) => personalWorkspaceSchema(m),
    "activity.analyze": (m) => personalWorkspaceSchema(m),
    "activity.source": (m) => personalWorkspaceSchema(m),
    "activity.delete": (m) => personalWorkspaceSchema(m),
    "todo.confirm": (m) => personalWorkspaceSchema(m),
    "todo.create": (m) => personalWorkspaceSchema(m),
    "todo.update": (m) => personalWorkspaceSchema(m),
    "todo.dismiss": (m) => personalWorkspaceSchema(m),
    "settings.assistant.propose": (m) => personalWorkspaceSchema(m),
    "settings.assistant.apply": (m) => personalWorkspaceSchema(m),
    "cockpit.bridge.hello": m => validCockpitBridgeMessage(m) ? { valid: true } : { valid: false, error: "Invalid cockpit bridge identity" },
    "cockpit.bridge.bound": m => validCockpitBridgeMessage(m) ? { valid: true } : { valid: false, error: "Invalid cockpit bridge identity" },
    "cockpit.bridge.retire": m => validCockpitBridgeMessage(m) ? { valid: true } : { valid: false, error: "Invalid cockpit bridge identity" },
    "cockpit.idle.get": m => validCockpitIdleRequest(m) ? { valid: true } : { valid: false, error: "Invalid cockpit idle observation" },
    "desktop.browser.peer.result": m => typeof m.id === "string" && m.id.length > 0 && m.id.length <= 128 && !/[^a-zA-Z0-9_-]/.test(m.id) && typeof m.ok === "boolean" && Object.keys(m).every(k => ["type", "id", "ok", "data"].includes(k))
      ? { valid: true } : { valid: false, error: "Invalid browser metadata result" },
    "desktop.open": m => Object.keys(m).some(k => !["type", "view", "id"].includes(k)) || (m.view !== undefined && m.view !== "compact" && m.view !== "workspace") || (m.id !== undefined && (typeof m.id !== "string" || m.id.length > 200))
      ? { valid: false, error: "Invalid desktop window request" } : { valid: true },
    "project.list": (m) => projectSchema(m),
    "project.create": (m) => projectSchema(m),
    "project.rename": (m) => projectSchema(m),
    "project.archive": (m) => projectSchema(m),
    "project.restore": (m) => projectSchema(m),
    "thread.project.set": (m) => projectSchema(m),
    "site.counter.status": (m) => validateSiteCounterMessage(m),
    "site.counter.reset": (m) => validateSiteCounterMessage(m),
    "chat.create": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "chat.create requires thread_id" }
      if (typeof m.message !== "string") return { valid: false, error: "chat.create requires message string" }
      if (m.skill_ids !== undefined && !Array.isArray(m.skill_ids)) return { valid: false, error: "skill_ids must be an array" }
      // Optional site-knowledge context (not a security gate)
      if (m.hostname !== undefined && typeof m.hostname !== "string") return { valid: false, error: "hostname must be a string" }
      if (m.url !== undefined && typeof m.url !== "string") return { valid: false, error: "url must be a string" }
      // P1.5 @ thread refs
      if (m.context_refs !== undefined) {
        if (!Array.isArray(m.context_refs)) return { valid: false, error: "context_refs must be an array" }
        if (m.context_refs.length > 8) return { valid: false, error: "context_refs max 8" }
      }
      if (m.enqueue !== undefined && typeof m.enqueue !== "boolean") {
        return { valid: false, error: "enqueue must be a boolean" }
      }
      return { valid: true }
    },
    "chat.steer": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "chat.steer requires thread_id" }
      }
      if (typeof m.message !== "string" || !m.message.trim()) {
        return { valid: false, error: "empty_steer" }
      }
      return { valid: true }
    },
    "chat.abort": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "chat.abort requires thread_id" }
      return { valid: true }
    },
    "chat.regenerate": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "chat.regenerate requires thread_id" }
      if (typeof m.message_id !== "string" || !m.message_id) return { valid: false, error: "chat.regenerate requires message_id" }
      if (m.message !== undefined && typeof m.message !== "string") return { valid: false, error: "chat.regenerate message must be a string" }
      if (m.hostname !== undefined && typeof m.hostname !== "string") return { valid: false, error: "hostname must be a string" }
      if (m.url !== undefined && typeof m.url !== "string") return { valid: false, error: "url must be a string" }
      return { valid: true }
    },
    "composer.lease.get": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "composer.lease.get requires thread_id" }
      }
      return { valid: true }
    },
    "composer.lease.claim": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "composer.lease.claim requires thread_id" }
      }
      if (m.holder !== "overlay" && m.holder !== "panel") {
        return { valid: false, error: 'composer.lease.claim holder must be "overlay" | "panel"' }
      }
      if (typeof m.rev !== "number" || !Number.isInteger(m.rev)) {
        return { valid: false, error: "composer.lease.claim requires rev number" }
      }
      return { valid: true }
    },
    "composer.lease.release": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "composer.lease.release requires thread_id" }
      }
      if (typeof m.rev !== "number" || !Number.isInteger(m.rev)) {
        return { valid: false, error: "composer.lease.release requires rev number" }
      }
      return { valid: true }
    },
    "composer.lease.release_overlay": () => ({ valid: true }),
    "companion.ui.rect": (m) => {
      if (typeof m.surface !== "string" || !m.surface) {
        return { valid: false, error: "companion.ui.rect requires surface" }
      }
      return { valid: true }
    },
    "thread.create": (m) => {
      if (m.alias !== undefined && typeof m.alias !== "string") return { valid: false, error: "alias must be a string" }
      if (m.id !== undefined && typeof m.id !== "string") return { valid: false, error: "id must be a string" }
      return { valid: true }
    },
    "thread.delete": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "thread.delete requires thread_id" }
      if (m.mode !== undefined && m.mode !== "trash" && m.mode !== "hard") {
        return { valid: false, error: "thread.delete mode must be trash|hard" }
      }
      return { valid: true }
    },
    "thread.batch_delete": (m) => {
      if (m.probe !== undefined) {
        return m.probe === "only_empty" && Array.isArray(m.thread_ids) && m.thread_ids.length === 0
          ? { valid: true }
          : { valid: false, error: "thread.batch_delete probe requires only_empty and empty thread_ids" }
      }
      if (!Array.isArray(m.thread_ids) || m.thread_ids.length === 0) {
        return { valid: false, error: "thread.batch_delete requires non-empty thread_ids" }
      }
      if (m.thread_ids.length > 50) {
        return { valid: false, error: "thread.batch_delete max 50 threads" }
      }
      if (!m.thread_ids.every((id: unknown) => typeof id === "string" && id.length > 0)) {
        return { valid: false, error: "thread.batch_delete thread_ids must be non-empty strings" }
      }
      if (m.mode !== undefined && m.mode !== "trash" && m.mode !== "hard") {
        return { valid: false, error: "thread.batch_delete mode must be trash|hard" }
      }
      if (m.only_empty !== undefined && (typeof m.only_empty !== "boolean" || (m.only_empty && m.mode !== "hard"))) {
        return { valid: false, error: "thread.batch_delete only_empty requires a boolean and mode=hard" }
      }
      return { valid: true }
    },
    "thread.restore": (m) => {
      const hasOne = typeof m.thread_id === "string" && m.thread_id
      const hasMany = Array.isArray(m.thread_ids) && m.thread_ids.length > 0
      if (!hasOne && !hasMany) {
        return { valid: false, error: "thread.restore requires thread_id or thread_ids" }
      }
      return { valid: true }
    },
    "thread.suggest_cleanup": () => ({ valid: true }),
    "thread.batch_auto_title": (m) => {
      if (m.thread_ids !== undefined) {
        if (!Array.isArray(m.thread_ids)) {
          return { valid: false, error: "thread_ids must be an array" }
        }
        if (m.thread_ids.length > 50) {
          return { valid: false, error: "thread.batch_auto_title max 50 thread_ids" }
        }
      }
      return { valid: true }
    },
    "thread.extract_digest": (m) => {
      const hasOne = typeof m.thread_id === "string" && m.thread_id
      const hasMany = Array.isArray(m.thread_ids) && m.thread_ids.length > 0
      if (!hasOne && !hasMany) {
        return { valid: false, error: "thread.extract_digest requires thread_id or thread_ids" }
      }
      if (hasMany && m.thread_ids.length > 20) {
        return { valid: false, error: "thread.extract_digest max 20 threads" }
      }
      return { valid: true }
    },
    "knowledge.related": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.related requires id" }
      }
      if (m.limit !== undefined && (typeof m.limit !== "number" || m.limit < 1 || m.limit > 3)) {
        return { valid: false, error: "knowledge.related limit must be 1–3" }
      }
      return { valid: true }
    },
    "thread.distill_preview": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.distill_preview requires thread_id" }
      }
      return { valid: true }
    },
    // #433 P1 读路径（spec §3a）——shape 与 router 内二次校验双层。
    "thread.search": (m) => {
      if (typeof m.query !== "string" || !m.query.trim()) {
        return { valid: false, error: "thread.search requires non-empty query" }
      }
      if (m.limit !== undefined && (typeof m.limit !== "number" || !Number.isFinite(m.limit) || m.limit < 1 || m.limit > 20)) {
        return { valid: false, error: "thread.search limit must be 1–20" }
      }
      return { valid: true }
    },
    "thread.peek": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.peek requires thread_id" }
      }
      return { valid: true }
    },
    "thread.related": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.related requires thread_id" }
      }
      if (m.limit !== undefined && (typeof m.limit !== "number" || m.limit < 1 || m.limit > 20)) {
        return { valid: false, error: "thread.related limit must be 1–20" }
      }
      return { valid: true }
    },
    "thread.cleanup_empty": () => ({ valid: true }),
    "thread.select": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "thread.select requires thread_id" }
      return { valid: true }
    },
    "thread.fork": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "thread.fork requires thread_id" }
      if (typeof m.message_id !== "string" || !m.message_id) return { valid: false, error: "thread.fork requires message_id" }
      return { valid: true }
    },
    "thread.update": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "thread.update requires thread_id" }
      if (!m.updates || typeof m.updates !== "object") return { valid: false, error: "thread.update requires updates object" }
      return { valid: true }
    },
    "thread.execution_policy.set": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.execution_policy.set requires thread_id" }
      }
      if (m.policy !== "default" && m.policy !== "plan_readonly") {
        return { valid: false, error: "thread.execution_policy.set requires policy: default | plan_readonly" }
      }
      return { valid: true }
    },
    "thread.run_progress.toggle": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.run_progress.toggle requires thread_id" }
      }
      if (typeof m.item_id !== "string" || !m.item_id) {
        return { valid: false, error: "thread.run_progress.toggle requires item_id" }
      }
      return { valid: true }
    },
    // L-2 (#388) loop kernel: explicit arm / stop (user_gesture enforced by the router).
    "task_loop.arm": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "task_loop.arm requires thread_id" }
      }
      if (m.source !== undefined && m.source !== "suggestion_card" && m.source !== "explicit_command") {
        return { valid: false, error: "task_loop.arm source must be suggestion_card | explicit_command" }
      }
      return { valid: true }
    },
    "task_loop.stop": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "task_loop.stop requires thread_id" }
      }
      return { valid: true }
    },
    // #513 fleet suggestion dismissal — records the silence window companion-side.
    "fleet.suggest.dismiss": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "fleet.suggest.dismiss requires thread_id" }
      }
      return { valid: true }
    },
    "overlay.shell.open": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "overlay.shell.open requires thread_id" }
      }
      return { valid: true }
    },
    "mini.request": (m) => typeof m.id === "string" && m.id.length <= 100 && (["claim", "target", "ocr", "ask", "search", "read"].includes(m.op) || validMiniTranslationRequest(m))
      ? { valid: true } : { valid: false, error: "invalid mini.request" },
    "ui.open_sidepanel": () => ({ valid: true }),
    "ui.command": (m) => {
      if (typeof m.action !== "string" || !m.action.trim()) {
        return { valid: false, error: "ui.command requires action" }
      }
      return { valid: true }
    },
    "ui.open_sidepanel.result": (m) => {
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "ui.open_sidepanel.result requires id" }
      if (typeof m.ok !== "boolean") return { valid: false, error: "ui.open_sidepanel.result requires ok boolean" }
      if (m.error !== undefined && typeof m.error !== "string") return { valid: false, error: "error must be a string" }
      return { valid: true }
    },
    "skill.activate": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "skill.activate requires thread_id" }
      if (typeof m.skill_name !== "string" || !m.skill_name) return { valid: false, error: "skill.activate requires skill_name" }
      return { valid: true }
    },
    "skill.deactivate": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "skill.deactivate requires thread_id" }
      if (typeof m.skill_name !== "string" || !m.skill_name) return { valid: false, error: "skill.deactivate requires skill_name" }
      return { valid: true }
    },
    "skill.import": (m) => {
      if (!m.url && !m.content) return { valid: false, error: "skill.import requires url or content" }
      if (m.url !== undefined && typeof m.url !== "string") return { valid: false, error: "url must be a string" }
      if (m.content !== undefined && typeof m.content !== "string") return { valid: false, error: "content must be a string" }
      return { valid: true }
    },
    "skill.delete": (m) => {
      if (typeof m.skill_name !== "string" || !m.skill_name) return { valid: false, error: "skill.delete requires skill_name" }
      return { valid: true }
    },
    "skill.export": (m) => {
      if (typeof m.skill_name !== "string" || !m.skill_name) return { valid: false, error: "skill.export requires skill_name" }
      return { valid: true }
    },
    "skill.craft": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "skill.craft requires thread_id" }
      return { valid: true }
    },
    "config.set": (m) => {
      if (!m.config || typeof m.config !== "object") return { valid: false, error: "config.set requires config object" }
      return { valid: true }
    },
    "history.query": () => ({ valid: true }),
    "history.export": () => ({ valid: true }),
    "history.failure_events": () => ({ valid: true }),
    "security.confirmation.response": (m) => {
      if (typeof m.confirmation_id !== "string" || !m.confirmation_id) return { valid: false, error: "confirmation_id required" }
      if (typeof m.approved !== "boolean") return { valid: false, error: "approved must be a boolean" }
      return { valid: true }
    },
    "computer.task.abort": (m) => {
      if (typeof m.task_id !== "string" || !m.task_id) return { valid: false, error: "computer.task.abort requires task_id (a task id or '*')" }
      return { valid: true }
    },
    "acp.list": () => ({ valid: true }),
    "acp.sessions.list": (m) => typeof m.thread_id === "string" && !!m.thread_id &&
      Buffer.byteLength(m.thread_id) <= 256 && !/[\x00-\x1f\x7f]/.test(m.thread_id) &&
      typeof m.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(m.request_id)
      ? { valid: true } : { valid: false, error: "acp.sessions.list requires owner/request" },
    "acp.rediscover": () => ({ valid: true }),
    "acp.adopt_discovered": () => ({ valid: true }),
    "acp.session.inspect": (m) => typeof m.thread_id === "string" && !!m.thread_id && m.user_gesture === true &&
      Buffer.byteLength(m.thread_id) <= 256 && !/[\x00-\x1f\x7f]/.test(m.thread_id) &&
      typeof m.session_id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(m.session_id) &&
      typeof m.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(m.request_id)
      ? { valid: true } : { valid: false, error: "acp.session.inspect requires session/thread/request and explicit user gesture" },
    "acp.session.prepare_manual_entry": (m) => {
      if (typeof m.session_id !== "string" || !m.session_id || typeof m.thread_id !== "string" || !m.thread_id ||
          typeof m.request_id !== "string" || !/^[A-Za-z0-9:_-]{1,100}$/.test(m.request_id) || m.user_gesture !== true)
        return { valid: false, error: "acp.session.prepare_manual_entry requires session/thread/request and explicit user gesture" }
      return { valid: true }
    },
    "acp.session.cancel": (m) => {
      if (typeof m.session_id !== "string" || !m.session_id) {
        return { valid: false, error: "acp.session.cancel requires session_id" }
      }
      return { valid: true }
    },
    "acp.session.followup": (m) => {
      if (typeof m.session_id !== "string" || !m.session_id) {
        return { valid: false, error: "acp.session.followup requires session_id" }
      }
      if (typeof m.goal !== "string" || !m.goal.trim()) {
        return { valid: false, error: "acp.session.followup requires goal" }
      }
      return { valid: true }
    },
    "acp.session.prompt": (m) => {
      if (typeof m.session_id !== "string" || !m.session_id) {
        return { valid: false, error: "acp.session.prompt requires session_id" }
      }
      const text = m.text ?? m.goal
      if (typeof text !== "string" || !String(text).trim()) {
        return { valid: false, error: "acp.session.prompt requires text" }
      }
      return { valid: true }
    },
    "acp.ui_start": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "acp.ui_start requires thread_id" }
      }
      if (m.session_id !== undefined) {
        return typeof m.session_id === "string" && m.session_id.length > 0 && m.session_id.length <= 100
          ? { valid: true } : { valid: false, error: "acp.ui_start requires a valid selected session_id" }
      }
      if (typeof m.agent_id !== "string" || !m.agent_id) {
        return { valid: false, error: "acp.ui_start requires agent_id" }
      }
      if (typeof m.goal !== "string" || !m.goal.trim()) {
        return { valid: false, error: "acp.ui_start requires goal" }
      }
      return { valid: true }
    },
    "acp.apply_diff": (m) => {
      if (typeof m.session_id !== "string" || !m.session_id) {
        return { valid: false, error: "acp.apply_diff requires session_id" }
      }
      return { valid: true }
    },
    // B-lite S1: git one-line — workspace_root or thread_id (handler resolves)
    "coding.git_status": (m) => {
      const hasRoot =
        typeof m.workspace_root === "string" && m.workspace_root.trim().length > 0
      const hasWs =
        typeof m.workspace === "string" && String(m.workspace).trim().length > 0
      const hasThread =
        typeof m.thread_id === "string" && m.thread_id.trim().length > 0
      if (!hasRoot && !hasWs && !hasThread) {
        return {
          valid: false,
          error: "coding.git_status requires workspace_root or thread_id",
        }
      }
      return { valid: true }
    },
    "acp.workspace_status": (m) => {
      const hasRoot =
        typeof m.workspace_root === "string" && m.workspace_root.trim().length > 0
      const hasThread =
        typeof m.thread_id === "string" && m.thread_id.trim().length > 0
      if (!hasRoot && !hasThread) {
        return {
          valid: false,
          error: "acp.workspace_status requires workspace_root or thread_id",
        }
      }
      return { valid: true }
    },
    "shell.exec.abort": (m) => {
      const hasTool =
        typeof m.tool_call_id === "string" && m.tool_call_id.length > 0
      const hasThread = typeof m.thread_id === "string" && m.thread_id.length > 0
      if (!hasTool && !hasThread) {
        return {
          valid: false,
          error: "shell.exec.abort requires tool_call_id and/or thread_id",
        }
      }
      return { valid: true }
    },
    "computer.evidence.open": (m) => {
      if (typeof m.task_id !== "string" || !m.task_id) return { valid: false, error: "computer.evidence.open requires task_id" }
      return { valid: true }
    },
    "computer.model.get_state": () => ({ valid: true }),
    // WP5 I3 登记项③（plan:480 M3）：熔断手动复位仅接受设置页声明来源——
    // 未知类型默认放行（本函数尾部），故此条目是真围栏；handler 层二次核查。
    "computer.model.reset_circuit_breaker": (m) => {
      if (m.source !== "settings") return { valid: false, error: 'computer.model.reset_circuit_breaker requires source:"settings" (settings-page only)' }
      return { valid: true }
    },
    // WP5-I4 WI-4.2 开关族（plan:538）：四路由同样仅设置页来源（双层围栏第一
    // 层；handler belt 为第二层，P6）。set_enabled/license_response 另强制形状。
    "computer.model.get_license": (m) => m.source === "settings" ? { valid: true } : { valid: false, error: "Settings source required" },
    "computer.model.set_enabled": (m) => {
      if (typeof m.enabled !== "boolean") return { valid: false, error: "computer.model.set_enabled requires enabled:boolean" }
      if (m.source !== "settings") return { valid: false, error: 'computer.model.set_enabled requires source:"settings" (settings-page only)' }
      return { valid: true }
    },
    "computer.model.license_response": (m) => {
      // D9: reset_decline clears a prior decline without accepting the license text.
      const isReset = m.reset_decline === true || m.resetDecline === true
      if (!isReset && typeof m.accepted !== "boolean") {
        return { valid: false, error: "computer.model.license_response requires accepted:boolean (or reset_decline:true)" }
      }
      if (m.source !== "settings") return { valid: false, error: 'computer.model.license_response requires source:"settings" (settings-page only)' }
      return { valid: true }
    },
    "computer.model.download": (m) => {
      if (m.source !== "settings") return { valid: false, error: 'computer.model.download requires source:"settings" (settings-page only)' }
      return { valid: true }
    },
    "computer.model.delete": (m) => {
      if (m.source !== "settings") return { valid: false, error: 'computer.model.delete requires source:"settings" (settings-page only)' }
      return { valid: true }
    },
    "computer.model.set_variant": (m) => {
      if (m.source !== "settings") return { valid: false, error: 'computer.model.set_variant requires source:"settings" (settings-page only)' }
      if (m.variant !== "2b" && m.variant !== "4b" && m.variant !== "8b") {
        return { valid: false, error: 'computer.model.set_variant requires variant:"2b"|"4b"|"8b"' }
      }
      return { valid: true }
    },
    "computer.model.set_download_source": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.set_download_source requires source:"settings" (settings-page only)' }
      }
      const ds = m.downloadSource
      if (ds !== "auto" && ds !== "huggingface" && ds !== "hf-mirror" && ds !== "modelscope") {
        return {
          valid: false,
          error: 'computer.model.set_download_source requires downloadSource:"auto"|"huggingface"|"hf-mirror"|"modelscope"',
        }
      }
      return { valid: true }
    },
    "computer.model.set_model_root": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.set_model_root requires source:"settings"' }
      }
      return { valid: true }
    },
    "computer.model.pick_model_root": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.pick_model_root requires source:"settings"' }
      }
      return { valid: true }
    },
    "computer.model.set_python_mode": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.set_python_mode requires source:"settings"' }
      }
      if (m.mode !== "isolated" && m.mode !== "system") {
        return { valid: false, error: 'computer.model.set_python_mode requires mode:"isolated"|"system"' }
      }
      return { valid: true }
    },
    "computer.model.pick_python_path": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.pick_python_path requires source:"settings"' }
      }
      return { valid: true }
    },
    "computer.model.ensure_python_env": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.ensure_python_env requires source:"settings"' }
      }
      return { valid: true }
    },
    "computer.model.install_deps": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'computer.model.install_deps requires source:"settings"' }
      }
      return { valid: true }
    },
    // Path B M0 — voice.model.* (ADR-023 L7 dual fence layer 1; handler belt = layer 2)
    "voice.model.get_state": () => ({ valid: true }),
    // #259: system-engine probe (read-only; origin fence in handler)
    "voice.system.state": () => ({ valid: true }),
    "voice.model.download": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.download requires source:"settings" (settings-page only)' }
      }
      if (!isSttModelId(m.modelId)) {
        return { valid: false, error: 'voice.model.download requires a supported local speech modelId' }
      }
      return { valid: true }
    },
    "voice.model.cancel": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.cancel requires source:"settings" (settings-page only)' }
      }
      if (!isSttModelId(m.modelId)) {
        return { valid: false, error: 'voice.model.cancel requires a supported local speech modelId' }
      }
      return { valid: true }
    },
    "voice.model.delete": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.delete requires source:"settings" (settings-page only)' }
      }
      if (!isSttModelId(m.modelId)) {
        return { valid: false, error: 'voice.model.delete requires a supported local speech modelId' }
      }
      return { valid: true }
    },
    // #260 — diarize speaker-embedding model (single pinned model, settings-page only)
    "voice.model.diarize_download": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.diarize_download requires source:"settings"' }
      }
      return { valid: true }
    },
    "voice.model.diarize_cancel": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.diarize_cancel requires source:"settings"' }
      }
      return { valid: true }
    },
    "voice.model.diarize_delete": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.diarize_delete requires source:"settings"' }
      }
      return { valid: true }
    },
    "voice.model.set_active": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.set_active requires source:"settings" (settings-page only)' }
      }
      if (!isSttModelId(m.modelId)) {
        return { valid: false, error: 'voice.model.set_active requires a supported local speech modelId' }
      }
      return { valid: true }
    },
    "voice.model.set_engine": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.set_engine requires source:"settings" (settings-page only)' }
      }
      if (m.engine !== "browser" && m.engine !== "local" && m.engine !== "system" && m.engine !== "external") {
        return { valid: false, error: 'voice.model.set_engine requires engine:"browser"|"local"|"system"|"external"' }
      }
      return { valid: true }
    },
    "voice.external.set": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.external.set requires source:"settings" (settings-page only)' }
      }
      if (m.enable !== undefined && (m.enable !== true || m.privacy_ack_external_v1 !== true)) {
        return { valid: false, error: "enabling external STT requires explicit privacy_ack_external_v1" }
      }
      return { valid: true }
    },
    "voice.model.set_prefs": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.model.set_prefs requires source:"settings" (settings-page only)' }
      }
      if (m.autoFallbackToBrowser !== undefined && typeof m.autoFallbackToBrowser !== "boolean") {
        return { valid: false, error: "voice.model.set_prefs autoFallbackToBrowser must be boolean" }
      }
      if (m.modelDownloadEndpoint !== undefined && typeof m.modelDownloadEndpoint !== "string") {
        return { valid: false, error: "voice.model.set_prefs modelDownloadEndpoint must be string" }
      }
      if (m.postprocessFillers !== undefined && typeof m.postprocessFillers !== "boolean") {
        return { valid: false, error: "voice.model.set_prefs postprocessFillers must be boolean" }
      }
      if (m.postprocessLowercase !== undefined && typeof m.postprocessLowercase !== "boolean") {
        return { valid: false, error: "voice.model.set_prefs postprocessLowercase must be boolean" }
      }
      if (m.postprocessStripPunct !== undefined && typeof m.postprocessStripPunct !== "boolean") {
        return { valid: false, error: "voice.model.set_prefs postprocessStripPunct must be boolean" }
      }
      if (m.modelPrewarm !== undefined && typeof m.modelPrewarm !== "boolean") {
        return { valid: false, error: "voice.model.set_prefs modelPrewarm must be boolean" }
      }
      if (
        m.autoFallbackToBrowser === undefined &&
        m.modelDownloadEndpoint === undefined &&
        m.postprocessFillers === undefined &&
        m.postprocessLowercase === undefined &&
        m.postprocessStripPunct === undefined &&
        m.modelPrewarm === undefined &&
        m.postprocessMap === undefined
      ) {
        return { valid: false, error: "voice.model.set_prefs requires at least one field" }
      }
      return { valid: true }
    },
    "voice.binary.download": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.binary.download requires source:"settings" (settings-page only)' }
      }
      if (m.backend !== undefined && m.backend !== "cuda" && m.backend !== "vulkan" && m.backend !== "metal") {
        return { valid: false, error: 'voice.binary.download accepts optional backend:"cuda", "vulkan", or unpublished "metal"' }
      }
      return { valid: true }
    },
    "voice.binary.cancel": (m) => {
      if (m.source !== "settings") {
        return { valid: false, error: 'voice.binary.cancel requires source:"settings" (settings-page only)' }
      }
      if (m.backend !== undefined && m.backend !== "cpu" && m.backend !== "cuda" && m.backend !== "vulkan") {
        return { valid: false, error: 'voice.binary.cancel accepts optional backend:"cpu", "cuda" or "vulkan"' }
      }
      return { valid: true }
    },
    // Path B M1 — voice.stt.* (runtime Side Panel; NOT source:settings; origin fence in handler)
    "voice.stt.start": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.stt.start requires v:1" }
      }
      if (m.purpose !== undefined && (m.purpose !== "meeting-import" || m.engine !== undefined ||
          m.queue_contract !== undefined || m.format !== "wav" || m.privacy_ack_v2 !== true)) {
        return { valid: false, error: "Invalid local meeting import session" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId || m.sessionId.length > 128) {
        return { valid: false, error: "voice.stt.start requires sessionId string (1–128)" }
      }
      // #259: engine, when present, must be "system" (per-session SAPI
      // fallback); "system" makes modelId optional (no whisper model involved).
      if (m.engine !== undefined && m.engine !== "system" && m.engine !== "external") {
        return { valid: false, error: 'voice.stt.start engine must be "system" or "external" when present' }
      }
      if (m.engine === "external") {
        if (m.external_target_identity !== undefined && (typeof m.external_target_identity !== "string" || !/^[0-9a-f]{64}$/.test(m.external_target_identity))) {
          return { valid: false, error: "invalid external_target_identity" }
        }
        if (m.privacy_ack_external_v1 !== true) {
          return { valid: false, error: "voice.stt.start requires privacy_ack_external_v1:true" }
        }
      } else if (m.engine === "system") {
        if (m.modelId !== undefined && (typeof m.modelId !== "string" || m.modelId.length > 64)) {
          return { valid: false, error: "voice.stt.start modelId must be a short string for system sessions" }
        }
      } else if (!isSttModelId(m.modelId)) {
        return { valid: false, error: 'voice.stt.start requires a supported local speech modelId' }
      }
      if (m.format !== "pcm_s16le" && m.format !== "wav") {
        return { valid: false, error: 'voice.stt.start requires format:"pcm_s16le"|"wav"' }
      }
      if (m.sampleRate !== 16000) {
        return { valid: false, error: "voice.stt.start requires sampleRate:16000" }
      }
      if (m.channels !== 1) {
        return { valid: false, error: "voice.stt.start requires channels:1" }
      }
      if (m.lang !== undefined && typeof m.lang !== "string") {
        return { valid: false, error: "voice.stt.start lang must be a string when present" }
      }
      if (m.maxMs !== undefined) {
        const cap = m.engine === "external" ? Number.POSITIVE_INFINITY : STT_MAX_RECORD_MS
        if (typeof m.maxMs !== "number" || !Number.isFinite(m.maxMs) || m.maxMs <= 0 || m.maxMs > cap) {
          return { valid: false, error: `voice.stt.start maxMs must be 1..${m.engine === "external" ? "saved external budget" : STT_MAX_RECORD_MS}` }
        }
      }
      // Local and system keep privacy_ack_v2. External uses privacy_ack_external_v1 above.
      if (m.engine !== "external" && m.privacy_ack_v2 !== true) {
        return { valid: false, error: "voice.stt.start requires privacy_ack_v2:true" }
      }
      return { valid: true }
    },
    "voice.stt.chunk": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.stt.chunk requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId) {
        return { valid: false, error: "voice.stt.chunk requires sessionId string" }
      }
      if (!Number.isInteger(m.seq) || m.seq < 0) {
        return { valid: false, error: "voice.stt.chunk requires seq non-negative integer" }
      }
      if (typeof m.data !== "string") {
        return { valid: false, error: "voice.stt.chunk requires data base64 string" }
      }
      // Cap decoded size without logging audio contents
      let decodedLen: number
      try {
        decodedLen = Buffer.from(m.data, "base64").length
      } catch {
        return { valid: false, error: "voice.stt.chunk data is not valid base64" }
      }
      if (decodedLen > STT_MAX_CHUNK_BYTES) {
        return {
          valid: false,
          error: `voice.stt.chunk decoded size exceeds ${STT_MAX_CHUNK_BYTES} bytes`,
        }
      }
      return { valid: true }
    },
    "voice.stt.end": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.stt.end requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId) {
        return { valid: false, error: "voice.stt.end requires sessionId string" }
      }
      if (!Number.isInteger(m.totalSeq) || m.totalSeq < 0) {
        return { valid: false, error: "voice.stt.end requires totalSeq non-negative integer" }
      }
      return { valid: true }
    },
    "voice.stt.abort": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.stt.abort requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId) {
        return { valid: false, error: "voice.stt.abort requires sessionId string" }
      }
      return { valid: true }
    },
    // Path B M2 — progressive hypothesis (re-decode cumulative audio; no fake tokens)
    "voice.stt.partial_request": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.stt.partial_request requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId || m.sessionId.length > 128) {
        return {
          valid: false,
          error: "voice.stt.partial_request requires sessionId string (1–128)",
        }
      }
      return { valid: true }
    },
    // Dictation+ D1b — ASR Refiner (text-only; origin fence in handler)
    "voice.refine.request": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.refine.request requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId || m.sessionId.length > 128) {
        return { valid: false, error: "voice.refine.request requires sessionId string (1–128)" }
      }
      if (!Number.isInteger(m.refineGen) || m.refineGen < 0) {
        return { valid: false, error: "voice.refine.request requires refineGen non-negative integer" }
      }
      if (typeof m.text !== "string" || !m.text) {
        return { valid: false, error: "voice.refine.request requires text string" }
      }
      if (m.text.length > 12_000) {
        return { valid: false, error: "voice.refine.request text exceeds 12000 chars" }
      }
      // Optional prior transcript for meeting live STT disambiguation (≤2k)
      if (m.priorContext != null && typeof m.priorContext !== "string") {
        return { valid: false, error: "voice.refine.request priorContext must be string" }
      }
      if (typeof m.priorContext === "string" && m.priorContext.length > 2_000) {
        return { valid: false, error: "voice.refine.request priorContext exceeds 2000 chars" }
      }
      return { valid: true }
    },
    "voice.refine.abort": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "voice.refine.abort requires v:1" }
      }
      if (typeof m.sessionId !== "string" || !m.sessionId) {
        return { valid: false, error: "voice.refine.abort requires sessionId string" }
      }
      if (!Number.isInteger(m.refineGen) || m.refineGen < 0) {
        return { valid: false, error: "voice.refine.abort requires refineGen non-negative integer" }
      }
      return { valid: true }
    },
    // Dictation+ D2 hold indicator (control plane; no audio)
    "voice.dictation.hold_state": (m) => {
      if (m.v !== 1) return { valid: false, error: "voice.dictation.hold_state requires v:1" }
      if (typeof m.active !== "boolean") {
        return { valid: false, error: "voice.dictation.hold_state requires active boolean" }
      }
      return { valid: true }
    },
    // Meeting minutes scene (Mtg0/Mtg1)
    "meeting.asr.get": (m) => meetingAsrSchema(m),
    "meeting.asr.set": (m) => meetingAsrSchema(m),
    "meeting.asr.authorize": (m) => meetingAsrSchema(m),
    "meeting.asr.segment": (m) => meetingAsrSchema(m),
    "meeting.asr.cancel": (m) => meetingAsrSchema(m),
    "meeting.create": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.create requires v:1" }
      return { valid: true }
    },
    "meeting.start": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.start requires v:1" }
      if (m.privacy_ack_v1 !== true) {
        return { valid: false, error: "meeting.start requires privacy_ack_v1:true" }
      }
      return { valid: true }
    },
    "meeting.end": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.end requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.end requires id" }
      return { valid: true }
    },
    "meeting.list": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.list requires v:1" }
      return { valid: true }
    },
    "meeting.delete": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.delete requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.delete requires id" }
      return { valid: true }
    },
    "meeting.get": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.get requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.get requires id" }
      return { valid: true }
    },
    "meeting.set_transcript": (m) => {
      if (!validMeetingBaseRevision(m.expected_revision)) return { valid: false, error: "Invalid minutes revision" }
      if (m.v !== 1) return { valid: false, error: "meeting.set_transcript requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.set_transcript requires id" }
      if (typeof m.text !== "string") return { valid: false, error: "meeting.set_transcript requires text" }
      // P2 multi-hour meetings — keep in lock-step with MEETING_MINUTES_MAX_INPUT_CHARS
      if (m.text.length > 200_000) return { valid: false, error: "meeting.set_transcript text too long" }
      return { valid: true }
    },
    "meeting.append_transcript": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.append_transcript requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.append_transcript requires id" }
      if (m.segment_id !== undefined && (typeof m.segment_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(m.segment_id))) {
        return { valid: false, error: "meeting.append_transcript invalid segment_id" }
      }
      if (typeof m.text !== "string" || !m.text.trim()) {
        return { valid: false, error: "meeting.append_transcript requires text" }
      }
      if (m.text.length > 16_000) {
        return { valid: false, error: "meeting.append_transcript text too long" }
      }
      return { valid: true }
    },
    "meeting.apply_silence_cut": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.apply_silence_cut requires v:1" }
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "meeting.apply_silence_cut requires id" }
      }
      return { valid: true }
    },
    "meeting.set_speakers": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.set_speakers requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.set_speakers requires id" }
      if (!Array.isArray(m.assignments)) {
        return { valid: false, error: "meeting.set_speakers requires assignments array" }
      }
      return { valid: true }
    },
    "meeting.bulk_speaker": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.bulk_speaker requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.bulk_speaker requires id" }
      return { valid: true }
    },
    "meeting.import_reference": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.import_reference requires v:1" }
      const file = m.file
      if (!file || typeof file !== "object" || Array.isArray(file) || typeof file.name !== "string" || !file.name || file.name.length > 255) {
        return { valid: false, error: "参考文件名无效" }
      }
      if (typeof file.content !== "string" || !file.content || file.content.length > Math.ceil(7 * 1024 * 1024 / 3) * 4) {
        return { valid: false, error: "参考文件内容为空或超过 7 MiB 上限" }
      }
      return { valid: true }
    },
    "meeting.set_reference": (m) => {
      if (!validMeetingBaseRevision(m.expected_revision)) return { valid: false, error: "Invalid minutes revision" }
      if (m.v !== 1) return { valid: false, error: "meeting.set_reference requires v:1" }
      if (!(typeof m.meeting_id === "string" && m.meeting_id) && !(typeof m.id === "string" && m.id)) {
        return { valid: false, error: "meeting.set_reference requires meeting_id" }
      }
      if (typeof m.reference_notes !== "string" || m.reference_notes.length > 100_000) {
        return { valid: false, error: "参考笔记必须为文本，且不能超过 100000 字" }
      }
      if (m.reference_name !== undefined && (typeof m.reference_name !== "string" || m.reference_name.length > 255)) {
        return { valid: false, error: "参考文件名无效或过长" }
      }
      return { valid: true }
    },
    "meeting.import_text": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.import_text requires v:1" }
      if (m.privacy_ack_v1 !== true) {
        return { valid: false, error: "meeting.import_text requires privacy_ack_v1:true" }
      }
      if (typeof m.text !== "string" || !m.text.trim()) {
        return { valid: false, error: "meeting.import_text requires text" }
      }
      if (m.text.length > 200_000) return { valid: false, error: "meeting.import_text text too long" }
      return { valid: true }
    },
    // #260 — PCM upload pipeline for embedding diarize (in-memory only)
    "meeting.diarize.upload_start": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "meeting.diarize.upload_start requires v:1" }
      }
      if (m.privacy_ack_v1 !== true) {
        return { valid: false, error: "meeting.diarize.upload_start requires privacy_ack_v1:true" }
      }
      if (!Number.isInteger(m.segments) || m.segments < 1 || m.segments > 2000) {
        return { valid: false, error: "meeting.diarize.upload_start requires segments integer 1..2000" }
      }
      if (m.sample_rate !== 16000) {
        return { valid: false, error: "meeting.diarize.upload_start requires sample_rate:16000" }
      }
      if (m.format !== "pcm_s16le") {
        return { valid: false, error: 'meeting.diarize.upload_start requires format:"pcm_s16le"' }
      }
      return { valid: true }
    },
    "meeting.diarize.upload_chunk": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "meeting.diarize.upload_chunk requires v:1" }
      }
      if (typeof m.session_id !== "string" || !m.session_id || m.session_id.length > 64) {
        return { valid: false, error: "meeting.diarize.upload_chunk requires session_id string" }
      }
      if (!Number.isInteger(m.index) || m.index < 0 || m.index > 2000) {
        return { valid: false, error: "meeting.diarize.upload_chunk requires index non-negative integer" }
      }
      if (!Number.isInteger(m.seq) || m.seq < 0) {
        return { valid: false, error: "meeting.diarize.upload_chunk requires seq non-negative integer" }
      }
      if (typeof m.data !== "string" || !m.data) {
        return { valid: false, error: "meeting.diarize.upload_chunk requires data base64 string" }
      }
      let decodedLen: number
      try {
        decodedLen = Buffer.from(m.data, "base64").length
      } catch {
        return { valid: false, error: "meeting.diarize.upload_chunk data is not valid base64" }
      }
      if (decodedLen > 2 * 1024 * 1024) {
        return {
          valid: false,
          error: "meeting.diarize.upload_chunk decoded size exceeds 2MB",
        }
      }
      return { valid: true }
    },
    "meeting.diarize.upload_end": (m) => {
      if (m.v !== 1) {
        return { valid: false, error: "meeting.diarize.upload_end requires v:1" }
      }
      if (typeof m.session_id !== "string" || !m.session_id || m.session_id.length > 64) {
        return { valid: false, error: "meeting.diarize.upload_end requires session_id string" }
      }
      if (
        !Array.isArray(m.total_seqs) ||
        m.total_seqs.length < 1 ||
        m.total_seqs.length > 2000 ||
        !m.total_seqs.every((t: unknown) => Number.isInteger(t) && (t as number) >= 0)
      ) {
        return {
          valid: false,
          error: "meeting.diarize.upload_end requires total_seqs array of non-negative integers (1..2000)",
        }
      }
      return { valid: true }
    },
    "meeting.video.open": (m) => videoCommand(m, false),
    "meeting.recordings.list": (m) => m.v === 1 && isSafeMeetingId(m.meeting_id) ? { valid: true } : { valid: false, error: "invalid recording meeting" },
    "meeting.recordings.read": (m) => validRecordingRead(m) ? { valid: true } : { valid: false, error: "invalid recording range" },
    "meeting.video.discard": (m) => videoCommand(m, false),
    "meeting.video.append": (m) => {
      const base = videoCommand(m, true)
      if (!base.valid) return base
      if (typeof m.data !== "string" || !m.data) return { valid: false, error: "meeting.video.append requires data base64" }
      let decoded = 0
      try { decoded = Buffer.from(m.data, "base64").length } catch { return { valid: false, error: "meeting.video.append data is not valid base64" } }
      if (!decoded || decoded > 2 * 1024 * 1024) return { valid: false, error: "meeting.video.append decoded size exceeds 2MB" }
      return { valid: true }
    },
    "meeting.video.finish": (m) => {
      const base = videoCommand(m, true)
      if (!base.valid) return base
      if (m.partial !== undefined && typeof m.partial !== "boolean") return { valid: false, error: "meeting.video.finish partial must be boolean" }
      if (!Number.isSafeInteger(m.elapsed_ms) || m.elapsed_ms < 0) return { valid: false, error: "meeting.video.finish requires elapsed_ms" }
      return { valid: true }
    },
    "meeting.auto_diarize": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.auto_diarize requires v:1" }
      if (m.privacy_ack_v1 !== true) {
        return { valid: false, error: "meeting.auto_diarize requires privacy_ack_v1:true" }
      }
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "meeting.auto_diarize requires id" }
      }
      if (
        m.mode != null &&
        m.mode !== "audio_cluster" &&
        m.mode !== "text_gap" &&
        m.mode !== "embedding"
      ) {
        return {
          valid: false,
          error: "meeting.auto_diarize mode must be audio_cluster|text_gap|embedding",
        }
      }
      if (m.mode === "embedding") {
        if (typeof m.pcm_session !== "string" || !m.pcm_session || m.pcm_session.length > 64) {
          return { valid: false, error: "meeting.auto_diarize embedding requires pcm_session string" }
        }
      }
      if (m.pcm_session != null && (typeof m.pcm_session !== "string" || m.pcm_session.length > 64)) {
        return { valid: false, error: "meeting.auto_diarize pcm_session must be string (≤64)" }
      }
      if (m.features != null && !Array.isArray(m.features)) {
        return { valid: false, error: "meeting.auto_diarize features must be array" }
      }
      if (Array.isArray(m.features) && m.features.length > 2000) {
        return { valid: false, error: "meeting.auto_diarize features too long" }
      }
      if (m.text != null) {
        if (typeof m.text !== "string") {
          return { valid: false, error: "meeting.auto_diarize text must be string" }
        }
        if (m.text.length > 200_000) {
          return { valid: false, error: "meeting.auto_diarize text too long" }
        }
      }
      return { valid: true }
    },
    "meeting.translation.list": (m) => translationSchema(m),
    "meeting.translation.prepare": (m) => translationSchema(m),
    "meeting.translation.run": (m) => translationSchema(m),
    "meeting.translation.cancel": (m) => translationSchema(m),
    "meeting.save_minutes": (m) => validMinutesEdit(m) ? { valid: true } : { valid: false, error: "Invalid minutes edit" },
    "meeting.prepare_assist": (m) => validMeetingAssistMessage(m) ? { valid: true } : { valid: false, error: "Invalid meeting assistant request" },
    "meeting.assist": (m) => validMeetingAssistMessage(m) ? { valid: true } : { valid: false, error: "Invalid meeting assistant request" },
    "meeting.live": (m) => liveSchema(m),
    "meeting.material": (m) => liveSchema(m),
    "meeting.prepare_minutes": (m) => meetingMinutesSchema(m),
    "meeting.generate_minutes": (m) => meetingMinutesSchema(m),
    "meeting.prepare_knowledge_export": (m) => meetingKnowledgeExportSchema(m),
    "meeting.export_knowledge": (m) => meetingKnowledgeExportSchema(m),
    "meeting.set_status": (m) => {
      if (m.v !== 1) return { valid: false, error: "meeting.set_status requires v:1" }
      if (typeof m.id !== "string" || !m.id) return { valid: false, error: "meeting.set_status requires id" }
      return { valid: true }
    },
    "tool.result": (m) => {
      if (typeof m.tool_call_id !== "string" || !m.tool_call_id) return { valid: false, error: "tool.result requires tool_call_id" }
      return { valid: true }
    },
    "log.event": (m) => {
      if (typeof m.event !== "string" || !m.event) return { valid: false, error: "log.event requires event string" }
      return { valid: true }
    },
    "system.ping": () => ({ valid: true }),
    // P0-2B: the ONLY message an unauthenticated peer may send. proof is verified
    // against HMAC-SHA256(sharedSecret, nonce) in the connection handler.
    "auth.handshake": (m) => {
      if (typeof m.proof !== "string" || !m.proof) {
        return { valid: false, error: "auth.handshake requires proof string" }
      }
      if (m.surface !== undefined && m.surface !== "tray" && m.surface !== "summoner") {
        return { valid: false, error: 'auth.handshake surface must be "tray" | "summoner"' }
      }
      return { valid: true }
    },
    "executeQuickAction": (m) => {
      const aid = m.actionId || m.id
      if (typeof aid !== "string" || !aid) return { valid: false, error: "executeQuickAction requires actionId" }
      return { valid: true }
    },
    "file.upload": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "file.upload requires thread_id" }
      if (!Array.isArray(m.files) || m.files.length === 0) return { valid: false, error: "files array required" }
      if (m.files.length > 10) return { valid: false, error: "最多上传 10 个文件" }
      for (const f of m.files) {
        if (!f?.name || !f.type || !f.content) return { valid: false, error: "每个文件需要 name, type, content 字段" }
        if (typeof f.name !== "string" || typeof f.type !== "string" || typeof f.content !== "string") return { valid: false, error: "文件字段均为 string 类型" }
      }
      if (m.message !== undefined && typeof m.message !== "string") return { valid: false, error: "message 必须为字符串" }
      if (m.hostname !== undefined && typeof m.hostname !== "string") return { valid: false, error: "hostname must be a string" }
      if (m.url !== undefined && typeof m.url !== "string") return { valid: false, error: "url must be a string" }
      return { valid: true }
    },
    "file.query_chunks": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "file.query_chunks requires thread_id" }
      if (typeof m.query !== "string" || !m.query) return { valid: false, error: "query required" }
      return { valid: true }
    },
    "mcp.list": () => ({ valid: true }),
    "mcp.toggle_enabled": (m) => {
      if (typeof m.enabled !== "boolean") return { valid: false, error: "mcp.toggle_enabled requires boolean enabled" }
      return { valid: true }
    },
    "mcp.add": (m) => {
      if (typeof m.name !== "string" || !m.name) return { valid: false, error: "mcp.add requires name" }
      if (!m.server || typeof m.server !== "object") return { valid: false, error: "mcp.add requires server config object" }
      return { valid: true }
    },
    "mcp.update": (m) => {
      if (typeof m.name !== "string" || !m.name) return { valid: false, error: "mcp.update requires name" }
      if (!m.patch || typeof m.patch !== "object") return { valid: false, error: "mcp.update requires patch object" }
      return { valid: true }
    },
    "mcp.delete": (m) => {
      if (typeof m.name !== "string" || !m.name) return { valid: false, error: "mcp.delete requires name" }
      return { valid: true }
    },
    "mcp.toggle_server": (m) => {
      if (typeof m.name !== "string" || !m.name) return { valid: false, error: "mcp.toggle_server requires name" }
      if (typeof m.enabled !== "boolean") return { valid: false, error: "mcp.toggle_server requires boolean enabled" }
      return { valid: true }
    },
    "mcp.set_selection": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "mcp.set_selection requires thread_id" }
      return { valid: true }
    },
    // #230 切片 A：撤销只作用于当前已认证连接派生的会话，请求不得携带会话字段。
    "mcp.confirm.revoke": (m) => {
      if (typeof m.server !== "string" || !m.server) return { valid: false, error: "mcp.confirm.revoke requires server" }
      if (m.tool !== undefined && typeof m.tool !== "string") return { valid: false, error: "mcp.confirm.revoke tool must be a string" }
      if (m.session !== undefined || m.session_id !== undefined) {
        return { valid: false, error: "mcp.confirm.revoke cannot select a session" }
      }
      return { valid: true }
    },
    // Mission Pack / enterprise modules
    "pack.list": () => ({ valid: true }),
    "pack.install": (m) => {
      if (!m.dir && !m.zip_path) return { valid: false, error: "pack.install requires dir or zip_path" }
      return { valid: true }
    },
    "pack.apply": (m) => {
      if (typeof m.pack_id !== "string" || !m.pack_id) return { valid: false, error: "pack.apply requires pack_id" }
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "pack.apply requires thread_id" }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.apply requires user_gesture:true (Side Panel only)" }
      }
      // force_takeover is optional boolean (UI one-click Trust unlock); only with user_gesture above.
      if (m.force_takeover !== undefined && m.force_takeover !== true && m.force_takeover !== false) {
        return { valid: false, error: "pack.apply force_takeover must be boolean when set" }
      }
      return { valid: true }
    },
    "pack.unapply": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "pack.unapply requires thread_id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.unapply requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "pack.uninstall": (m) => {
      if (typeof m.pack_id !== "string" || !m.pack_id) return { valid: false, error: "pack.uninstall requires pack_id" }
      return { valid: true }
    },
    "pack.get": (m) => {
      if (typeof m.pack_id !== "string" || !m.pack_id) return { valid: false, error: "pack.get requires pack_id" }
      return { valid: true }
    },
    // #369: read-only expert panel data (effective tools + usage); thread_id optional
    "pack.expert_panel": (m) => {
      if (m.thread_id !== undefined && typeof m.thread_id !== "string") {
        return { valid: false, error: "pack.expert_panel thread_id must be a string when present" }
      }
      return { valid: true }
    },
    "pack.save_user": (m) => {
      if (typeof m.name !== "string" || !m.name.trim()) {
        return { valid: false, error: "pack.save_user requires name" }
      }
      if (typeof m.system_prompt_append !== "string" || !m.system_prompt_append.trim()) {
        return { valid: false, error: "pack.save_user requires system_prompt_append" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.save_user requires user_gesture:true (Side Panel only)" }
      }
      // #369: kind/disabled optional but must be well-formed when present
      if (m.kind !== undefined && m.kind !== "mission" && m.kind !== "expert") {
        return { valid: false, error: "pack.save_user kind must be mission|expert" }
      }
      if (m.disabled !== undefined && typeof m.disabled !== "boolean") {
        return { valid: false, error: "pack.save_user disabled must be a boolean" }
      }
      return { valid: true }
    },
    "pack.delete_user": (m) => {
      if (typeof m.pack_id !== "string" || !m.pack_id) {
        return { valid: false, error: "pack.delete_user requires pack_id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.delete_user requires user_gesture:true" }
      }
      return { valid: true }
    },
    "pack.suggest_config": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.suggest_config requires user_gesture:true" }
      }
      const hasBrief = typeof m.brief === "string" && m.brief.trim().length > 0
      const hasName = typeof m.name === "string" && m.name.trim().length > 0
      const hasPrompt =
        typeof m.system_prompt_append === "string" && m.system_prompt_append.trim().length > 0
      if (!hasBrief && !hasName && !hasPrompt) {
        return {
          valid: false,
          error: "pack.suggest_config requires brief, name, or system_prompt_append",
        }
      }
      return { valid: true }
    },
    // #370 I4: expert distill — preview/draft discipline (no pack storage writes
    // on these paths). status is read-only (no gesture); all acting verbs are
    // user-gesture gated so every llmExtract is traceable to a click.
    "pack.distill_expert": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "pack.distill_expert requires thread_id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.distill_expert requires user_gesture:true" }
      }
      return { valid: true }
    },
    "pack.distill_arm": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "pack.distill_arm requires thread_id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.distill_arm requires user_gesture:true" }
      }
      return { valid: true }
    },
    "pack.distill_disarm": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.distill_disarm requires user_gesture:true" }
      }
      return { valid: true }
    },
    "pack.distill_drain": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.distill_drain requires user_gesture:true" }
      }
      return { valid: true }
    },
    "pack.distill_status": () => ({ valid: true }),
    // #411: one-shot whole-history distill scan. Gesture-gated like every
    // acting distill verb (count_only still rides a click — it reads no
    // message bodies and calls no LLM, but shares the same gate for uniformity).
    "pack.distill_all_scan": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "pack.distill_all_scan requires user_gesture:true" }
      }
      if (m.count_only !== undefined && typeof m.count_only !== "boolean") {
        return { valid: false, error: "pack.distill_all_scan count_only must be boolean" }
      }
      if (m.exclude !== undefined) {
        if (!m.exclude || typeof m.exclude !== "object" || Array.isArray(m.exclude)) {
          return { valid: false, error: "pack.distill_all_scan exclude must be an object" }
        }
        const e = m.exclude as Record<string, unknown>
        if (
          e.topic_folders !== undefined &&
          (!Array.isArray(e.topic_folders) ||
            !e.topic_folders.every((f) => typeof f === "string"))
        ) {
          return { valid: false, error: "pack.distill_all_scan exclude.topic_folders must be string[]" }
        }
        if (e.since !== undefined && typeof e.since !== "string") {
          return { valid: false, error: "pack.distill_all_scan exclude.since must be string" }
        }
        if (e.exclude_keyword !== undefined && typeof e.exclude_keyword !== "string") {
          return { valid: false, error: "pack.distill_all_scan exclude.exclude_keyword must be string" }
        }
      }
      return { valid: true }
    },
    "modules.list": (m) => m.profile_receipt_protocol === undefined || m.profile_receipt_protocol === 1
      ? ({ valid: true }) : ({ valid: false, error: "PROFILE_RECEIPT_PROTOCOL_INVALID" }),
    "modules.set_enabled": (m) => {
      if (typeof m.module !== "string" || !m.module) return { valid: false, error: "modules.set_enabled requires module" }
      if (typeof m.enabled !== "boolean") return { valid: false, error: "modules.set_enabled requires enabled boolean" }
      return { valid: true }
    },
    "modules.update": (m) => {
      if (typeof m.module !== "string" || !m.module) return { valid: false, error: "modules.update requires module" }
      if (!m.patch || typeof m.patch !== "object") return { valid: false, error: "modules.update requires patch object" }
      return { valid: true }
    },
    "modules.set_profile": (m) => {
      if (m.profile_receipt_protocol !== undefined && m.profile_receipt_protocol !== 1) return { valid: false, error: "PROFILE_RECEIPT_PROTOCOL_INVALID" }
      if (m.profile_receipt_protocol === 1 && (typeof m.config_revision !== "string" || !m.config_revision || m.config_revision.length > 128)) return { valid: false, error: "PROFILE_REVISION_INVALID" }
      if (m.profile !== "community" && m.profile !== "enterprise") {
        return { valid: false, error: "modules.set_profile requires profile community|enterprise" }
      }
      return { valid: true }
    },
    "outbound_mcp.grants.list": () => ({ valid: true }),
    "outbound_mcp.grants.issue": (m) => {
      if (typeof m.caller_id !== "string" || !m.caller_id.trim()) {
        return { valid: false, error: "outbound_mcp.grants.issue requires caller_id" }
      }
      if (m.allow_page_export !== undefined && typeof m.allow_page_export !== "boolean") {
        return { valid: false, error: "outbound_mcp.grants.issue allow_page_export must be a boolean" }
      }
      if (
        m.profile !== undefined &&
        m.profile !== "outbound_l1_default" &&
        m.profile !== "outbound_l1_interact" &&
        m.profile !== "outbound_context_v1"
      ) {
        return {
          valid: false,
          error: "outbound_mcp.grants.issue profile must be outbound_l1_default|outbound_l1_interact|outbound_context_v1",
        }
      }
      if (m.allow_context_export !== undefined && typeof m.allow_context_export !== "boolean") return { valid: false, error: "allow_context_export must be boolean" }
      for (const key of ["context_origins", "context_knowledge_ids"]) {
        if (m[key] !== undefined && (!Array.isArray(m[key]) || m[key].length > 64 || m[key].some((item: unknown) => typeof item !== "string"))) return { valid: false, error: `${key} must be a bounded string array` }
      }
      return { valid: true }
    },
    "outbound_mcp.grants.revoke": (m) => {
      if (typeof m.grant_id !== "string" || !m.grant_id.trim()) {
        return { valid: false, error: "outbound_mcp.grants.revoke requires grant_id" }
      }
      return { valid: true }
    },
    "outbound_mcp.grants.revoke_all": () => ({ valid: true }),
    "outbound_mcp.set_require_grant": (m) => {
      if (typeof m.require_grant !== "boolean") {
        return { valid: false, error: "outbound_mcp.set_require_grant requires require_grant boolean" }
      }
      return { valid: true }
    },
    // ADR-015 multi-agent fleet / Confirm Center
    "fleet.status": () => ({ valid: true }),
    "fleet.review": (m) => validReviewRequest(m) ? { valid: true }
      : { valid: false, error: "fleet.review requires the current parent, plan or run and a user gesture" },
    "fleet.followup.choose": (m) => {
      const verifyEffect = m.action === "verify_external_effect"
      const validOffer = verifyEffect ? /^[0-9a-f]{64}$/ : /^[0-9a-f-]{36}$/
      if (typeof m.thread_id !== "string" || !m.thread_id.trim() || m.thread_id.length > 128 ||
          typeof m.offer_id !== "string" || !validOffer.test(m.offer_id) ||
          (verifyEffect && (typeof m.worker_id !== "string" || !m.worker_id.trim() || m.worker_id.length > 128)) ||
          m.user_gesture !== true || !(verifyEffect || ["wait", "summarize", "merge", "dismiss", "stop", "reread"].includes(m.action))) {
        return { valid: false, error: "fleet.followup.choose requires the current offer and a user gesture" }
      }
      return { valid: true }
    },
    "fleet.stop_all": () => ({ valid: true }),
    "worker.pause": (m) => {
      if (typeof m.worker_id !== "string" || !m.worker_id) return { valid: false, error: "worker.pause requires worker_id" }
      return { valid: true }
    },
    "worker.resume": (m) => {
      if (typeof m.worker_id !== "string" || !m.worker_id) return { valid: false, error: "worker.resume requires worker_id" }
      return { valid: true }
    },
    "tab.force_release": (m) => {
      if (typeof m.tab_id !== "number") return { valid: false, error: "tab.force_release requires tab_id number" }
      return { valid: true }
    },
    "board.get": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "board.get requires thread_id" }
      return { valid: true }
    },
    "board.add_hint": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "board.add_hint requires thread_id" }
      if (typeof m.text !== "string" || !m.text.trim()) return { valid: false, error: "board.add_hint requires text" }
      return { valid: true }
    },
    "project_directory.get": () => ({ valid: true }),
    "project_directory.migration.status": () => ({ valid: true }),
    "project_directory.pick": (m) => (
      typeof m.config_revision === "string" && m.config_revision.length > 0 && m.config_revision.length <= 128
        ? { valid: true }
        : { valid: false, error: "project_directory.pick requires config_revision" }
    ),
    "project_directory.use_builtin": (m) => (
      typeof m.config_revision === "string" && m.config_revision.length > 0 && m.config_revision.length <= 128
        ? { valid: true }
        : { valid: false, error: "project_directory.use_builtin requires config_revision" }
    ),
    "project_directory.migration.confirm": (m) => (
      (m.stage === "copy" || m.stage === "switch" || m.stage === "trash") &&
      typeof m.migration_id === "string" && /^[0-9a-f-]{36}$/.test(m.migration_id) &&
      Number.isSafeInteger(m.revision)
        ? { valid: true }
        : { valid: false, error: "project_directory.migration.confirm requires migration_id, revision, and stage" }
    ),
    "project_directory.migration.cancel": (m) => (
      typeof m.migration_id === "string" && /^[0-9a-f-]{36}$/.test(m.migration_id) &&
      Number.isSafeInteger(m.revision)
        ? { valid: true }
        : { valid: false, error: "project_directory.migration.cancel requires migration_id and revision" }
    ),
    "workspace.pick": () => ({ valid: true }),
    "workspace.clear": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "workspace.clear requires thread_id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "workspace.clear requires user_gesture:true" }
      }
      return { valid: true }
    },
    "workspace.set": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "workspace.set requires thread_id" }
      if (typeof m.path !== "string" || !m.path) return { valid: false, error: "workspace.set requires path" }
      return { valid: true }
    },
    "netsec.authorize_task": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) return { valid: false, error: "netsec.authorize_task requires thread_id" }
      if (m.authorized !== true) return { valid: false, error: "netsec.authorize_task requires authorized:true" }
      if (m.user_gesture !== true) return { valid: false, error: "netsec.authorize_task requires user_gesture:true" }
      if (!Array.isArray(m.targets) || m.targets.length === 0) return { valid: false, error: "netsec.authorize_task requires targets[]" }
      return { valid: true }
    },
    "apps.list": () => ({ valid: true }),
    "apps.drift_status": (m) => validBinaryDriftMessage(m) ? { valid: true } : { valid: false, error: "Invalid App drift request" },
    "apps.check_drift": (m) => validBinaryDriftMessage(m) ? { valid: true } : { valid: false, error: "Invalid App drift request" },
    "apps.reapprove": (m) => validBinaryDriftMessage(m) ? { valid: true } : { valid: false, error: "Invalid App drift request" },
    "apps.enumerate": () => ({ valid: true }),
    "apps.add": (m) => {
      const hasPath = typeof m.path === "string" && m.path.length > 0
      const hasAumid = typeof m.aumid === "string" && m.aumid.length > 0
      const hasBundleId = typeof m.bundleId === "string" && m.bundleId.length > 0
      // At least one identifier: path (Windows), aumid (UWP), or bundleId (macOS)
      if (!hasPath && !hasAumid && !hasBundleId) {
        return { valid: false, error: "apps.add requires at least one of path / aumid / bundleId" }
      }
      if (m.policy !== undefined && !["auto", "ai", "manual"].includes(m.policy)) {
        return { valid: false, error: "apps.add policy must be auto, ai, or manual" }
      }
      if (m.display_name !== undefined && typeof m.display_name !== "string") {
        return { valid: false, error: "apps.add display_name must be a string" }
      }
      return { valid: true }
    },
    "apps.remove": (m) => {
      if (typeof m.token !== "string" || !m.token) return { valid: false, error: "apps.remove requires token" }
      return { valid: true }
    },
    "apps.set_policy": (m) => {
      if (typeof m.token !== "string" || !m.token) return { valid: false, error: "apps.set_policy requires token" }
      if (!["auto", "ai", "manual"].includes(m.policy)) return { valid: false, error: "apps.set_policy policy must be auto, ai, or manual" }
      return { valid: true }
    },
    "apps.set_enabled": (m) => {
      if (typeof m.token !== "string" || !m.token) return { valid: false, error: "apps.set_enabled requires token" }
      if (typeof m.enabled !== "boolean") return { valid: false, error: "apps.set_enabled requires boolean enabled" }
      return { valid: true }
    },
    "apps.set_coordinate_allowed": (m) => {
      if (typeof m.token !== "string" || !m.token) {
        return { valid: false, error: "apps.set_coordinate_allowed requires token" }
      }
      if (typeof m.allowed !== "boolean") {
        return { valid: false, error: "apps.set_coordinate_allowed requires boolean allowed" }
      }
      return { valid: true }
    },
    // --- Core lists / config (must be registered under production WS fail-closed) ---
    // P2 ARCH-PROTO-2 enabled strict unknown-type rejection but several high-traffic
    // router cases were never added here → SEA/production treated config.get/thread.list
    // as unknown (looks like Companion "crash"/dead connection). Keep in lock-step with
    // message-router.ts case arms.
    "config.get": () => ({ valid: true }),
    "model.center.get": () => ({ valid: true }),
    "model.center.save": (m) => typeof m.config_revision === "string" && m.config_revision.length > 0 && m.config_revision.length <= 128 && isModelCenterAction(m.action)
      ? { valid: true } : { valid: false, error: "Invalid model center save" },
    "model.translation.models": (m) => typeof m.base_url === "string" && m.base_url.length > 0 && m.base_url.length <= 2048 &&
      (m.model_name === undefined || (typeof m.model_name === "string" && m.model_name.length <= 256))
      ? { valid: true } : { valid: false, error: "Invalid local translation model query" },
    "config.test": () => ({ valid: true }),
    "config.testVision": () => ({ valid: true }),
    "llm.oneshot": (m: any) => {
      if (m.id != null && typeof m.id !== "string") {
        return { valid: false, error: "llm.oneshot id must be string when set" }
      }
      if (typeof m.user_content !== "string" || !m.user_content.trim()) {
        return { valid: false, error: "llm.oneshot requires user_content string" }
      }
      if (m.system_prompt != null && typeof m.system_prompt !== "string") {
        return { valid: false, error: "llm.oneshot system_prompt must be string when set" }
      }
      return { valid: true }
    },
    "settings.get": () => ({ valid: true }),
    "settings.set": (m) => {
      if (m.settings !== undefined && (typeof m.settings !== "object" || m.settings === null || Array.isArray(m.settings))) {
        return { valid: false, error: "settings.set settings must be an object" }
      }
      return { valid: true }
    },
    "settings.test": () => ({ valid: true }),
    "thread.list": () => ({ valid: true }),
    "thread.generate_title": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.generate_title requires thread_id" }
      }
      return { valid: true }
    },
    "thread.export_obsidian": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "thread.export_obsidian requires thread_id" }
      }
      return { valid: true }
    },
    "skill.list": () => ({ valid: true }),
    "skill.refresh": () => ({ valid: true }),
    "skill.import-folder": () => ({ valid: true }),
    "skill.import-path": (m) => {
      if (typeof m.dir_path !== "string" || !m.dir_path) {
        return { valid: false, error: "skill.import-path requires dir_path string" }
      }
      return { valid: true }
    },
    "skill.import-files": (m) => {
      if (!Array.isArray(m.files) || m.files.length === 0) {
        return { valid: false, error: "skill.import-files requires non-empty files array" }
      }
      return { valid: true }
    },
    "knowledge.list": () => ({ valid: true }),
    // #433 P1 读路径：搜派生索引（只读）。
    "knowledge.search": (m) => {
      if (typeof m.query !== "string" || !m.query.trim()) {
        return { valid: false, error: "knowledge.search requires non-empty query" }
      }
      if (m.limit !== undefined && (typeof m.limit !== "number" || !Number.isFinite(m.limit) || m.limit < 1 || m.limit > 20)) {
        return { valid: false, error: "knowledge.search limit must be 1–20" }
      }
      return { valid: true }
    },
    // #296: llm_labels / regen_labels 是可选布尔（面板开关随请求传入）；
    // #427: organize / user_gesture 同款可选布尔（手动整理双闸）
    "knowledge.graph": (m) => {
      if (m.llm_labels !== undefined && typeof m.llm_labels !== "boolean") {
        return { valid: false, error: "knowledge.graph llm_labels must be boolean when set" }
      }
      if (m.regen_labels !== undefined && typeof m.regen_labels !== "boolean") {
        return { valid: false, error: "knowledge.graph regen_labels must be boolean when set" }
      }
      if (m.organize !== undefined && typeof m.organize !== "boolean") {
        return { valid: false, error: "knowledge.graph organize must be boolean when set" }
      }
      if (m.user_gesture !== undefined && typeof m.user_gesture !== "boolean") {
        return { valid: false, error: "knowledge.graph user_gesture must be boolean when set" }
      }
      // #427 ext wire 合同：锁/ack 动词（键 = 渲染 group_key；ack 仅接受 true）
      if (m.lock_group !== undefined && typeof m.lock_group !== "string") {
        return { valid: false, error: "knowledge.graph lock_group must be string when set" }
      }
      if (m.unlock_group !== undefined && typeof m.unlock_group !== "string") {
        return { valid: false, error: "knowledge.graph unlock_group must be string when set" }
      }
      if (m.ack_tf_switch !== undefined && m.ack_tf_switch !== true) {
        return { valid: false, error: "knowledge.graph ack_tf_switch must be true when set" }
      }
      return { valid: true }
    },
    "knowledge.set_active": (m) => {
      if (typeof m.thread_id !== "string" || !m.thread_id) {
        return { valid: false, error: "knowledge.set_active requires thread_id" }
      }
      if (!Array.isArray(m.ids)) return { valid: false, error: "knowledge.set_active requires ids array" }
      return { valid: true }
    },
    "knowledge.preview": (m) => {
      if (!m.url && !m.content && !m.file) {
        return { valid: false, error: "knowledge.preview requires url, content, or file" }
      }
      return { valid: true }
    },
    "knowledge.import": (m) => {
      if (!m.url && !m.content && !m.file && !m.path) {
        return { valid: false, error: "knowledge.import requires url, content, or file" }
      }
      // #293: force (仍导入) is optional boolean — mirrors pack.apply force_takeover.
      if (m.force !== undefined && m.force !== true && m.force !== false) {
        return { valid: false, error: "knowledge.import force must be boolean when set" }
      }
      return { valid: true }
    },
    "knowledge.get": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.get requires id" }
      }
      return { valid: true }
    },
    "knowledge.update": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.update requires id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.update requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.export": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.export requires id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.export requires user_gesture:true (Side Panel only)" }
      }
      if (m.ids !== undefined) {
        return { valid: false, error: "knowledge.export v1 rejects id[]" }
      }
      return { valid: true }
    },
    "knowledge.import_directory": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.import_directory requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.import_local_file": (m) => {
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.import_local_file requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.preview_cancel": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.preview_cancel requires id" }
      }
      return { valid: true }
    },
    "knowledge.suggest": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.suggest requires id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.suggest requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.delete": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.delete requires id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.delete requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    // --- #274: knowledge folders — all six verbs are user_gesture-only ---
    "knowledge.folder_create": (m) => {
      if (m.bucket !== "global" && m.bucket !== "sites") {
        return { valid: false, error: 'knowledge.folder_create requires bucket: "global" | "sites"' }
      }
      if (typeof m.path !== "string" || !m.path.trim()) {
        return { valid: false, error: "knowledge.folder_create requires path" }
      }
      if (m.description !== undefined && typeof m.description !== "string") {
        return { valid: false, error: "knowledge.folder_create description must be a string" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.folder_create requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.folder_rename": (m) => {
      if (m.bucket !== "global" && m.bucket !== "sites") {
        return { valid: false, error: 'knowledge.folder_rename requires bucket: "global" | "sites"' }
      }
      if (typeof m.path !== "string" || !m.path.trim()) {
        return { valid: false, error: "knowledge.folder_rename requires path" }
      }
      if (typeof m.new_path !== "string" || !m.new_path.trim()) {
        return { valid: false, error: "knowledge.folder_rename requires new_path" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.folder_rename requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.folder_update": (m) => {
      if (m.bucket !== "global" && m.bucket !== "sites") {
        return { valid: false, error: 'knowledge.folder_update requires bucket: "global" | "sites"' }
      }
      if (typeof m.path !== "string" || !m.path.trim()) {
        return { valid: false, error: "knowledge.folder_update requires path" }
      }
      if (typeof m.description !== "string") {
        return { valid: false, error: "knowledge.folder_update requires description string" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.folder_update requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.folder_suggest": (m) => {
      if (m.bucket !== "global" && m.bucket !== "sites") {
        return { valid: false, error: 'knowledge.folder_suggest requires bucket: "global" | "sites"' }
      }
      if (typeof m.path !== "string" || !m.path.trim()) {
        return { valid: false, error: "knowledge.folder_suggest requires path" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.folder_suggest requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.folder_delete": (m) => {
      if (m.bucket !== "global" && m.bucket !== "sites") {
        return { valid: false, error: 'knowledge.folder_delete requires bucket: "global" | "sites"' }
      }
      if (typeof m.path !== "string" || !m.path.trim()) {
        return { valid: false, error: "knowledge.folder_delete requires path" }
      }
      if (m.mode !== undefined && m.mode !== "reject_if_docs" && m.mode !== "move_to_parent") {
        return { valid: false, error: 'knowledge.folder_delete mode must be "reject_if_docs" | "move_to_parent"' }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.folder_delete requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "knowledge.move": (m) => {
      if (typeof m.id !== "string" || !m.id) {
        return { valid: false, error: "knowledge.move requires id" }
      }
      if (typeof m.folder !== "string") {
        return { valid: false, error: "knowledge.move requires folder (\"\" = 桶根)" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "knowledge.move requires user_gesture:true (Side Panel only)" }
      }
      return { valid: true }
    },
    "user_env.list": () => ({ valid: true }),
    "user_env.set": (m) => {
      if (!m.entries || typeof m.entries !== "object" || Array.isArray(m.entries)) {
        return { valid: false, error: "user_env.set requires entries object" }
      }
      return { valid: true }
    },
    "user_env.delete": (m) => {
      if (!Array.isArray(m.keys) || m.keys.length === 0) {
        return { valid: false, error: "user_env.delete requires non-empty keys array" }
      }
      return { valid: true }
    },
    "computer.maximum.get": () => ({ valid: true }),
    "computer.maximum.review": () => ({ valid: true }),
    "computer.maximum.revoke": () => ({ valid: true }),
    "computer.maximum.arm": (m) => ({ valid: typeof m.review_id === "string" && typeof m.images === "boolean" && typeof m.confirmation_phrase === "string" }),
    "security.unattended.status": () => ({ valid: true }),
    "security.unattended.arm": (m) => {
      if (m.confirmation_phrase === undefined) {
        return { valid: false, error: "security.unattended.arm requires confirmation_phrase" }
      }
      return { valid: true }
    },
    "security.unattended.disarm": () => ({ valid: true }),
    "computer.get_state": () => ({ valid: true }),
    "computer.set_enabled": (m) => {
      if (typeof m.enabled !== "boolean") {
        return { valid: false, error: "computer.set_enabled requires boolean enabled" }
      }
      return { valid: true }
    },
    "enterprise.session_trust.status": () => ({ valid: true }),
    "enterprise.session_trust.revoke": () => ({ valid: true }),
    "obsidian.pick_vault_folder": () => ({ valid: true }),
    "obsidian.refresh_profile": () => ({ valid: true }),
    // Host tool reply path (extension → companion); body validated in tool pipeline.
    "osascript_eval": () => ({ valid: true }),
    "tab.navigated": (m) => {
      if (typeof m.tabId !== "number") return { valid: false, error: "tab.navigated requires tabId number" }
      if (typeof m.url !== "string" || !m.url) return { valid: false, error: "tab.navigated requires url string" }
      return { valid: true }
    },
    // #432 embedded PTY (client → server). Outbound frames (opened/data/closed) are not validated here.
    "terminal.tail.read": (m) => Object.keys(m).every(k => ["type", "id"].includes(k)) && typeof m.id === "string" && !!m.id.trim()
      ? { valid: true } : { valid: false, error: "terminal.tail.read requires only id" },
    "terminal.review.submit": (m) => typeof m.id === "string" && m.user_gesture === true && !!m.report && typeof m.report === "object" ? { valid: true } : { valid: false, error: "terminal report requires explicit submit" },
    "terminal.open": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) {
        return { valid: false, error: "terminal.open requires id" }
      }
      if (m.user_gesture !== true) {
        return { valid: false, error: "terminal.open requires user_gesture:true" }
      }
      if (m.cols !== undefined && (typeof m.cols !== "number" || !Number.isFinite(m.cols))) {
        return { valid: false, error: "terminal.open cols must be a number" }
      }
      if (m.rows !== undefined && (typeof m.rows !== "number" || !Number.isFinite(m.rows))) {
        return { valid: false, error: "terminal.open rows must be a number" }
      }
      if (m.cwd !== undefined && typeof m.cwd !== "string") {
        return { valid: false, error: "terminal.open cwd must be a string" }
      }
      if (m.thread_id !== undefined && typeof m.thread_id !== "string") {
        return { valid: false, error: "terminal.open thread_id must be a string" }
      }
      return { valid: true }
    },
    "terminal.input": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.input requires id" }
      if (typeof m.b64 !== "string") return { valid: false, error: "terminal.input requires b64" }
      return { valid: true }
    },
    "terminal.resize": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.resize requires id" }
      return { valid: true }
    },
    "terminal.ack": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.ack requires id" }
      if (typeof m.seq !== "number" || !Number.isFinite(m.seq)) {
        return { valid: false, error: "terminal.ack requires seq" }
      }
      return { valid: true }
    },
    "terminal.ping": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.ping requires id" }
      return { valid: true }
    },
    "terminal.pause": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.pause requires id" }
      return { valid: true }
    },
    "terminal.resume": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.resume requires id" }
      return { valid: true }
    },
    "terminal.close": (m) => {
      if (typeof m.id !== "string" || !m.id.trim()) return { valid: false, error: "terminal.close requires id" }
      return { valid: true }
    },
  }

  const validator = validators[msg.type]
  if (validator) {
    return validator(msg)
  }

  // P2 ARCH-PROTO-2: fail-closed for unknown types by default.
  // Opt out only with CMSPARK_WS_STRICT=0 (local experiments). NODE_ENV=test keeps
  // allow-through unless STRICT=1 so unit suites can probe experimental types.
  const strictWs =
    process.env.CMSPARK_WS_STRICT === "1" ||
    (process.env.CMSPARK_WS_STRICT !== "0" &&
      process.env.NODE_ENV !== "test" &&
      process.env.NODE_ENV !== "development")
  if (strictWs) {
    return {
      valid: false,
      error: `Unknown message type: ${msg.type}`,
    }
  }
  // Unknown types allowed only when explicitly non-strict (dev/test/STRICT=0)
  return { valid: true }
}
