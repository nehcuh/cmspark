// ACP WS handlers — list / cancel / UI-start / followup / adopt / apply.

import * as fs from "fs"
import { getConfig, saveConfig } from "../config"
import { logger } from "../logger"
import type {
  SecurityConfirmationDecision,
  SecurityConfirmationDetails,
} from "../security-confirmation"
import { getAcpManager } from "./manager"
import { discoverCodingAgents, _resetDiscoverCache } from "./discover"
import {
  acpStartReview,
  acpPatchReview,
} from "./confirm-copy"
import { getWorkspaceGitStatus } from "./git-status"

export interface AcpHandlerContext {
  requestConfirmation?: (
    details: SecurityConfirmationDetails,
  ) => Promise<SecurityConfirmationDecision>
  broadcast?: (data: any) => void
  threadId?: string
  getWorkspaceRoot?: (threadId: string) => string | null | undefined
  /** Return agent_role for thread if known (refuse worker). */
  getAgentRole?: (threadId: string) => string | undefined
  /** Authoritative thread existence for the new read-only metadata family. */
  hasThread?: (threadId: string) => boolean
}

/** One guard per inbound operation. The store keeps trashed threads readable
 * and may rehydrate objects. Compare immutable creation stamps, not references. */
export function bindAcpThread(read: (id: string) =>
  { created_at: string; trashed_at?: string | null } | null | undefined) {
  let binding: { id: string; created: string } | undefined
  let retired = false
  return (id: string) => {
    const thread = !retired && read(id)
    if (!thread || thread.trashed_at || !thread.created_at ||
        (binding && (id !== binding.id || thread.created_at !== binding.created))) {
      retired = true
      return false
    }
    binding ??= { id, created: thread.created_at }
    return true
  }
}

let broadcastHooked = false
// Bounded duplicate fence. Store opaque IDs only, never drafts, results or grants.
const operationIds = new WeakMap<object, Set<string>>()
// Request-only duplicate UI confirmation fence; no state/authority or persistent ID.
const pendingUiStartConfirmations = new WeakSet<object>()

export function ensureAcpBroadcast(broadcast: (data: any) => void): void {
  if (broadcastHooked) return
  broadcastHooked = true
  getAcpManager().onEvent((ev) => {
    try {
      broadcast(ev)
    } catch {
      /* ignore */
    }
  })
}

async function confirmOrDeny(
  ctx: AcpHandlerContext,
  details: SecurityConfirmationDetails,
): Promise<boolean> {
  if (!ctx.requestConfirmation) return false
  const decision = await ctx.requestConfirmation(details)
  return !!decision?.approved
}

/** Session ownership is fixed at proposal. Legacy callers may omit thread_id;
 * explicit owners must match, and every session reply carries the stored owner. */
