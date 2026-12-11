import { desktopMaximumPermit } from "./computer/desktop-maximum"
import { ComputerError } from "./computer/types"
import { assertCoordinateAllowed } from "./computer/policy"
import { getComputerSessionTrust, resolveComputerTrustKey } from "./computer/session-trust"
import { computerReadConnectionFor, readonlyComputerDraft, type ComputerReadConnection, type ComputerReadOperation } from "./computer/readonly-session"
import { carryMcpWorkspaceObservation } from "./mcp/workspace-observation"
// Companion server — WebSocket server, message routing, tool execution bridge

import { WebSocket } from "ws"
import { randomUUID, createHash } from "crypto"
import { isSnapshotRequest } from "./tool/snapshot-locator"
import { resolveEffectiveExecutionPolicy, isPlanReadonlyAllowed, planReadonlyBlockedResult } from "./tool/plan-readonly"
import { URL } from "url"
import { contextReadParams } from "./site-context/admission"
import { checkEnterprisePermit, claimEnterpriseDispatch, type EnterprisePermit } from "./outbound-mcp/enterprise-permit"
import { getConfig, saveConfig, initDataDir, getConfigDir } from "./config"
import type { EvidenceScope } from "./business-evidence/content"
import { captureLocalPageResult } from "./business-evidence/executor"
import { desktopFrameInspector } from "./computer/main-model-vision"
import { bindChatEvidenceScope } from "./business-evidence/chat-scope"
import { setOutboundContextEngine } from "./outbound-mcp/companion-http"
import { bootGcVoiceSttTmp, getSttSessionService } from "./voice/stt-session-service"
import { gcExpiredMeetingAudio, reconcileStaleRecordings } from "./meeting/meeting-store"
import { ThreadManager } from "./threads/thread-manager"
import { SkillEngine } from "./skills/skill-engine"
import { HistoryStore } from "./history/store"
import { securityConfirmations } from "./security/companion-confirmations"
export { securityConfirmations } from "./security/companion-confirmations"
import { logger } from "./logger"
import { getMcpConfirmCache, isMcpNamespaced } from "./mcp"
import {
  bindMcpDispatchRuntime,
  executeMcpTool,
  executeMcpMetaTool,
} from "./mcp/dispatch"
export {
  bindMcpDispatchRuntime,
  executeMcpTool,
  executeMcpMetaTool,
  enhanceMcpError,
} from "./mcp/dispatch"
import { runL2ToolAdmission } from "./tool/l2-admission"
export { runL2ToolAdmission, L2_GATE_TOOLS, isFullAutonomyCruise } from "./tool/l2-admission"
import { runCookieTrustAdmission, runUrlNavigateAdmission } from "./tool/url-cookie-admission"
export {
  runCookieTrustAdmission,
  runUrlNavigateAdmission,
  COOKIE_TOOLS,
  URL_GATE_TOOLS,
} from "./tool/url-cookie-admission"
import { runImageFetchAdmission } from "./tool/image-fetch-admission"
export { runImageFetchAdmission } from "./tool/image-fetch-admission"
import { runBrowserDownloadAdmission } from "./tool/browser-download-admission"
import { isCompanionTool } from "./bridge/companion-tools"
export { runBrowserDownloadAdmission } from "./tool/browser-download-admission"
import { runMultiAgentToolPregate } from "./orchestrator/tool-pregate"
export { runMultiAgentToolPregate } from "./orchestrator/tool-pregate"
import {
  rejectPendingForThread,
  hasPendingForTab,
  rejectPendingForTab,
  dispatchToExtension,
  forwardToolToExtension,
  discardTimedOutForTab,
  bindToolForwardRuntime,
} from "./ws/tool-forward"
export {
  TOOL_EXECUTION_TIMEOUT_MS,
  BROWSER_DOWNLOAD_MAX_TIMEOUT_MS,
  resolveToolDispatchTimeoutMs,
  pendingToolCalls,
  rejectPendingForThread,
  hasPendingForTab,
  rejectPendingForTab,
  handleToolResult,
  dispatchToExtension,
  forwardToolToExtension,
  bindToolForwardRuntime,
} from "./ws/tool-forward"
import {
  applyTabNavigated,
  getCachedTabUrl,
  getTabUrlCache,
  refreshTabUrlCache,
} from "./ws/tab-url-cache"
export {
  applyTabNavigated,
  getCachedTabUrl,
  getTabUrlCache,
  refreshTabUrlCache,
  clearTabUrlCacheForTests,
} from "./ws/tab-url-cache"
import { normalizeShellCwd } from "./capability/shell"
import { normalizeNetsecPorts } from "./netsec/scan"

// --- WS lifecycle (C10-H2: body in ws/lifecycle.ts) ---
import {
  broadcastToClients,
  bindWsLifecycle,
  getWsClients,
  getWsAuthState,
  pickAuthenticatedClientWs,
} from "./ws/lifecycle"
import { forwardL1OrUnavailable } from "./ws/l1-actuator"
export {
  broadcastToClients,
  isAllowedWsOrigin,
  handleHealthzRequest,
  pickAuthenticatedClientWs,
  ensureOutboundToolRunnerWired,
  applyConnectionCloseGracePeriod,
  setupBroadcastAuthForTests,
  seedExtensionWsAuthForTests,
  TEST_EXTENSION_ORIGIN,
  startServer,
  bindWsLifecycle,
  getWsClients,
  getWsAuthState,
} from "./ws/lifecycle"

import {
  flipAllComputerTaskAborts,
  getComputerTaskAbortRegistry,
  requestComputerTaskAbort,
} from "./computer/task-abort-registry"

/** User-facing tool labels for scene whitelist errors (product SoT §14.1). */
function toolDisplayNameZh(toolName: string): string {
  const map: Record<string, string> = {
    workspace_list_dir: "列出工作区文件",
    workspace_read_file: "读取工作区文件",
    ensure_project_dir: "创建会话项目目录",
    evaluate: "在页面执行脚本",
    shell_exec: "执行本机命令",
    netsec_port_scan: "端口扫描",
    host_computer: "电脑操控",
    host_read: "读取本机应用数据",
    host_write: "写入本机应用数据",
    host_app: "启动本机应用",
    host_cli: "执行白名单 CLI",
    navigate: "打开网页",
    screenshot: "截图",
    get_page_text: "读取页面文字",
    get_page_html: "读取页面 HTML",
  }
  return map[toolName] || `工具「${toolName}」`
}

function getDomainFromUrl(urlString: string): string {
  try {
    const parsed = new URL(urlString)
    return parsed.hostname
  } catch {
    return ""
  }
}

// C-P0-6 (2026-07-24 diagnosis): track active tray confirmation IDs per WS so
// that when a WS disconnects mid-confirmation, we can cancel the corresponding
// tray dialog. Without this, the Swift dialog stays modal until its own timeout
// even though the requesting WS is gone. The tray adapter is a singleton with
// its own pendingConfirms Map; cancelConfirm(id) is a no-op if id isn't pending.
const activeTrayConfirmsByWs = new WeakMap<WebSocket, Set<string>>()

// wsAuth / clients / wss live in ws/lifecycle.ts (C10-H2)

// Core services — initialized on first connection
let threadManager: ThreadManager
let skillEngine: SkillEngine
let historyStore: HistoryStore

// pendingToolCalls / rejectPending* / hasPendingForTab / handleToolResult /
// dispatchToExtension / forwardToolToExtension live in ws/tool-forward.ts (C10-G)
// — re-exported above.

