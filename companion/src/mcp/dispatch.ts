import { withoutToolReply, hasNoToolReply } from "../tool/delivery-outcome"
// MCP namespaced + meta tool dispatch (executeMcpTool / executeMcpMetaTool).
// Extracted from server.ts (C10 Phase E2 mechanical split) — zero behavior change.
// Runtime deps (threadManager, securityConfirmations, broadcast) injected via bindMcpDispatchRuntime.
//
// FREEZE: NEW MCP dispatch policy / capability-gate algebra lives HERE.
// Do NOT re-inflate server.ts createToolExecutor with MCP executor bodies.
// L2 browser/extension gates → tool/*; companion tools → tool/companion-dispatch.ts.

import { WebSocket } from "ws"
import { getConfig } from "../config"
import { logger } from "../logger"
import {
  classifyMcpCall,
  mergeCapabilities,
  CRITICAL_MCP_CAPABILITIES,
  CRITICAL_MCP_META_TOOLS,
} from "../security"
import { isFullAutonomyCruise } from "../security-arm"
import type { SecurityConfirmationDecision, SecurityConfirmationManager } from "../security-confirmation"
import type { RecheckPlannedWorker } from "../orchestrator/tool-pregate"
import type { ThreadManager } from "../threads/thread-manager"
import { carryMcpWorkspaceObservation } from "./workspace-observation"
import { getMcpManager } from "./manager"
import { getMcpConfirmCache } from "./confirm-cache"
import {
  resolveMcpConfirmTarget,
  MCP_OVERLAY_CONFIRM_NOTICE,
  MCP_OVERLAY_CONFIRM_UNAVAILABLE,
} from "./confirm-target"
import {
  fanOutConfirmRequest,
  pickExtensionWsFromAuth,
  resolveConfirmBinding,
  type ConfirmPeerAuth,
} from "./confirm-fanout"
import { ensureExtensionPeerForOverlayConfirm } from "../ws/extension-peer"

/**
 * Audit item 8: tool-name patterns that signal destructive operations. Matching
 * tools bypass the server's trust_level and always require per-call confirmation
 * (manual mode). The patterns cover the common verbs across filesystem / shell /
 * git / database MCP servers; the regex is intentionally permissive on prefixes
 * (e.g. "write_file", "delete_record", "exec_query", "rm_path") to err on the
 * side of caution.
 */
export const DESTRUCTIVE_MCP_TOOL_PATTERN =
  /\b(write|delete|exec|commit|rm|remove|shell|curl|wget|spawn|fork|kill|drop|truncate|wipe|destroy)\b/i

/** Trusted native-session closure; never accepted from tool arguments. */
export type NativeMcpOwner = { current(): boolean; unavailable(): Promise<void> }
const nativeMcpStale = (owner?: NativeMcpOwner) => owner != null && owner.current() !== true
const nativeMcpStaleResult = () => ({ success: false as const, error: "DESKTOP_SESSION_STALE" })

/** A missing approval is never attributed to a deliberate user refusal. */
export function mcpConfirmationFailureMessage(label: string, reason: SecurityConfirmationDecision["reason"]): string {
  const outcome = reason === "denied" ? "denied by user"
    : reason === "timeout" ? "confirmation timed out before dispatch"
      : reason === "disconnect" ? "confirmation channel disconnected before dispatch"
        : "confirmation unavailable before dispatch"
  // Keep the existing security classification, including for timeouts/disconnects.
  return `Security Block: ${label} ${outcome}`
}

/**
 * Authoritative confirmation-denial normalizer shared by `executeMcpTool` and
 * `executeMcpMetaTool`. Normalizes impossible `"approved"` reasons to
 * `"unavailable"`, emits the critical-denial audit log when required, and
 * formats the unified `Security Block:` failure response.
 */
export function buildMcpConfirmationDenialResult(opts: {
  label: string
  decisionReason: SecurityConfirmationDecision["reason"]
  forceConfirm: boolean
  auditEvent: "security.mcp_critical_denied" | "security.mcp_meta_critical_denied"
  auditMeta: Record<string, unknown>
  securityConfig: { allow_all_schemes?: boolean; auto_approve_dangerous?: boolean }
  trustLevel: string
}): { success: false; error: string } {
  const reason = opts.decisionReason === "approved" ? "unavailable" : opts.decisionReason
  if (opts.forceConfirm) {
    logger.warn(opts.auditEvent, {
      ...opts.auditMeta,
      god_mode_active: opts.securityConfig.allow_all_schemes === true,
      auto_approve_active: opts.securityConfig.auto_approve_dangerous === true,
      trust_level: opts.trustLevel,
      reason,
    })
  }
  return {
    success: false,
    error: mcpConfirmationFailureMessage(opts.label, opts.decisionReason),
  }
}
async function nativeMcpUnavailable(owner: NativeMcpOwner) {
  try { await owner.unavailable() } catch { /* An unavailable confirmation never authorizes dispatch. */ }
  return { success: false as const, error: "DESKTOP_CONFIRMATION_UNAVAILABLE" }
}

/** Strip CMspark-internal keys before MCP callTool. actingTid reads the original. */
export function stripCmsparkInternalMcpArgs(params: unknown): Record<string, unknown> {
  const src =
    params && typeof params === "object" && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (k === "__thread_id" || k === "_thread_id" || k.startsWith("__cmspark_")) continue
    out[k] = v
  }
  return out
}

export type McpDispatchRuntime = {
  getThreadManager: () => ThreadManager | null | undefined
  securityConfirmations: SecurityConfirmationManager
  broadcastToClients: (data: any) => void
  pickExtensionWs?: () => WebSocket | null
  getWsSurface?: (ws: WebSocket) => string | undefined
  getClients?: () => Iterable<WebSocket>
  wsAuthGet?: (ws: WebSocket) => ConfirmPeerAuth | undefined
}

let _rt: McpDispatchRuntime | null = null

export function bindMcpDispatchRuntime(rt: McpDispatchRuntime | null): void {
  _rt = rt
}

