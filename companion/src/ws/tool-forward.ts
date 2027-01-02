import { withoutToolReply } from "../tool/delivery-outcome"
// Extension tool-forward plumbing: pending map, dispatch, result correlation, default forward path.
// Extracted from server.ts (C10 Phase G mechanical split) — zero behavior change.
//
// FREEZE: pendingToolCalls / handleToolResult / dispatchToExtension / forwardToolToExtension
// and timeout constants live HERE. Do NOT re-inflate createToolExecutor with the
// extension-forward Promise block.
// tabUrlCache: ws/tab-url-cache.ts (shared). ThreadManager via bindToolForwardRuntime.
// applyConnectionCloseGracePeriod (ws/lifecycle) uses pendingToolCalls from here.
// L2/cookie/URL/image gates → tool/*; companion → companion-dispatch; MCP → mcp/dispatch.

import { randomUUID } from "node:crypto"
import { WebSocket } from "ws"
import { logger } from "../logger"
import type { ThreadManager } from "../threads/thread-manager"

// ---------------------------------------------------------------------------
// Timeouts
// ---------------------------------------------------------------------------

/** Exported for integration tests (audit item 6). Production reads the const directly. */
export const TOOL_EXECUTION_TIMEOUT_MS = 15000
/** browser_download may wait up to 120s; companion WS timeout must not undercut extension. */
export const BROWSER_DOWNLOAD_MAX_TIMEOUT_MS = 120_000

export function resolveToolDispatchTimeoutMs(toolName: string, params?: any): number {
  if (toolName === "browser_download") {
    const t = typeof params?.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
      ? Math.floor(params.timeoutMs)
      : 60_000
    return Math.min(BROWSER_DOWNLOAD_MAX_TIMEOUT_MS + 5_000, Math.max(TOOL_EXECUTION_TIMEOUT_MS, t + 5_000))
  }
  return TOOL_EXECUTION_TIMEOUT_MS
}

// ---------------------------------------------------------------------------
// Runtime bind (server-local tabUrlCache + ThreadManager)
// ---------------------------------------------------------------------------

export type ToolForwardRuntime = {
  getTabUrlCache: () => Map<number, string>
  refreshTabUrlCache: (tabs: any[]) => void
  getThreadManager: () => ThreadManager | null | undefined
}

let _rt: ToolForwardRuntime | null = null

export function bindToolForwardRuntime(rt: ToolForwardRuntime): void {
  _rt = rt
}

function requireRt(): ToolForwardRuntime {
  if (!_rt) {
    throw new Error(
      "tool-forward runtime not bound — call bindToolForwardRuntime after tabUrlCache exists",
    )
  }
  return _rt
}

// ---------------------------------------------------------------------------
// Pending map + reject helpers
// ---------------------------------------------------------------------------

export type PendingToolCall = {
  resolve: (value: any) => void
  reject: (reason: any) => void
  timer: NodeJS.Timeout
  /** ADR-015: bind ownership for worker-cancel + lease expiry drain */
  thread_id?: string
  tabId?: number
  tool_name?: string
  /** Original call ID for transcript snapshots. The map key is private to the transport. */
  modelCallId?: string
  /**
   * Caller promise already failed. Late tool.result must not re-enter
   * finishAndResolve. The entry stays until delete + settle or hard_max.
   */
  timedOutInFlight?: boolean
  /**
   * SEC-E: socket that received tool.execute. Close grace and tool.result
   * acceptance are scoped to this peer so tray reconnect cannot kill extension tools.
   */
  originWs?: WebSocket
}

// Pending tool execution promises: dispatchId → { resolve, reject, timer }
// Exported for integration tests (audit item 6) so tests can inspect timer cleanup
// and double-resolution behavior. Production code uses the Map directly.
export const pendingToolCalls = new Map<string, PendingToolCall>()