// Wire tab-lease sweeps to pending CDP so internal sweepExpired never silent-FREEs in-flight tabs.
// Lazy import avoids circular init; register once on first executor use as well.
// hasPendingConfirmation binds soft expire to live Confirm Center (GATE2).
void import("./orchestrator/tab-lease")
  .then(({ registerTabLeasePendingHooks }) => {
    registerTabLeasePendingHooks({
      hasPendingForTab,
      rejectPendingForTab,
      discardTimedOutForTab,
      hasPendingConfirmation: (confirmId, holderThreadId) => {
        if (confirmId && securityConfirmations.isPending(confirmId)) return true
        return securityConfirmations.hasPendingForWorker(holderThreadId)
      },
    })
  })
  .catch(() => {
    /* tests may load before package graph is ready */
  })

// tabUrlCache → ws/tab-url-cache.ts (day dual-review nit: colocation)
// applyTabNavigated / getCachedTabUrl / refreshTabUrlCache re-exported above.

// Per-connection MCP session IDs (randomUUID from createToolExecutor) keyed by
// the WebSocket they belong to. Used by ws.on("close") to clear the
// McpConfirmCache for that session — without this, stale first-use approvals
// linger in the module-level singleton forever (memory leak + the approval
// persists for whatever reconnects with a different sessionId).
const mcpSessionByWs = new Map<WebSocket, string>()

/**
 * WP2 (§E.6): running computer-task abort registry lives in
 * computer/task-abort-registry.ts so unattended disarm can flip flags too.
 */
const computerTaskAbort = getComputerTaskAbortRegistry()

/**
 * Exported for integration tests (R1, §E.6.2): direct access to the running-
 * task registry so tests can seed a fake in-flight task and assert the
 * single-task mutex. Production code never calls this.
 */
export function getComputerTaskRegistryForTests(): Map<string, boolean> {
  return computerTaskAbort
}

/** Re-export for integration tests (chat.abort / unattended disarm). */
export { flipAllComputerTaskAborts }

/**
 * WP2 (§E.6) F1: computer.task.abort WS handler — extracted from the message
 * dispatch so the abort semantics are testable at the socket boundary.
 * task_id targets one run (the id is broadcast in the task events); "*" is
 * the panic button — aborts every running task. Stopping injection is always
 * the safe direction, so any authenticated panel connection may send this
 * (no origin binding). The flag flip is UNCONDITIONAL: the abort takes
 * effect even when the ack can no longer be delivered (socket closing at
 * the WS seam). If native input is in flight, send the ack after it drains.
 * The return value describes the immediate request match, before the wire ack.
 */

export function handleComputerTaskAbort(
  ws: { readyState: number; send: (data: string) => void },
  msg: { task_id?: unknown },
): { taskId: string; matched: number } {
  const tid = typeof msg.task_id === "string" ? msg.task_id : ""
  const { matched, drains } = requestComputerTaskAbort(tid)
  if (matched > 0) logger.warn("computer.task.abort.requested", { taskId: tid, matched })
  const sendAck = () => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "computer.task.abort.ack", task_id: tid, matched }))
    }
  }
  if (drains.length === 0) sendAck()
  else void Promise.all(drains).then(sendAck).catch((error) => {
    logger.warn("computer.task.abort.ack_failed", { taskId: tid, error: String(error) })
  })
  return { taskId: tid, matched }
}

/**
 * Exported for integration tests (R1): substitute the estop preflight so the
 * host_computer handler can be exercised end-to-end without spawning the real
 * ps helper / injecting. Pass null to restore production behavior.
 */
let computerEstopEnsureOverride: (() => Promise<{ ok: boolean; reason?: string }>) | null = null
export function setComputerEstopEnsureForTests(fn: (() => Promise<{ ok: boolean; reason?: string }>) | null): void {
  computerEstopEnsureOverride = fn
}

/**
 * WP2 (Y7): session-level injection rate limiter (process singleton). The
 * pre-dialog gate refuses new computer tasks while the 60s window is
 * saturated; the handler records every successful injection. Lazily created
 * via dynamic import so non-Windows startups never load the module.
 */
let computerRateLimiterSingleton: import("./computer/rate-limit").InjectionRateLimiter | null = null
async function computerRateLimiter(): Promise<import("./computer/rate-limit").InjectionRateLimiter> {
  if (!computerRateLimiterSingleton) {
    const { InjectionRateLimiter } = await import("./computer/rate-limit")
    computerRateLimiterSingleton = new InjectionRateLimiter()
  }
  return computerRateLimiterSingleton
}

/**
 * Exported for integration tests (audit item 6 pattern): the per-connection
 * session id createToolExecutor registered for this socket. Tests need it to
 * drive handleSecurityConfirmationResponse with the SAME session id the gate
 * used, so W7/WP3 thread-scoped trust grants line up with later gate checks.
 */
export function getSessionIdForTests(ws: WebSocket): string | undefined {
  return mcpSessionByWs.get(ws)
}
function summarizeToolParams(params: any): Record<string, unknown> {
  const safeParams = params || {}
  const summary: Record<string, unknown> = {
    keys: Object.keys(safeParams),
  }
  for (const key of ["tabId", "url", "domain", "selector", "threadId", "thread_id"]) {
    if (safeParams[key] !== undefined) summary[key] = safeParams[key]
  }
  if (safeParams.code !== undefined) summary.code_length = String(safeParams.code).length
  if (safeParams.expression !== undefined) summary.expression_length = String(safeParams.expression).length
  return summary
}

function summarizeToolResult(result: any): Record<string, unknown> {
  const data = result?.data
  const code = data?.error_code ?? result?.error_code
  return {
    success: result?.success === true,
    error: result?.error,
    // #364: a typed failure keeps its fixed code on this line, so a run that
    // ends before the model sees the result can still be read by its code.
    // Anything not shaped like a code is not logged as one.
    ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{0,48}$/.test(code) ? { error_code: code } : {}),
    data_keys: data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data).slice(0, 20) : undefined,
  }
}

function logToolFinish(toolCallId: string, toolName: string, startedAt: number, result: any) {
  const level = result?.success === true ? "info" : "warn"
  logger.log(level, "tool.finish", {
    tool_call_id: toolCallId,
    tool_name: toolName,
    duration_ms: Date.now() - startedAt,
    ...(toolName === "terminal_tail_read"
      ? { success: result?.success === true, omission: "security" }
      : summarizeToolResult(result)),
  })
}