function requireRt(): McpDispatchRuntime {
  if (!_rt) {
    throw new Error(
      "mcp-dispatch runtime not bound — call bindMcpDispatchRuntime after initServices",
    )
  }
  return _rt
}

/**
 * Overlay cannot confirm (N5). Fail closed without an extension peer
 * (UNAVAILABLE copy). When the panel is up, bind originWs to the extension
 * and fan out Allow/Deny like L2 — overlay gets mcp.confirm.pending only.
 * Overlay with no peer: attachChromeOnly + waitForExtensionPeer; timeout
 * stays UNAVAILABLE (never approved).
 */
export async function confirmChannel(originatingWs: WebSocket, signal?: AbortSignal): Promise<
  | { originWs: WebSocket; send: (data: unknown) => void }
  | { error: string }
> {
  if (signal?.aborted) return { error: "MCP confirmation cancelled" }
  const rt = requireRt()
  let ext = rt.pickExtensionWs?.() ?? null
  const originatingSurface = rt.getWsSurface?.(originatingWs)
  if (originatingSurface === "summoner") {
    const extOpen = ext != null && ext.readyState === WebSocket.OPEN
    if (!extOpen) {
      try {
        ext = await ensureExtensionPeerForOverlayConfirm({ existing: ext, signal })
      } catch {
        return { error: signal?.aborted ? "MCP confirmation cancelled" : MCP_OVERLAY_CONFIRM_UNAVAILABLE }
      }
    }
  }
  if (signal?.aborted) return { error: "MCP confirmation cancelled" }
  const decided = resolveMcpConfirmTarget({
    originatingSurface,
    originatingOpen: originatingWs.readyState === WebSocket.OPEN,
    extensionOpen: ext != null && ext.readyState === WebSocket.OPEN,
  })
  if ("error" in decided) return decided

  const wsAuthGet = rt.wsAuthGet ?? (() => undefined)
  const clients = new Set<WebSocket>(rt.getClients?.() ?? [])
  const extensionWs =
    ext != null && ext.readyState === WebSocket.OPEN
      ? ext
      : pickExtensionWsFromAuth(clients, wsAuthGet)
  const binding = resolveConfirmBinding({
    originatingWs,
    originatingSurface,
    isOutboundMcpCall: false,
    extensionWs,
  })

  // Overlay never becomes originWs. No extension → do not skip; fail closed.
  const originWs =
    originatingSurface === "summoner"
      ? binding.originWs
      : (binding.originWs ?? originatingWs)
  if (!originWs) {
    return { error: MCP_OVERLAY_CONFIRM_UNAVAILABLE }
  }
  clients.add(originWs)

  const send = (data: unknown) => {
    fanOutConfirmRequest({
      data,
      originatingWs,
      originatingSurface,
      isOutboundMcpCall: false,
      overlayNotice: binding.overlayNotice,
      clients,
      wsAuthGet,
      overlayNoticeMessage: decided.overlayNotice ?? MCP_OVERLAY_CONFIRM_NOTICE,
    })
  }
  return { originWs, send }
}

/**
 * This-turn offered-catalog gate (B3 / #268). mcp__* names that were not in the
 * snapshot after filterToolsForSurface must not execute even if a later
 * reaggregate makes resolveToolName succeed (listen-first empty catalog + rule 10).
 * `offeredToolNames == null` skips the gate (direct/legacy callers).
 */
export function gateUnofferedMcpTool(
  toolName: string,
  offeredToolNames: ReadonlySet<string> | undefined | null,
): { success: false; error: string } | null {
  if (typeof toolName !== "string" || !toolName.startsWith("mcp__")) return null
  if (offeredToolNames == null) return null
  if (offeredToolNames.has(toolName)) return null
  return {
    success: false,
    error: `MCP tool ${toolName} was not in this turn's offered catalog (tool_not_offered)`,
  }
}

/** Selection is an execution boundary, shared by namespaced and meta tools.
 * Workers may narrow their parent's selection, but cannot widen it. Resolve
 * live state again after confirmation (and before retries) so revocation wins.
 */
function createMcpServerSelectionGate(
  serverName: string,
  params: any,
  sessionId: string,
): () => { success: false; error: string } | null {
  let boundThreadId = typeof params?.__thread_id === "string"
    ? params.__thread_id
    : typeof params?._thread_id === "string" ? params._thread_id : undefined
  const unavailable = {
    success: false as const,
    error: "MCP thread selection unavailable (mcp_selection_unavailable)",
  }
  return () => {
    try {
      const tm = requireRt().getThreadManager()
      let thread = tm?.get(boundThreadId ?? sessionId)
      // Direct/legacy calls have a connection session, but no thread context.
      // An explicitly bound thread must remain present throughout the call.
      if (!thread) return boundThreadId !== undefined ? unavailable : null
      // Preserve a sessionId-resolved thread binding across asynchronous prompts:
      // deleting that thread must not turn this into an unbound legacy call.
      boundThreadId = thread.id
      const seen = new Set<string>()
      while (thread) {
        if (seen.has(thread.id)) return unavailable
        seen.add(thread.id)
        if (thread.mcp_selection_mode === "manual"
          && !thread.active_mcp_server_ids?.includes(serverName)) {
          return {
            success: false,
            error: `MCP server "${serverName}" is not in this thread's active selection (mcp_selection_mode=manual)`,
          }
        }
        if (thread.agent_role !== "worker") return null
        if (!thread.parent_thread_id) return unavailable
        thread = tm?.get(thread.parent_thread_id)
        if (!thread) return unavailable
      }
      return null
    } catch {
      return unavailable
    }
  }
}

/** New observation lifetime only; ordinary execution selection semantics are unchanged. */
function captureMcpObservationSelection(params: any, sessionId: string): () => boolean {
  try {
    const manager = requireRt().getThreadManager()
    const threadId = typeof params?.__thread_id === "string" ? params.__thread_id
      : typeof params?._thread_id === "string" ? params._thread_id : sessionId
    if (typeof manager?.getMcpObservationOwner !== "function") return () => false
    const owner = manager.getMcpObservationOwner(threadId)
    return () => owner !== undefined && requireRt().getThreadManager() === manager && manager.getMcpObservationOwner(threadId) === owner
  } catch { return () => false }
}