// Model IDs are local to a response. They can repeat across threads, after
// cancellation and even within one conversation. Every background dispatch
// gets an independent ID, including when it is first to arrive. Reserve the
// prefix on both paths. Preserve ordinary recovery IDs unless they collide.
function dispatchIdFor(callId: string, background = false) {
  return background || callId.startsWith("cm-wire-") || pendingToolCalls.has(callId)
    ? "cm-wire-" + randomUUID() : callId
}

/** Snapshot DTO: names/ids only — never args, originWs, or confirm nonce. */
export function listPendingToolsForThread(
  threadId: string,
): Array<{ tool_call_id: string; tool_name: string; status: "running" }> {
  const out: Array<{ tool_call_id: string; tool_name: string; status: "running" }> = []
  if (!threadId) return out
  for (const [id, pending] of pendingToolCalls) {
    if (pending.thread_id !== threadId) continue
    out.push({
      tool_call_id: pending.modelCallId ?? id,
      tool_name: pending.tool_name || "",
      status: "running",
    })
  }
  return out
}

function settleTimedOut(tabId: number | undefined, holderThreadId: string | undefined): void {
  if (typeof tabId !== "number" || !holderThreadId) return
  try {
    const { settleTimedOutLease } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
    settleTimedOutLease(tabId, holderThreadId)
  } catch {
    /* lease module not ready */
  }
}

/**
 * Drop timed_out_in_flight entries without resolving and without settling.
 * hard_max calls this, then FREEs the lease itself.
 */
export function discardTimedOutForTab(tabId: number, holderThreadId: string): number {
  let n = 0
  for (const [id, pending] of [...pendingToolCalls.entries()]) {
    if (pending.thread_id !== holderThreadId || pending.tabId !== tabId) continue
    if (!pending.timedOutInFlight) continue
    clearTimeout(pending.timer)
    pendingToolCalls.delete(id)
    n++
  }
  return n
}

/** Reject in-flight extension tools owned by a thread (worker-cancel / lease drain). */
export function rejectPendingForThread(
  threadId: string,
  reason: string,
  tabIdFilter?: number,
): number {
  let n = 0
  const tombs: Array<{ tabId: number; holder: string }> = []
  for (const [id, pending] of [...pendingToolCalls.entries()]) {
    if (pending.thread_id !== threadId) continue
    if (tabIdFilter != null && pending.tabId !== tabIdFilter) continue
    clearTimeout(pending.timer)
    pendingToolCalls.delete(id)
    n++
    if (pending.timedOutInFlight) {
      if (typeof pending.tabId === "number" && pending.thread_id) {
        tombs.push({ tabId: pending.tabId, holder: pending.thread_id })
      }
      continue
    }
    pending.resolve(withoutToolReply({ success: false, error: reason }))
  }
  for (const tomb of tombs) settleTimedOut(tomb.tabId, tomb.holder)
  return n
}

export function hasPendingForTab(tabId: number, holderThreadId: string): boolean {
  for (const pending of pendingToolCalls.values()) {
    if (pending.thread_id === holderThreadId && pending.tabId === tabId) return true
  }
  return false
}

export function rejectPendingForTab(
  tabId: number,
  holderThreadId: string,
  reason: string,
): number {
  return rejectPendingForThread(holderThreadId, reason, tabId)
}

// ---------------------------------------------------------------------------
// handleToolResult
// ---------------------------------------------------------------------------

// Exported for integration tests (audit item 6).
export function handleToolResult(msg: any, fromWs?: WebSocket) {
  const { tool_call_id, result, error } = msg
  const pending = pendingToolCalls.get(tool_call_id)
  if (!pending) return
  // SEC-E: only the dispatch peer may resolve (prevents other loopback peers spoofing results)
  if (fromWs && pending.originWs && pending.originWs !== fromWs) {
    logger.warn("tool.result_origin_mismatch", {
      tool_call_id,
      tool_name: pending.tool_name,
    })
    return
  }
  clearTimeout(pending.timer)
  pendingToolCalls.delete(tool_call_id)
  if (pending.timedOutInFlight) {
    settleTimedOut(pending.tabId, pending.thread_id)
    return
  }
  if (error) {
    pending.resolve({ success: false, error: error.message || String(error) })
  } else {
    pending.resolve(result)
  }
}