async function initServices() {
  await initDataDir()
  // Only the server holding the daemon lock can declare a previous capture interrupted.
  try {
    reconcileStaleRecordings(getConfigDir())
  } catch (error) {
    logger.warn("meeting.recording_reconcile_boot_failed", { error: String(error) })
  }
  threadManager = new ThreadManager()
  try { threadManager.recoverPreparedThreads() }
  catch { logger.warn("threads.creation_cleanup_deferred") }
  // Only the daemon holding the service lock migrates and reconciles old workers.
  const { recoverWorkerEffects } = await import("./orchestrator/worker-effects")
  recoverWorkerEffects(threadManager)
  skillEngine = new SkillEngine(getConfig().llm)
  setOutboundContextEngine(skillEngine)
  skillEngine.bindThreadManager(threadManager)
  historyStore = new HistoryStore()
  await historyStore.waitReady()
  // Path B M1: init STT session service + boot-time orphan GC under getConfigDir()/tmp/voice-stt/
  try {
    getSttSessionService({ dataDir: getConfigDir() })
    const removed = await bootGcVoiceSttTmp(getConfigDir())
    if (removed > 0) {
      logger.info("voice.stt.tmp.boot_gc", { removed })
    }
  } catch (e: any) {
    logger.warn("voice.stt.tmp.boot_gc_failed", { error: e?.message || String(e) })
  }
  // P1 Meeting: retain_until audio GC at boot + every 6h
  try {
    const meetingGc = gcExpiredMeetingAudio(getConfigDir())
    if (meetingGc.purged > 0 || meetingGc.scanned > 0) {
      logger.info("meeting.audio_gc.boot", meetingGc)
    }
  } catch (e) {
    logger.warn("meeting.audio_gc.boot_failed", {
      err: e instanceof Error ? e.message : String(e),
    })
  }
  setInterval(() => {
    try {
      const r = gcExpiredMeetingAudio(getConfigDir())
      if (r.purged > 0) logger.info("meeting.audio_gc.periodic", r)
    } catch (e) {
      logger.warn("meeting.audio_gc.periodic_failed", {
        err: e instanceof Error ? e.message : String(e),
      })
    }
  }, 6 * 60 * 60 * 1000).unref?.()
  // Mission Pack P0: install shipped packs (appsec-prd-review) into the live data dir
  try {
    const { ensureBuiltinPacksInstalled, reconcilePackTrustOnBoot } = await import(
      "./packs/pack-engine"
    )
    ensureBuiltinPacksInstalled(skillEngine)
    // S46: restore orphan Trust after crash mid-apply / missing thread cookie
    const rec = reconcilePackTrustOnBoot(threadManager)
    if (rec.action !== "none") {
      logger.warn("packs.trust_reconcile", {
        action: rec.action,
        thread_id: rec.journal?.thread_id,
        pack_id: rec.journal?.pack_id,
      })
    }
  } catch (e: any) {
    logger.warn("packs.builtin_install_failed", { error: e?.message || String(e) })
  }
  bindCompanionDispatchFromServerLocals()
  bindMcpDispatchFromServerLocals()
  bindToolForwardFromServerLocals()
  const tm = threadManager
  const { reconcileFleetFollowup, reapReleasedWorkers } = await import("./orchestrator/fleet-continuity")
  const { collectWorkerHandback, resolveToolCallFromThreadMessages } = await import("./board")
  const { isThreadRunActiveOrQueued: active } = await import("./llm/active-runs")
  const { broadcastFleetSnapshotIfWorkers } = await import("./orchestrator/fleet")

  const send = (frame: unknown) => {
    for (const peer of getWsClients()) {
      const auth = getWsAuthState(peer)
      if (peer.readyState === WebSocket.OPEN && auth?.authenticated && auth.surface === "panel") {
        try { peer.send(JSON.stringify(frame)) } catch { /* the transcript is already durable */ }
      }
    }
  }
  let reconciling = false
  const fleetTimer = setInterval(() => {
    if (tm !== threadManager) { clearInterval(fleetTimer); return }
    if (reconciling) return
    reconciling = true
    void (async () => {
      const released = reapReleasedWorkers(tm, active)
      const updated = await reconcileFleetFollowup(tm, { active, send,
        collect: (parentId, workerId, current) => collectWorkerHandback(tm, {
          workerId, callerThreadId: parentId, isThreadLlmActive: active, sourceStillCurrent: current,
          resolveToolCall: resolveToolCallFromThreadMessages(tm, workerId, parentId),
        }),
      })
      if (released || updated) broadcastFleetSnapshotIfWorkers(tm, send)
    })().catch(() => logger.warn("fleet.continuity_tick_failed")).finally(() => { reconciling = false })
  }, 4000)
  fleetTimer.unref()
}

/**
 * Integration tests: ensure module-level ThreadManager exists so outbound B1
 * path (`isToolAllowed` on synthetic holders) is exercised. No-op if already set.
 */
export function seedThreadManagerForTests(): ThreadManager {
  if (!threadManager) {
    threadManager = new ThreadManager()
  }
  // Re-bind so executeCompanionTool / executeMcpTool / tool-forward see the seeded manager
  // (tests may skip full initServices).
  bindCompanionDispatchFromServerLocals()
  bindMcpDispatchFromServerLocals()
  bindToolForwardFromServerLocals()
  return threadManager
}

/**
 * Per-invoke options for createToolExecutor.
 * S42 multi-adv P0: outbound provenance must NEVER be trusted from tool params
 * (LLM / generic zod fallback can inject `__outbound_mcp`). Only the companion-http
 * runner (or tests) may pass `trustedOutbound: true` after Bearer auth.
 */
export type ToolExecuteInvokeOpts = {
  desktopControl?: () => boolean
  desktopVision?: import("./computer/main-model-vision").DesktopVisionRoute
  enterprisePermit?: EnterprisePermit
  trustedOutbound?: boolean
  /** Server-owned Chat metadata resolution; never read this from tool args. */
  siteContextTabId?: number
  /** Settings-only current-tab metadata proof; stripped from untrusted args. */
  siteContextRequireActive?: boolean
  /** Adapter-owned list_tabs lookup used to enrich a missing-tab tool result. */
  tabRecovery?: true
  /** Bound by the Chat router or authenticated outbound runner, never tool args. */
  evidenceScope?: EvidenceScope
  /** Adapter-owned final cleanup has no model tool card to settle. Never a tool argument. */
  taskTabCleanupExecutionId?: string
}

export type ToolExecutorFn = (
  toolCallId: string,
  toolName: string,
  params: any,
  signal?: AbortSignal,
  invokeOpts?: ToolExecuteInvokeOpts,
) => Promise<{ success: boolean; data?: any; error?: string }>