function gatePlannedMcpIdentity(toolName: string, params: any, sessionId: string): string | null {
  const tm = requireRt().getThreadManager()
  if (!tm) return null // The general dispatch selection gate owns missing-thread rejection.
  const threadId = typeof params?.__thread_id === "string" ? params.__thread_id
    : typeof params?._thread_id === "string" ? params._thread_id : sessionId
  const { plannedWorkerMcpError } = require("../orchestrator/cooperation-plan") as typeof import("../orchestrator/cooperation-plan")
  return plannedWorkerMcpError(tm, threadId, toolName)
}

/**
 * Execute an MCP namespaced tool (mcp__<server>__<tool>). Enforces the per-server
 * trust_level policy: manual = always prompt, first-use = prompt once per session,
 * trusted = never prompt for non-critical. Critical caps (file-write/exec/…) still
 * force L2 unless full-autonomy cruise (三旗). Approval cache is session-scoped.
 */
export async function executeMcpTool(
  toolName: string,
  params: any,
  sessionId: string,
  ws: WebSocket,
  startedAt: number,
  signal?: AbortSignal,
  offeredToolNames?: ReadonlySet<string>,
  nativeOwner?: NativeMcpOwner,
  recheckWorker?: RecheckPlannedWorker,
): Promise<{ success: boolean; data?: any; error?: string; error_code?: string }> {
  void startedAt // retained for call-site parity with pre-split createToolExecutor
  if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
  if (signal?.aborted) return { success: false, error: "MCP tool call cancelled before dispatch" }
  const notOffered = gateUnofferedMcpTool(toolName, offeredToolNames)
  if (notOffered) return notOffered
  const { securityConfirmations, broadcastToClients } = requireRt()
  const manager = getMcpManager()
  const route = manager.resolveToolName(toolName)
  if (!route) {
    return { success: false, error: `MCP tool ${toolName} not found (server may be disconnected)` }
  }
  const checkSelection = createMcpServerSelectionGate(route.serverName, params, sessionId)
  const observationSelectionCurrent = captureMcpObservationSelection(params, sessionId)
  const selectionDenied = checkSelection()
  if (selectionDenied) return selectionDenied
  const plannedIdentityError = gatePlannedMcpIdentity(toolName, params, sessionId)
  if (plannedIdentityError) return { success: false, error: plannedIdentityError }
  let authorizationIdentity = manager.getAuthorizationIdentity(route.serverName)
  if (!authorizationIdentity) return { success: false, error: "MCP server unavailable for authorization" }
  const authorizationContract = manager.getAuthorizationContract(route.serverName)
  const checkAuthorization = () => authorizationIdentity !== undefined && manager.getAuthorizationIdentity(route.serverName) === authorizationIdentity && !recheckWorker?.()

  const configuredTrustLevel = manager.getTrustLevel(route.serverName) ?? "first-use"
  // Audit item 8: destructive-looking tool names ALWAYS require per-call confirmation,
  // regardless of the server's configured trust_level. A first-use approval for a
  // filesystem-write tool shouldn't auto-apply to the next 10 write/delete calls —
  // that's exactly the prompt-injection amplification path the audit flagged.
  const isDestructiveName = DESTRUCTIVE_MCP_TOOL_PATTERN.test(route.toolName)
  const trustLevel = isDestructiveName ? "manual" : configuredTrustLevel
  if (isDestructiveName && configuredTrustLevel !== "manual") {
    logger.warn("mcp.destructive_force_manual", {
      server: route.serverName, tool: route.toolName,
      configured: configuredTrustLevel, effective: "manual",
    })
  }

  const cache = getMcpConfirmCache()
  const cacheKey = { sessionId, serverName: route.serverName, toolName: route.toolName, identity: authorizationIdentity }

  const needsConfirm =
    trustLevel === "manual" ||
    (trustLevel === "first-use" && !cache.isApproved(cacheKey))

  // §6.3 MCP_CAPABILITY_GATE (follow-up C): capability classification that
  // survives trusted/first-use-cache/god-mode — mirror of §6.2. Even a `trusted`
  // server or a first-use-cached tool must confirm when the call touches a
  // critical capability (file-write/exec/network-egress/db-mutate/unknown).
  // god-mode / trust_level bypass the UI prompt, not this capability boundary
  // (same invariant as §6.1.5/§6.2). Without this, a `trusted` filesystem
  // server's `save_file` (name evades DESTRUCTIVE_MCP_TOOL_PATTERN) or a
  // `fetch_data` tool called with an attacker URL would execute zero-confirmation.
  //
  // Phase 2-B: merge the server's user-declared `security_capabilities`
  // (primary source) with classifyMcpCall inference (defense-in-depth) via
  // mergeCapabilities. Fail-safe union (Option C, kimi-approved): a positively-
  // inferred critical capability can NEVER be suppressed by a declaration; a
  // declaration only escalates or resolves the "unknown" sentinel.
  const declaredCaps = manager.getServerConfig(route.serverName)?.security_capabilities
  const mcpMerged = mergeCapabilities(classifyMcpCall(route.toolName, params), declaredCaps)
  const mcpCaps = mcpMerged.capabilities
  const forceMcpConfirm = mcpCaps.some(c => CRITICAL_MCP_CAPABILITIES.has(c))
  // Full autonomy cruise (三旗: auto_approve_dangerous + enterprise + allow_all_schemes)
  // — same algebra as shell_exec / §6.2 forceConfirm waive. God-mode or enterprise
  // alone still force critical MCP confirms (including file-write). Product: user
  // opted into max residual risk; do not keep a second silent deny path for MCP writes.
  // Reuse pure helper — do NOT re-inline the three-flag AND.
  const userFullAutonomyCruise = isFullAutonomyCruise(getConfig().security)
  // kimi suggestion: make the trust grant auditable. When a declaration RESOLVED
  // an "unknown" (inference found nothing, user vouched), warn so it's traceable.
  if (mcpMerged.declaredResolvedUnknown) {
    logger.warn("mcp.declared_resolved_unknown", {
      server: route.serverName,
      tool: route.toolName,
      declared: declaredCaps,
      trust_level: trustLevel,
    })
  }

  if ((needsConfirm || forceMcpConfirm) && userFullAutonomyCruise) {
    logger.info("mcp.confirm.waived", {
      server: route.serverName,
      tool: route.toolName,
      trust_level: trustLevel,
      session: sessionId,
      capabilities: mcpCaps,
      declared_capabilities: declaredCaps ?? [],
      force_confirm_would_have: forceMcpConfirm,
      needs_confirm_would_have: needsConfirm,
      reason: "full_autonomy_cruise",
    })
  } else if (needsConfirm || forceMcpConfirm) {
    if (nativeOwner) return nativeMcpUnavailable(nativeOwner)
    const channel = await confirmChannel(ws, signal)
    if ("error" in channel) {
      return { success: false, error: `Security Block: ${channel.error}` }
    }
    const securityConfig = getConfig().security
    logger.info("mcp.confirm.requested", {
      server: route.serverName,
      tool: route.toolName,
      trust_level: trustLevel,
      session: sessionId,
      capabilities: mcpCaps,
      declared_capabilities: declaredCaps ?? [],
      force_confirm: forceMcpConfirm,
    })
    const decision = await securityConfirmations.request(
      channel.send,
      {
        toolName,
        dangerousApis: mcpCaps,
        code: safeJsonStringify(params, 1200),
        riskLevel: "medium",
        ...(forceMcpConfirm ? { criticalApis: mcpCaps, riskLevel: "high" as const, autoConfirmEligible: false } : {}),
      },
      // Overlay chat retargets origin to the extension WS (N5). Panel stays self-origin.
      { originWs: channel.originWs, signal },
    )
    // Approval can resolve just before abort; do not promote a cancelled call
    // into session trust even when the confirmation already left pending state.
    if (signal?.aborted) return { success: false, error: "MCP tool call cancelled during confirmation" }
    const selectionRevoked = checkSelection()
    if (selectionRevoked) return selectionRevoked
    const plannedError = gatePlannedMcpIdentity(toolName, params, sessionId)
    if (plannedError) return { success: false, error: plannedError }
    const approvedRoute = manager.resolveToolName(toolName)
    if (!approvedRoute || approvedRoute.serverName !== route.serverName || approvedRoute.toolName !== route.toolName) {
      return { success: false, error: `MCP tool ${toolName} route changed during authorization` }
    }
    if (!checkAuthorization()) return { success: false, error: "MCP authorization changed or revoked during confirmation" }
    if (!decision.approved) {
      return buildMcpConfirmationDenialResult({
        label: `MCP tool ${route.serverName}/${route.toolName}`,
        decisionReason: decision.reason,
        forceConfirm: forceMcpConfirm,
        auditEvent: "security.mcp_critical_denied",
        auditMeta: {
          server: route.serverName,
          tool: route.toolName,
          capabilities: mcpCaps,
          declared_capabilities: declaredCaps ?? [],
        },
        securityConfig,
        trustLevel,
      })
    }
    // Only cache first-use approvals for NON-critical calls. Critical calls
    // (forceMcpConfirm) confirm every time — args can change between calls, and
    // a cached approval must not auto-apply to a later destructive invocation
    // (mirror of DESTRUCTIVE_MCP_TOOL_PATTERN → manual).
    if (trustLevel === "first-use" && !forceMcpConfirm) {
      cache.approve(cacheKey)
    }
    logger.info("mcp.confirm.approved", { server: route.serverName, tool: route.toolName })
    if (forceMcpConfirm) {
      logger.warn("security.mcp_critical_confirmed", {
        server: route.serverName,
        tool: route.toolName,
        capabilities: mcpCaps,
        declared_capabilities: declaredCaps ?? [],
        god_mode_active: securityConfig.allow_all_schemes === true,
        auto_approve_active: securityConfig.auto_approve_dangerous === true,
        trust_level: trustLevel,
      })
    }
  } else if (trustLevel === "first-use") {
    // Audit item 8: count this invocation against the per-tool approval's call cap.
    // When the cap (default 10) is hit, the next isApproved() returns false and
    // the user is re-prompted. recordCall is a no-op for bulk-trust / manual paths.
    // (forceMcpConfirm is false here — critical calls never reach this branch.)
    cache.recordCall(cacheKey)
  } else if (trustLevel === "trusted") {
    // #230 A4：`trusted` 且非关键、未弹确认的调用此前完全无记录。
    // 只写归属与能力分类——不写参数、资源 URI 或 prompt 正文。
    logger.info("mcp.call.trusted_no_confirm", {
      server: route.serverName,
      tool: route.toolName,
      trust_level: trustLevel,
      session: sessionId,
      capabilities: mcpCaps,
      declared_capabilities: declaredCaps ?? [],
    })
  }

  const callStartedAt = Date.now()
  const mcpArgs = stripCmsparkInternalMcpArgs(params)
  let dispatchedArgs = mcpArgs
  const runOnce = async (): Promise<{ success: boolean; data?: any; error?: string; rawErr?: string }> => {
    if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
    if (signal?.aborted) return { success: false, error: "MCP tool call cancelled before dispatch" }
    if (!checkAuthorization()) return { success: false, error: "MCP authorization changed or revoked before dispatch" }
    const selectionDenied = checkSelection()
    if (selectionDenied) return selectionDenied
    let enteredTransport = false
    try {
      const identityError = gatePlannedMcpIdentity(toolName, params, sessionId)
      if (identityError) return { success: false, error: identityError }
      const currentRoute = manager.resolveToolName(toolName)
      if (!currentRoute || currentRoute.serverName !== route.serverName || currentRoute.toolName !== route.toolName) {
        return { success: false, error: `MCP tool ${toolName} route changed during authorization` }
      }
      const result = await manager.callTool(route, mcpArgs, signal, preparedArgs => {
        if (nativeMcpStale(nativeOwner)) throw new Error("DESKTOP_SESSION_STALE")
        if (!checkAuthorization()) throw new Error("MCP authorization changed or revoked before dispatch")
        const selected = checkSelection()
        if (selected) throw new Error(selected.error)
        const planned = gatePlannedMcpIdentity(toolName, params, sessionId)
        if (planned) throw new Error(planned)
        const current = manager.resolveToolName(toolName)
        if (!current || current.serverName !== route.serverName || current.toolName !== route.toolName) {
          throw new Error(`MCP tool ${toolName} route changed during authorization`)
        }
        // Match denial operands against what the server actually received,
        // including long names and approved root aliases, without guessing a
        // prefix or repeating filesystem IO after the response.
        enteredTransport = true
        dispatchedArgs = preparedArgs
      })
      if (nativeMcpStale(nativeOwner)) return withoutToolReply(nativeMcpStaleResult())
      const structuredData = result?.structuredContent !== undefined
        ? { content: result.content ?? [], structuredContent: result.structuredContent }
        : undefined
      if (result?.isError) {
        const errMsg = extractMcpError(result)
        return {
          success: false,
          ...(structuredData !== undefined ? { data: structuredData } : {}),
          rawErr: errMsg,
          error: enhanceMcpError(
            `MCP ${route.serverName}/${route.toolName} returned error: ${errMsg}`,
            route,
            params,
          ),
        }
      }
      const output = { success: true, data: structuredData ?? result?.content ?? result }
      carryMcpWorkspaceObservation(result, output, () => observationSelectionCurrent() && !signal?.aborted && !nativeMcpStale(nativeOwner) && checkAuthorization() && !checkSelection() &&
        manager.resolveToolName(toolName)?.serverName === route.serverName && manager.resolveToolName(toolName)?.toolName === route.toolName)
      return output
    } catch (err: any) {
      if (nativeMcpStale(nativeOwner)) {
        const stale = nativeMcpStaleResult()
        return enteredTransport ? withoutToolReply(stale) : stale
      }
      const rawErr = err?.message || String(err)
      if (enteredTransport) return withoutToolReply({ success: false, error: enhanceMcpError(rawErr, route, params) })
      return { success: false, rawErr, error: enhanceMcpError(rawErr, route, params) }
    }
  }

  let outcome = await runOnce()

  // A confirmed edit mismatch echoes oldText, which is document content, not
  // an access-denial diagnostic. Do not let its words propose a directory
  // grant, replay a write, or overwrite the recoverable mismatch result.
  const editMismatch = outcome.error?.startsWith("MCP_EDIT_MATCH_NOT_FOUND:") === true
  // P2: actual access denial → L2 offer to add allow-dir, then one retry.
  if (!outcome.success && !hasNoToolReply(outcome) && outcome.rawErr && !editMismatch) {
    const expanded = await tryExpandFilesystemAllowDirOnDenial({
      route,
      params: dispatchedArgs,
      rawErr: outcome.rawErr,
      toolName,
      ws,
      checkSelection,
      checkAuthorization,
      signal,
      nativeOwner,
    })
    if (expanded.retried) {
      if (expanded.ok) {
        // The approved directory change may replace the client/config, but it
        // must not authorize a changed tool contract during the reload.
        if (manager.getAuthorizationContract(route.serverName) !== authorizationContract) {
          outcome = { success: false, error: "MCP tool contract changed during allow-dir reload" }
        } else {
          authorizationIdentity = expanded.authorizationIdentity
          outcome = await runOnce()
        }
      } else if (expanded.error) {
        outcome = {
          success: false,
          error: enhanceMcpError(expanded.error, route, params),
          ...(outcome.data !== undefined ? { data: outcome.data } : {}),
        }
      }
    }
  }

  broadcastToClients({
    type: "mcp.tool_call_finished",
    serverName: route.serverName,
    toolName: route.toolName,
    namespacedName: toolName,
    durationMs: Date.now() - callStartedAt,
    success: !!outcome.success,
    ...(outcome.success ? {} : { error: outcome.error }),
  })
  if (outcome.success) {
    const output = { success: true, data: outcome.data }
    carryMcpWorkspaceObservation(outcome, output, () => observationSelectionCurrent() && !signal?.aborted && checkAuthorization() && !checkSelection())
    return output
  }
  if (hasNoToolReply(outcome)) return outcome
  return { success: false, error: outcome.error || "MCP call failed",
    // The loop's classifier reads typed codes, not the failCode message parser
    // used for CDP health. Preserve structured server data without changing it.
    ...(outcome.error?.startsWith("MCP_EDIT_MATCH_NOT_FOUND:")
      ? { error_code: "MCP_EDIT_MATCH_NOT_FOUND" } : {}),
    ...(outcome.data !== undefined ? { data: outcome.data } : {}) }
}

