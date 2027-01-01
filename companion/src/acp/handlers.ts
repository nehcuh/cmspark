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
  formatAcpStartConfirmCode,
  formatAcpApplyConfirmCode,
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

let broadcastHooked = false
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
  const controlsSession = ["acp.session.cancel", "acp.session.prompt", "acp.session.followup", "acp.apply_diff"].includes(type)
  const sid = typeof msg.session_id === "string" && msg.session_id ? msg.session_id
    : type === "acp.session.followup" && typeof msg.parent_session_id === "string" ? msg.parent_session_id : ""
  const session = controlsSession && sid ? mgr.getSession(sid) : undefined
  const claimedOwner = msg.thread_id !== undefined ? msg.thread_id : ctx.threadId
  if (controlsSession && claimedOwner !== undefined &&
      (typeof claimedOwner !== "string" || !claimedOwner || (session && session.thread_id !== claimedOwner))) {
    return {
      type: "error", family: "acp", error: "acp: session does not belong to the requested conversation",
      request_type: type,
      session_id: sid, ...(session ? { thread_id: session.thread_id } : {}),
    }
  }
  // Resolve a start owner once, before any side effect. The legacy context is
  // used only for an omitted field, never to rescue an explicitly invalid one.
  const startCandidate = msg.thread_id !== undefined ? msg.thread_id : ctx.threadId
  const startOwner = type === "acp.ui_start" && typeof startCandidate === "string" && startCandidate.trim()
    ? startCandidate : undefined
  if (type === "acp.ui_start" && startOwner && ctx.threadId !== undefined && ctx.threadId !== startOwner) {
    return { type: "error", family: "acp", request_type: type, thread_id: startOwner, error: "acp: session does not belong to the requested conversation" }
  }
  if (type === "acp.ui_start" && !startOwner) {
    return { type: "error", family: "acp", error: "acp: thread_id required" }
  }
  const executionMessage = startOwner ? { ...msg, thread_id: startOwner } : msg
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
    ...(linkedParent ? { parent_session_id: linkedParent } : {}),
    ...(result.type === "error" ? { family: "acp", request_type: type } : {}),
    ...(owner ? { thread_id: owner } : {}),
    ...(!result.session_id && sid ? { session_id: sid } : {}),
  }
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

  // S2: multi-turn input into live shell (ACP process) or followup path
  if (type === "acp.session.prompt") {
    const sid = String(msg.session_id || "")
    const text = String(msg.text || msg.goal || "").trim()
    if (!sid) return { type: "error", error: "session_id required" }
    if (!text) return { type: "error", error: "text required" }
    const r = await mgr.promptSession(sid, text)
    if (!r.ok) {
      if (String(r.error).startsWith("NEEDS_CONFIRM_FOLLOWUP:")) {
        const newId = String(r.error).slice("NEEDS_CONFIRM_FOLLOWUP:".length)
        const session = mgr.getSession(newId)
        if (!session) return { type: "error", session_id: sid, error: "followup session missing" }
        if ((ctx.threadId !== undefined && ctx.threadId !== session.thread_id) ||
            ctx.getAgentRole?.(session.thread_id) === "worker") return {
          type: "error", session_id: sid, error: "acp: followup lost its owner or cannot start from a worker",
        }
        // A follow-up offer is metadata, not execution admission or approval.
        const preflight = mgr.checkStartAdmission(session.session_id)
        if (!preflight.ok) return { type: "error", session_id: sid, error: preflight.error,
          ...(preflight.error_code ? { error_code: preflight.error_code, data: preflight.data } : {}) }
        if (pendingUiStartConfirmations.has(session)) return { type: "error", session_id: sid,
          error_code: "ACP_SESSION_BUSY", error: "ACP_SESSION_BUSY: this proposal is already awaiting confirmation" }
        const confirmedSnapshot = [session.thread_id, session.agent_id, session.mode, session.workspace_root, session.goal,
          session.open_local_terminal_snapshot]
        pendingUiStartConfirmations.add(session)
        try {
          const label = mgr.listAgents().find((a) => a.id === session.agent_id)?.display_name || session.agent_id
          const approved = await confirmOrDeny(ctx, {
            toolName: "acp_start_session",
            dangerousApis: ["acp_start_session"],
            code: formatAcpStartConfirmCode({
              agentLabel: label,
              mode: session.mode,
              workspaceRoot: session.workspace_root,
              goal: session.goal,
              sessionId: session.session_id,
              openLocalTerminal: session.open_local_terminal_snapshot === true,
            }),
            riskLevel: "high",
            autoConfirmEligible: false,
            criticalApis: ["acp_start_session"],
          })
          if (!approved) {
            if (mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
            return { type: "acp.session.prompt.denied", session_id: sid, error: "user_denied" }
          }
          const current = mgr.getSession(session.session_id)
          if (current !== session || confirmedSnapshot.some((value, index) => value !== [session.thread_id, session.agent_id,
              session.mode, session.workspace_root, session.goal, session.open_local_terminal_snapshot][index]) ||
              (ctx.threadId !== undefined && ctx.threadId !== session.thread_id) ||
              ctx.getAgentRole?.(session.thread_id) === "worker") return {
            type: "error", session_id: sid, error: "acp: followup changed, expired or lost its owner while awaiting confirmation",
          }
          const admission = { admitted: false, requestConfirmation: ctx.requestConfirmation }
          const startPromise = mgr.start(session.session_id, admission)
          // Observe failure immediately; never await a successfully admitted long run.
          void startPromise.then((started) => {
            if (!started.ok) logger.warn("acp.prompt_start_failed", { session_id: session.session_id, err: "acp: followup startup failed" })
          }, () => {
            logger.warn("acp.prompt_start_failed", { session_id: session.session_id, err: "acp: followup startup promise rejected" })
          })
          if (!admission.admitted) {
            const started = await startPromise
            if (!started.ok) return { type: "error", session_id: sid, error: started.error,
              ...(started.error_code ? { error_code: started.error_code, data: started.data } : {}) }
          }
          if (session.state !== "running") return { type: "error", session_id: sid,
            error: session.mode_c_open_cancelled ? "acp: cancelled during startup" : "acp: startup did not remain running" }
          return { type: "acp.session.prompt.accepted", session_id: session.session_id,
            parent_session_id: sid, mode: "followup_turn" }
        } catch {
          if (mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
          return { type: "error", session_id: sid, error: "acp: followup confirmation or admission failed" }
        } finally {
          pendingUiStartConfirmations.delete(session)
        }
      }
      return { type: "error", error: r.error, ...(r.error_code ? { error_code: r.error_code, data: r.data } : {}) }
    }
    return { type: "acp.session.prompt.accepted", session_id: sid, mode: "live" }
  }

  if (type === "acp.ui_start" || type === "acp.session.followup") {
    // Workers never start ACP — check before enabled so isolation holds even when feature off
    // and tests need not mutate global config.json (CI DATA_DIR).
    if (type === "acp.ui_start") {
      const tid = String(msg.thread_id || "")
      if (tid && ctx.getAgentRole?.(tid) === "worker") {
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
    const mode =
      msg.mode === "propose_diff" ? "propose_diff" : "review_readonly"

    let proposed: ReturnType<typeof mgr.propose>

    if (type === "acp.session.followup") {
      const parentId = String(msg.session_id || msg.parent_session_id || "")
      const goal = String(msg.goal || "").trim()
      if (!parentId || !goal) {
        return { type: "error", error: "session_id and goal required for followup" }
      }
      const parent = mgr.getSession(parentId)
      // inherit parent mode unless UI overrides with msg.mode
      const followMode =
        msg.mode === "propose_diff" || msg.mode === "review_readonly"
          ? (msg.mode as "review_readonly" | "propose_diff")
          : parent?.mode || "review_readonly"
      proposed = mgr.followup({
        parentSessionId: parentId,
        goal,
        mode: followMode,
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
      const workspaceRoot =
        ctx.getWorkspaceRoot?.(threadId) ||
        (typeof msg.workspace_root === "string" && msg.workspace_root) ||
        null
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
    const preflight = mgr.checkStartAdmission(session.session_id)
    if (!preflight.ok) return { type: "error", session_id: session.session_id, error: preflight.error,
      ...(preflight.error_code ? { error_code: preflight.error_code, data: preflight.data } : {}) }
    if (pendingUiStartConfirmations.has(session)) return { type: "error", session_id: session.session_id,
      error_code: "ACP_SESSION_BUSY", error: "ACP_SESSION_BUSY: this proposal is already awaiting confirmation" }
    const confirmedSnapshot = [session.thread_id, session.agent_id, session.mode, session.workspace_root, session.goal,
      session.open_local_terminal_snapshot]
    pendingUiStartConfirmations.add(session)
    try {

    const label =
      mgr.listAgents().find((a) => a.id === session.agent_id)?.display_name ||
      session.agent_id
    const effectiveMode = session.mode || mode
    // L2 copy must match session snapshot from propose (TOCTOU vs live config).
    const approved = await confirmOrDeny(ctx, {
      toolName: "acp_start_session",
      dangerousApis: ["acp_start_session"],
      code: formatAcpStartConfirmCode({
        agentLabel: label,
        mode: effectiveMode,
        workspaceRoot: session.workspace_root,
        goal: session.goal,
        sessionId: session.session_id,
        openLocalTerminal: session.open_local_terminal_snapshot === true,
      }),
      riskLevel: "high",
      autoConfirmEligible: false,
      criticalApis: ["acp_start_session"],
    })

    if (!approved) {
      mgr.cancel(session.session_id)
      return {
        type: "acp.ui_start.denied",
        session_id: session.session_id,
        error: "user_denied",
      }
    }

    const current = mgr.getSession(session.session_id)
    if (current !== session || confirmedSnapshot.some((value, index) => value !== [session.thread_id, session.agent_id,
        session.mode, session.workspace_root, session.goal, session.open_local_terminal_snapshot][index]) ||
        ctx.getAgentRole?.(session.thread_id) === "worker") return {
      type: "error", session_id: session.session_id, error: "acp: selected proposal changed, expired or lost its owner while awaiting confirmation",
    }
    const admission = { admitted: false, requestConfirmation: ctx.requestConfirmation }
    const startPromise = mgr.start(session.session_id, admission)
    // Subscribe before returning: admitted cancellation may still own a live
    // child and its slot until close, even though session.state is now closed.
    void startPromise.then((r) => {
      if (!r.ok) {
        logger.warn("acp.ui_start_failed", { session_id: session.session_id, err: r.error })
      }
    }, () => {
      logger.warn("acp.ui_start_failed", { session_id: session.session_id, err: "acp: startup promise rejected" })
    })
    // Only a start that never reserved the slot has an immediate refusal.
    if (!admission.admitted) {
      const started = await startPromise
      if (!started.ok) return {
        type: "error", session_id: session.session_id, error: started.error,
        ...(started.error_code ? { error_code: started.error_code, data: started.data } : {}),
      }
    }
    if (session.state !== "running") return {
      type: "error", session_id: session.session_id,
      error: session.mode_c_open_cancelled ? "acp: cancelled during startup" : "acp: startup did not remain running",
    }

    return {
      type: "acp.ui_start.accepted",
      session_id: session.session_id,
      ...(session.parent_session_id ? { parent_session_id: session.parent_session_id } : {}),
      agent_id: session.agent_id,
      thread_id: session.thread_id,
      mode: effectiveMode,
      state: session.state,
    }
    } catch {
      // Only this still-owned pending offer is retired; never cancel a replacement/live child.
      if (mgr.getSession(session.session_id) === session && session.state === "offered") mgr.cancel(session.session_id)
      return { type: "error", session_id: session.session_id, error: "acp: startup confirmation or admission failed" }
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
    const paths = Array.isArray(msg.paths) ? msg.paths.map(String) : undefined
    const allowDelete = msg.allow_delete === true
    const fileList = (paths || session.pending_diffs?.map((d) => d.relPath) || [])
      .slice(0, 20)
      .join(", ")
    const approved = await confirmOrDeny(ctx, {
      toolName: "acp_apply_diff",
      dangerousApis: ["acp_apply_diff"],
      code: formatAcpApplyConfirmCode({
        sessionId: sid,
        workspaceRoot: session.workspace_root,
        files: fileList,
        allowDelete,
      }),
      riskLevel: "high",
      autoConfirmEligible: false,
      criticalApis: ["acp_apply_diff"],
    })
    if (!approved) {
      return { type: "acp.apply_diff.denied", session_id: sid, error: "user_denied" }
    }
    const r = mgr.applyPendingDiffs(sid, {
      paths,
      allowDelete,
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