// FREEZE (C10 multi-adv 2026-08-10 / phase-A..H 2026-08-11):
// - ADR-015 multi-agent pre-gate → orchestrator/tool-pregate.ts
//   (runMultiAgentToolPregate: tab lease / pack whitelist / HOST_CHROME).
// - L2 security admission → tool/l2-admission.ts (runL2ToolAdmission).
// - Cookie trust + URL navigate admission → tool/url-cookie-admission.ts
//   (runCookieTrustAdmission / runUrlNavigateAdmission).
// - analyze_image IMAGE_FETCH two-phase gate → tool/image-fetch-admission.ts
//   (runImageFetchAdmission).
// - browser_download path sandbox → tool/browser-download-admission.ts
//   (runBrowserDownloadAdmission).
// - MCP namespaced + meta dispatch → mcp/dispatch.ts
//   (executeMcpTool / executeMcpMetaTool; bind via bindMcpDispatchRuntime).
// - Extension tool-forward (pending map / dispatch / default forward post-process)
//   → ws/tool-forward.ts (forwardToolToExtension / dispatchToExtension /
//   handleToolResult / pendingToolCalls; bind via bindToolForwardRuntime).
// - security.confirmation.response → security/confirm-response.ts (C10-H1)
//   (handleSecurityConfirmationResponse; inject via ConfirmResponseDeps).
// - WS lifecycle / startServer → ws/lifecycle.ts (C10-H2)
//   (isAllowedWsOrigin, healthz, broadcast, grace, startServer; bindWsLifecycle).
// - createToolExecutor is the pure orchestration shell: pregate call / cookie /
//   browser_download / L2 call / URL gate / image gate call / companion dispatch /
//   MCP / forwardToolToExtension (no pending-map / send / timeout body here).
// - NEW companion-side tool *cases* → tool/companion-dispatch.ts (or capability/*).
// - NEW WS validators → ws/validate.ts.
// Do not re-inflate server.ts with multi-agent pregate, L2 algebra, cookie/URL/image/
// browser_download/MCP gate bodies, extension-forward plumbing, confirm-response, or business tool bodies.
// Exported for integration tests (audit item 6).
export function createToolExecutor(ws: WebSocket, nativeOwner?: { current(): boolean; unavailable(): void; browser?(): import("./desktop/browser").DesktopBrowserRun | undefined }): ToolExecutorFn {
  const confirmations = nativeOwner ? Object.create(securityConfirmations) as typeof securityConfirmations : securityConfirmations
  const denyNativeConfirmation = async () => {
    nativeOwner?.unavailable()
    const aborted = new AbortController(); aborted.abort()
    await securityConfirmations.request(() => {}, { toolName: "native unsupported confirmation", code: "", dangerousApis: [] }, { originWs: ws, signal: aborted.signal })
  }
  if (nativeOwner) confirmations.request = async () => { await denyNativeConfirmation(); return { confirmationId: "", approved: false, reason: "denied" } }
  const nativeMcpOwner = nativeOwner ? { current: () => nativeOwner.current(), unavailable: denyNativeConfirmation } : undefined
  const authFor = (peer: WebSocket) => peer === ws && nativeOwner ? { authenticated: nativeOwner.current(), surface: "desktop", origin: "cmspark-desktop-native://local" } : getWsAuthState(peer)
  // Per-connection session id — used as the key for MCP first-use confirmation cache
  // so approvals don't bleed across browser sessions.
  const sessionId = (nativeOwner && mcpSessionByWs.get(ws)) || randomUUID()
  // Audit item 8: register the (ws, sessionId) pair so ws.on("close") can clean
  // up the per-session MCP confirm-cache. Without this, stale approvals leak.
  mcpSessionByWs.set(ws, sessionId)
  let computerReads: ComputerReadConnection | undefined
  const executor: ToolExecutorFn = async (
    toolCallId: string,
    toolName: string,
    params: any,
    signal?: AbortSignal,
    invokeOpts?: ToolExecuteInvokeOpts,
  ): Promise<{ success: boolean; data?: any; error?: string }> => {
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    if (signal?.aborted) return { success: false, error: "Tool call cancelled before dispatch" }
    // Native browser matrix is closed before image phase1 or any extension helper.
    // Companion/MCP retain their existing independent policy/confirmation gates.
    if (nativeOwner && toolName !== "get_page_text" && !isCompanionTool(toolName) && !isMcpNamespaced(toolName) && !["mcp_list_resources", "mcp_read_resource", "mcp_get_prompt"].includes(toolName)) return { success: false, error: "DESKTOP_BROWSER_OPERATION_UNAVAILABLE" }
    let finalParams = contextReadParams(toolName, params || {}, invokeOpts?.siteContextTabId, invokeOpts?.siteContextRequireActive)
    // Selected target comes from the current native actor, never model tab/URL/peer claims.
    let nativeBrowserRoute: import("./desktop/browser").BrowserRoute | undefined
    if (nativeOwner && toolName === "get_page_text") {
      nativeBrowserRoute = await nativeOwner.browser?.()?.route(toolName, finalParams, signal)
      if (!nativeBrowserRoute || !nativeOwner.current()) return { success: false, error: "DESKTOP_BROWSER_UNAVAILABLE" }
      finalParams = { ...finalParams, tabId: nativeBrowserRoute.tabId }
    }
    delete finalParams.locator_scope
    delete finalParams.__locator_scope
    delete finalParams.__snapshot_scope
    delete finalParams.__enterprise_guard
    const enterprisePermit = invokeOpts?.enterprisePermit
    if (enterprisePermit && !checkEnterprisePermit(enterprisePermit, toolName, finalParams, ws)) return { success: false, error: "PERMIT_INVALID" }
    if (enterprisePermit) finalParams = { ...finalParams, __enterprise_guard: enterprisePermit.guard }
    const evidenceScope = invokeOpts?.evidenceScope?.kind === "chat" && !invokeOpts.trustedOutbound
      && threadManager.get(invokeOpts.evidenceScope.threadId) ? invokeOpts.evidenceScope : undefined
    const taskExecution = evidenceScope?.kind === "chat" && !enterprisePermit && !nativeOwner
      ? threadManager.get(evidenceScope.threadId)?.last_run_execution_id : undefined
    const taskContext = evidenceScope?.kind === "chat" && taskExecution
      ? { thread_id: evidenceScope.threadId, execution_id: taskExecution } : undefined
    const captureWritesAllowedAtStart = evidenceScope?.kind !== "chat"
      || resolveEffectiveExecutionPolicy(evidenceScope.threadId, id => threadManager.get(id)) !== "plan_readonly"
    if (evidenceScope?.kind === "chat") finalParams = { ...finalParams, __thread_id: evidenceScope.threadId }
    // Only normal router-owned chat evidence scope is a readonly subject.
    computerReads?.observeThread(evidenceScope?.threadId)
    // #au4dch DL-1: normalize dotted alias → downloads_find
    if (toolName === "downloads.find") {
      toolName = "downloads_find"
    }
    // P1.0 D18 / BD-ALIAS: normalize legacy "download" → browser_download so path sandbox,
    // worker deny, TAB_LEASE, and dispatch timeout all apply. Never forward unsandboxed
    // downloadPath via the extension alias path.
    if (toolName === "download") {
      toolName = "browser_download"
    }
    // Phase 1 W8 bugfix: STRIP any LLM-provided security_token before L2 gate.
    // The token field is in zod schema (kept for forward-compat / audit), but
    // LLMs sometimes hallucinate or replay stale tokens, skipping the L2 gate
    // and then failing validateToken inside executeCompanionTool (the
    // "Invalid or expired security token" error). Real tokens are ONLY issued
    // companion-side after user approval — never legitimately possessed by
    // the LLM at call time. Strip always; L2 gate re-issues fresh per call.
    if (finalParams.security_token) {
      logger.warn("security.token.stripped_llm_provided", {
        tool_call_id: toolCallId,
        tool_name: toolName,
      })
      const { security_token: _stripped, ...rest } = finalParams
      finalParams = rest
    }
    // S42 multi-adv P0: strip client/LLM __outbound_* always. Re-apply only when
    // invokeOpts.trustedOutbound (companion-http runner after Bearer auth).
    // Generic tool schemas use z.record(z.unknown()) and would otherwise let a
    // pack/worker bypass isToolAllowed via `"__outbound_mcp": true`.
    const inboundOutboundMcp = (finalParams as any).__outbound_mcp === true
    const inboundOutboundCaller =
      typeof (finalParams as any).__outbound_caller_id === "string"
        ? String((finalParams as any).__outbound_caller_id)
        : undefined
    if (
      Object.prototype.hasOwnProperty.call(finalParams, "__outbound_mcp") ||
      Object.prototype.hasOwnProperty.call(finalParams, "__outbound_caller_id")
    ) {
      if (!invokeOpts?.trustedOutbound) {
        logger.warn("security.outbound_flag.stripped_untrusted", {
          tool_call_id: toolCallId,
          tool_name: toolName,
          had_flag: inboundOutboundMcp,
        })
      }
      const {
        __outbound_mcp: _om,
        __outbound_caller_id: _oc,
        ...restOb
      } = finalParams as Record<string, unknown>
      finalParams = restOb
    }
    if (invokeOpts?.trustedOutbound === true && inboundOutboundMcp) {
      finalParams = {
        ...finalParams,
        __outbound_mcp: true,
        ...(inboundOutboundCaller
          ? { __outbound_caller_id: inboundOutboundCaller }
          : {}),
      }
    }
    // Normalize tabId to a number. LLMs occasionally pass "123" as a string;
    // without this, getCachedTabUrl and the navigate/set_tab_url cache update
    // would silently skip (typeof !== "number"), reintroducing the C1 stale-
    // cache window and breaking domain auto-approval for that tabId.
    if (finalParams.tabId != null) {
      const n = typeof finalParams.tabId === "number"
        ? finalParams.tabId
        : Number(finalParams.tabId)
      finalParams.tabId = Number.isFinite(n) ? n : undefined
    }
    const startedAt = Date.now()
    let guiTemplateReceipt: import("./apps/gui-template-runtime").GuiTemplateReceipt | undefined
    // --- ADR-015 multi-agent gates (before L2 / cookie / dispatch) ---
    // Resolve acting thread first so tool.start carries thread_id (run-state W0/W2).
    const actingThreadId =
      typeof (finalParams as any).__thread_id === "string"
        ? String((finalParams as any).__thread_id)
        : typeof (finalParams as any)._thread_id === "string"
          ? String((finalParams as any)._thread_id)
          : undefined
    // C7/C8 multi-adv: normalize shell cwd / netsec ports BEFORE L2 bind + preview
    // so issueToken payload === execute payload (no post-approve expansion).
    // Static imports (day dual-review nit: avoid hot-path require()).
    if (toolName === "shell_exec") {
      const thr = actingThreadId ? threadManager.get(actingThreadId) : null
      const cwd = normalizeShellCwd(finalParams, thr?.workspace_root)
      const { working_directory: _wd, ...restShell } = finalParams as Record<string, any>
      finalParams = { ...restShell, cwd }
    } else if (toolName === "netsec_port_scan") {
      finalParams = {
        ...finalParams,
        ports: normalizeNetsecPorts((finalParams as any).ports),
      }
    }
    // Only model tool calls have a corresponding tool.result in the transcript.
    const internalTabLookup = toolName === "list_tabs" &&
      (invokeOpts?.tabRecovery === true || finalParams.__site_context_tab_id !== undefined)
    const internalTaskTabCleanup = toolName === "close_tab" && taskContext !== undefined &&
      invokeOpts?.taskTabCleanupExecutionId === taskContext.execution_id && finalParams.__task_tab_cleanup?.automatic === true
    if (!enterprisePermit && !internalTaskTabCleanup && !internalTabLookup) {
      ws.send(JSON.stringify({
        type: "tool.start",
        tool_call_id: toolCallId,
        tool_name: toolName,
        params: toolName === "terminal_tail_read" ? { omission: "security" } : summarizeToolParams(finalParams),
        ...(actingThreadId ? { thread_id: actingThreadId } : {}),
      }))
    }
    logger.info("tool.start", {
      tool_call_id: toolCallId,
      tool_name: toolName,
      params: toolName === "terminal_tail_read" ? { omission: "security" }
        : enterprisePermit ? { enterprise: true } : summarizeToolParams(finalParams),
      thread_id: actingThreadId,
    })
    // Only true when re-applied under trustedOutbound — never from raw LLM params.
    const isOutboundMcpCall = (finalParams as any).__outbound_mcp === true

    // ADR-015 multi-agent pre-gate — extracted to orchestrator/tool-pregate.ts (C10-F)
    const pregate = await runMultiAgentToolPregate({
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      actingThreadId,
      isOutboundMcpCall,
      logToolFinish,
      getThreadManager: () => threadManager,
      hasPendingForTab,
      toolDisplayNameZh,
    })
    if (!pregate.ok) return pregate.result
    finalParams = pregate.finalParams
    const mutationHold = pregate.releaseMutationHold
    // The chat loop copies a browser tab id onto every tool. It is not part of
    // a desktop draft; an own tabId key makes readonlyComputerDraft reject the
    // whole screenshot and skip ordinary-chat read admission.
    if (toolName === "host_computer" && Object.prototype.hasOwnProperty.call(finalParams, "tabId")) {
      const { tabId: _browserTab, ...desktopParams } = finalParams as Record<string, unknown>
      finalParams = desktopParams
    }

    let computerRead: ComputerReadOperation | undefined
    let computerReadSucceeded = false
    try {
    const desktopMaximum = invokeOpts?.desktopControl && !nativeOwner && !enterprisePermit && !invokeOpts.trustedOutbound &&
      evidenceScope?.kind === "chat" && (toolName === "host_computer" || (toolName === "host_app" && finalParams.action === "launch"))
      ? desktopMaximumPermit(ws, String(finalParams.app), invokeOpts.desktopControl) : undefined
    if (toolName === "host_computer") {
      const draft = readonlyComputerDraft(finalParams)
      if (!draft) computerReads?.retire()
      const thread = evidenceScope?.kind === "chat" ? threadManager.get(evidenceScope.threadId) : undefined
      const threadOwner = thread && threadManager.getComputerReadOwner(evidenceScope!.threadId)
      const auth = getWsAuthState(ws), configuration = getConfig(), app = draft && configuration.apps?.entries?.[String(draft.app)]
      if (!desktopMaximum && draft && thread && threadOwner && app && !nativeOwner && !invokeOpts?.trustedOutbound && !enterprisePermit &&
          thread.agent_role !== "worker" && thread.agent_role !== "orchestrator" && !thread.parent_thread_id && auth?.authenticated === true &&
          auth.surface === "panel" && /^chrome-extension:\/\//i.test(auth.origin || "")) {
        computerReads ??= computerReadConnectionFor(ws)
        computerReads.observeThread(evidenceScope!.threadId)
        computerRead = computerReads.begin({ thread: threadOwner, threadId: evidenceScope!.threadId, app, configuration, auth,
          current: () => {
            if (signal?.aborted || ws.readyState !== WebSocket.OPEN || getWsAuthState(ws) !== auth || auth.authenticated !== true ||
                auth.surface !== "panel" || threadManager.get(evidenceScope!.threadId) !== thread ||
                threadManager.getComputerReadOwner(evidenceScope!.threadId) !== threadOwner || getConfig() !== configuration ||
                configuration.apps?.entries?.[String(draft.app)] !== app) return false
            try { return assertCoordinateAllowed(configuration, String(draft.app), { allowVaultBrowserOneShot: true }) === app } catch { return false }
          },
          mayRetain: () => !getComputerSessionTrust().hasCredentialLatch(resolveComputerTrustKey(evidenceScope!.threadId, sessionId), String(draft.app)),
        }, draft, signal)
        finalParams = { ...draft, __thread_id: evidenceScope!.threadId }
      } else computerReads?.retire()
    }
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    // Cookie trust domain gate — extracted to tool/url-cookie-admission.ts (C10-C)
    const cookieOutcome = runCookieTrustAdmission({
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      logToolFinish,
      getDomainFromUrl,
    })
    if (!cookieOutcome.ok) return cookieOutcome.result

    // browser_download path sandbox — extracted to tool/browser-download-admission.ts (C10-E1)
    const bdOutcome = runBrowserDownloadAdmission({
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      actingThreadId,
      logToolFinish,
      getThreadManager: () => threadManager,
    })
    if (!bdOutcome.ok) return bdOutcome.result
    finalParams = bdOutcome.finalParams

    // L2 confirmation gate — extracted to tool/l2-admission.ts (C10-B)
    const l2Outcome = await runL2ToolAdmission({
      desktopMaximum,
      ...(nativeOwner ? { nativeConfirmationUnavailable: denyNativeConfirmation } : {}),
      computerRead,
      enterprisePermit,
      signal,
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      ws,
      sessionId,
      actingThreadId,
      isOutboundMcpCall,
      logToolFinish,
      securityConfirmations: confirmations,
      getThreadManager: () => threadManager,
      getCachedTabUrl,
      getDomainFromUrl,
      computerRateLimiter,
      activeTrayConfirmsByWs,
      clients: getWsClients(),
      // surface rides on getWsAuthState — overlay-origin L2 fans out via confirm-fanout
      wsAuthGet: (w) => authFor(w),
    })
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    if (!l2Outcome.ok) {
      return l2Outcome.result
    }
    finalParams = l2Outcome.finalParams
    const winL2NonceChallenge = l2Outcome.winL2NonceChallenge
    const hostAppTier = l2Outcome.hostAppTier
    guiTemplateReceipt = l2Outcome.guiTemplateReceipt

    // URL scheme+domain gate — extracted to tool/url-cookie-admission.ts (C10-C)
    const urlOutcome = await runUrlNavigateAdmission({
      ...(nativeOwner ? { nativeConfirmationUnavailable: denyNativeConfirmation } : {}),
      enterprisePermit,
      signal,
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      ws,
      isOutboundMcpCall,
      logToolFinish,
      securityConfirmations: confirmations,
      clients: getWsClients(),
      // surface rides on getWsAuthState — overlay-origin URL confirms use confirm-fanout
      wsAuthGet: (w) => authFor(w),
    })
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    if (!urlOutcome.ok) return urlOutcome.result
    if (signal?.aborted) return { success: false, error: "Tool call cancelled during admission" }

    // IMAGE_FETCH two-phase gate — extracted to tool/image-fetch-admission.ts (C10-D)
    const imageOutcome = await runImageFetchAdmission({
      signal,
      toolName,
      finalParams,
      toolCallId,
      startedAt,
      ws,
      logToolFinish,
      securityConfirmations: confirmations,
      dispatchToExtension: (id, name, args, peer, meta) => nativeOwner && !nativeOwner.current()
        ? Promise.resolve({ success: false, error: "DESKTOP_SESSION_STALE" })
        : dispatchToExtension(id, name, args, peer, { ...meta, ...(taskContext ? { taskContext } : {}) }),
      actingThreadId,
      trackTimeoutInFlight: !!mutationHold,
    })
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    if (imageOutcome !== null) {
      return imageOutcome
    }
    if (signal?.aborted) return { success: false, error: "Tool call cancelled during admission" }

    // Companion-side tools (executed locally, not forwarded to extension)
    // P2: SoT is companion/src/bridge/companion-tools.ts
    if (isCompanionTool(toolName)) {
      try {
        // #265: overlay ACL is handshake-only. Strip model-claimed surface so
        // dispatch cannot be spoofed even if a future case reads params.surface.
        // #513: fleet_suggest_propose joins the strip list (strict zod schema
        // would otherwise reject the model-sent surface field).
        if (
          toolName === "run_progress_propose" ||
          toolName === "execution_contract_propose" ||
          toolName === "fleet_suggest_propose"
        ) {
          delete (finalParams as { surface?: unknown }).surface
        }
        // Thread id already injected by adapter as __thread_id (computer-use precedent)
        if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
        const result = await executeCompanionTool(toolName, finalParams, toolCallId, {
          evidenceScope,
          computerRead,
          desktopMaximum,
          inspectDesktop: toolName === "host_computer" && evidenceScope?.kind === "chat" &&
            !nativeOwner && !enterprisePermit && !invokeOpts?.trustedOutbound && invokeOpts?.desktopVision &&
            getWsAuthState(ws)?.surface === "panel"
            && (!desktopMaximum || desktopMaximum.allowsModel(invokeOpts.desktopVision.model))
            ? desktopFrameInspector(invokeOpts.desktopVision, async (details, approvalSignal) => {
              const decision = await confirmations.request(data => {
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
              }, details, { originWs: ws, signal: approvalSignal })
              // #364: the id is only hashed into the send audit; it never
              // authorizes anything by itself.
              return { approved: confirmations.isOriginApproval(decision, ws), confirmationId: decision.confirmationId }
            }, signal, desktopMaximum) : undefined,
          // Only authenticated, local-chat server-bound scope may pull terminal text.
          // Adapter final __thread_id injection is preserved, but JSON is not this authority.
          readTerminalTail: toolName === "terminal_tail_read" && evidenceScope?.kind === "chat" && !invokeOpts?.trustedOutbound && !nativeOwner
            ? (id: string) => {
              const { bindTerminalTailReader } = require("./pty/tail-read") as typeof import("./pty/tail-read")
              return bindTerminalTailReader(ws, evidenceScope.threadId, tid => threadManager.get(tid),
                () => ws.readyState === WebSocket.OPEN && getWsAuthState(ws)?.authenticated === true)(id)
            } : undefined,
          // Propagate chat.abort / supersede so shell_exec can killProcessTree.
          signal,
          // Executor-internal confirmation channel (Phase 1 W8-windows
          // skip-L2 manual-nonce prompt). Adversary amendment A1: ALWAYS
          // origin-bound — a ws-bound send alone binds only the outbound
          // direction; without originWs any loopback WS peer could burn the
          // 3 nonce attempts (DoS).
          sendConfirmation: (details) =>
            confirmations.request(
              (data) => {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify(data))
                }
              },
              details,
              { originWs: ws, signal },
            ),
          // Amendment A3: set only when the L2 dialog above carried this
          // challenge and was approved (respondFrom resolves "approved" for
          // a challenge-carrying request only after an exact match).
          prevalidatedNonce: winL2NonceChallenge,
          // App tab WP3: tier the gate decided for host_app (audit only).
          appLaunchTier: hostAppTier,
          guiTemplateReceipt,
          // WP2 (§E.4): computer-task progress events go to every
          // authenticated panel (the owner's own live view).
          broadcast: broadcastToClients,
          // #au4dch B2: shell tool.progress tails stay on origin socket only
          sendOrigin: (data) => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify(data))
              } catch {
                /* best-effort */
              }
            }
          },
          // Grill Q1: re-L2 trust key = thread:… when chat thread known.
          computerSessionId: (() => {
            try {
              const { resolveComputerTrustKey } = require("./computer/session-trust") as typeof import("./computer/session-trust")
              const tid =
                typeof (finalParams as any).__thread_id === "string"
                  ? String((finalParams as any).__thread_id)
                  : undefined
              return resolveComputerTrustKey(tid, sessionId)
            } catch {
              return sessionId
            }
          })(),
          handshakeSurface: (() => {
            const st = authFor(ws)
            if (!st) return undefined
            return nativeOwner ? "desktop" : st.surface === "summoner" ? "summoner" : "tray"
          })(),
          // #371: fire-and-forget worker loop after spawn_expert_team persists the brief.
          // Do not await the worker LLM run (would deadlock the parent tool call).
          // Round-2 (#395 MAJOR): must take tryAcquireMultiAgentLlmLoop — naked
          // adapter.chatCreate bypassed max_concurrent_multi_agent_llm_loops=5.
          // Cap full → queue (worker waits with brief on disk); slot free → drain.
          kickWorkerChat: ({ threadId, message }) => {
            const { scheduleWorkerExecution, runWorkerKick } = require("./orchestrator/worker-lifecycle") as typeof import("./orchestrator/worker-lifecycle")
            scheduleWorkerExecution(threadManager, threadId, async executionId => {
              let controller: AbortController | null = null
              try {
                await runWorkerKick(threadManager, threadId, executionId, async markAdapterEntered => {
                  if (nativeOwner && !nativeOwner.current()) throw Object.assign(new Error("worker owner stopped"), { name: "AbortError" })
                  // F1: synchronous require — an `await import` gap let a user
                  // chat.create install its controller first, and the old
                  // install-reuse then double-ran the worker on one signal.
                  const { installKickAbortController, releaseRunController } = require("./llm/active-runs") as typeof import("./llm/active-runs")
                  const installed = installKickAbortController(threadId)
                  controller = installed
                  if (!installed) {
                    logger.warn("expert_team.kick_skipped_active", { thread_id: threadId })
                    throw Object.assign(new Error("worker kick superseded by an active run"), { name: "AbortError" })
                  }
                  const { chatCreate } = await import("./llm/adapter")
                  if (nativeOwner && !nativeOwner.current()) throw Object.assign(new Error("worker owner stopped"), { name: "AbortError" })
                  await chatCreate({
                    threadId,
                    message,
                    skillIds: [],
                    skipUserMessage: true,
                    executionId,
                    onModelToolEntry: markAdapterEntered,
                    config: getConfig().llm,
                    threadManager,
                    skillEngine,
                    historyStore,
                    sendToExtension: broadcastToClients,
                    executeTool: bindChatEvidenceScope(executor, threadId),
                    signal: installed.signal,
                  })
                  // #514: expert-team worker runs bypass the router's run-end
                  // fleet push — refresh the Glance here (all panels).
                  const { broadcastFleetSnapshotIfWorkers } = await import("./orchestrator/fleet")
                  broadcastFleetSnapshotIfWorkers(threadManager, broadcastToClients)
                })
              } catch (e: any) {
                logger.warn("expert_team.kick_unhandled", {
                  thread_id: threadId,
                  error: e?.message || String(e),
                })
              } finally {
                const { releaseRunController } = require("./llm/active-runs") as typeof import("./llm/active-runs")
                releaseRunController(threadId, controller)
              }
            })
          },
        })
        try {
          computerRead?.assertCurrent()
        } catch (stale) {
          // A stale read subject must not return the dispatch payload. Keep its
          // code; the message alone is what ordinary chat was classifying as empty.
          if (stale instanceof ComputerError) {
            const staleResult = { success: false as const, error: stale.message, error_code: stale.code, data: { error_code: stale.code } }
            logToolFinish(toolCallId, toolName, startedAt, staleResult)
            return staleResult
          }
          throw stale
        }
        computerReadSucceeded = result.success === true
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      } catch (err: any) {
        const code = err instanceof ComputerError ? err.code : undefined
        const result = { success: false, error: toolName === "terminal_tail_read"
          ? "Terminal tail read failed" : err.message, ...(code ? { error_code: code, data: { error_code: code } } : {}) }
        logger.error("tool.exception", { tool_call_id: toolCallId, tool_name: toolName,
          error: toolName === "terminal_tail_read" ? "Terminal tail read failed" : err.message || String(err) })
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      }
    }

    // MCP meta tools — Resources/Prompts access (executed locally via McpManager)
    if (toolName === "mcp_list_resources" || toolName === "mcp_read_resource" || toolName === "mcp_get_prompt") {
      try {
        const result = await executeMcpMetaTool(toolName, finalParams, sessionId, ws, signal, nativeMcpOwner)
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      } catch (err: any) {
        const result = { success: false, error: err.message || String(err) }
        logger.error("tool.exception", { tool_call_id: toolCallId, tool_name: toolName, error: err.message || String(err) })
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      }
    }

    // MCP namespaced tools — mcp__<server>__<tool>
    if (isMcpNamespaced(toolName)) {
      const observationThread = evidenceScope?.kind === "chat" ? threadManager.get(evidenceScope.threadId) : undefined
      const observationAuth = getWsAuthState(ws)
      const observationCurrent = () => !!observationThread && observationThread.agent_role !== "worker" && !observationThread.parent_thread_id &&
        !enterprisePermit && !invokeOpts?.trustedOutbound && !nativeOwner && !signal?.aborted && ws.readyState === WebSocket.OPEN &&
        observationAuth?.authenticated === true && getWsAuthState(ws) === observationAuth &&
        threadManager.get(evidenceScope!.threadId) === observationThread && finalParams.__thread_id === evidenceScope!.threadId
      try {
        const result = await executeMcpTool(toolName, finalParams, sessionId, ws, startedAt, signal, undefined, nativeMcpOwner)
        if (observationCurrent()) carryMcpWorkspaceObservation(result, result, observationCurrent)
        else carryMcpWorkspaceObservation(result, result, () => false)
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      } catch (err: any) {
        const result = { success: false, error: err.message || String(err) }
        logger.error("tool.exception", { tool_call_id: toolCallId, tool_name: toolName, error: err.message || String(err) })
        logToolFinish(toolCallId, toolName, startedAt, result)
        return result
      }
    }

    // Extension forward — pending map / timeout / tabUrlCache post-process in
    // ws/tool-forward.ts (C10-G). createToolExecutor stays pure orchestration.
    // L1 actuator is the Chrome extension peer, never tray/summoner (tool.execute).
    if (signal?.aborted) return { success: false, error: "Tool call cancelled before extension dispatch" }
    let locatorScope: { scope_id: string; thread_id: string } | undefined
    const needsSnapshotScope = isSnapshotRequest(toolName, finalParams) || ((toolName === "click" || toolName === "type") && (Object.hasOwn(finalParams, "snapshot_id") || Object.hasOwn(finalParams, "element_id")))
    if (needsSnapshotScope) {
      if (!evidenceScope || enterprisePermit || invokeOpts?.trustedOutbound || !threadManager.get(evidenceScope.threadId) || getWsAuthState(ws)?.authenticated !== true) return { success: false, error: "SNAPSHOT_SCOPE_REQUIRED: Local Chat execution scope is required.", data: { error_code: "SNAPSHOT_SCOPE_REQUIRED" } }
      if (resolveEffectiveExecutionPolicy(evidenceScope.threadId, id => threadManager.get(id)) === "plan_readonly" && !isPlanReadonlyAllowed(toolName)) return planReadonlyBlockedResult(toolName, evidenceScope.threadId)
      locatorScope = { scope_id: createHash("sha256").update(sessionId + "\0" + evidenceScope.threadId).digest("hex"), thread_id: evidenceScope.threadId }
    }
    if (nativeOwner && !nativeOwner.current()) return { success: false, error: "DESKTOP_SESSION_STALE" }
    if (enterprisePermit) claimEnterpriseDispatch(enterprisePermit, toolName, finalParams, ws)
    if (nativeOwner && (!nativeBrowserRoute || !nativeBrowserRoute.current())) return { success: false, error: "DESKTOP_BROWSER_OPERATION_UNAVAILABLE" }
    const result = await forwardL1OrUnavailable({
      originatingWs: ws,
      getAuth: (w) => authFor(w),
      pickExtensionWs: pickAuthenticatedClientWs,
      ...(nativeOwner ? { exactExtension: () => nativeOwner.current() && nativeBrowserRoute?.current() ? nativeBrowserRoute.peer : null } : {}),
      toolCallId,
      toolName,
      startedAt,
      logToolFinish,
      forward: ({ ws: actuatorWs }) => nativeOwner && !nativeOwner.current()
        ? Promise.resolve({ success: false, error: "DESKTOP_SESSION_STALE" })
        : forwardToolToExtension({
          toolCallId,
          toolName,
          finalParams,
          ws: actuatorWs,
          actingThreadId,
          startedAt,
          mutationHold: !!mutationHold,
          ...(nativeBrowserRoute ? { remainingBudgetMs: nativeBrowserRoute.remaining() } : {}),
          locatorScope,
          taskContext,
          logToolFinish,
        }),
    })
    if (nativeBrowserRoute && (!nativeOwner?.current() || !await nativeBrowserRoute.finish())) return { success: false, error: "DESKTOP_BROWSER_CONTEXT_STALE" }
    const currentEvidenceThread = evidenceScope?.kind === "chat" ? threadManager.get(evidenceScope.threadId) : undefined
    return captureLocalPageResult(getConfigDir(), currentEvidenceThread ? evidenceScope : undefined, toolCallId, toolName, result, signal,
      captureWritesAllowedAtStart && (!currentEvidenceThread || resolveEffectiveExecutionPolicy(currentEvidenceThread.id, id => threadManager.get(id)) !== "plan_readonly"))
    } finally {
      computerRead?.finish(computerReadSucceeded)
      guiTemplateReceipt?.close()
      if (mutationHold) {
        try {
          const { releaseMutationHold } = require("./orchestrator/tab-lease") as typeof import("./orchestrator/tab-lease")
          releaseMutationHold(mutationHold.tabId, mutationHold.holderThreadId)
        } catch {
          /* lease module not ready */
        }
      }
    }
  }
  return executor
}