export async function handleAcpWsMessage(
  type: string,
  msg: Record<string, unknown>,
  ctx: AcpHandlerContext,
): Promise<any> {
  const mgr = getAcpManager()
  if (type === "acp.sessions.list") {
    const owner = typeof msg.thread_id === "string" ? msg.thread_id : ""
    const requestId = typeof msg.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(msg.request_id) ? msg.request_id : ""
    const rejected = () => ({ type: "error", family: "acp", request_type: type,
      ...(owner && Buffer.byteLength(owner) <= 256 ? { thread_id: owner } : {}),
      ...(requestId ? { request_id: requestId } : {}), error: "ACP_HISTORY_OWNER_INVALID" })
    if (!owner || Buffer.byteLength(owner) > 256 || /[\x00-\x1f\x7f]/.test(owner) || !requestId ||
        ctx.threadId !== owner || !ctx.hasThread?.(owner) || ctx.getAgentRole?.(owner) === "worker")
      return rejected()
    if (!getConfig().acp?.enabled)
      return { type: "acp.sessions.list_result", thread_id: owner, request_id: requestId, status: "disabled", rows: [] }
    const result = await mgr.listHistoryForThread(owner)
    // Recheck after I/O; removed/retargeted owners do not receive metadata.
    if (ctx.threadId !== owner || !ctx.hasThread?.(owner) || ctx.getAgentRole?.(owner) === "worker")
      return rejected()
    if (!getConfig().acp?.enabled)
      return { type: "acp.sessions.list_result", thread_id: owner, request_id: requestId, status: "disabled", rows: [] }
    return { type: "acp.sessions.list_result", thread_id: owner, request_id: requestId, ...result }
  }
  if (type === "acp.session.inspect") {
    const sid = typeof msg.session_id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(msg.session_id) ? msg.session_id : ""
    const owner = typeof msg.thread_id === "string" && msg.thread_id.length <= 256 ? msg.thread_id : ""
    const requestId = typeof msg.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(msg.request_id) ? msg.request_id : ""
    const valid = sid && owner && requestId && msg.user_gesture === true && ctx.threadId === owner &&
      ctx.hasThread?.(owner) && getConfig().acp?.enabled
    const candidate = valid ? mgr.inspectSession(sid, owner) : null
    const view = candidate?.workspace_root && currentOwner(ctx, owner, candidate.workspace_root, true) ? candidate : null
    return { type: "acp.session.inspected", session_id: sid, thread_id: owner, request_id: requestId,
      ...(view ? { view } : { error: "当前服务没有可核对的会话。重启后请重新建立任务。" }) }
  }
  if (type === "acp.session.prepare_manual_entry") {
    const sid = typeof msg.session_id === "string" ? msg.session_id : ""
    const session = sid ? mgr.getSession(sid) : undefined
    const requestId = typeof msg.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(msg.request_id) ? msg.request_id : undefined
    const reject = (error: string) => ({ type: "error", family: "acp", request_type: type, error,
      ...(sid ? { session_id: sid } : {}), ...(session ? { thread_id: session.thread_id } : {}),
      ...(requestId ? { request_id: requestId } : {}) })
    if (!sid || !requestId || typeof msg.thread_id !== "string" || !msg.thread_id || msg.user_gesture !== true)
      return reject("acp: 交互入口需要有效会话、所属对话、请求标识和明确用户点击。")
    if (!session || session.thread_id !== msg.thread_id || (ctx.threadId !== undefined && ctx.threadId !== session.thread_id))
      return reject("acp: session does not belong to the requested conversation")
    if (!getConfig().acp?.enabled) return reject("acp: feature disabled — enable in 设置 → 编程助手")
    if (ctx.getAgentRole?.(session.thread_id) === "worker") return reject("acp: worker threads cannot prepare interactive entry")
    const result = mgr.prepareManualEntry(sid)
    return result.ok ? { type: "acp.session.manual_entry", session_id: sid, thread_id: session.thread_id,
      request_id: requestId, command_line: result.commandLine, shell: result.shell } : reject(result.error)
  }
  const correlated = ["acp.ui_start", "acp.session.prompt", "acp.session.followup", "acp.apply_diff"].includes(type)
  const requestId = correlated && typeof msg.request_id === "string" && /^[A-Za-z0-9:_-]{1,100}$/.test(msg.request_id)
    ? msg.request_id : undefined
  if (correlated && msg.request_id !== undefined && !requestId)
    return { type: "error", family: "acp", request_type: type, error: "acp: invalid request_id" }
  const controlsSession = ["acp.session.cancel", "acp.session.prompt", "acp.session.followup", "acp.apply_diff"].includes(type)
  const sid = typeof msg.session_id === "string" && msg.session_id ? msg.session_id
    : type === "acp.session.followup" && typeof msg.parent_session_id === "string" ? msg.parent_session_id : ""
  const session = controlsSession && sid ? mgr.getSession(sid) : undefined
  const claimedOwner = msg.thread_id !== undefined ? msg.thread_id : ctx.threadId
  if (controlsSession && claimedOwner !== undefined &&
      (typeof claimedOwner !== "string" || !claimedOwner || (session && session.thread_id !== claimedOwner))) {
    return {
      type: "error", family: "acp", error: "acp: session does not belong to the requested conversation",
      request_type: type, ...(requestId ? { request_id: requestId } : {}),
      session_id: sid, ...(session ? { thread_id: session.thread_id } : {}),
    }
  }
  // Resolve a start owner once, before any side effect. The legacy context is
  // used only for an omitted field, never to rescue an explicitly invalid one.
  const startCandidate = msg.thread_id !== undefined ? msg.thread_id : ctx.threadId
  const startOwner = type === "acp.ui_start" && typeof startCandidate === "string" && startCandidate.trim()
    ? startCandidate : undefined
  if (type === "acp.ui_start" && startOwner && ctx.threadId !== undefined && ctx.threadId !== startOwner) {
    return { type: "error", family: "acp", request_type: type, thread_id: startOwner, ...(requestId ? { request_id: requestId } : {}), error: "acp: session does not belong to the requested conversation" }
  }
  if (type === "acp.ui_start" && !startOwner) {
    return { type: "error", family: "acp", error: "acp: thread_id required" }
  }
  const executionMessage = startOwner ? { ...msg, thread_id: startOwner } : msg
  if (requestId) {
    const seen = operationIds.get(mgr) || new Set<string>()
    if (seen.has(requestId)) return { type: "error", family: "acp", request_type: type,
      request_id: requestId, session_id: sid, thread_id: session?.thread_id || startOwner,
      error: "同一请求已经提交，请核对原会话。", delivery_unknown: true }
    if (seen.size >= 1024) seen.delete(seen.values().next().value!)
    seen.add(requestId)
    operationIds.set(mgr, seen)
  }
  const result = await handleAcpWsMessageInternal(type, executionMessage, ctx)
  if (!result || typeof result !== "object") return result
  const resultSession = typeof result.session_id === "string" ? mgr.getSession(result.session_id) : undefined
  const owner = resultSession?.thread_id ?? session?.thread_id ??
    startOwner
  const followsParent = type === "acp.session.followup" || type === "acp.session.prompt"
  const linkedParent = followsParent && session && mgr.getSession(sid) === session && resultSession &&
    resultSession.thread_id === session.thread_id && resultSession.parent_session_id === sid
      ? resultSession.parent_session_id : undefined
  // Metadata correlation only: never reflect a foreign/replaced object's parent.
  const { parent_session_id: ignoredParent, ...withoutParent } = result
  return {
    ...(followsParent ? withoutParent : result),
    ...(requestId ? { request_id: requestId } : {}),
    ...(linkedParent ? { parent_session_id: linkedParent } : {}),
    ...(result.type === "error" ? { family: "acp", request_type: type } : {}),
    ...(owner ? { thread_id: owner } : {}),
    ...(!result.session_id && sid ? { session_id: sid } : {}),
  }
}