/**
 * When MCP filesystem denies a path under the user home, ask the user (L2) whether
 * to add that directory to the server's allowlist, then hot-reload + signal retry.
 */
export async function tryExpandFilesystemAllowDirOnDenial(opts: {
  route: { serverName: string; toolName: string }
  params: any
  rawErr: string
  toolName: string
  ws: WebSocket
  checkSelection?: () => { error: string } | null
  checkAuthorization?: () => boolean
  signal?: AbortSignal
  nativeOwner?: NativeMcpOwner
}): Promise<{ retried: boolean; ok?: boolean; error?: string; authorizationIdentity?: string }> {
  const stale = { retried: true, ok: false, error: "DESKTOP_SESSION_STALE" }
  if (nativeMcpStale(opts.nativeOwner)) return stale
  const cancelled = { retried: true, ok: false, error: "MCP allow-dir expansion cancelled" }
  if (opts.signal?.aborted) return cancelled
  const { securityConfirmations } = requireRt()
  const { canOfferAllowDirExpand, addFilesystemAllowDir, captureFilesystemAdmission } = await import("./allow-dir-expand")
  if (nativeMcpStale(opts.nativeOwner)) return stale
  if (opts.signal?.aborted) return cancelled
  const selectionDenied = opts.checkSelection?.()
  if (selectionDenied) return { retried: true, ok: false, error: selectionDenied.error }
  const revoked = { retried: true, ok: false, error: "MCP allow-dir authorization changed or revoked" }
  if (opts.checkAuthorization?.() === false) return revoked

  // Pre-check filesystem server + path BEFORE L2 (Pi nit: no misleading prompt)
  const pre = canOfferAllowDirExpand({
    serverName: opts.route.serverName,
    rawErr: opts.rawErr,
    params: opts.params,
  })
  if (!pre.offer) {
    // Not applicable — leave original error; do not claim we retried
    return { retried: false }
  }

  const admission = captureFilesystemAdmission(opts.route.serverName)
  const authorized = () => !nativeMcpStale(opts.nativeOwner) && admission.isCurrent() && opts.checkAuthorization?.() !== false && !opts.checkSelection?.()
  try {
    if (!authorized()) return revoked

    // Three-flag cruise = path risk accepted: auto-add allow-dir without L2.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isCruisePathRiskAccepted } = require("../security/cruise-path") as typeof import("../security/cruise-path")
    if (isCruisePathRiskAccepted()) {
      const added = await addFilesystemAllowDir(opts.route.serverName, pre.dir, opts.signal, authorized)
      if (opts.signal?.aborted) return cancelled
      if (!added.ok) {
        return {
          retried: true,
          ok: false,
          error: `Failed to expand allow-dir under cruise: ${added.error}. Underlying: ${opts.rawErr}`,
        }
      }
      logger.warn("mcp.allow_dir.cruise_auto_added", {
        server: opts.route.serverName,
        dir: pre.dir,
        reason: "full_autonomy_cruise",
      })
      return { retried: true, ok: true, authorizationIdentity: added.authorizationIdentity }
    }

    if (opts.nativeOwner) {
      const denied = await nativeMcpUnavailable(opts.nativeOwner)
      return { retried: true, ok: false, error: denied.error }
    }
    const channel = await confirmChannel(opts.ws, opts.signal)
    if ("error" in channel) {
      return {
        retried: true,
        ok: false,
        error:
          `MCP path denied (${pre.dir}); ${channel.error} Underlying: ${opts.rawErr}`,
      }
    }

    logger.info("mcp.allow_dir.propose", {
      server: opts.route.serverName,
      tool: opts.route.toolName,
      dir: pre.dir,
    })

    const decision = await securityConfirmations.request(
      channel.send,
      {
        toolName: opts.toolName,
        dangerousApis: ["mcp-allow-dir-expand"],
        code:
          `允许 MCP filesystem 访问目录：\n${pre.dir}\n\n` +
          `仅把该目录加入 allowlist（可在主目录内或之外；不会放开整盘/系统目录）。拒绝则保持当前配置。`,
        riskLevel: "medium",
        autoConfirmEligible: false,
        criticalApis: ["mcp-allow-dir-expand"],
      },
      { originWs: channel.originWs, signal: opts.signal },
    )

    // A response may resolve just before abort. Recheck before granting a path.
    if (opts.signal?.aborted) return cancelled
    if (!decision.approved) {
      logger.info("mcp.allow_dir.denied", { dir: pre.dir, reason: decision.reason })
      return {
        retried: true,
        ok: false,
        error:
          `User declined adding MCP allow-dir ${pre.dir}. Access denied. Underlying: ${opts.rawErr}`,
      }
    }

    const selectionRevoked = opts.checkSelection?.()
    if (selectionRevoked) return { retried: true, ok: false, error: selectionRevoked.error }
    const added = await addFilesystemAllowDir(opts.route.serverName, pre.dir, opts.signal, authorized)
    if (opts.signal?.aborted) return cancelled
    if (!added.ok) {
      return {
        retried: true,
        ok: false,
        error: `Failed to expand allow-dir: ${added.error}. Underlying: ${opts.rawErr}`,
      }
    }
    logger.info("mcp.allow_dir.added", { server: opts.route.serverName, dir: pre.dir })
    return { retried: true, ok: true, authorizationIdentity: added.authorizationIdentity }
  } finally { admission.dispose() }
}