// --- security.confirmation.response (C10-H1: body in security/confirm-response.ts) ---
// FREEZE: whitelist persist / stop_thread drain / thread-whitelist algebra lives there.
import {
  handleSecurityConfirmationResponse as handleSecurityConfirmationResponseImpl,
  type ConfirmResponseDeps,
} from "./security/confirm-response"
export type { ConfirmResponseDeps }

/**
 * Process a `security.confirmation.response` from a WS peer.
 * Thin wrapper: injects server-owned deps into security/confirm-response.ts (C10-H1).
 * Public signature unchanged for integration tests.
 */
export async function handleSecurityConfirmationResponse(
  ws: WebSocket,
  msg: any,
  sessionId?: string,
): Promise<void> {
  return handleSecurityConfirmationResponseImpl(ws, msg, sessionId, {
    securityConfirmations,
    getConfig,
    saveConfig,
    getThreadManager: () => threadManager,
    rejectPendingForThread,
    hasPendingForTab,
    rejectPendingForTab,
  })
}

// applyConnectionCloseGracePeriod → ws/lifecycle.ts (C10-H2)

// --- Companion-side tool executor (runs locally, not forwarded to extension) ---

// --- Companion tool dispatch (C10-B: body in tool/companion-dispatch.ts) ---
// FREEZE: NEW companion-side tool cases go in tool/companion-dispatch.ts (or a
// dedicated capability/* module), not back into server.ts.
import {
  bindCompanionDispatchRuntime,
  executeCompanionTool,
  type CompanionToolExecOptions,
  type CompanionDispatchRuntime,
} from "./tool/companion-dispatch"
export type { CompanionToolExecOptions, CompanionDispatchRuntime }
export { bindCompanionDispatchRuntime, executeCompanionTool }

