import { hasMeetingPcmFields, validMeetingPcmMessage } from "../voice/meeting-pcm-schema"
import { isUiCommandAction } from "../ui-command"
import { summonerThreadMetadata } from "../threads/metadata-patch"
import { PROJECT_METHODS, validateProjectRequest } from "../threads/project-store"

/** Per-connection method ACL keyed off handshake `surface` (S21).
 *
 * Origin stays `cmspark-tray://local`. Summoner is a second tray-origin WS
 * that must not run trust-elevation / settings / pack / MCP mutate / confirm.
 * Overlay chat.create already sees companion MCP tools; `mcp.list` is read-only
 * so the overlay can show connected servers. `mcp.add` stays denied, and so do
 * `mcp.toggle_server` / `skill.activate` / `skill.deactivate` (#230 overlay-acl):
 * enabling a server or mounting a skill is a management action that belongs to the
 * trusted side panel. The user's explicit `/技能名` message still goes through the
 * normal honest gate, unchanged.
 * `pack.apply` is allowed but router forces allowTrust=false + overlay-eligible.
 * `thread.delete` / `thread.update` are overlay-safe only via
 * `applySummonerPayloadPolicy` (trash-only; name/tags/folder-only).
 * Tray (`surface !== "summoner"`, including omitted/undefined) is not gated —
 * origin-cleaving would break tray `skill.list`.
 */

const SUMMONER_ALLOW = new Set([
  ...PROJECT_METHODS,
  "system.ping",
  "chat.create",
  "chat.abort",
  "chat.steer",
  "chat.regenerate",
  "thread.list",
  "thread.select",
  "thread.create",
  "thread.delete",
  "thread.update",
  "thread.fork",
  "history.query",
  "thread.search",
  "thread.peek",
  "composer.lease.claim",
  "composer.lease.release",
  "composer.lease.release_overlay",
  "composer.lease.get",
  "voice.stt.start",
  "voice.stt.chunk",
  "voice.stt.end",
  "voice.stt.abort",
  "voice.stt.partial_request",
  "meeting.create",
  "meeting.start",
  "meeting.end",
  "meeting.append_transcript",
  "meeting.material",
  "meeting.live",
  "meeting.prepare_minutes",
  "meeting.generate_minutes",
  "meeting.prepare_knowledge_export",
  "meeting.export_knowledge",
  "meeting.import_reference",
  "meeting.set_reference",
  "meeting.list",
  "meeting.get",
  "mcp.list",
  "pack.list",
  "pack.apply",
  "task_loop.arm",
  "skill.list",
  "knowledge.list",
  "knowledge.search",
  "knowledge.set_active",
  "file.upload",
  "companion.ui.rect",
  "ui.command",
  "thread.execution_policy.set",
])

export function assertSummonerAllowed(
  surface: string | undefined,
  type: string,
): { ok: true } | { ok: false; error_code: "SUMMONER_ACL"; error: string } {
  if (surface !== "summoner") return { ok: true }
  if (SUMMONER_ALLOW.has(type)) return { ok: true }
  return {
    ok: false,
    error_code: "SUMMONER_ACL",
    error: `SUMMONER_ACL: ${type} not allowed on summoner surface`,
  }
}

/**
 * Overlay-safe payload gate. Method allowlist is not enough: tray `thread.delete`
 * defaults to hard, and `thread.update` can mutate tool_whitelist / knowledge ids.
 * Mutates `msg` in place with validated metadata; rejects all other update keys. Tray / omitted surface: no-op.
 */
export function applySummonerPayloadPolicy(
  surface: string | undefined,
  msg: Record<string, unknown>,
): { ok: true } | { ok: false; error_code: "SUMMONER_ACL"; error: string } {
  if (surface !== "summoner") return { ok: true }
  const type = msg.type
  if ((PROJECT_METHODS as readonly unknown[]).includes(type)) {
    const { type: _type, id: _id, ...rest } = msg
    try { validateProjectRequest(type as string, rest); return { ok: true } }
    catch { return { ok: false, error_code: "SUMMONER_ACL", error: "SUMMONER_ACL: invalid project metadata" } }
  }
  if (type === "thread.delete") {
    if (msg.mode !== "trash") {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: thread.delete on overlay must use mode=trash",
      }
    }
    return { ok: true }
  }
  if (type === "thread.update") {
    try {
      msg.updates = summonerThreadMetadata(msg.updates)
      return { ok: true }
    } catch (error) {
      return { ok: false, error_code: "SUMMONER_ACL", error: "SUMMONER_ACL: " + (error instanceof Error ? error.message : "invalid metadata") }
    }
  }
  if (type === "knowledge.set_active") {
    const threadId = typeof msg.thread_id === "string" ? msg.thread_id.trim() : ""
    if (!threadId) {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: knowledge.set_active requires thread_id",
      }
    }
    const raw = Array.isArray(msg.ids) ? msg.ids : []
    const ids = raw.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 32)
    for (const key of Object.keys(msg)) {
      if (key !== "type" && key !== "thread_id" && key !== "ids") delete msg[key]
    }
    msg.thread_id = threadId
    msg.ids = ids
    return { ok: true }
  }
  if (type === "pack.apply") {
    delete msg.allowTrust
    delete msg.workspace_path
    delete msg.force_takeover
    delete msg.confirmation_phrase
    const packId = typeof msg.pack_id === "string" ? msg.pack_id.trim() : ""
    const threadId = typeof msg.thread_id === "string" ? msg.thread_id.trim() : ""
    if (!packId || !threadId) {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: pack.apply requires pack_id and thread_id",
      }
    }
    msg.pack_id = packId
    msg.thread_id = threadId
    msg.user_gesture = true
    return { ok: true }
  }
  if ((type === "meeting.start" || type === "meeting.end" || (typeof type === "string" && type.startsWith("voice.stt."))) && hasMeetingPcmFields(msg)) {
    return validMeetingPcmMessage(msg) ? { ok: true } : { ok: false, error_code: "SUMMONER_ACL", error: "invalid continuous PCM message" }
  }
  if (type === "meeting.start") {
    msg.audio_retained = false
    delete msg.retain_days
    return { ok: true }
  }
  if (type === "ui.command") {
    const action = typeof msg.action === "string" ? msg.action.trim() : ""
    if (!isUiCommandAction(action)) {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: ui.command action not on whitelist",
      }
    }
    for (const key of Object.keys(msg)) {
      if (key !== "type" && key !== "action" && key !== "id") delete msg[key]
    }
    msg.action = action
    return { ok: true }
  }
  if (type === "thread.execution_policy.set") {
    const threadId = typeof msg.thread_id === "string" ? msg.thread_id.trim() : ""
    if (!threadId) {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: thread.execution_policy.set requires thread_id",
      }
    }
    if (msg.policy !== "plan_readonly") {
      return {
        ok: false,
        error_code: "SUMMONER_ACL",
        error: "SUMMONER_ACL: summoner may only downgrade to plan_readonly",
      }
    }
    for (const key of Object.keys(msg)) {
      if (key !== "type" && key !== "thread_id" && key !== "policy" && key !== "user_gesture" && key !== "id") {
        delete msg[key]
      }
    }
    msg.thread_id = threadId
    msg.policy = "plan_readonly"
    msg.user_gesture = true
    return { ok: true }
  }
  return { ok: true }
}