/**
 * Wrap a raw MCP error message with an actionable hint for the LLM. The LLM
 * has no signal whether to retry (transient), narrow the request (too much
 * data), or skip the tool entirely without these hints — bare "MCP call failed:
 * MCP timeout" leaves it to guess, and the default guess is identical retry.
 *
 * Exported for unit tests (audit item 18).
 */
export function enhanceMcpError(
  rawErr: string,
  route: { serverName: string; toolName: string },
  params: any,
): string {
  const ctx = `MCP ${route.serverName}/${route.toolName}`
  // Match only the server's leading diagnostic, never tokens in the echoed
  // oldText (which may itself contain timeout / access-denied / security text).
  // executeMcpTool also projects this code into the typed result for the loop.
  const editMismatch = "Could not find exact match for edit:"
  if (route.toolName === "edit_file" && (
    rawErr.startsWith(editMismatch) || rawErr.startsWith(`${ctx} returned error: ${editMismatch}`)
  )) {
    return (
      `MCP_EDIT_MATCH_NOT_FOUND: ${ctx} could not match oldText in the current file. ` +
      `Read the current file, then build edits using oldText copied from that content. ` +
      `Do not retry the unchanged edits or invent placeholder text; do not overwrite the whole file to bypass the mismatch. ` +
      `Underlying error: ${rawErr}`
    )
  }
  // Timeout — the server may be slow / busy / hung. Suggest retry + narrowing.
  if (/MCP timeout/i.test(rawErr)) {
    const argHint = params && typeof params === "object" && Object.keys(params).length > 0
      ? " or try smaller/simpler arguments"
      : ""
    return `MCP call to ${ctx} timed out. The server may be slow, busy, or hung. You can retry once${argHint}, or skip this tool and continue. Underlying error: ${rawErr}`
  }
  // Abort (chat.abort fired or external cancellation)
  if (/MCP call aborted/i.test(rawErr)) {
    return `MCP call to ${ctx} was cancelled (likely because the user clicked stop or a new chat replaced this one). Do not retry automatically; wait for the user's next instruction.`
  }
  // Server not connected / disconnected mid-call — usually transient (restart
  // in progress, or applyConfig diff triggered a stop+start).
  if (/not connected|Connection Closed|disconnect|EPIPE|ECONNRESET/i.test(rawErr)) {
    return `MCP server ${route.serverName} is unavailable right now (status: disconnected / restarting). Wait a moment and retry, or pick a different tool. Underlying error: ${rawErr}`
  }
  // Server-not-found — config issue, not transient.
  if (/MCP server .* not found/i.test(rawErr)) {
    return `${rawErr} This usually means the server was removed from the config or has not finished starting yet. Check the MCP panel and retry.`
  }
  // Capability-gating error — caller is asking for something the server doesn't support.
  if (/does not advertise/i.test(rawErr)) {
    return `${rawErr} Use a different tool that the server actually exposes.`
  }
  // Official filesystem server: create nested path without parents (thread 6zhrh6).
  // Keep tokens "parent directory" / "does not exist" for classifyError recoverability.
  // Write-like tools get mkdir guidance; read tools get "path missing / list parent" (Pi nit 5).
  if (/parent directory does not exist/i.test(rawErr) || /ENOENT/i.test(rawErr)) {
    const pathHint =
      params && typeof params === "object"
        ? String((params as any).path || (params as any).parent || "")
        : ""
    const pathPart = pathHint ? ` (path: ${pathHint})` : ""
    const writeLike = /write|create|mkdir|move|copy|edit|append|delete|remove|unlink|rename|put|save/i.test(
      route.toolName || "",
    )
    if (writeLike || /parent directory does not exist/i.test(rawErr)) {
      return (
        `MCP filesystem path missing parent${pathPart}. ` +
        `parent directory does not exist — call ensure_project_dir first, or create_directory ` +
        `on each missing segment under an allowed root, then retry the write. ` +
        `Do not invent paths outside MCP allow-dirs. Underlying: ${rawErr}`
      )
    }
    return (
      `MCP filesystem path not found${pathPart}. ` +
      `List the parent directory or correct the path, then retry. Underlying: ${rawErr}`
    )
  }
  // Path outside allowlist — user may need MCP panel allow-dir (not god-mode).
  if (
    /access denied|not allowed|outside|allowed director/i.test(rawErr) ||
    /path.*not.*within/i.test(rawErr)
  ) {
    return (
      `MCP ${route.serverName} denied path access (not in allowlist or roots). ` +
      `Ask the user to open Side Panel → MCP → edit filesystem server → add the parent directory ` +
      `to allow paths (or use a path under already-allowed roots such as home). ` +
      `Default mode does not auto-expand MCP allow-dirs; three-flag cruise auto-adds allowed dirs. Underlying: ${rawErr}`
    )
  }
  // Mutually-exclusive argument combos (thread w85kxr: filesystem
  // read_text_file head+tail). The server's description/schema may not declare
  // the exclusivity, so this rejection is the only contract lesson — point the
  // LLM at a single-option re-call instead of leaving a bare server string.
  if (/cannot specify both|mutually exclusive|cannot be used together/i.test(rawErr)) {
    return (
      `${ctx} rejected the argument combination: these options are mutually exclusive. ` +
      `Re-read the tool schema and call again with only one of the conflicting options. ` +
      `Underlying error: ${rawErr}`
    )
  }
  // Fallback — keep the original but prefix with context so the LLM knows which
  // server/tool produced it (multi-server setups would otherwise be ambiguous).
  // runOnce already prefixes server errors with `${ctx} returned error: `;
  // state the context once, but keep the "returned error" wording — it is the
  // contract dispatch consumers rely on to see that the SERVER rejected the
  // call (mcp-protocol-reliability).
  const serverErrorPrefix = `${ctx} returned error: `
  if (rawErr.startsWith(serverErrorPrefix)) {
    return `MCP call to ${ctx} failed: server returned error: ${rawErr.slice(serverErrorPrefix.length)}`
  }
  return `MCP call to ${ctx} failed: ${rawErr}`
}