// ---------------------------------------------------------------------------
// dispatchToExtension (image-fetch phase1/phase2; no post-processing / logToolFinish)
// ---------------------------------------------------------------------------

/**
 * Dispatch a single tool execution to the extension and await its result via
 * the `pendingToolCalls` / `handleToolResult` correlation (same plumbing the
 * default forward branch uses). Factored out so the analyze_image two-phase
 * gate (§6.1) can issue a phase-1 resolve and a phase-2 fetch without
 * duplicating the send/timeout/pending-map dance. Resolves to a tool-result
 * object `{ success, data?, error? }`; never rejects (timeouts and send
 * failures are returned as `{ success: false, error }`).
 *
 * Uses fixed TOOL_EXECUTION_TIMEOUT_MS (not resolveToolDispatchTimeoutMs) —
 * callers (image-fetch) are not browser_download.
 */
export function dispatchToExtension(
  toolCallId: string,
  toolName: string,
  params: any,
  ws: WebSocket,
  meta?: { threadId?: string; tabId?: number; trackTimeoutInFlight?: boolean; taskContext?: { thread_id: string; execution_id: string } },
): Promise<{ success: boolean; data?: any; error?: string }> {
  const dispatchId = dispatchIdFor(toolCallId)
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: { success: boolean; data?: any; error?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      pendingToolCalls.delete(dispatchId)
      resolve(result)
    }
    const tabId = typeof meta?.tabId === "number"
      ? meta.tabId
      : typeof params?.tabId === "number"
        ? params.tabId
        : undefined
    const timer = setTimeout(() => {
      const result = withoutToolReply({ success: false, error: `Tool execution timeout (${TOOL_EXECUTION_TIMEOUT_MS}ms): ${toolName}` })
      logger.warn("tool.timeout", { tool_call_id: toolCallId, tool_name: toolName, timeout_ms: TOOL_EXECUTION_TIMEOUT_MS })
      // Tombstone only for a per-call mutation hold. Outbound and calls
      // without a hold keep today's delete. The caller logs tool.finish.
      if (meta?.trackTimeoutInFlight) {
        const pending = pendingToolCalls.get(dispatchId)
        if (pending) pending.timedOutInFlight = true
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
        return
      }
      finish(result)
    }, TOOL_EXECUTION_TIMEOUT_MS)
    pendingToolCalls.set(dispatchId, {
      modelCallId: toolCallId,
      resolve: finish as any,
      reject: finish as any,
      timer,
      thread_id: meta?.threadId,
      tabId,
      tool_name: toolName,
      originWs: ws,
    })
    if (ws.readyState !== WebSocket.OPEN) {
      const result = { success: false, error: "WebSocket not connected" }
      logger.warn("tool.dispatch_failed", { tool_call_id: toolCallId, tool_name: toolName, error: result.error })
      finish(result)
      return
    }
    try {
      ws.send(JSON.stringify({ type: "tool.execute", tool_call_id: dispatchId, tool_name: toolName, params,
        ...(meta?.taskContext ? { task_context: meta.taskContext } : {}) }))
    } catch (err: any) {
      const result = { success: false, error: `WebSocket send failed: ${err.message || String(err)}` }
      logger.error("tool.dispatch_failed", { tool_call_id: toolCallId, tool_name: toolName, error: err.message || String(err) })
      finish(result)
    }
  })
}

// ---------------------------------------------------------------------------
// Default extension forward (createToolExecutor terminal path)
// ---------------------------------------------------------------------------