function currentOwner(ctx: AcpHandlerContext, threadId: string, workspace: string, requireWorkspace: boolean) {
  if ((ctx.threadId !== undefined && ctx.threadId !== threadId) || (ctx.hasThread && !ctx.hasThread(threadId)) ||
      ["worker", "orchestrator"].includes(ctx.getAgentRole?.(threadId) || "")) return false
  if (!requireWorkspace) return true
  const bound = ctx.getWorkspaceRoot?.(threadId)
  if (!bound) return false
  try { return fs.realpathSync(bound) === workspace && fs.realpathSync(workspace) === workspace } catch { return false }
}

async function handleAcpWsMessageInternal(
  type: string,
  msg: Record<string, unknown>,
  ctx: AcpHandlerContext,
): Promise<any> {
  const mgr = getAcpManager()
  if (ctx.broadcast) ensureAcpBroadcast(ctx.broadcast)

  if (type === "acp.list" || type === "acp.rediscover") {
    const cfg = getConfig()
    if (type === "acp.rediscover") {
      _resetDiscoverCache()
      discoverCodingAgents(true)
    }
    return {
      type: "acp.list",
      enabled: !!cfg.acp?.enabled,
      agents: mgr.listAgents(),
      auto_suggest: cfg.coding_handoff?.auto_suggest !== false,
    }
  }

  if (type === "acp.adopt_discovered") {
    // Persist discovered agents into config.acp.servers (user gesture from settings)
    const cfg = getConfig()
    if (!cfg.acp) {
      return { type: "error", error: "acp config missing" }
    }
    const ids = Array.isArray(msg.agent_ids)
      ? msg.agent_ids.map(String)
      : discoverCodingAgents(true).map((d) => d.id)
    const discovered = discoverCodingAgents(true)
    const servers = { ...(cfg.acp.servers || {}) }
    let added = 0
    for (const d of discovered) {
      if (ids.length && !ids.includes(d.id)) continue
      if (servers[d.id]?.command) continue
      servers[d.id] = {
        enabled: true,
        display_name: d.display_name,
        transport: "stdio",
        command: d.command,
        args: [],
        policy: {
          profile: "review_readonly",
          allow_write: false,
          allow_exec: false,
        },
      }
      added++
    }
    saveConfig({
      acp: {
        ...cfg.acp,
        enabled: cfg.acp.enabled === true ? true : cfg.acp.enabled,
        servers,
      },
    })
    logger.info("acp.adopt_discovered", { added, total: Object.keys(servers).length })
    return {
      type: "acp.list",
      enabled: !!getConfig().acp?.enabled,
      agents: mgr.listAgents(),
      adopted: added,
    }
  }

  if (type === "acp.session.cancel") {
    const sid = String(msg.session_id || "")
    if (!sid) return { type: "error", error: "session_id required" }
    const r = mgr.cancel(sid)
    if (!r.ok) return { type: "error", error: r.error }
    return { type: "acp.session.cancel.ack", session_id: sid }
  }

  // B-lite S1: one-line git status (branch · dirty N) for panel context bar.
  // Fixed argv + realpath cwd only; fail soft — never blocks session start.
  if (type === "coding.git_status" || type === "acp.workspace_status") {
    // Prefer thread-bound workspace (Pi dual); client-supplied path only if equal.
    const tid =
      (typeof msg.thread_id === "string" && msg.thread_id) || ctx.threadId || ""
    const bound =
      (tid && ctx.getWorkspaceRoot?.(tid)) ||
      (ctx.threadId ? ctx.getWorkspaceRoot?.(ctx.threadId) : null) ||
      null
    const client =
      (typeof msg.workspace_root === "string" && msg.workspace_root) ||
      (typeof msg.workspace === "string" && msg.workspace) ||
      null
    let raw: string | null = typeof bound === "string" && bound ? bound : null
    if (!raw && client) raw = client
    else if (raw && client) {
      try {
        const a = fs.realpathSync(raw)
        const b = fs.realpathSync(client)
        if (a !== b) {
          // Ignore mismatched client path — do not probe arbitrary dirs
          raw = a
        }
      } catch {
        /* keep bound */
      }
    }
    const st = await getWorkspaceGitStatus(
      typeof raw === "string" ? raw : null,
    )
    return {
      type: "coding.git_status",
      ...(tid ? { thread_id: tid } : {}),
      // Agent spawn uses session.workspace_root as cwd (manager.ts) — true today.
      agent_cwd_is_workspace: true,
      branch: st.branch,
      dirty_count: st.dirty_count,
      is_repo: st.is_repo,
      workspace_root: st.workspace_root ?? (typeof raw === "string" ? raw : null),
      ...(st.error ? { error: st.error } : {}),
    }
  }

  const prompt = type === "acp.session.prompt"
  if (type === "acp.ui_start" || type === "acp.session.followup" || prompt) {
    // Workers never start ACP — check before enabled so isolation holds even when feature off
    // and tests need not mutate global config.json (CI DATA_DIR).
    if (type === "acp.ui_start") {
      const tid = String(msg.thread_id || "")
      if (tid && ["worker", "orchestrator"].includes(ctx.getAgentRole?.(tid) || "")) {
        return { type: "error", error: "acp: worker threads cannot start ACP sessions" }
      }
      // RN1: require disclosure flag before feature-disabled so UI can distinguish
      // missing checkbox vs master switch (no home config mutation needed in tests).
      if (msg.cloud_disclosure_accepted !== true) {
        return {
          type: "error",
          error: "acp: cloud_disclosure_accepted required (勾选云模型披露)",
        }
      }
    }
    const cfg = getConfig()
    if (!cfg.acp?.enabled) {
      return { type: "error", error: "acp: feature disabled — enable in 设置 → 编程助手" }
    }
    const trackedStart = type === "acp.ui_start" && typeof msg.request_id === "string"
    if (trackedStart && (msg.user_gesture !== true || !ctx.threadId || !ctx.hasThread?.(ctx.threadId)))
      return { type: "error", error: "请在所属对话中确认发送。" }
    const mode =
      msg.mode === "propose_diff" ? "propose_diff" : "review_readonly"

    let proposed: ReturnType<typeof mgr.propose>

    const parentId = String(msg.session_id || msg.parent_session_id || "")
    if (type === "acp.session.followup" || prompt) {
      const goal = String((prompt ? msg.text ?? msg.goal : msg.goal) || "").trim()
      if (!parentId || !goal) {
        return { type: "error", error: "session_id and goal required for followup" }
      }
      const parent = mgr.getSession(parentId)
      if (!parent) return { type: "error", error: "acp: parent session not found" }
      const choice = msg.continuation
      if (choice !== undefined && (!prompt || (choice !== "excerpt" && choice !== "fresh" && choice !== "resume") ||
          msg.user_gesture !== true || typeof msg.request_id !== "string" || !msg.thread_id ||
          msg.thread_id !== parent.thread_id || ctx.threadId !== parent.thread_id || !ctx.hasThread?.(parent.thread_id)))
        return { type: "error", error: "请在所属对话中明确选择追问方式。" }
      if (!currentOwner(ctx, parent.thread_id, parent.workspace_root, choice !== undefined))
        return { type: "error", error: "项目或会话已变化，请回到原项目核对。" }
      if (choice === "excerpt" && !parent.handback_text)
        return { type: "error", error: "上轮没有可附带的摘录，请改选仅发送新问题。" }
      proposed = prompt ? mgr.promptSession(parentId, goal, choice) : mgr.followup({
        parentSessionId: parentId,
        goal,
        mode: msg.mode === "propose_diff" || msg.mode === "review_readonly" ? msg.mode : parent.mode,
      })
    } else if (msg.session_id !== undefined) {
      if (typeof msg.session_id !== "string" || !msg.session_id) return { type: "error", error: "acp: session_id required" }
      const existing = mgr.getSession(msg.session_id)
      if (!existing) return { type: "error", session_id: msg.session_id, error_code: "ACP_SESSION_NOT_FOUND", error: "acp: offered session expired or unavailable" }
      if (existing.thread_id !== msg.thread_id) return { type: "error", error_code: "ACP_OWNER_MISMATCH", error: "acp: session does not belong to the requested conversation" }
      if (existing.state !== "offered") return { type: "error", session_id: existing.session_id, error: "acp: only an offered proposal can be selected for start" }
      proposed = { ok: true, session: existing }
    } else {
      const threadId = String(msg.thread_id || "")
      if (!threadId) return { type: "error", error: "thread_id required" }
      const pending = mgr.listSessionsForThread(threadId).find(s => s.state === "offered" || s.state === "confirmed")
      if (pending) return { type: "error", error: "ACP_SESSION_BUSY: select and start or cancel the existing proposal before opening another UI confirmation",
        error_code: "ACP_SESSION_BUSY", session_id: pending.session_id, data: { holder_session_id: pending.session_id,
          holder_agent: pending.agent_id, holder_state: pending.state, suggested_action: "start_or_cancel_current_acp_session", data_not_instruction: true } }
      const agentId = String(msg.agent_id || "")
      const goal = String(msg.goal || "").trim()
      if (!agentId) return { type: "error", error: "agent_id required" }
      if (!goal) return { type: "error", error: "goal required" }
      if (goal.length > 8000) return { type: "error", error: "任务超过 8,000 字，缩短后再发送。" }
      const workspaceRoot =
        ctx.getWorkspaceRoot?.(threadId) ||
        (typeof msg.workspace_root === "string" && msg.workspace_root) ||
        null
      if (trackedStart) {
        try {
          if (typeof msg.workspace_root !== "string" ||
              !currentOwner(ctx, threadId, fs.realpathSync(msg.workspace_root), true)) throw new Error()
        } catch { return { type: "error", error: "项目目录已变化，请重新核对。" } }
      }
      const pageContext =
        typeof msg.page_context === "string"
          ? msg.page_context
          : [msg.page_url, msg.page_title, msg.repo_hint]
              .filter((x) => typeof x === "string" && x)
              .join("\n")
      proposed = mgr.propose({
        threadId,
        agentId,
        goal,
        workspaceRoot,
        mode: mode as "review_readonly" | "propose_diff",
      })
      if (proposed.ok && pageContext) {
        proposed.session.page_context = String(pageContext).slice(0, 4000)
      }
    }

    if (!proposed.ok) return {
      type: "error", error: proposed.error,
      ...(proposed.error_code ? { error_code: proposed.error_code, data: proposed.data } : {}),
    }
    const session = proposed.session
    const replyId = prompt ? parentId : session.session_id
    // Legacy direct clients can propose an explicit path on an unbound
    // thread. Selecting a stored offer in the live router always rechecks it.
    const bound = ctx.getWorkspaceRoot?.(session.thread_id)
    const requireProject = trackedStart || session.continuation === "resume" || msg.continuation !== undefined ||
      !!ctx.hasThread && (!!bound || msg.session_id !== undefined)
    const ownsProposal = () => currentOwner(ctx, session.thread_id, session.workspace_root, requireProject) &&
      (!ctx.hasThread || ctx.getWorkspaceRoot?.(session.thread_id) === bound)
    // Retire only the new offer owned by this click. A selected offer belongs to
    // its original proposer and must remain reviewable if admission is refused.
    const releaseNewOffer = () => {
      if ((trackedStart && msg.session_id === undefined || msg.continuation !== undefined) &&
          mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
    }
    if (!ownsProposal()) {
      releaseNewOffer()
      return { type: "error", session_id: replyId, error: "项目或会话已变化，请重新核对。" }
    }
    const preflight = mgr.checkStartAdmission(session.session_id)
    if (!preflight.ok) {
      releaseNewOffer()
      return { type: "error", session_id: replyId, error: preflight.error,
        ...(preflight.error_code ? { error_code: preflight.error_code, data: preflight.data } : {}) }
    }
    if (pendingUiStartConfirmations.has(session)) return { type: "error", session_id: replyId,
      error_code: "ACP_SESSION_BUSY", error: "ACP_SESSION_BUSY: this proposal is already awaiting confirmation" }
    // Kept inside this call only. Never log connection settings or expose them in a reply.
    const { preview, snapshot } = acpStartReview(session, mgr)
    pendingUiStartConfirmations.add(session)
    try {
      const approved = await confirmOrDeny(ctx, {
        toolName: "acp_start_session",
        dangerousApis: ["acp_start_session"],
        code: preview,
        fullPreview: preview,
        riskLevel: "high",
        autoConfirmEligible: false,
        criticalApis: ["acp_start_session"],
      })

      if (!approved) {
        if (mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
        return {
          type: prompt ? "acp.session.prompt.denied" : "acp.ui_start.denied",
          session_id: replyId,
          error: "user_denied",
        }
      }

      const current = mgr.getSession(session.session_id)
      if (current !== session || acpStartReview(session, mgr).snapshot !== snapshot || !ownsProposal()) {
        releaseNewOffer()
        return { type: "error", session_id: replyId, error: "acp: selected proposal changed, expired or lost its owner while awaiting confirmation" }
      }
      const admission = { admitted: false, requestConfirmation: ctx.requestConfirmation,
        ownsWorkspace: ownsProposal, resumeConfirmed: session.continuation === "resume" }
      const startPromise = mgr.start(session.session_id, admission)
      // Subscribe before returning: admitted cancellation may still own a live
      // child and its slot until close, even though session.state is now closed.
      void startPromise.then((r) => {
        if (!r.ok) {
          logger.warn("acp.ui_start_failed", { session_id: replyId, err: r.error })
        }
      }, () => {
        logger.warn("acp.ui_start_failed", { session_id: replyId, err: "acp: startup promise rejected" })
      })
      // Only a start that never reserved the slot has an immediate refusal.
      if (!admission.admitted) {
        const started = await startPromise
        if (!started.ok) {
          releaseNewOffer()
          return { type: "error", session_id: replyId, error: started.error,
            ...(started.error_code ? { error_code: started.error_code, data: started.data } : {}) }
        }
      }
      if (session.state !== "running") return {
        type: "error", session_id: replyId,
        error: session.mode_c_open_cancelled ? "acp: cancelled during startup" : "acp: startup did not remain running",
      }

      return {
        type: prompt ? "acp.session.prompt.accepted" : "acp.ui_start.accepted",
        session_id: session.session_id,
        ...(session.continuation ? { continuation: session.continuation } : {}),
        ...(session.parent_session_id ? { parent_session_id: session.parent_session_id } : {}),
        agent_id: session.agent_id,
        thread_id: session.thread_id,
        mode: prompt ? "followup_turn" : session.mode,
        state: session.state,
      }
    } catch {
      // Only this still-owned pending offer is retired; never cancel a replacement/live child.
      if (mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
      return { type: "error", session_id: replyId, error: "acp: startup confirmation or admission failed" }
    } finally {
      pendingUiStartConfirmations.delete(session)
    }
  }

  if (type === "acp.apply_diff") {
    const sid = String(msg.session_id || "")
    if (!sid) return { type: "error", error: "session_id required" }
    const session = mgr.getSession(sid)
    if (!session) return { type: "error", error: "unknown session" }
    if (session.mode !== "propose_diff") {
      return { type: "error", error: "session is not propose_diff" }
    }
    const ownsPatch = () => getConfig().acp?.enabled && mgr.getSession(sid) === session && mgr.workspaceCurrent(session) &&
      currentOwner(ctx, session.thread_id, session.workspace_root, !!ctx.getWorkspaceRoot)
    if (!ownsPatch()) return { type: "error", error: "项目或会话已变化，请重新核对修改。" }
    const allowDelete = msg.allow_delete === true
    const review = acpPatchReview(session, msg.paths, allowDelete)
    if (!review) return { type: "error", error: "无法完整核对补丁。请检查项目文件是否与修改前一致、选择是否有效，以及预览是否超过 256 KiB。" }
    const approved = await confirmOrDeny(ctx, {
      toolName: "acp_apply_diff",
      dangerousApis: ["acp_apply_diff"],
      code: review.preview,
      fullPreview: review.preview,
      riskLevel: "high",
      autoConfirmEligible: false,
      criticalApis: ["acp_apply_diff"],
    })
    if (!approved) {
      return { type: "acp.apply_diff.denied", session_id: sid, error: "user_denied" }
    }
    if (!ownsPatch() || acpPatchReview(session, review.paths, allowDelete)?.snapshot !== review.snapshot)
      return { type: "error", error: "等待批准时项目、会话或修改内容已变化。请重新核对。" }
    const r = mgr.applyPendingDiffs(sid, {
      paths: review.paths,
      allowDelete,
      snapshot: review.diskSnapshot,
    })
    if (ctx.broadcast) {
      ctx.broadcast({
        type: "acp.apply_diff.result",
        session_id: sid,
        thread_id: session.thread_id,
        ...r,
      })
    }
    return { type: "acp.apply_diff.result", session_id: sid, thread_id: session.thread_id, ...r }
  }

  return null
}