function bindCompanionDispatchFromServerLocals(): void {
  bindCompanionDispatchRuntime({
    getThreadManager: () => threadManager,
    getSkillEngine: () => skillEngine,
    getCachedTabUrl,
    getTabUrlCache,
    computerTaskAbort,
    computerRateLimiter,
    getComputerRateLimiterSingleton: () => computerRateLimiterSingleton,
    securityConfirmations,
    getComputerEstopEnsureOverride: () => computerEstopEnsureOverride,
    rejectPendingForThread,
    hasPendingForTab,
    rejectPendingForTab,
  })
}

// --- Extension tool-forward (C10-G: body in ws/tool-forward.ts) ---
// FREEZE: pending map / dispatch / default forward post-process live there.
// tabUrlCache: ws/tab-url-cache.ts (shared with L2/companion-dispatch).
function bindToolForwardFromServerLocals(): void {
  bindToolForwardRuntime({
    getTabUrlCache,
    refreshTabUrlCache,
    getThreadManager: () => threadManager,
  })
}

// --- MCP tool dispatch (C10-E2: body in mcp/dispatch.ts) ---
// FREEZE: NEW MCP capability-gate / trust_level / meta-tool policy lives in
// mcp/dispatch.ts. Do not re-inflate executeMcpTool / executeMcpMetaTool here.
// Imports + re-exports of executeMcpTool / executeMcpMetaTool / enhanceMcpError /
// bindMcpDispatchRuntime are at the top of this file (with other tool extractions).