export type ForwardToolToExtensionCtx = {
  toolCallId: string
  toolName: string
  finalParams: Record<string, any>
  ws: WebSocket
  actingThreadId?: string
  /** Server-derived metadata, never recovered from model parameters. */
  locatorScope?: { scope_id: string; thread_id: string }
  /** Authenticated Chat/run identity, separate from model parameters. */
  taskContext?: { thread_id: string; execution_id: string; task_window?: string }
  startedAt: number
  /** True when pregate incremented mutationHolds for this call. */
  mutationHold?: boolean
  /** Trusted native actor's remaining original total budget; can only shorten. */
  remainingBudgetMs?: number
  logToolFinish: (id: string, name: string, startedAt: number, result: any) => void
}

/**
 * Default path: send tool.execute to extension, await tool.result, then run
 * tabUrlCache / lease post-processing (list_tabs, navigate, create_tab, close_tab).
 * logToolFinish is per-call; tabUrlCache + ThreadManager come from bindToolForwardRuntime.
 */
export async function forwardToolToExtension(ctx: ForwardToolToExtensionCtx): Promise<{
  success: boolean
  data?: any
  error?: string
}> {
  const {
    toolCallId,
    toolName,
    finalParams,
    ws,
    actingThreadId,
    locatorScope,
    startedAt,
    mutationHold,
    logToolFinish,
  } = ctx
  const { getTabUrlCache, refreshTabUrlCache, getThreadManager } = requireRt()

  const dispatchId = dispatchIdFor(toolCallId, ctx.taskContext?.task_window !== undefined)
  return new Promise((resolve, reject) => {
    let settled = false
    const finishAndResolve = (result: any) => {
      if (settled) return
      settled = true
      // Refresh tab URL cache when list_tabs returns, so the evaluate
      // whitelist gate can resolve tabId → hostname on the next call.
      if (toolName === "list_tabs" && result?.success && Array.isArray(result.data)) {
        refreshTabUrlCache(result.data)
        // ADR-015: surface lease holders so LLMs avoid TAB_LOCKED retry storms
        try {
          const { lockMetaForTab } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
          result.data = result.data.map((t: any) => {
            if (!t || typeof t.id !== "number") return t
            const meta = lockMetaForTab(t.id)
            return {
              ...t,
              locked_by_thread_id: meta.locked_by_thread_id,
              lease_state: meta.lease_state,
              lease_expires_at: meta.lease_expires_at,
            }
          })
        } catch {
          /* ignore enrichment failures */
        }
      }
      // Synchronize cache after LLM-initiated navigation. A successful
      // navigate/set_tab_url means the cached URL for this tabId is now stale;
      // updating it prevents a prompt-injection attack where a malicious page
      // (or attacker-controlled agent flow) navigates a whitelisted tab to an
      // attacker domain and the next evaluate({tabId}) is auto-approved
      // against the OLD (still-whitelisted) hostname.
      // NOTE: page-initiated navigation via window.location is a residual risk
      // requiring chrome.tabs.onUpdated subscription on the extension side.
      if (
        result?.success === true &&
        (toolName === "navigate" || toolName === "set_tab_url") &&
        typeof finalParams.tabId === "number" &&
        typeof finalParams.url === "string"
      ) {
        getTabUrlCache().set(finalParams.tabId, finalParams.url)
        // Clear the create_tab hold before the executor finally runs.
        if (actingThreadId) {
          try {
            const { clearCreatedHold } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
            clearCreatedHold(finalParams.tabId, actingThreadId)
          } catch {
            /* ignore */
          }
        }
      }
      // Cache the new tab created by create_tab so the next evaluate({tabId})
      // can be domain-whitelisted without waiting for a fresh list_tabs.
      if (
        toolName === "create_tab" &&
        result?.success === true &&
        result.data &&
        typeof result.data.id === "number" &&
        typeof result.data.url === "string"
      ) {
        getTabUrlCache().set(result.data.id, result.data.url)
        // ADR-015: auto HARD-hold new tab for multi-agent creators only.
        // Normal single-agent create_tab must not consume the per-worker lease
        // budget (max 2) — AppSec / multi-tab browse open many tabs.
        if (actingThreadId) {
          try {
            const {
              autoHoldCreatedTab,
              anyTabLeaseHeld,
            } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
            const { isMultiAgentThread, ORCHESTRATOR_CAPS } = require("../orchestrator/constants") as typeof import("../orchestrator/constants")
            const th = getThreadManager()?.get(actingThreadId) as any
            if (isMultiAgentThread(th) || anyTabLeaseHeld()) {
              autoHoldCreatedTab(result.data.id, actingThreadId)
              if (th?.agent_role === "worker" || th?.agent_role === "orchestrator") {
                const { armCreatedTabHold } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
                armCreatedTabHold(
                  result.data.id,
                  actingThreadId,
                  ORCHESTRATOR_CAPS.create_tab_auto_hold_ms,
                )
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
      if (toolName === "close_tab" && result?.success === true && typeof finalParams.tabId === "number") {
        try {
          const { releaseTabLease } = require("../orchestrator/tab-lease") as typeof import("../orchestrator/tab-lease")
          releaseTabLease(finalParams.tabId, "close_tab", actingThreadId)
        } catch {
          /* ignore */
        }
      }
      logToolFinish(toolCallId, toolName, startedAt, result)
      resolve(result)
    }
    const maximum = resolveToolDispatchTimeoutMs(toolName, finalParams)
    if (ctx.remainingBudgetMs !== undefined && (!Number.isFinite(ctx.remainingBudgetMs) || ctx.remainingBudgetMs <= 0)) { resolve({ success: false, error: "DESKTOP_BROWSER_CONTEXT_STALE" }); return }
    const dispatchTimeoutMs = ctx.remainingBudgetMs === undefined ? maximum : Math.min(maximum, Math.ceil(ctx.remainingBudgetMs))
    const timer = setTimeout(() => {
      const result = withoutToolReply({ success: false, error: `Tool execution timeout (${dispatchTimeoutMs}ms): ${toolName}` })
      logger.warn("tool.timeout", { tool_call_id: toolCallId, tool_name: toolName, timeout_ms: dispatchTimeoutMs })
      const outbound = typeof actingThreadId === "string" && actingThreadId.startsWith("outbound_mcp:")
      if (mutationHold && !outbound) {
        const pending = pendingToolCalls.get(dispatchId)
        if (pending) pending.timedOutInFlight = true
        if (settled) return
        settled = true
        clearTimeout(timer)
        logToolFinish(toolCallId, toolName, startedAt, result)
        resolve(result)
        return
      }
      pendingToolCalls.delete(dispatchId)
      finishAndResolve(result)
    }, dispatchTimeoutMs)

    pendingToolCalls.set(dispatchId, {
      modelCallId: toolCallId,
      resolve: finishAndResolve,
      reject,
      timer,
      thread_id: actingThreadId,
      tabId: typeof finalParams.tabId === "number" ? finalParams.tabId : undefined,
      tool_name: toolName,
      originWs: ws,
    })

    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({
          type: "tool.execute",
          tool_call_id: dispatchId,
          tool_name: toolName,
          params: finalParams,
          ...(locatorScope ? { locator_scope: { scope_id: locatorScope.scope_id, thread_id: locatorScope.thread_id } } : {}),
          ...(ctx.taskContext ? { task_context: ctx.taskContext } : {}),
        }))
      } catch (err: any) {
        clearTimeout(timer)
        pendingToolCalls.delete(dispatchId)
        const result = { success: false, error: `WebSocket send failed: ${err.message || String(err)}` }
        logger.error("tool.dispatch_failed", { tool_call_id: toolCallId, tool_name: toolName, error: err.message || String(err) })
        finishAndResolve(result)
      }
    } else {
      clearTimeout(timer)
      pendingToolCalls.delete(dispatchId)
      const result = { success: false, error: "WebSocket not connected" }
      logger.warn("tool.dispatch_failed", { tool_call_id: toolCallId, tool_name: toolName, error: result.error })
      finishAndResolve(result)
    }
  })
}