/** Execute mcp_list_resources / mcp_read_resource / mcp_get_prompt.
 *
 *  §6.3 Phase 2-A (follow-up C): this is a SEPARATE MCP dispatch path from
 *  executeMcpTool — the meta-tools are not namespaced (`isMcpNamespaced` is
 *  false), so Phase 1's capability gate never saw them. Historically this
 *  function had NO gate at all, so `mcp_read_resource({server, uri})` read
 *  arbitrary URIs (file:///etc/passwd, data:, http://…) on a trusted server
 *  zero-confirmation. Now: mcp_read_resource / mcp_get_prompt force-confirm
 *  (CRITICAL_MCP_META_TOOLS, never cached, god-mode-unaware — mirror of Phase 1);
 *  mcp_list_resources is gated purely by trust_level (D8-consistent). */
export async function executeMcpMetaTool(
  toolName: string,
  params: any,
  sessionId: string,
  ws: WebSocket,
  signal?: AbortSignal,
  nativeOwner?: NativeMcpOwner,
  recheckWorker?: RecheckPlannedWorker,
): Promise<{ success: boolean; data?: any; error?: string }> {
  if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
  if (signal?.aborted) return { success: false, error: "MCP meta-tool call cancelled before dispatch" }
  const { securityConfirmations } = requireRt()
  const manager = getMcpManager()
  const args = params || {}
  const serverName = String(args.server || "").trim()
  if (!serverName) return { success: false, error: "MCP server name is required" }
  const checkSelection = createMcpServerSelectionGate(serverName, args, sessionId)
  const selectionDenied = checkSelection()
  if (selectionDenied) return selectionDenied

  const forceMetaConfirm = CRITICAL_MCP_META_TOOLS.has(toolName)
  const authorizationIdentity = manager.getAuthorizationIdentity(serverName)
  if (!authorizationIdentity) return { success: false, error: "MCP server unavailable for authorization" }
  const checkAuthorization = () => manager.getAuthorizationIdentity(serverName) === authorizationIdentity && !recheckWorker?.()
  const configuredTrustLevel = manager.getTrustLevel(serverName) ?? "first-use"
  const cache = getMcpConfirmCache()
  const cacheKey = { sessionId, serverName, toolName, identity: authorizationIdentity }
  const needsConfirm =
    forceMetaConfirm ||
    configuredTrustLevel === "manual" ||
    (configuredTrustLevel === "first-use" && !cache.isApproved(cacheKey))
  const securityConfigMeta = getConfig().security
  // Reuse pure helper — do NOT re-inline the three-flag AND.
  const userFullAutonomyCruiseMeta = isFullAutonomyCruise(securityConfigMeta)
  // #230 A2：元工具（读资源 / 取 prompt）属外带类。能力门本身已存在
  // （forceMetaConfirm），这里只把分类写进审计，与普通工具同一套口径；
  // 不新增第二套分类，也不改三旗豁免。
  const metaCap = toolName === "mcp_read_resource" ? "resource-read" : "prompt-injection"
  const declaredCapsMeta = manager.getServerConfig(serverName)?.security_capabilities

  if (needsConfirm && userFullAutonomyCruiseMeta) {
    logger.info("mcp.meta.confirm.waived", {
      tool: toolName,
      server: serverName,
      trust_level: configuredTrustLevel,
      session: sessionId,
      capabilities: forceMetaConfirm ? [metaCap] : [],
      declared_capabilities: declaredCapsMeta ?? [],
      egress: true,
      force_confirm_would_have: forceMetaConfirm,
      reason: "full_autonomy_cruise",
    })
  } else if (needsConfirm) {
    if (nativeOwner) return nativeMcpUnavailable(nativeOwner)
    const channel = await confirmChannel(ws, signal)
    if ("error" in channel) {
      return { success: false, error: `Security Block: ${channel.error}` }
    }
    const securityConfig = securityConfigMeta
    logger.info("mcp.meta.confirm.requested", {
      tool: toolName, server: serverName, trust_level: configuredTrustLevel,
      session: sessionId, force_confirm: forceMetaConfirm,
      capabilities: forceMetaConfirm ? [metaCap] : [],
      declared_capabilities: declaredCapsMeta ?? [],
      egress: true,
    })
    const decision = await securityConfirmations.request(
      channel.send,
      {
        toolName,
        dangerousApis: forceMetaConfirm ? [metaCap] : [],
        code: safeJsonStringify(params, 1200),
        riskLevel: forceMetaConfirm ? "high" : "medium",
        ...(forceMetaConfirm ? { criticalApis: [metaCap], autoConfirmEligible: false } : {}),
      },
      { originWs: channel.originWs, signal },
    )
    if (signal?.aborted) return { success: false, error: "MCP meta-tool call cancelled during confirmation" }
    const selectionRevoked = checkSelection()
    if (selectionRevoked) return selectionRevoked
    if (!checkAuthorization()) return { success: false, error: "MCP authorization changed or revoked during confirmation" }
    if (!decision.approved) {
      return buildMcpConfirmationDenialResult({
        label: `MCP meta-tool ${toolName} (${serverName})`,
        decisionReason: decision.reason,
        forceConfirm: forceMetaConfirm,
        auditEvent: "security.mcp_meta_critical_denied",
        auditMeta: {
          tool: toolName,
          server: serverName,
        },
        securityConfig,
        trustLevel: configuredTrustLevel,
      })
    }
    // Only cache first-use approvals for NON-critical meta-tools (mcp_list_resources).
    // Critical meta-tools confirm every time (never cached).
    if (configuredTrustLevel === "first-use" && !forceMetaConfirm) {
      cache.approve(cacheKey)
    }
    if (forceMetaConfirm) {
      logger.warn("security.mcp_meta_critical_confirmed", {
        tool: toolName, server: serverName,
        god_mode_active: securityConfig.allow_all_schemes === true,
        auto_approve_active: securityConfig.auto_approve_dangerous === true,
        trust_level: configuredTrustLevel,
      })
    }
  } else if (configuredTrustLevel === "first-use") {
    cache.recordCall(cacheKey)
  }

  const selectionRevoked = checkSelection()
  if (selectionRevoked) return selectionRevoked
  if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
  if (signal?.aborted) return { success: false, error: "MCP meta-tool call cancelled before dispatch" }
  if (!checkAuthorization()) return { success: false, error: "MCP authorization changed or revoked before dispatch" }

  try {
    switch (toolName) {
      case "mcp_list_resources": {
        const resources = await manager.listResources(serverName, signal)
        if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
        return { success: true, data: { server: serverName, resources } }
      }
      case "mcp_read_resource": {
        const uri = String(args.uri || "").trim()
        if (!uri) return { success: false, error: "Resource uri is required" }
        const result = await manager.readResource(serverName, uri, signal)
        if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
        return { success: true, data: result }
      }
      case "mcp_get_prompt": {
        const name = String(args.name || "").trim()
        if (!name) return { success: false, error: "Prompt name is required" }
        const result = await manager.getPrompt(serverName, name, args.arguments, signal)
        if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
        return { success: true, data: result }
      }
      default:
        return { success: false, error: `Unknown MCP meta tool: ${toolName}` }
    }
  } catch (err: any) {
    if (nativeMcpStale(nativeOwner)) return nativeMcpStaleResult()
    const rawErr = err.message || String(err)
    // Capability mismatch: give the LLM concrete guidance toward namespaced tools.
    if (/does not advertise/i.test(rawErr)) {
      const client = manager.listServers().find((s) => s.name === serverName)
      const toolNames = client?.tools.map((t) => `mcp__${serverName}__${t.name}`) ?? []
      const toolHint = toolNames.length > 0
        ? ` Available namespaced tools on this server: ${toolNames.join(", ")}.`
        : ""
      return {
        success: false,
        error: `${rawErr}${toolHint} Do not retry mcp_list_resources / mcp_read_resource / mcp_get_prompt against this server; use the namespaced tools instead.`,
      }
    }
    return { success: false, error: rawErr }
  }
}

export function safeJsonStringify(value: any, limit: number): string {
  try {
    const s = JSON.stringify(value ?? {})
    return s.length > limit ? s.slice(0, limit) + "…" : s
  } catch {
    return String(value)
  }
}

export function extractMcpError(result: any): string {
  if (!result) return "unknown error"
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (item?.text) return String(item.text)
      if (typeof item === "string") return item
    }
  }
  return JSON.stringify(result).slice(0, 500)
}