function bindMcpDispatchFromServerLocals(): void {
  bindMcpDispatchRuntime({
    getThreadManager: () => threadManager,
    securityConfirmations,
    broadcastToClients,
    pickExtensionWs: pickAuthenticatedClientWs,
    getWsSurface: (w) => getWsAuthState(w)?.surface,
    getClients: getWsClients,
    wsAuthGet: (w) => getWsAuthState(w),
  })
}

// Eager bind so createToolExecutor companion / MCP / extension-forward paths work
// in integration tests that skip full initServices (re-bound after initServices /
// seedThreadManagerForTests). Getters read live module vars — threadManager may
// still be undefined until seed/init; requireRt runs at call time.
// Placed after broadcastToClients / securityConfirmations / computerTaskAbort so
// references are definitely initialized.
bindCompanionDispatchFromServerLocals()
bindMcpDispatchFromServerLocals()
bindToolForwardFromServerLocals()

/**
 * Redact secrets from a CompanionConfig (or partial) before broadcasting
 * config.updated over WebSocket. Masks llm/vision api_key and mcp.servers
 * env/headers *values* while preserving key names so the UI can still list
 * which env vars / header names are configured.
 *
 * SRV-1: callers must applyConfig / persist with the unredacted original.
 * Exported for pure unit tests (no startServer).
 */
/** Wire-safe config redaction (config.updated / config.get SoT). Re-export for tests. */
export { redactConfigForWire as redactConfigForBroadcast } from "./config-redact"

// setupBroadcastAuthForTests → ws/lifecycle.ts (C10-H2)

// --- WS message validation (C10-A: body in ws/validate.ts) ---
// Import for local use (connection handler) + re-export for tests/public API.
import { validateWsMessage, type WsValidationResult } from "./ws/validate"
export { validateWsMessage, type WsValidationResult }


/**
 * Best-effort, non-blocking startup probe. When an API key is configured, ask
 * the provider's /models endpoint whether the configured chat model is actually
 * advertised. Warns (never throws) on mismatch or failure, so an unreachable
 * provider cannot delay or block startup. Catches the "wrong/renamed/deprecated
 * model id → 400 on first message" footgun (e.g. DeepSeek retiring
 * deepseek-chat/deepseek-reasoner on 2026-07-24 in favor of deepseek-v4-pro /
 * deepseek-v4-flash) without becoming a hard dependency on provider reachability.
 *
 * `warn` is injectable so tests can capture warnings without mocking the logger.
 */
export type ModelProbeWarn = (event: string, ctx: Record<string, unknown>) => void

export async function probeChatModel(
  config: ReturnType<typeof getConfig>,
  warn: ModelProbeWarn = (event, ctx) => logger.warn(event, ctx),
): Promise<void> {
  const { base_url, api_key, model_name } = config.llm
  if (!api_key) return // nothing to probe without a key

  // L10: Anthropic Messages has no OpenAI-style /models listing used by this probe.
  // Soft-skip so protocol=anthropic never hits Bearer GET {base}/models (wrong auth/shape).
  // P1 may add protocol-aware listing; P0 does not block startup.
  const protocol = config.llm.protocol ?? "openai"
  if (protocol === "anthropic") {
    return
  }

  try {
    const url = base_url.replace(/\/+$/, "") + "/models"
    const res = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${api_key}` },
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      warn("startup.model_probe.http_error", { status: res.status, model_name })
      return
    }
    const data = (await res.json()) as { data?: Array<{ id?: string }> }
    const ids = (data?.data ?? [])
      .map((m) => m.id)
      .filter((x): x is string => typeof x === "string")
    if (ids.length === 0) return // unexpected payload shape — don't false-alarm
    if (!ids.includes(model_name)) {
      warn("startup.model_probe.model_not_listed", {
        model_name,
        available_sample: ids.slice(0, 12),
      })
    }
  } catch (e) {
    warn("startup.model_probe.failed", {
      error: e instanceof Error ? e.message : String(e),
    })
  }
}

// --- WS lifecycle bind (C10-H2: body in ws/lifecycle.ts) ---
// FREEZE: startServer / origin gate / healthz / broadcast / grace-period live there.
// server owns services + createToolExecutor; lifecycle owns wss/clients/wsAuth.
function clearMcpSession(ws: WebSocket): void {
  const sessionId = mcpSessionByWs.get(ws)
  if (sessionId) {
    getMcpConfirmCache().clearSession(sessionId)
    mcpSessionByWs.delete(ws)
  }
}

bindWsLifecycle({
  createToolExecutor,
  handleSecurityConfirmationResponse,
  initServices,
  getThreadManager: () => threadManager,
  getSkillEngine: () => skillEngine,
  getHistoryStore: () => historyStore,
  securityConfirmations,
  handleComputerTaskAbort,
  flipAllComputerTaskAborts,
  probeChatModel,
  getMcpSessionId: (ws) => mcpSessionByWs.get(ws),
  clearMcpSession,
  getActiveMcpSessions: () => new Set(Array.from(mcpSessionByWs.values())),
  activeTrayConfirmsByWs,
})
