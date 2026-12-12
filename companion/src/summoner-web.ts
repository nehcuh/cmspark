/**
 * C-thin summoner shell: loopback HTML + token (settings-web pattern).
 *
 * The page never upgrades companion WS — Origin allowlist stays
 * chrome-extension:// and cmspark-tray://local. Tray dispatch uses the
 * existing summoner-stamped CompanionClient.
 */
import {
  resolveSummonerStatusCode,
  SUMMONER_STATUS_LABELS,
} from "./summoner/status-labels"
import { readBody } from "./http-body"
import { validMeetingLiveMessage } from "./meeting/meeting-live-schema"
import { isSafeMeetingId } from "./meeting/meeting-paths"
import { findAvailablePort, forbidden, hostOk, parseQuery } from "./loopback-http"
import { getAppRoot } from "./paths"
import { SUMMONER_MEETING_MEDIA_JS } from "./summoner/meeting-media"
import { MEETING_EXPORT_WORKER_JS, MEETING_MP4_JS } from "./summoner/meeting-mp4-generated"
import { meetingVideoUpload } from "./summoner/meeting-video-upload"
import { serveMeetingRecordings } from "./summoner/meeting-recording-http"
import * as http from "http"
import { once } from "node:events"
import * as crypto from "crypto"
import * as child_process from "child_process"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import {
  closeOverlayChrome,
  OVERLAY_WINDOW_SIZE,
  planSummonerShellOpen,
  resolveSummonerBrowserPath,
} from "./summoner/shell-open"
import { applySummonerPayloadPolicy } from "./ws/summoner-acl"
import { claimOverlayLeaseCas, releaseOverlayLeaseCas } from "./ws/composer-lease"
import { MCP_OVERLAY_CONFIRM_NOTICE } from "./mcp/confirm-target"
import {
  attachChromeOnly,
  SUMMONER_ATTACH_FOOTNOTE,
  SUMMONER_ATTACH_PRIMARY,
  SUMMONER_ATTACH_SECONDARY,
  SUMMONER_CONFIRM_NEED,
  SUMMONER_OPEN_CONFIRM,
  SUMMONER_CDP_NEEDED,
  SUMMONER_CHEVRON_COLLAPSE,
  SUMMONER_CHEVRON_EXPAND,
  SUMMONER_L0_CHROME_DOWN,
  SUMMONER_RENTER_CHROME_DOWN,
  CHAT_SHELL_TITLE_NONE,
  VOICE_PRIVACY_ACK_V2_CLAUSES,
  MEETING_PRIVACY_ACK_V1_CLAUSES,
} from "./summoner/client"
import { getChromeOpener } from "./platform"
import { getConfig } from "./config"
import { projectSummonerConversationSettings } from "./conversation-font"
import { OVERLAY_RENDER_MD_JS } from "./summoner/overlay-md"
import { currentOverlayCruiseChipLabel } from "./summoner/hydrate"
import { MeetingPcmHttpBegin } from "./voice/meeting-pcm-http-begin"
import { MEETING_PCM_BROWSER_JS } from "./summoner/meeting-continuous-generated"
import { SUMMONER_MEETING_WORKFLOW_JS } from "./summoner/meeting-workflow"
import { chatIcon, QUICK_CHAT_CSS } from "./summoner/quick-chat-view"
import { QUICK_CHAT_COMPOSER_JS } from "./summoner/quick-chat-composer"
import { QUICK_CHAT_MESSAGES_JS } from "./summoner/quick-chat-messages"
import { QUICK_CHAT_RUN_JS } from "./summoner/quick-chat-run"
import { SUMMONER_DICTATION_JS } from "./summoner/voice-input"
import { SUMMONER_THREAD_MANAGEMENT_JS } from "./summoner/thread-management"
import { summonerThreadMetadata } from "./threads/metadata-patch"
import { PROJECT_METHODS } from "./threads/project-store"
import { SUMMONER_PROJECT_HTML, SUMMONER_PROJECT_JS } from "./summoner/projects"
import { projectCaptureStatus } from "./voice/meeting-pcm-contract"
import { validMeetingPcmMessage } from "./voice/meeting-pcm-schema"

export type SummonerWebDispatch = (msg: Record<string, unknown>, meetingObservation?: unknown) => Promise<unknown>
export type SummonerWebAttachChrome = (opts?: { foreground?: boolean }) => string
export type SummonerWebRequestOpenSidePanel = (meetingId?: string) => Promise<{ error_code?: string; meetingOpened?: boolean } | void>
export type SummonerWebHasExtensionPeer = () => boolean

export const SUMMONER_WEB_DISPATCH_ALLOW = new Set([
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
  "mcp.list",
  "pack.list",
  "pack.apply",
  "skill.list",
  "knowledge.list",
  "knowledge.set_active",
  "file.upload",
  "composer.lease.get",
  "composer.lease.claim",
  "composer.lease.release",
  "composer.lease.release_overlay",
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
])

/** Fan-out to HTML EventSource. Confirm / Trust / config frames stay off this list.
 *  overlay.cruise is a derived display string (#324), not a config dump. */
export const SUMMONER_WEB_EVENT_ALLOW = new Set([
  "overlay.cruise",
  "overlay.settings",
  "chat.token",
  "chat.done",
  "chat.error",
  "chat.user",
  "chat.steered",
  "chat.enqueued",
  "chat.aborted",
  "error",
  "file.upload_status",
  "file.upload_error",
  "file.uploaded",
  "run_status",
  "thread.updated",
  "composer.lease",
  "tool.start",
  "mcp.confirm.pending",
  "voice.stt.partial",
  "voice.stt.result",
  "voice.stt.error",
  "meeting.live.delta",
  "meeting.capture.status",
  "meeting.created",
  "meeting.started",
  "meeting.ended",
  "meeting.error",
  "meeting.updated",
  "meeting.minutes_result",
  "meeting.list_result",
  "meeting.get_result",
  "meeting.diarized",
])

type SummonerSseRole = "chat" | "meeting"
const MAX_SSE_CLIENTS = 4
const sseClients = new Map<http.ServerResponse, SummonerSseRole>()
function countSseRole(role: SummonerSseRole): number {
  let n = 0
  for (const r of sseClients.values()) if (r === role) n += 1
  return n
}

const FILE_BODY_MAX = 15 * 1024 * 1024
const JSON_BODY_MAX = 64 * 1024
/** /api/stt/chunk only: JSON around base64(256KiB PCM) ≈ 342KiB + envelope. */
const STT_CHUNK_BODY_MAX = 400 * 1024

function escHtml(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;",
  )
}

let activeServer: http.Server | null = null
let activePort: number | null = null
let sessionToken: string | null = null
let activeDispatch: SummonerWebDispatch | null = null
let activeMeetingPcmConnection: (() => unknown) | null = null
let activeObserveMeetingPcm: (() => Promise<1 | null>) | null = null
let activeAttachChrome: SummonerWebAttachChrome | null = null
let activeRequestOpenSidePanel: SummonerWebRequestOpenSidePanel | null = null
let activeHasExtensionPeer: SummonerWebHasExtensionPeer | null = null
let activeOnShellClosed: (() => void) | null = null
let lastAccessTime = Date.now()
let autoCloseTimer: ReturnType<typeof setInterval> | null = null

function defaultAttachChrome(opts?: { foreground?: boolean }): string {
  return attachChromeOnly(getChromeOpener(), opts)
}

function overlayCookieToken(req: http.IncomingMessage): string | undefined {
  const raw = String(req.headers.cookie || "")
  const m = raw.match(/(?:^|;\s*)cmspark_overlay=([0-9a-fA-F]{64})/)
  return m?.[1]
}

function overlayHeaderToken(req: http.IncomingMessage): string | undefined {
  const h = req.headers["x-cmspark-overlay-token"]
  return typeof h === "string" ? h.trim() : undefined
}

function tokenOk(req: http.IncomingMessage, expected: string): boolean {
  const provided = overlayHeaderToken(req) || overlayCookieToken(req)
  if (!provided || provided.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))
}

function originOk(req: http.IncomingMessage, port: number): boolean {
  const origin = (req.headers.origin || "").toLowerCase()
  // Chrome --app / WebView2 overlay often omits Origin or sends "null" on
  // JSON POSTs (file attach is the first one users hit). CSRF is the
  // unguessable SameSite=Strict cookie / overlay header — Origin is forgeable.
  if (!origin || origin === "null") return true
  return (
    origin === `http://127.0.0.1:${port}` ||
    origin === `http://localhost:${port}` ||
    origin === `http://[::1]:${port}`
  )
}

function corsAllowOrigin(req: http.IncomingMessage, port: number): string {
  const origin = String(req.headers.origin || "")
  if (origin.toLowerCase() === "null") return "null"
  if (origin && originOk(req, port)) return origin
  return `http://127.0.0.1:${port}`
}

function jsonResponse(res: http.ServerResponse, data: unknown, status = 200) {
  if (!res.headersSent) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  }
  res.end(JSON.stringify(data))
}

// Only the web composer's namespaced IDs may travel through the shared tray socket.
function submissionFields(value: unknown): { id?: string; clientMessageId?: string } {
  if (typeof value !== "string" || !/^quick-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) return {}
  return { id: value, clientMessageId: value }
}

async function dispatchAllowed(type: string, payload: Record<string, unknown>, meetingObservation?: unknown): Promise<unknown> {
  if (!SUMMONER_WEB_DISPATCH_ALLOW.has(type)) {
    throw Object.assign(new Error(`not allowed: ${type}`), { status: 403 })
  }
  const msg: Record<string, unknown> = { ...payload, type }
  const gate = applySummonerPayloadPolicy("summoner", msg)
  if (!gate.ok) {
    throw Object.assign(new Error(gate.error), { status: 403, error_code: gate.error_code })
  }
  if (!activeDispatch) throw Object.assign(new Error("summoner dispatch unavailable"), { status: 503 })
  return activeDispatch(msg, meetingObservation)
}

async function dispatchMeetingPcmHttp(type: string, body: Record<string, unknown>, observation: unknown): Promise<unknown> {
  const payload = { ...body, type }
  if (!observation || !validMeetingPcmMessage(payload)) return { type: "error", code: "contract_unavailable", error: "连续录音未就绪" }
  if (type === "voice.stt.start") {
    const owner = overlayContinuousCapture
    if (!owner || owner.observation !== observation || owner.captureId !== body.sessionId || owner.epoch !== body.capture_epoch) {
      return { type: "error", code: "stale_capture", error: "录制会话已失效" }
    }
    // A confirmed local meeting uses its reserved recognizer even when chat uses an external service.
    const engine = owner.localAsr ? "local" : getConfig().voice?.sttEngine
    if (engine !== "local" && engine !== "system") return { type: "error", code: "engine_not_local", error: "本机引擎未启用" }
    if (body.engine !== undefined && body.engine !== engine) return { type: "error", code: "queue_protocol_error", error: "引擎字段无效" }
    if (engine === "system") Object.assign(payload, { engine: "system" })
  }
  const { type: _type, ...params } = payload
  return dispatchAllowed(type, params, observation)
}

/** The overlay displays names/state only; do not send MCP configs or env names to its page. */
export function projectSummonerMcpList(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return { type: "error", error: "无法读取 MCP 服务" }
  const value = raw as Record<string, unknown>
  if (value.type === "error") return { type: "error", error: typeof value.error === "string" ? value.error : "无法读取 MCP 服务" }
  if (!Array.isArray(value.servers)) return { type: "error", error: "MCP 服务列表格式无效" }
  return { type: "mcp.list", servers: value.servers.flatMap((server: unknown) => {
    if (!server || typeof server !== "object") return []
    const item = server as Record<string, unknown>
    if (typeof item.name !== "string") return []
    const connection = item.connection as { status?: unknown } | undefined
    return [{ name: item.name, connection: { status: typeof connection?.status === "string" ? connection.status : "unknown" } }]
  }) }
}

export function summonerWebPageUrl(port: number, _token?: string): string {
  return `http://127.0.0.1:${port}/`
}

const STATUS_LABELS: Record<string, string> = {
  ...SUMMONER_STATUS_LABELS,
  BROWSER_UNAVAILABLE: SUMMONER_CDP_NEEDED,
}

/** Map router/SSE errors to overlay copy. Keys `data.error_code`, not the English `error` sentence. */
export function summonerWebEventStatus(msg: unknown): string {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return "出错了"
  const m = msg as Record<string, unknown>
  const data = m.data && typeof m.data === "object" && !Array.isArray(m.data)
    ? (m.data as Record<string, unknown>)
    : {}
  const raw = String(m.error_code || data.error_code || m.error || "")
  const code = resolveSummonerStatusCode(raw)
  if (STATUS_LABELS[code]) return STATUS_LABELS[code]
  if (typeof m.error === "string" && m.error.trim()) return m.error
  if (typeof m.message === "string" && m.message.trim()) return m.message
  return "出错了"
}

function releaseFinishedOverlayCapture(status: ReturnType<typeof projectCaptureStatus>, observation: unknown): void {
  const owner = overlayContinuousCapture
  if (!owner || !status || owner.observation !== observation || owner.captureId !== status.capture_id ||
      owner.epoch !== status.capture_epoch || owner.meetingId !== status.meeting_id ||
      (status.phase !== "finished" && status.phase !== "failed")) return
  meetingHttpBegin.terminal(owner.captureId, observation)
  meetingVideoUpload.stopMonitor()
  overlayContinuousCapture = null
}

export function pushSummonerWebEvent(msg: unknown): boolean {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return false
  const type = (msg as { type?: unknown }).type
  if (typeof type !== "string" || !SUMMONER_WEB_EVENT_ALLOW.has(type)) return false
  if (/confirm/i.test(type) && type !== "mcp.confirm.pending") return false
  const projected = type === "meeting.capture.status" ? projectCaptureStatus(msg) : msg
  if (!projected) return false
  if (type === "meeting.capture.status") {
    const status = projected as ReturnType<typeof projectCaptureStatus>
    releaseFinishedOverlayCapture(status, activeMeetingPcmConnection?.())
  }
  const line = `data: ${JSON.stringify(projected)}\n\n`
  for (const res of sseClients.keys()) {
    try {
      res.write(line)
    } catch {
      sseClients.delete(res)
    }
  }
  return true
}

/** Tray-process fan-out of the daemon's existing config.updated payload. */
export function pushSummonerWebSettings(config: unknown = getConfig()): boolean {
  return pushSummonerWebEvent({
    type: "overlay.settings",
    ...projectSummonerConversationSettings(config),
  })
}

function closeSseClients(): void {
  clearChatLeaseReleaseTimer()
  for (const res of sseClients.keys()) {
    try {
      res.end()
    } catch {
      /* ignore */
    }
  }
  sseClients.clear()
}

export type OpenLoopbackPageDeps = {
  platform?: NodeJS.Platform
  browserPath?: string | null
  userDataDir?: string
  onQuickChatWindowSpawned?: (browserPid: number, executable: string, startupTitle?: string) => void
  spawn?: (
    command: string,
    args: string[],
    options: { detached?: boolean; stdio?: "ignore"; windowsHide?: boolean; shell?: boolean },
  ) => Pick<child_process.ChildProcess, "unref" | "pid"> | Promise<Pick<child_process.ChildProcess, "unref" | "pid">>
}

/** win32 has no ps(1); keep the spawned PID so hide can TerminateProcess it. */
let overlayShellPid = 0
let overlayShellPlatform: NodeJS.Platform = process.platform

function killOverlayShellPid(): void {
  const pid = overlayShellPid
  overlayShellPid = 0
  if (!pid) return
  try {
    process.kill(pid) // win32 maps to TerminateProcess
  } catch {
    /* ESRCH / already exited */
  }
}

export function defaultOverlayChromeDir(): string {
  const root = process.env.CMSPARK_DATA_DIR || path.join(os.homedir(), ".cmspark-agent")
  return path.join(root, "overlay-chrome")
}

let overlayLaunchAt = 0
const OVERLAY_LAUNCH_GRACE_MS_DEFAULT = 2000
let overlayLaunchGraceMs = OVERLAY_LAUNCH_GRACE_MS_DEFAULT
/** EventSource auto-reconnects (~3s) after a transient drop; never kill on the first close. */
const OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT = 8000
let overlaySseReconnectGraceMs = OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT
/** After an explicit close request, an SSE drop is the page going away, not reconnecting. */
const OVERLAY_CLOSE_AFTER_REQUEST_MS = 1000
/** Explicit hide but SSE never drops (close failed): bound the lease release. */
const OVERLAY_HIDE_FALLBACK_MS = 8000
let overlayShellCloseTimer: ReturnType<typeof setTimeout> | null = null
let overlayShellCloseGen = 0
let chatLeaseReleaseTimer: ReturnType<typeof setTimeout> | null = null
let chatLeaseReleaseGen = 0
let overlayCloseRequested = false
let overlaySttSessionId = ""
let overlayMeetingId = ""
const meetingHttpBegin = new MeetingPcmHttpBegin()

let overlayContinuousCapture: { video: boolean; localAsr: boolean; meetingId: string; captureId: string; epoch: number; observation: unknown } | null = null

function overlayLaunchInGrace(): boolean {
  return !!(overlayLaunchAt && Date.now() - overlayLaunchAt < overlayLaunchGraceMs)
}

export function __testSetOverlayLaunchGraceMs(ms: number): void {
  overlayLaunchGraceMs =
    Number.isFinite(ms) && ms > 0 ? ms : OVERLAY_LAUNCH_GRACE_MS_DEFAULT
}

export function __testSetOverlaySseReconnectGraceMs(ms: number): void {
  overlaySseReconnectGraceMs =
    Number.isFinite(ms) && ms > 0 ? ms : OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT
}

function clearOverlayShellCloseTimer(): void {
  overlayShellCloseGen += 1
  if (overlayShellCloseTimer) {
    clearTimeout(overlayShellCloseTimer)
    overlayShellCloseTimer = null
  }
}

function clearChatLeaseReleaseTimer(): void {
  chatLeaseReleaseGen += 1
  if (chatLeaseReleaseTimer) {
    clearTimeout(chatLeaseReleaseTimer)
    chatLeaseReleaseTimer = null
  }
}

function onChatSseDropIfMeetingSurvives(closedRole: SummonerSseRole | undefined): void {
  if (closedRole !== "chat" || countSseRole("chat") > 0) return
  scheduleChatLeaseRelease(
    overlayCloseRequested ? OVERLAY_CLOSE_AFTER_REQUEST_MS : overlaySseReconnectGraceMs,
  )
}

/** Release overlay composer leases when the last chat SSE drops while a meeting window stays open. */
function scheduleChatLeaseRelease(delayMs: number): void {
  clearChatLeaseReleaseTimer()
  const gen = chatLeaseReleaseGen
  const timer = setTimeout(() => {
    if (gen !== chatLeaseReleaseGen) return
    chatLeaseReleaseTimer = null
    if (countSseRole("chat") > 0) return
    overlayCloseRequested = false
    void dispatchAllowed("composer.lease.release_overlay", {}).catch(() => {})
  }, Math.max(0, delayMs))
  if (typeof timer.unref === "function") timer.unref()
  chatLeaseReleaseTimer = timer
}

/** Deferred last-SSE close; a new SSE client or a fresh launch cancels it. */
function scheduleOnShellClosed(delayMs: number): void {
  clearOverlayShellCloseTimer()
  const gen = overlayShellCloseGen
  const timer = setTimeout(() => {
    if (gen !== overlayShellCloseGen) return
    overlayShellCloseTimer = null
    if (sseClients.size > 0) return
    invokeOnShellClosed()
  }, Math.max(0, delayMs))
  if (typeof timer.unref === "function") timer.unref()
  overlayShellCloseTimer = timer
}

function overlayDispatchFailed(result: unknown): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return true
  const t = (result as { type?: unknown }).type
  return t === "error" || t === "voice.stt.error" || t === "meeting.error"
}

function readMeetingIdFromDispatch(result: unknown, fallback: string): string {
  if (!result || typeof result !== "object" || Array.isArray(result)) return fallback
  const r = result as Record<string, unknown>
  const meeting =
    r.meeting && typeof r.meeting === "object" && !Array.isArray(r.meeting)
      ? (r.meeting as Record<string, unknown>)
      : null
  if (typeof meeting?.id === "string" && meeting.id.trim()) return meeting.id.trim()
  const data =
    r.data && typeof r.data === "object" && !Array.isArray(r.data)
      ? (r.data as Record<string, unknown>)
      : null
  const nested =
    data?.meeting && typeof data.meeting === "object" && !Array.isArray(data.meeting)
      ? (data.meeting as Record<string, unknown>)
      : null
  if (typeof nested?.id === "string" && nested.id.trim()) return nested.id.trim()
  return fallback
}

/** Hide / last-SSE / idle-stop: stop overlay capture even if HTML pagehide never ran. */
function abortOverlayCaptureSessions(): void {
  meetingVideoUpload.close()
  const continuous = overlayContinuousCapture
  overlayContinuousCapture = null
  if (continuous) {
    meetingHttpBegin.terminal(continuous.captureId, continuous.observation)
    void dispatchAllowed("voice.stt.abort", { v: 1, queue_contract: 1, sessionId: continuous.captureId, capture_epoch: continuous.epoch }, continuous.observation).catch(() => {})
  }
  const sid = overlaySttSessionId
  const mid = overlayMeetingId
  overlaySttSessionId = ""
  overlayMeetingId = ""
  if (sid) {
    void dispatchAllowed("voice.stt.abort", { v: 1, sessionId: sid }).catch(() => {
      /* close path must not throw */
    })
  }
  if (mid) {
    void dispatchAllowed("meeting.end", { v: 1, id: mid }).catch(() => {
      /* close path must not throw */
    })
  }
}

/** Hide/last-SSE/idle-stop share this path; twice is a no-throw. */
function invokeOnShellClosed(): void {
  clearOverlayShellCloseTimer()
  overlayCloseRequested = false
  abortOverlayCaptureSessions()
  const cb = activeOnShellClosed
  if (!cb) return
  try {
    cb()
  } catch {
    /* close path must not throw */
  }
}

export function summonerWebHasPage(): boolean {
  return sseClients.size > 0
}

/** SSE connected for chat, or a browser/native shell still coming up after the open command. */
export function summonerWebIsShowing(): boolean {
  if (countSseRole("chat") > 0) return true
  if (overlayLaunchInGrace()) return true
  return false
}

export function requestSummonerWebClose(): boolean {
  overlayLaunchAt = 0
  overlayCloseRequested = true
  return sendShellEvent("shell.close", "chat")
}

export function revealSummonerMeeting(): boolean {
  if (overlayCloseRequested) return false
  const target: SummonerSseRole = countSseRole("meeting") > 0 ? "meeting" : "chat"
  return sendShellEvent("shell.meeting", target)
}

function sendShellEvent(type: "shell.close" | "shell.meeting", role: SummonerSseRole): boolean {
  const line = `data: ${JSON.stringify({ type })}\n\n`
  let sent = 0
  for (const [res, clientRole] of sseClients) {
    if (clientRole !== role) continue
    try {
      res.write(line)
      sent += 1
    } catch {
      sseClients.delete(res)
    }
  }
  return sent > 0
}

export function hideSummonerWebShell(): void {
  requestSummonerWebClose()
  if (countSseRole("meeting") === 0) {
    if (overlayShellPlatform === "win32" && overlayShellPid) {
      killOverlayShellPid()
    } else {
      overlayShellPid = 0
      closeOverlayChrome(defaultOverlayChromeDir())
    }
  }
  if (sseClients.size === 0) {
    invokeOnShellClosed() // Page already gone (or never connected)
    return
  }
  if (countSseRole("chat") === 0) {
    // Only a meeting window remains: release any lingering chat composer lease without closing meeting.
    overlayCloseRequested = false
    clearChatLeaseReleaseTimer()
    void dispatchAllowed("composer.lease.release_overlay", {}).catch(() => {})
    return
  }
  // Page may still be dying; lease release converges on the last SSE drop.
  // The fallback timer bounds the case where the close request failed.
  if (countSseRole("meeting") > 0) {
    scheduleChatLeaseRelease(OVERLAY_HIDE_FALLBACK_MS)
    return
  }
  scheduleOnShellClosed(OVERLAY_HIDE_FALLBACK_MS)
}

/** Native WKWebView accepted the open command; SSE owns the subsequent close lifecycle. */
export function noteSummonerWebNativeQuickChatOpen(): void {
  overlayLaunchAt = Date.now()
  overlayCloseRequested = false
  clearOverlayShellCloseTimer()
  overlayShellPid = 0
  overlayShellPlatform = process.platform
}

/** Resolves after the OS accepts the app launch or the default URL handler exits. */
export async function openLoopbackPage(url: string, deps: OpenLoopbackPageDeps = {}): Promise<boolean> {
  const platform = deps.platform ?? process.platform
  const browserPath =
    deps.browserPath !== undefined ? deps.browserPath : resolveSummonerBrowserPath(platform)
  const userDataDir = deps.userDataDir || defaultOverlayChromeDir()
  try {
    fs.mkdirSync(userDataDir, { recursive: true })
  } catch {
    /* Chrome can still create the profile dir */
  }
  const plan = planSummonerShellOpen(url, {
    platform,
    browserPath,
    userDataDir,
  })
  if ("error" in plan) {
    console.error(`[summoner-web] ${plan.error}`)
    return false
  }
  const spawn = deps.spawn ?? (async (cmd, args, opts) => {
    const child = child_process.spawn(cmd, args, opts)
    if (plan.kind === "browser-tab") {
      const [code] = await once(child, "exit")
      if (code !== 0) throw new Error("系统浏览器未能打开快速对话")
    } else {
      await once(child, "spawn")
    }
    return child
  })
  const child = await spawn(plan.command, plan.args, {
    detached: true,
    stdio: "ignore",
    // On Windows both the app window and the default URL handler must launch visibly.
    windowsHide: platform !== "win32",
  })
  overlayLaunchAt = Date.now()
  overlayCloseRequested = false
  clearOverlayShellCloseTimer()
  child.unref()
  overlayShellPid = plan.kind === "app-window" && typeof child.pid === "number" && child.pid > 0 ? child.pid : 0
  overlayShellPlatform = platform
  if (platform === "win32" && overlayShellPid && deps.onQuickChatWindowSpawned) {
    // Chromium's GenerateApplicationNameFromURL names the --app window before navigation commits.
    const { hostname, pathname } = new URL(url)
    deps.onQuickChatWindowSpawned(overlayShellPid, plan.command, hostname + "_" + pathname)
  }
  return true
}

export async function startSummonerWebServer(opts: {
  preferredPort?: number
  dispatch: SummonerWebDispatch
  attachChrome?: SummonerWebAttachChrome
  requestOpenSidePanel?: SummonerWebRequestOpenSidePanel
  hasExtensionPeer?: SummonerWebHasExtensionPeer
  meetingPcmConnection?: () => unknown
  observeMeetingPcm?: () => Promise<1 | null>
  onShellClosed?: () => void
}): Promise<{ port: number; token: string }> {
  activeDispatch = opts.dispatch
  activeMeetingPcmConnection = opts.meetingPcmConnection ?? null
  activeObserveMeetingPcm = opts.observeMeetingPcm ?? null
  activeAttachChrome = opts.attachChrome ?? defaultAttachChrome
  activeRequestOpenSidePanel = opts.requestOpenSidePanel ?? null
  activeHasExtensionPeer = opts.hasExtensionPeer ?? null
  activeOnShellClosed = opts.onShellClosed ?? null
  if (activeServer && activePort && sessionToken) {
    lastAccessTime = Date.now()
    return { port: activePort, token: sessionToken }
  }

  const port = await findAvailablePort(opts.preferredPort ?? 23403, "summoner web server")
  lastAccessTime = Date.now()
  const token = crypto.randomBytes(32).toString("hex")

  const server = http.createServer((req, res) => {
    lastAccessTime = Date.now()
    void handleRequest(req, res, port, token)
  })

  await new Promise<void>((resolve, reject) => {
    server.on("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })

  activeServer = server
  activePort = port
  sessionToken = token

  autoCloseTimer = setInterval(() => {
    if (!summonerWebHasPage() && Date.now() - lastAccessTime > 30 * 60 * 1000) {
      stopSummonerWebServer()
    }
  }, 60 * 1000)

  return { port, token }
}

export function stopSummonerWebServer(): void {
  meetingVideoUpload.close()
  if (autoCloseTimer) {
    clearInterval(autoCloseTimer)
    autoCloseTimer = null
  }
  if (activeServer) {
    closeSseClients()
    invokeOnShellClosed()
    activeServer.close()
    activeServer = null
    activePort = null
    sessionToken = null
    activeDispatch = null
    activeMeetingPcmConnection = null
    activeObserveMeetingPcm = null
    activeAttachChrome = null
    activeRequestOpenSidePanel = null
    activeHasExtensionPeer = null
    activeOnShellClosed = null
    overlaySttSessionId = ""
    overlayMeetingId = ""
    overlayContinuousCapture = null
    meetingHttpBegin.reset()
    overlayLaunchGraceMs = OVERLAY_LAUNCH_GRACE_MS_DEFAULT
    overlaySseReconnectGraceMs = OVERLAY_SSE_RECONNECT_GRACE_MS_DEFAULT
    overlayCloseRequested = false
    overlayShellPid = 0
    clearOverlayShellCloseTimer()
  }
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  port: number,
  token: string,
): Promise<void> {
  let pathOnly = "/"
  let query = new Map<string, string>()
  try {
    const raw = req.url || "/"
    const qIdx = raw.indexOf("?")
    pathOnly = (qIdx < 0 ? raw : raw.slice(0, qIdx)) || "/"
    query = qIdx < 0 ? new Map<string, string>() : parseQuery(raw.slice(qIdx + 1))
    if (query.has("token")) {
      forbidden(res, "query token is not allowed")
      return
    }
    const isDoc = (pathOnly === "/" || pathOnly === "/summoner") && req.method === "GET"
    const isOptions = req.method === "OPTIONS"
    // CORS preflight has no cookies; the POST/PATCH/DELETE still needs the session.
    if (!isDoc && !isOptions && !tokenOk(req, token)) {
      forbidden(res, "missing or invalid session token")
      return
    }
  } catch {
    forbidden(res, "missing or invalid session token")
    return
  }
  if (!hostOk(req, port)) {
    forbidden(res, `unexpected Host header "${req.headers.host || ""}"`)
    return
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": corsAllowOrigin(req, port),
      "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-CMspark-Overlay-Token",
      "Access-Control-Allow-Credentials": "true",
    })
    res.end()
    return
  }

  if (
    (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE") &&
    !originOk(req, port)
  ) {
    forbidden(res, `unexpected Origin header "${req.headers.origin || ""}"`)
    return
  }

  // Before any readBody await: the q1 operation cannot migrate to a replacement connection.
  const meetingObservation = activeMeetingPcmConnection?.() ?? null
  meetingHttpBegin.invalidateIfChanged(meetingObservation)
  try {
    if ((pathOnly === "/" || pathOnly === "/summoner") && req.method === "GET") {
      const nonce = crypto.randomBytes(16).toString("base64")
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Set-Cookie": `cmspark_overlay=${token}; HttpOnly; SameSite=Strict; Path=/`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy":
          `default-src 'none'; script-src 'nonce-${nonce}'; worker-src ${["127.0.0.1", "localhost"].flatMap(host => ["meeting-export-worker.js", "mediabunny-aac-encoder.worker.js"].map(name => `http://${host}:${port}/${name}`)).join(" ")}; style-src 'unsafe-inline'; img-src data:; media-src 'self'; connect-src 'self'`,
      })
      let cruise = "每次确认"
      try {
        cruise = currentOverlayCruiseChipLabel()
      } catch {
        cruise = "每次确认"
      }
      const html = SUMMONER_HTML.replace("<script>", `<script nonce="${nonce}">`)
        .replace("%%CRUISE_LABEL%%", escHtml(cruise))
        .replaceAll("%%OVERLAY_PLATFORM%%", process.platform)
        .replaceAll("%%OVERLAY_SESSION%%", token)
      res.end(html)
      return
    }

    if (pathOnly === "/api/health" && req.method === "GET") {
      jsonResponse(res, { status: "ok", uptime: process.uptime() })
      return
    }

    if ((pathOnly === "/meeting-mp4-export.js" || pathOnly === "/meeting-export-worker.js") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" })
      res.end(pathOnly === "/meeting-export-worker.js" ? MEETING_EXPORT_WORKER_JS : MEETING_MP4_JS)
      return
    }
    if ((pathOnly === "/mediabunny-aac-encoder.min.js" || pathOnly === "/mediabunny-aac-encoder.worker.js") && req.method === "GET") {
      const name = pathOnly.slice(1)
      const root = getAppRoot()
      const bundled = path.join(root, "assets", "meeting-export", name)
      const file = fs.existsSync(bundled) ? bundled : path.join(root, "node_modules", "@mediabunny", "aac-encoder", "dist", "bundles", name)
      const bytes = await fs.promises.readFile(file)
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; script-src 'wasm-unsafe-eval'" })
      res.end(bytes)
      return
    }

    // All API routes below share the Host/session-token gate above.
    if (pathOnly === "/api/browser-status" && req.method === "GET") {
      jsonResponse(res, { connected: activeHasExtensionPeer?.() === true })
      return
    }

    if (pathOnly === "/api/send-shortcut" && req.method === "GET") {
      // Backward-compatible route; the response is still only the narrow display projection.
      jsonResponse(res, projectSummonerConversationSettings(getConfig()))
      return
    }

    if (pathOnly === "/api/voice-settings" && req.method === "GET") {
      const voice = getConfig().voice
      const localModelId =
        voice?.localModelId === "small" ||
        voice?.localModelId === "medium" ||
        voice?.localModelId === "large-v3-turbo"
          ? voice.localModelId
          : "medium"
      const sttEngine = voice?.sttEngine === "local" ? "local" : voice?.sttEngine === "system" ? "system" : "browser"
      const beginCaptureId = query.get("capture_id")
      const contract = beginCaptureId !== undefined
        ? (await meetingHttpBegin.observe(beginCaptureId, () => activeMeetingPcmConnection?.() ?? null, async () => await activeObserveMeetingPcm?.() ?? null) ? 1 : null)
        : await activeObserveMeetingPcm?.()
      jsonResponse(res, { sttEngine, localModelId, lang: "zh-CN", ...(contract === 1 && activeMeetingPcmConnection?.() ? { meeting_pcm_contract: 1 } : {}) })
      return
    }

    if (pathOnly === "/api/events" && req.method === "GET") {
      if (sseClients.size >= MAX_SSE_CLIENTS) {
        jsonResponse(res, { type: "error", error: "too many listeners" }, 429)
        return
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      })
      res.write(":\n\n")
      const sseRole: SummonerSseRole = query.get("role") === "meeting" ? "meeting" : "chat"
      // A (re)connect cancels any pending deferred close.
      if (sseRole === "chat") {
        overlayCloseRequested = false
        clearChatLeaseReleaseTimer()
      }
      clearOverlayShellCloseTimer()
      sseClients.set(res, sseRole)
      req.on("close", () => {
        const closedRole = sseClients.get(res)
        sseClients.delete(res)
        if (sseClients.size !== 0) { onChatSseDropIfMeetingSurvives(closedRole); return }
        // Defer onShellClosed on size === 0 until reconnect grace expires.
        if (overlayLaunchInGrace()) {
          scheduleOnShellClosed(overlayLaunchAt + overlayLaunchGraceMs - Date.now())
          return
        }
        scheduleOnShellClosed(
          overlayCloseRequested ? OVERLAY_CLOSE_AFTER_REQUEST_MS : overlaySseReconnectGraceMs,
        )
      })
      return
    }

    if (pathOnly === "/api/threads" && req.method === "GET") {
      jsonResponse(res, await dispatchAllowed("thread.list", {}))
      return
    }

    const projectRoutes: Record<string, string> = { "/api/projects": req.method === "GET" ? "project.list" : "project.create",
      "/api/project/rename": "project.rename", "/api/project/archive": "project.archive",
      "/api/project/restore": "project.restore", "/api/thread/project": "thread.project.set" }
    if (projectRoutes[pathOnly]) {
      const type = projectRoutes[pathOnly]
      if (!(pathOnly === "/api/projects" && req.method === "GET") && req.method !== "POST") { jsonResponse(res, { type: "error", error: "method not allowed" }, 405); return }
      try {
        const body = type === "project.list" ? {} : JSON.parse(await readBody(req, 4096))
        jsonResponse(res, await dispatchAllowed(type, body))
      } catch { jsonResponse(res, { type: "project.error", error_code: "PROJECT_INVALID", error: "项目请求格式无效。" }, 400) }
      return
    }

    if (pathOnly === "/api/threads" && req.method === "POST") {
      jsonResponse(res, await dispatchAllowed("thread.create", {}))
      return
    }

    if (pathOnly === "/api/thread" && req.method === "GET") {
      jsonResponse(res, { type: "error", error: "use POST to select a thread" }, 405)
      return
    }

    if (pathOnly === "/api/thread" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const id = typeof body.thread_id === "string" ? body.thread_id : query.get("id") || ""
      if (!id) {
        jsonResponse(res, { type: "error", error: "id required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("thread.select", { thread_id: id }))
      return
    }

    if (pathOnly === "/api/thread" && req.method === "PATCH") {
      const id = query.get("id") || ""
      if (!id) {
        jsonResponse(res, { type: "error", error: "id required" }, 400)
        return
      }
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      let updates: Record<string, unknown>
      try { updates = summonerThreadMetadata(body) }
      catch (error) { jsonResponse(res, { type: "error", error: error instanceof Error ? error.message : "Invalid metadata" }, 400); return }
      jsonResponse(res, await dispatchAllowed("thread.update", { thread_id: id, updates }))
      return
    }

    if (pathOnly === "/api/thread" && req.method === "DELETE") {
      const id = query.get("id") || ""
      if (!id) {
        jsonResponse(res, { type: "error", error: "id required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("thread.delete", { thread_id: id, mode: "trash" }))
      return
    }

    if (pathOnly === "/api/packs" && req.method === "GET") {
      jsonResponse(res, await dispatchAllowed("pack.list", {}))
      return
    }

    if (pathOnly === "/api/mcp" && req.method === "GET") {
      jsonResponse(res, projectSummonerMcpList(await dispatchAllowed("mcp.list", {})))
      return
    }

    if (pathOnly === "/api/mcp/toggle") {
      jsonResponse(res, { type: "error", error: "请在侧栏操作", error_code: "SUMMONER_ACL" }, 404)
      return
    }

    if (pathOnly === "/api/skills" && req.method === "GET") {
      jsonResponse(res, await dispatchAllowed("skill.list", {}))
      return
    }

    // #230 overlay-acl：挂/摘技能是管理动作，只在可信侧栏做。浮窗保留只读列表，
    // 用户显式输入 /技能名 仍走正常诚实门（chat.create），不受这里影响。
    if (pathOnly === "/api/skills/toggle") {
      // #230 B4：拒绝可辨别，且把用户可读文本直接放进既有的 error 字段——
      // 旧缓存页面没有 api() 的按码映射，它渲染的就是 d.error。
      jsonResponse(res, { type: "error", error: "请在侧栏操作", error_code: "SUMMONER_ACL" }, 404)
      return
    }

    if (pathOnly === "/api/knowledge" && req.method === "GET") {
      jsonResponse(res, await dispatchAllowed("knowledge.list", {}))
      return
    }

    if (pathOnly === "/api/knowledge/active" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      const ids = Array.isArray(body.ids) ? body.ids : []
      if (!thread_id) {
        jsonResponse(res, { type: "error", error: "thread_id required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("knowledge.set_active", { thread_id, ids }))
      return
    }

    if (pathOnly === "/api/chat" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      const message = typeof body.message === "string" ? body.message : ""
      if (!thread_id || !message.trim()) {
        jsonResponse(res, { type: "error", error: "thread_id and message required" }, 400)
        return
      }
      const mode = body.mode === "steer" || body.mode === "enqueue" ? body.mode : "create"
      const submission = submissionFields(body.submission_id)
      if (mode === "steer") {
        jsonResponse(res, await dispatchAllowed("chat.steer", { thread_id, message, ...(submission.id && { id: submission.id, client_message_id: submission.id }) }))
        return
      }
      jsonResponse(
        res,
        await dispatchAllowed("chat.create", {
          thread_id,
          message,
          ...submission,
          ...(mode === "enqueue" ? { enqueue: true } : {}),
        }),
      )
      return
    }

    if (pathOnly === "/api/regenerate" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      const message_id = typeof body.message_id === "string" ? body.message_id : ""
      const message = typeof body.message === "string" ? body.message : ""
      if (!thread_id || !message_id || !message.trim()) {
        jsonResponse(res, { type: "error", error: "thread_id, message_id and message required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("chat.regenerate", { thread_id, message_id, message }))
      return
    }

    if (pathOnly === "/api/thread/fork" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      const message_id = typeof body.message_id === "string" ? body.message_id : ""
      if (!thread_id || !message_id) {
        jsonResponse(res, { type: "error", error: "thread_id and message_id required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("thread.fork", { thread_id, message_id }))
      return
    }

    if (pathOnly === "/api/files" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, FILE_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      if (!thread_id || !Array.isArray(body.files)) {
        jsonResponse(res, { type: "error", error: "thread_id and files required" }, 400)
        return
      }
      const payload: Record<string, unknown> = { thread_id, files: body.files, ...submissionFields(body.submission_id) }
      if (typeof body.message === "string" && body.message.trim()) payload.message = body.message
      jsonResponse(res, await dispatchAllowed("file.upload", payload))
      return
    }

    if (pathOnly === "/api/packs/apply" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const pack_id = typeof body.pack_id === "string" ? body.pack_id : ""
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      if (!pack_id || !thread_id) {
        jsonResponse(res, { type: "error", error: "pack_id and thread_id required" }, 400)
        return
      }
      jsonResponse(
        res,
        await dispatchAllowed("pack.apply", { pack_id, thread_id, user_gesture: true }),
      )
      return
    }

    if (pathOnly === "/api/lease/release" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      if (!thread_id) {
        jsonResponse(res, { type: "error", error: "thread_id required" }, 400)
        return
      }
      const released = await releaseOverlayLeaseCas(
        thread_id,
        (type, leaseBody) => dispatchAllowed(type, leaseBody),
        3,
        { alwaysRelease: true },
      )
      jsonResponse(
        res,
        released.ok && released.state
          ? { type: "composer.lease", ...released.state }
          : {
              type: "composer.lease.error",
              error: released.error_code ?? "LEASE_RELEASE_FAILED",
              error_code: released.error_code ?? "LEASE_RELEASE_FAILED",
            },
      )
      return
    }

    if (pathOnly === "/api/lease" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      if (!thread_id) {
        jsonResponse(res, { type: "error", error: "thread_id required" }, 400)
        return
      }
      const claimed = await claimOverlayLeaseCas(thread_id, (type, leaseBody) =>
        dispatchAllowed(type, leaseBody),
      )
      jsonResponse(
        res,
        claimed.ok && claimed.state
          ? {
              type: "composer.lease",
              ...claimed.state,
              ...(claimed.released_siblings ? { released_siblings: claimed.released_siblings } : {}),
            }
          : {
              type: "composer.lease.error",
              error: claimed.error_code ?? "LEASE_CLAIM_FAILED",
              error_code: claimed.error_code ?? "LEASE_CLAIM_FAILED",
            },
      )
      return
    }

    if (pathOnly === "/api/abort" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      const thread_id = typeof body.thread_id === "string" ? body.thread_id : ""
      if (!thread_id) {
        jsonResponse(res, { type: "error", error: "thread_id required" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("chat.abort", { thread_id }))
      return
    }

    if (pathOnly === "/api/attach" && req.method === "POST") {
      let foreground = false
      try {
        const raw = await readBody(req, JSON_BODY_MAX)
        if (raw.trim()) {
          const parsed = JSON.parse(raw) as { foreground?: unknown }
          foreground = parsed.foreground === true
        }
      } catch {
        foreground = false
      }
      const attach = activeAttachChrome ?? defaultAttachChrome
      const message = attach({ foreground })
      jsonResponse(res, { type: "ok", message })
      return
    }

    if (pathOnly === "/api/meeting/open-workbench" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      if (!isSafeMeetingId(body?.id)) { jsonResponse(res, { error: "会议编号无效" }, 400); return }
      const result = activeHasExtensionPeer?.() && await activeRequestOpenSidePanel?.(body.id)
      if (!result || !result.meetingOpened) {
        jsonResponse(res, { error: "请连接浏览器扩展后打开会议工作台" }, 503); return
      }
      jsonResponse(res, { type: "ok" }); return
    }
    if (pathOnly === "/api/operate" && req.method === "POST") {
      const attach = activeAttachChrome ?? defaultAttachChrome
      const message = attach({ foreground: true })
      const fail = () => {
        jsonResponse(
          res,
          { type: "error", error: "请点工具栏 C", error_code: "OPERATE_SIDEPANEL_UNAVAILABLE", attach: message },
          503,
        )
      }
      if (!activeRequestOpenSidePanel || !activeHasExtensionPeer || !activeHasExtensionPeer()) {
        fail()
        return
      }
      try {
        const r = await activeRequestOpenSidePanel()
        if (r && r.error_code) {
          fail()
          return
        }
      } catch {
        fail()
        return
      }
      await dispatchAllowed("composer.lease.release_overlay", { keep_running: true }).catch(() => {})
      jsonResponse(res, { type: "ok", message })
      return
    }

    if (pathOnly === "/api/stt/start" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply: any = await dispatchMeetingPcmHttp("voice.stt.start", body, meetingObservation)
        if (reply?.type === "voice.stt.partial" && reply.status === "receiving" && reply.capture_id === body.sessionId) meetingHttpBegin.receiving(body.sessionId, meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
      const cfgModel = getConfig().voice?.localModelId
      const modelId =
        body.modelId === "small" || body.modelId === "medium" || body.modelId === "large-v3-turbo"
          ? body.modelId
          : cfgModel === "small" || cfgModel === "medium" || cfgModel === "large-v3-turbo"
            ? cfgModel
            : "medium"
      const payload: Record<string, unknown> = {
        v: 1,
        sessionId,
        modelId,
        format: "pcm_s16le",
        sampleRate: 16000,
        channels: 1,
        privacy_ack_v2: true,
      }
      // Engine is read from trusted configuration, never promoted by a page claim.
      if (getConfig().voice?.sttEngine === "system") payload.engine = "system"
      if (typeof body.lang === "string" && body.lang.trim()) {
        payload.lang = body.lang
      } else {
        payload.lang = "zh"
      }
      if (typeof body.maxMs === "number" && Number.isFinite(body.maxMs)) payload.maxMs = body.maxMs
      const started = await dispatchAllowed("voice.stt.start", payload)
      jsonResponse(res, started)
      if (!overlayDispatchFailed(started) && sessionId) overlaySttSessionId = sessionId
      return
    }

    if (pathOnly === "/api/stt/chunk" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, STT_CHUNK_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply = await dispatchMeetingPcmHttp("voice.stt.chunk", body, meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
      const seq = Number.isInteger(body.seq) ? body.seq : 0
      const data = typeof body.data === "string" ? body.data : ""
      jsonResponse(
        res,
        await dispatchAllowed("voice.stt.chunk", { v: 1, sessionId, seq, data }),
      )
      return
    }

    if (pathOnly === "/api/stt/end" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply = await dispatchMeetingPcmHttp("voice.stt.end", body, meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
      const totalSeq = Number.isInteger(body.totalSeq) ? body.totalSeq : 0
      jsonResponse(res, await dispatchAllowed("voice.stt.end", { v: 1, sessionId, totalSeq }))
      if (sessionId && overlaySttSessionId === sessionId) overlaySttSessionId = ""
      return
    }

    if (pathOnly === "/api/stt/abort" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply = await dispatchMeetingPcmHttp("voice.stt.abort", body, meetingObservation)
        // An abort before the first audio block can finish via HTTP alone.
        releaseFinishedOverlayCapture(projectCaptureStatus(reply), meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
      jsonResponse(res, await dispatchAllowed("voice.stt.abort", { v: 1, sessionId }))
      if (sessionId && overlaySttSessionId === sessionId) overlaySttSessionId = ""
      return
    }

    if (pathOnly === "/api/stt/partial" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply = await dispatchMeetingPcmHttp("voice.stt.partial_request", body, meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : ""
      jsonResponse(
        res,
        await dispatchAllowed("voice.stt.partial_request", { v: 1, sessionId }),
      )
      return
    }

    if (pathOnly === "/api/meeting/video" && req.method === "POST") {
      await meetingVideoUpload.handle(req, res, query, overlayContinuousCapture?.video ? overlayContinuousCapture : null)
      return
    }
    if (pathOnly === "/api/meeting/recordings" && (req.method === "GET" || req.method === "HEAD")) {
      serveMeetingRecordings(req, res, query)
      return
    }
    if ((pathOnly === "/api/meeting/live" || pathOnly === "/api/meeting/material") && req.method === "POST") {
      const type = pathOnly.endsWith("/live") ? "meeting.live" : "meeting.material"
      const body = JSON.parse(await readBody(req, type === "meeting.live" ? JSON_BODY_MAX : 10 * 1024 * 1024))
      const frame = { ...body, v: 1, type }
      if (!validMeetingLiveMessage(frame)) { jsonResponse(res, { type: "meeting.error", message: "会议请求无效" }, 400); return }
      jsonResponse(res, await dispatchAllowed(type, frame))
      return
    }
    if (pathOnly === "/api/meeting/reference/import" && req.method === "POST") {
      // 7MiB binary + base64 envelope stays below the existing 10MiB WS limit.
      const body = JSON.parse(await readBody(req, 10 * 1024 * 1024))
      const file = body.file
      jsonResponse(res, await dispatchAllowed("meeting.import_reference", { v: 1, file: file && {
        name: file.name, type: file.type, content: file.content,
      } }))
      return
    }
    if (pathOnly === "/api/meeting/reference" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, 1024 * 1024))
      jsonResponse(res, await dispatchAllowed("meeting.set_reference", {
        v: 1, id: typeof body.id === "string" ? body.id : "",
        reference_notes: body.reference_notes, reference_name: body.reference_name,
        // Only the fields sent are written; the page sets this for a field-level save.
        ...(body.reference_partial === true ? { reference_partial: true } : {}),
      }))
      return
    }
    if (pathOnly === "/api/meeting/create" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX))
      jsonResponse(res, await dispatchAllowed("meeting.create", {
        v: 1, title: typeof body.title === "string" ? body.title : undefined,
      }))
      return
    }

    if (pathOnly === "/api/meeting/start" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const binding = meetingHttpBegin.binding(body.capture_id, meetingObservation, activeMeetingPcmConnection?.() ?? null)
        if (!binding) { jsonResponse(res, { type: "error", code: "contract_unavailable", error: "连续开始观测已失效，请重新显式开始" }); return }
        const { save_video, ...start } = body
        const video = save_video === true && start.save_recording === true
        const reply: any = await dispatchMeetingPcmHttp("meeting.start", start, binding)
        if (reply?.type === "meeting.started" && reply.continuous_capture?.capture_id === body.capture_id && reply.meeting?.id === (body.meeting_id ?? body.id)) {
          meetingHttpBegin.accepted(body.capture_id, binding)
          overlayContinuousCapture = { video, localAsr: start.live_asr === "local", meetingId: reply.meeting.id,
            captureId: String(body.capture_id), epoch: reply.continuous_capture.capture_epoch, observation: binding }
        } else if (["error", "meeting.error", "voice.stt.error"].includes(reply?.type)) meetingHttpBegin.terminal(body.capture_id, binding)
        jsonResponse(res, reply)
        return
      }
      const payload: Record<string, unknown> = {
        v: 1,
        privacy_ack_v1: true,
        audio_retained: false,
      }
      if (typeof body.title === "string") payload.title = body.title
      if (typeof body.thread_id === "string") payload.thread_id = body.thread_id
      if (typeof body.id === "string" && body.id.trim()) payload.id = body.id.trim()
      const started = await dispatchAllowed("meeting.start", payload)
      jsonResponse(res, started)
      if (!overlayDispatchFailed(started)) {
        const fallback = typeof payload.id === "string" ? payload.id : ""
        overlayMeetingId = readMeetingIdFromDispatch(started, fallback)
      }
      return
    }

    if (pathOnly === "/api/meeting/end" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      if (body.queue_contract !== undefined || body.capture_epoch !== undefined || body.capture_id !== undefined) {
        const reply = await dispatchMeetingPcmHttp("meeting.end", body, meetingObservation)
        jsonResponse(res, reply)
        return
      }
      const id = typeof body.id === "string" ? body.id : ""
      jsonResponse(res, await dispatchAllowed("meeting.end", { v: 1, id }))
      if (id && overlayMeetingId === id) overlayMeetingId = ""
      return
    }

    if (pathOnly === "/api/meeting/append" && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      const id = typeof body.id === "string" ? body.id : ""
      const text = typeof body.text === "string" ? body.text : ""
      jsonResponse(
        res,
        await dispatchAllowed("meeting.append_transcript", {
          v: 1, id, text, source: "stt",
          ...(body.segment_id !== undefined ? { segment_id: body.segment_id } : {}),
        }),
      )
      return
    }

    if ((pathOnly === "/api/meeting/minutes" || pathOnly === "/api/meeting/minutes/prepare") && req.method === "POST") {
      const body = JSON.parse(await readBody(req, JSON_BODY_MAX)) as Record<string, unknown>
      const id = typeof body.id === "string" ? body.id : ""
      if (body.privacy_ack_v1 !== true) {
        jsonResponse(res, { type: "meeting.error", v: 1, code: "need_privacy_ack", message: "请先阅读并确认会议说明" }, 400)
        return
      }
      if (pathOnly === "/api/meeting/minutes/prepare") {
        jsonResponse(res, await dispatchAllowed("meeting.prepare_minutes", { v: 1, id,
          ...(body.expected_revision !== undefined ? { expected_revision: body.expected_revision } : {}),
          ...(body.include_visual !== undefined ? { include_visual: body.include_visual } : {}) }))
        return
      }
      if (typeof body.consent_token !== "string" || body.consent_token.length !== 36) {
        jsonResponse(res, { type: "meeting.error", v: 1, code: "minutes_consent_required", message: "请确认本次纪要的材料和模型端点" }, 400)
        return
      }
      jsonResponse(res, await dispatchAllowed("meeting.generate_minutes", { v: 1, id, consent_token: body.consent_token,
        ...(body.expected_revision !== undefined ? { expected_revision: body.expected_revision } : {}),
        ...(body.include_visual !== undefined ? { include_visual: body.include_visual } : {}),
        ...(body.selected_confirmed !== undefined ? { selected_confirmed: body.selected_confirmed } : {}),
        ...(body.visual_frames_confirmed !== undefined ? { visual_frames_confirmed: body.visual_frames_confirmed } : {}) }))
      return
    }

    if (pathOnly === "/api/meetings" && req.method === "GET") {
      jsonResponse(res, await dispatchAllowed("meeting.list", { v: 1 }))
      return
    }

    if (pathOnly === "/api/meeting" && req.method === "GET") {
      const raw = req.url || ""
      const qIdx = raw.indexOf("?")
      const query = qIdx >= 0 ? parseQuery(raw.slice(qIdx + 1)) : new Map<string, string>()
      const id = query.get("id") || ""
      jsonResponse(res, await dispatchAllowed("meeting.get", { v: 1, id }))
      return
    }

    res.writeHead(404)
    res.end("Not found")
  } catch (e: any) {
    const status = typeof e?.status === "number" ? e.status : 500
    jsonResponse(res, { type: "error", error: e?.message || String(e) }, status)
  }
}

const SUMMONER_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CMspark 快速对话</title>
<style>
:root{
  --paper:#fff;--canvas:#f7f7f5;--rail-bg:#f7f7f5;--text:#171717;--secondary:#525252;
  --faint:#666666;--line:rgba(23,23,23,.08);--indigo:#4f46e5;--indigo-soft:#eef2ff;
  --radius:20px;--radius-sm:10px;--rail:52px;--list:216px;
  --focus:0 0 0 2px #fff,0 0 0 4px var(--indigo);
  --shadow:0 1px 0 var(--line),0 18px 40px rgba(23,23,23,.10);
}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;width:100%;overflow:hidden}
body{
  font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei UI","PingFang SC","Noto Sans SC",sans-serif;
  color:var(--text);background:var(--paper);
}
.hud{height:100%;display:flex;flex-direction:column;background:var(--paper);overflow:hidden;position:relative}
.body{display:none;flex:1;min-height:0;border-bottom:1px solid var(--line);overflow:hidden}
.hud.expanded .body{display:flex;flex-direction:column}
.rail{
  background:var(--rail-bg);border-right:1px solid var(--line);
  display:none;flex-direction:column;align-items:center;padding:10px 0;gap:4px;overflow:hidden;flex-shrink:0
}
.rail-btn{
  width:44px;height:44px;border:0;background:transparent;border-radius:var(--radius-sm);
  color:var(--secondary);cursor:pointer;display:grid;place-items:center;
}
.rail-btn svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.rail-btn:hover{background:var(--canvas);color:var(--text)}
.rail-btn[aria-current="true"]{background:var(--indigo-soft);color:var(--indigo)}
.rail-btn:focus-visible{outline:none;box-shadow:var(--focus)}
.rail-btn[hidden]{display:none}
.list{border-right:1px solid var(--line);display:none;flex-direction:column;min-width:0;background:var(--paper);overflow:hidden}
.rail,.list{display:none}
.list-scroll{overflow-y:auto;overflow-x:hidden;flex:1;padding:0 6px 10px}
.item,.row{
  display:block;width:100%;text-align:left;border:0;background:transparent;border-radius:10px;
  padding:10px;cursor:pointer;min-height:44px;font:inherit;color:var(--text);
}
.item:hover,.row:hover{background:var(--canvas)}
.item.active,.row[aria-current="true"],.item.active{background:var(--indigo-soft);color:var(--indigo)}
.item:focus-visible,.row:focus-visible{outline:none;box-shadow:var(--focus)}
.item.muted,.row.muted{opacity:.45;cursor:not-allowed}
.row strong,.item strong{display:block;font-weight:500;font-size:13px}
.row small,.item small{display:block;margin-top:2px;font-size:11px;color:var(--faint)}
.trow{display:flex;align-items:stretch;gap:2px}
.trow .item{flex:1;min-width:0}
.icon-mini{
  flex:none;width:36px;height:44px;border:0;background:transparent;color:var(--faint);cursor:pointer;
  border-radius:8px;display:grid;place-items:center;
}
.icon-mini svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.icon-mini:hover{background:var(--canvas);color:var(--text)}
.main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;background:var(--paper);overflow:hidden}
.brand{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px 4px;font-size:14px;font-weight:600;flex-shrink:0}
.brand-id{display:flex;align-items:center;gap:8px;min-width:0}
.brand-actions{display:flex;gap:4px;flex:none}
.brand-actions button{
  min-height:36px;padding:6px 10px;border:0;background:var(--canvas);border-radius:8px;
  font:12px inherit;cursor:pointer;color:var(--text);
}
.cruise-chip{
  max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  background:var(--indigo-soft)!important;color:var(--indigo)!important;font-weight:600;
}
.list-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 14px 8px;font-size:11px;font-weight:600;letter-spacing:.06em;color:var(--faint)}
.list-head button{min-height:36px;padding:6px 10px;border:0;background:var(--canvas);border-radius:8px;font:12px inherit;cursor:pointer;color:var(--text);letter-spacing:0;font-weight:500}
.hud.history .list{
  display:flex!important;position:absolute;inset:0;z-index:5;border-right:0;width:auto;background:var(--paper);
}
.meeting-desk{
  position:absolute;inset:0;z-index:7;margin:0;
  display:flex;flex-direction:column;background:var(--paper);color:var(--text);
}
#meetingRecordings{margin:4px 12px 8px;flex-shrink:0}
#meetingRecordings h3{font-size:13px;margin:8px 0}
#meetingRecordings details{padding:6px 0;border-bottom:1px solid var(--line);font-size:12px}
#meetingRecordings summary{cursor:pointer}
#meetingRecordings audio,#meetingRecordings video{display:block;width:100%;max-height:260px;margin:8px 0}
#meetingRecordings button,#meetingRecordings a{color:var(--indigo);background:transparent;border:0;cursor:pointer;font:inherit}
#meetingReferenceNotes{box-sizing:border-box;width:100%;min-height:84px;resize:vertical;border:1px solid var(--line);border-radius:6px;padding:8px;font:inherit}
#meetingAssistant{margin:8px 12px;font-size:13px;flex-shrink:0}#meetingAssistant p:empty{display:none}
#meetingReferenceSection,#meetingOriginal,#meetingEvidence{margin:8px 12px 0;font-size:12px;line-height:1.5;overflow-wrap:anywhere;flex-shrink:0}
#meetingEvidence pre,#meetingOriginal pre{white-space:pre-wrap;font:inherit}
#meetingWorkflowStatus{padding:6px 12px;font-size:12px;color:var(--text);white-space:pre-wrap;flex-shrink:0}
.meeting-desk{overflow-y:auto}
.meeting-tools{flex-wrap:wrap;flex-shrink:0}
.meeting-desk[hidden]{display:none!important;pointer-events:none!important}
.meeting-head{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:10px 12px 8px;border-bottom:1px solid var(--line);flex-shrink:0;
}
.meeting-head strong{font-size:14px;font-weight:600}
.meeting-back{
  min-height:32px;padding:4px 10px;border:0;background:transparent;border-radius:8px;
  font:12px inherit;cursor:pointer;color:var(--faint);
}
.meeting-back:hover{background:var(--canvas);color:var(--text)}
.meeting-back:focus-visible{outline:none;box-shadow:var(--focus)}
.meeting-status{
  display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  padding:8px 12px 0;font-size:12px;color:var(--faint);
}
.meeting-dot{width:8px;height:8px;border-radius:50%;background:#d4d4d4;flex:none}
.meeting-desk.recording .meeting-dot{
  background:#dc2626;box-shadow:0 0 0 0 rgba(220,38,38,.4);
  animation:recPulse 1.4s ease-out infinite;
}
@keyframes recPulse{
  0%{box-shadow:0 0 0 0 rgba(220,38,38,.4)}
  70%{box-shadow:0 0 0 8px rgba(220,38,38,0)}
  100%{box-shadow:0 0 0 0 rgba(220,38,38,0)}
}
.meeting-live{
  flex:1 0 140px;min-height:140px;overflow:auto;margin:8px 12px 0;
  padding:10px 12px;background:var(--canvas);border-radius:12px;font-size:13px;line-height:1.5;
}
.meeting-live p{margin:0 0 8px}
.meeting-live .empty-live{
  color:var(--faint);font-size:12.5px;line-height:1.45;padding:22px 8px;text-align:center;
}
.meeting-partial{
  min-height:1.4em;font-size:13px;color:var(--indigo);padding:4px 16px 6px;font-style:italic;
  max-height:4.2em;overflow:auto;
}
.meeting-live .spk{display:inline;font-weight:600;color:var(--indigo);margin-right:4px}
.meeting-tools{
  display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 12px 0;
}
.meeting-tools button,.meeting-tools select,#meetingReferenceSave{
  min-height:28px;padding:3px 8px;border-radius:8px;border:0;cursor:pointer;font:11px inherit;
  background:var(--canvas);color:var(--text);
}
.meeting-diarize-hint{font-size:11px;color:var(--faint);line-height:1.4}
.meeting-tools button:focus-visible,.meeting-tools select:focus-visible{outline:none;box-shadow:var(--focus)}
.meeting-hist{
  position:absolute;left:12px;right:12px;top:72px;bottom:72px;z-index:8;
  background:var(--paper);border:1px solid var(--line);border-radius:12px;
  overflow:auto;padding:6px;box-shadow:var(--shadow);
}
.meeting-hist[hidden]{display:none!important}
.meeting-hist button{
  display:block;width:100%;text-align:left;border:0;background:transparent;
  padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit;color:var(--text);
}
.meeting-hist button:hover,.meeting-hist button.active{background:var(--indigo-soft);color:var(--indigo)}
.meeting-hist button small{display:block;margin-top:2px;font-size:11px;color:var(--faint)}
.meeting-hist-empty{padding:18px 10px;text-align:center;color:var(--faint);font-size:12.5px}
.meeting-minutes{
  flex:0 0 auto;min-height:100px;max-height:40vh;overflow:auto;margin:0 12px 8px;
  padding:8px 10px;background:var(--canvas);border-radius:12px;
}
.meeting-minutes[hidden]{display:none!important}
.meeting-actions{
  display:flex;flex-wrap:wrap;flex-shrink:0;gap:8px;padding:8px 12px 12px;
  border-top:1px solid var(--line);
  position:sticky;bottom:0;z-index:5;background:var(--paper);
}
#meetingCancel{color:#b91c1c}
.meeting-actions button{
  min-height:36px;padding:6px 12px;border-radius:8px;border:0;cursor:pointer;font:inherit;
  background:var(--canvas);color:var(--text);
}
.meeting-actions button:focus-visible{outline:none;box-shadow:var(--focus)}
.meeting-actions button:disabled{opacity:.45;cursor:not-allowed}
#meetingRec{background:var(--indigo);color:#fff;font-weight:500;flex:1}
#meetingMaterials,#meetingProgress{margin:8px 12px;color:var(--secondary);font-size:12px;flex-shrink:0}
#meetingMaterials>summary,#meetingProgress>summary{cursor:pointer;padding:4px 0}
#meetingMaterials .meeting-tools,#meetingMaterials #meetingReferenceSection{margin-inline:0;padding-inline:0}
.meeting-desk.recording .meeting-tools,.meeting-desk.recording #meetingMaterials,.meeting-desk.recording #meetingOriginal{display:none}
.meeting-desk .meeting-live{background:var(--paper);border-top:1px solid var(--line);border-radius:0}
.meeting-live .empty-live{text-align:left;color:var(--faint)}
#meetingViews{display:flex;gap:16px;padding:0 14px;border-bottom:1px solid var(--line)}
#meetingChapters[hidden],#meetingChapterTab[hidden]{display:none}
#meetingChapters{margin:8px 14px}
#meetingChapters button{display:block;text-align:left;width:100%;border:0;border-bottom:1px solid var(--line);padding:12px 4px;background:transparent;font:inherit;color:var(--text);cursor:pointer}
#meetingMinutes button[data-turn]{border:0;border-radius:4px;background:var(--indigo-soft);color:var(--indigo);cursor:pointer}
.meeting-live p:focus{outline:2px solid var(--indigo);outline-offset:2px}
#meetingViews[hidden],.read-chapters #meetingLive,.read-minutes #meetingLive,.meeting-desk:not(.read-minutes) #meetingMinutes{display:none}
#meetingViews button{border:0;border-bottom:2px solid transparent;padding:8px 0;background:transparent;color:var(--faint);font:inherit;cursor:pointer}
#meetingViews button[aria-pressed="true"]{border-color:var(--accent);color:var(--text);font-weight:600}
.meeting-minutes header{padding:16px;background:var(--tint);border-radius:10px}
.meeting-minutes header h2{margin:0;font:700 24px/1.45 system-ui,sans-serif}
.meeting-minutes time{font-size:12px;color:var(--faint)}
.meeting-live p small{display:block;margin-bottom:4px;color:var(--faint);font-variant-numeric:tabular-nums}
.meeting-live p{font-size:15px;line-height:1.7;overflow-wrap:anywhere}
.meeting-desk .meeting-minutes{max-height:none;background:var(--paper);padding:16px;line-height:1.75;overflow-wrap:anywhere}
.meeting-minutes h3{padding-top:12px;border-top:1px solid var(--line)}
.meeting-desk.recording #meetingRec{background:#dc2626;color:#fff}
#meetingMinutesBtn{background:var(--indigo-soft);color:var(--indigo)}
.log{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:20px 22px;display:flex;flex-direction:column;gap:16px}
.msg{max-width:46rem;font-size:14px;line-height:1.7;word-break:break-word}
.msg.user{align-self:flex-end;background:var(--canvas);padding:8px 12px;border-radius:12px 12px 4px 12px;white-space:pre-wrap}
.msg.assistant{align-self:flex-start;color:var(--text);white-space:normal}
.msg.assistant p{margin:0 0 8px}
.msg.assistant p:last-child{margin:0}
.msg.assistant h1,.msg.assistant h2,.msg.assistant h3{font-size:15px;font-weight:600;margin:10px 0 6px}
.msg.assistant ul,.msg.assistant ol{margin:6px 0 6px 1.2em}
.msg.assistant a{color:var(--indigo)}
.msg.assistant pre{background:var(--canvas);padding:8px 10px;border-radius:8px;overflow:auto;font-size:12.5px;line-height:1.45}
.msg.assistant .codeblock{position:relative}
.msg.assistant .copy-code{position:absolute;top:6px;right:6px;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:var(--text);font:inherit;font-size:11px;padding:2px 8px;cursor:pointer}
.msg.assistant .copy-code:hover{background:var(--canvas)}
body.mini-host #meetingOpen,body.mini-host #meetingStart,body.mini-host #cruiseChip,body.mini-host .rail{display:none}
.msg.assistant code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.msg.assistant :not(pre)>code{background:var(--canvas);padding:1px 4px;border-radius:4px}
.msg.assistant blockquote{margin:6px 0;padding:0 0 0 10px;border-left:3px solid var(--line);color:var(--secondary)}

.msg.assistant.streaming::after{content:"▍";color:var(--indigo);animation:streamBlink 1s steps(2) infinite}
@keyframes streamBlink{
  0%,50%{opacity:1}
  51%,100%{opacity:0}
}
.empty{margin:auto;color:var(--secondary);font-size:14px;line-height:1.6;text-align:center;display:flex;flex-direction:column;align-items:center}
.empty strong{display:block;font-size:22px;font-weight:600;color:var(--text);margin-bottom:8px;letter-spacing:-.03em}
.composer{display:flex;flex-direction:column;gap:6px;padding:10px 12px 8px;background:var(--paper);flex-shrink:0;position:relative;z-index:2}
.composer-row{display:flex;align-items:center;gap:6px;min-width:0}
.icon-btn{
  width:44px;height:44px;border:0;background:transparent;border-radius:var(--radius-sm);
  cursor:pointer;color:var(--text);display:grid;place-items:center;flex:none;
}
.icon-btn svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.icon-btn:hover{background:var(--canvas)}
.icon-btn:focus-visible{outline:none;box-shadow:var(--focus)}
.icon-btn:disabled{opacity:.35;cursor:not-allowed}
.field{
  flex:1;display:flex;align-items:flex-end;gap:4px;min-height:48px;padding:4px 8px 4px 14px;
  background:var(--paper);border:1px solid var(--line);border-radius:20px;min-width:0;overflow:hidden;
}
.field:focus-within{box-shadow:inset 0 0 0 1.5px rgba(79,70,229,.45);background:var(--paper)}
.field textarea{
  flex:1;min-width:0;width:100%;border:0;background:transparent;outline:none;resize:none;min-height:36px;max-height:120px;
  font:15px/1.35 inherit;color:var(--text);padding:8px 0;
}
.field .icon-btn{position:relative;z-index:1}
.field textarea::placeholder{color:var(--faint)}
.ghosts{display:flex;gap:4px;padding:0 12px 4px}
.ghost{
  border:0;background:transparent;color:var(--faint);font:11px inherit;padding:6px 8px;border-radius:8px;cursor:pointer;min-height:32px;
}
.ghost:hover{background:var(--canvas);color:var(--text)}
.hint{display:none;padding:0 16px 10px;font-size:11px;color:var(--faint);line-height:1.4}
#chev{display:none}
#settings{display:none}
#newThreadBar{display:none}
.status:empty{display:none}
.status{margin:0 12px 8px;padding:8px 10px;font-size:12px;color:#92400e;background:#fffbeb;border-radius:8px}
.cta-box{
  margin:0 12px 8px;padding:10px 12px;border-radius:12px;
  background:#fffbeb;border:1px solid #fde68a;color:#92400e;
}
.cta-box[hidden]{display:none}
.cta-box p{font-size:12.5px;line-height:1.45}
.cta-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.cta-actions button{
  min-height:36px;padding:6px 12px;border-radius:8px;border:0;cursor:pointer;font:inherit;
}
#attachSilent{background:var(--indigo);color:#fff}
#attachFront{background:var(--canvas);color:var(--text)}
#openConfirm{background:var(--indigo);color:#fff}
.cta-foot{font-size:11px;color:var(--faint)!important;line-height:1.4}
.privacy-sheet{
  position:absolute;inset:0;z-index:6;margin:0;padding:16px 18px 20px;
  overflow:auto;border-radius:0;
  background:#fffbeb;border:0;color:#92400e;
}
#meetingPrivacy{position:absolute;inset:12px;z-index:9;margin:0;overflow:auto;background:var(--paper)}
.privacy-sheet[hidden],.cta-box[hidden]{display:none!important;pointer-events:none!important}
.privacy-sheet[hidden]{display:none}
.privacy-sheet ol{margin:6px 0 8px;padding-left:1.3em;color:var(--text);font-size:12px;line-height:1.45}
.privacy-sheet .cta-actions button{background:var(--indigo);color:#fff}
.privacy-sheet p{font-size:12.5px;font-weight:600;color:var(--text)}
#meetingVoiceSection{margin-bottom:8px}
#meetingStart[aria-pressed="true"]{background:var(--indigo-soft);color:var(--indigo)}
#mic[aria-pressed="true"]{background:var(--indigo-soft);color:var(--indigo)}
.hud:not(.expanded) .ghosts{display:none}
.hud.expanded .ghosts{display:none}
.hud.expanded .hint{display:none}

/* #469 shared workspace craft; transport and capture ACL are unchanged. */
button:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--indigo);outline-offset:2px}
@media(min-width:760px){.log,.composer{width:100%;max-width:780px;margin-left:auto;margin-right:auto}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}

/* #471: same conversation hierarchy as the extension workspace. */
.brand{padding:12px 16px;border-bottom:1px solid var(--line);font-size:13px}
.brand-actions button{background:transparent}.brand-actions button:hover{background:var(--canvas)}
.cruise-chip{max-width:104px;font-weight:400;background:var(--canvas)!important;color:var(--secondary)!important}
.empty{max-width:360px;padding:24px 12px;gap:4px}.empty strong{font-size:22px;font-weight:500;letter-spacing:-.03em}
.msg.user{background:#f3f3f1;border:1px solid var(--line);border-radius:14px;padding:12px 16px}
.msg.assistant{padding:8px 0;line-height:1.75}
.log{gap:24px;padding:24px 20px}
.composer{padding:12px 16px 8px}.composer-row{width:100%}
.field{width:100%;display:flex;flex-direction:column;align-items:stretch;gap:6px;padding:10px 12px;border-radius:20px;box-shadow:0 1px 2px rgba(0,0,0,.03)}
.field textarea{box-sizing:border-box;flex:none;font-family:inherit;font-size:14px;line-height:1.6;padding:2px;min-height:42px}
.field:focus-within{box-shadow:0 0 0 2px rgba(79,70,229,.12);border-color:var(--indigo)}
.composer-actions{display:flex;align-items:center;gap:6px}.composer-actions .icon-btn{width:36px;height:36px;color:var(--secondary)}
#mic{margin-left:auto}#sendGo{border-radius:50%;background:#242424;color:#fff}
@media(max-width:380px){.brand{flex-wrap:wrap;gap:4px;padding:10px 12px}.brand-actions{margin-left:auto}.brand-actions button{padding:6px}.log{padding:16px}.composer{padding:8px 12px}.empty strong{font-size:20px}}

/* #477: a readable workspace; existing overlay privileges remain unchanged. */
#stopGo[hidden]{display:none}.thread-search{display:block;padding:8px 10px;font-size:12px;color:var(--secondary)}
.thread-search[hidden]{display:none}.thread-search input{display:block;width:100%;margin-top:6px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;background:var(--paper);color:var(--text)}
.resource-note{padding:10px;font-size:12px;line-height:1.6;color:var(--secondary)}
.resource-readonly{cursor:default}.resource-readonly:hover{background:transparent}
.rail{display:flex;align-items:stretch;gap:2px;padding:12px 8px;border:0;overflow:auto}
.rail-btn{display:flex;align-items:center;gap:10px;width:100%;height:36px;padding:0 10px;font:inherit;text-align:left;border-radius:8px}
.rail-btn svg{width:18px;height:18px;flex:none}.rail-btn[aria-current="true"]{background:#eaeae7;color:var(--text)}
.hud.expanded .body{flex-direction:row;border-bottom:0}
.list{display:flex;width:220px;flex:none;background:var(--rail-bg)}
.hud.history .list{position:static;inset:auto;width:220px;border-right:1px solid var(--line)}
.list-head{font-size:12px;letter-spacing:0;color:var(--secondary)}
.item.active{background:#eaeae7;color:var(--text)}.item strong{overflow-wrap:anywhere}.trow{flex-wrap:wrap}.trow .item{flex-basis:100%}.trow .icon-mini{height:32px;min-height:32px}
#historyClose{display:none}.log{padding:32px 28px}.empty{margin:auto;max-width:440px;line-height:1.8;color:var(--secondary)}
.empty strong{font-size:28px;color:var(--text);margin-bottom:8px}
@media(min-width:760px){.hud{background:var(--rail-bg)}.log{max-width:none;padding-left:max(24px,calc((100vw - 1000px)/2));padding-right:max(24px,calc((100vw - 1000px)/2))}.composer,.status,.cta-box{margin-left:220px;max-width:none;width:calc(100% - 220px)}.composer{padding-left:max(24px,calc((100vw - 1000px)/2));padding-right:max(24px,calc((100vw - 1000px)/2))}.cta-box,.status{width:calc(100% - 244px)}#historyOpen{display:none}}
@media(max-width:759px){.brand{flex-wrap:wrap}.brand-actions{flex-wrap:wrap;min-width:0}.hud.expanded .body{flex-direction:column}.list{display:none}.hud.history .list{display:flex;width:100%;max-height:36vh;min-height:0;border-right:0;border-bottom:1px solid var(--line)}.rail{flex-direction:row;flex-wrap:wrap;flex-shrink:0;padding:6px}.rail-btn{width:auto;height:32px;padding:0 8px;font-size:12px}.rail-btn svg{display:none}.list-head{padding:4px 12px}.list-scroll{min-height:0}#historyClose{display:block}.log{padding:20px}.empty strong{font-size:22px}}
@media(max-height:560px){.hud.history .list{max-height:28vh}.log{padding:12px}.empty{padding:8px}.empty strong{font-size:20px}.composer{padding-top:6px}}

.brand-id{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}.brand-actions{flex:none}
.workspace-tools{width:100%;min-width:0;flex:none;border-top:1px solid var(--line)}.workspace-tools[open]{max-height:24vh;overflow:auto}.workspace-tools summary{cursor:pointer;padding:10px;font-size:12px;color:var(--secondary)}.workspace-tools summary:focus-visible{outline:2px solid var(--indigo)}
.thread-search select{display:block;width:100%;margin-top:6px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--text);font:inherit}
.organization-hint{font-size:11px;line-height:1.6;margin:8px 0;color:var(--secondary)}
#threadOrganization[hidden],#threadMetadata[hidden]{display:none}
#projectOrganization[hidden]{display:none}.project-controls{display:flex;flex-direction:column;gap:8px;max-height:42dvh;overflow:auto;padding:8px 2px}.project-controls p{margin:0;overflow-wrap:anywhere}.project-controls label,.project-controls form{display:flex;flex-direction:column;gap:6px}.project-controls input,.project-controls select,.project-controls button{max-width:100%;box-sizing:border-box;min-height:32px;font:inherit}.project-controls [role=alert]{color:var(--red)}#projectOrganization summary{min-height:32px;cursor:pointer}
#threadMetadata{padding:12px 0;border-top:1px solid var(--line)}#threadMetadata label{display:block;margin-top:10px}
#metadataTitle{display:block;overflow-wrap:anywhere}.metadata-actions{display:flex;gap:8px}.metadata-actions button{min-height:32px;border:1px solid var(--line);border-radius:8px;padding:4px 10px;background:var(--paper);font:inherit;color:var(--text)}
#metadataError{color:#b91c1c;font-size:12px;overflow-wrap:anywhere}.thread-group-heading{font-size:12px;color:var(--secondary);padding:12px 10px 4px;overflow-wrap:anywhere}.trow .thread-classify{width:auto;min-width:40px;padding:0 6px;font:inherit;font-size:12px;color:var(--secondary)}
${QUICK_CHAT_CSS}
</style>
</head>
<body>
<div id="pinnedNotice" hidden><p>对话已在置顶窗口打开</p><button type="button" id="returnChat">回到此窗口</button></div>
<div class="hud expanded" id="hud">
  <div class="body">
    <aside class="list" aria-label="工作空间导航">
    <nav class="rail" id="secs" aria-label="工作空间">
      <button class="rail-btn" data-sec="threads" aria-current="true" type="button" title="对话" aria-label="对话">
        <svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h10M5 17h7"/></svg><span>对话</span>
      </button>

    </nav>

      <div class="list-head"><span id="secHead">历史会话</span><button type="button" id="historyClose">完成</button></div>
      <div class="list-scroll">
        <button class="item" id="newThread" type="button"><strong>新对话</strong><small>快捷提问</small></button>
        <label class="thread-search" id="threadSearchLabel">搜索对话<input id="threadSearch" type="search" placeholder="标题、标签或分组" autocomplete="off"></label>
        <div id="threadOrganization" class="thread-search">
          <label>查看方式<select id="threadView"><option value="recent">最近对话</option><option value="folders">手动分组</option><option value="tags">对话标签</option><option value="ai">AI 分组</option></select></label>
          <p class="organization-hint">在对话的「分类」中创建分组或添加标签。</p>
          <form id="threadMetadata" hidden aria-label="编辑对话分类">
            <strong id="metadataTitle">对话分类</strong>
            <label>人工标签<input id="metadataTags" placeholder="用逗号分隔" maxlength="820"></label>
            <label>手动分组<input id="metadataFolder" list="threadFolders" maxlength="40" placeholder="选择或输入新分组"></label>
            <datalist id="threadFolders"></datalist>
            <p class="organization-hint">留空可移出分组。人工分类不会被 AI 整理覆盖。</p>
            <p id="metadataError" role="alert"></p>
            <div class="metadata-actions"><button id="metadataCancel" type="button">取消</button><button id="metadataSave" type="submit">保存</button></div>
          </form>
        </div>
        <div id="threads"></div>
        ${SUMMONER_PROJECT_HTML}
        <div id="composeList"></div>
      </div>
      <details class="workspace-tools"><summary>资料与工具</summary>
      <button class="rail-btn" data-sec="packs" type="button" title="场景" aria-label="场景">
        <svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.4"/><rect x="13" y="4" width="7" height="7" rx="1.4"/><rect x="4" y="13" width="7" height="7" rx="1.4"/><rect x="13" y="13" width="7" height="7" rx="1.4"/></svg><span>场景</span>
      </button>
      <button class="rail-btn" data-sec="knowledge" type="button" title="知识" aria-label="知识">
        <svg viewBox="0 0 24 24"><path d="M5 5.5h9.2A2.3 2.3 0 0 1 16.5 7.8V19H7.4A2.4 2.4 0 0 1 5 16.6V5.5z"/><path d="M16.5 8h1.4A2.1 2.1 0 0 1 20 10.1V19h-3.5"/></svg><span>知识</span>
      </button>
      <button class="rail-btn" data-sec="skills" type="button" title="技能" aria-label="技能">
        <svg viewBox="0 0 24 24"><path d="M8 15.2 4.8 12 8 8.8M16 8.8 19.2 12 16 15.2M13.1 6.8 10.9 17.2"/></svg><span>技能</span>
      </button>
      <button class="rail-btn" data-sec="mcp" type="button" title="MCP" aria-label="MCP">
        <svg viewBox="0 0 24 24"><rect x="8" y="8" width="8" height="8" rx="1.2"/><path d="M12 4.6v3.2M12 16.2v3.2M4.6 12H8M16 12h3.4"/></svg><span>MCP</span>
      </button>
      <button class="rail-btn" data-sec="browser" type="button"><span>浏览器</span></button>
      </details>
    </aside>
    <section class="main">
      <div class="brand">
        <div class="brand-identity"><div class="brand-caption"><span class="wordmark">CMspark</span><span class="brand-id">快速对话</span></div></div>
        <span class="brand-actions">
          <button type="button" id="historyOpen" aria-expanded="false" title="历史对话" aria-label="历史对话">${chatIcon("history")}<span class="brand-label">历史</span></button>
          <button type="button" id="newChat" title="新对话" aria-label="新对话">${chatIcon("compose")}<span class="brand-label">新对话</span></button>
          <button type="button" id="windowMode">${chatIcon("resize")}<span id="sizeLabel" class="brand-label">展开</span></button>
          <button type="button" id="meetingOpen" title="会议记录" aria-label="会议记录">${chatIcon("notes")}</button>
          <button type="button" id="moreActions" aria-controls="quickActions" aria-expanded="false" title="更多" aria-label="更多">${chatIcon("more")}</button>
          <span id="quickActions" role="group" aria-label="更多操作" hidden>
            <button type="button" id="meetingStart" aria-pressed="false">${chatIcon("mic")}开始会议</button>
            <span class="menu-rule" aria-hidden="true"></span>
            <button type="button" id="operateOpen">${chatIcon("history")}打开浏览器侧栏</button>
            <button type="button" id="cruiseChip" class="cruise-chip" title="在侧栏调整执行档位">${chatIcon("controls")}<span>执行档位 · <span id="cruiseLabel">%%CRUISE_LABEL%%</span></span></button>
            <span class="menu-rule" aria-hidden="true"></span>
            <button type="button" id="pinChat" hidden>${chatIcon("pin")}<span id="pinLabel">置顶显示</span></button>
          </span>
        </span>
      </div>
      <h1 class="thread-heading" id="workspaceTitle">快速对话</h1>
      <div class="log" id="log" aria-label="对话记录">
        <div class="empty" id="empty">
          <strong>${CHAT_SHELL_TITLE_NONE}</strong>
          <div class="starters">
            <button type="button" data-prompt="请把下面的记录整理成待办，列出事项、负责人和截止时间。">${chatIcon("tasks")}整理待办</button>
            <button type="button" data-prompt="请提炼下面这段材料的要点。">${chatIcon("notes")}提炼要点</button>
          </div>
        </div>
      </div>
      <button type="button" id="jumpLatest" hidden>${chatIcon("down")}回到最新</button>
    </section>
  </div>
  <!-- Retained handler targets, excluded from the composer and accessibility tree. -->
  <div hidden>
      <button class="icon-btn" id="newThreadBar" type="button" title="新对话" aria-label="新对话">
        <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
      </button>
        <button class="icon-btn" id="chev" type="button" hidden aria-pressed="true" title="${SUMMONER_CHEVRON_COLLAPSE}" aria-label="${SUMMONER_CHEVRON_COLLAPSE}">
          <svg viewBox="0 0 24 24"><path d="M6 14l6-6 6 6"/></svg>
        </button>
        <button class="icon-btn" id="settings" type="button" hidden title="设置（快捷键等）" aria-label="设置">
          <svg viewBox="0 0 24 24"><path d="M12.2 2.2a.8.8 0 0 1 .8.8v2.6a.8.8 0 0 1-.8.8H11.8a.8.8 0 0 1-.8-.8V3a.8.8 0 0 1 .8-.8zm0 16a.8.8 0 0 1 .8.8v2.6a.8.8 0 0 1-.8.8H11.8a.8.8 0 0 1-.8-.8V19a.8.8 0 0 1 .8-.8zM19.1 7.4a.8.8 0 0 1 1.1 0l1.9 1.9a.8.8 0 0 1 0 1.1l-2.6 2.6a.8.8 0 0 1-1.1 0 .8.8 0 0 1 0-1.1l1.5-1.5-1.5-1.5a.8.8 0 0 1 0-1.1zM4.9 16.6a.8.8 0 0 1 0-1.1l2.6-2.6a.8.8 0 0 1 1.1 0 .8.8 0 0 1 0 1.1L7.1 15.5l1.5 1.5a.8.8 0 0 1 0 1.1l-1.9 1.9a.8.8 0 0 1-1.1 0zm0-9.2a.8.8 0 0 1 1.1 0l1.9 1.9a.8.8 0 0 1 0 1.1L7.3 13l2.6 2.6a.8.8 0 0 1-1.1 0l-1.9-1.9a.8.8 0 0 1 0-1.1l1.5-1.5-1.5-1.5a.8.8 0 0 1 0-1.1zm14.2 9.2a.8.8 0 0 1 0-1.1l-2.6-2.6a.8.8 0 0 1-1.1 0 .8.8 0 0 1 0 1.1l1.5 1.5-1.5 1.5a.8.8 0 0 1 0 1.1l1.9 1.9a.8.8 0 0 1 1.1 0z"/></svg>
        </button>
  </div>
  <div class="composer">
    <div class="composer-row">
      <input type="file" id="files" multiple hidden>
      <div class="field">
        <textarea id="text" rows="2" autofocus placeholder="问 CMspark…" aria-label="发送到当前对话"></textarea>
        <div id="fileSummary" hidden><span id="fileNames"></span><button type="button" id="clearFiles">移除附件</button></div>
        <div class="composer-actions">
      <button type="button" class="icon-btn" id="attachFile" title="添加附件" aria-label="添加附件">
        <svg viewBox="0 0 24 24"><path d="M8.2 12.8 14 7a2.8 2.8 0 0 1 4 4l-7.4 7.4a4 4 0 0 1-5.7-5.7l7.1-7.1"/></svg>
      </button>
        <div class="input-feedback"><div class="status" id="status" role="status"></div><span id="sendHint" aria-hidden="true">Enter 发送</span></div>
        <button class="icon-btn" id="mic" type="button" title="听写" aria-label="听写" aria-pressed="false">
          <svg viewBox="0 0 24 24"><rect x="9" y="4" width="6" height="10" rx="3"/><path d="M6.5 11a5.5 5.5 0 0 0 11 0M12 16.5V20"/></svg>
        </button>
        <button class="icon-btn" id="stopGo" type="button" hidden title="停止" aria-label="停止"><svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg></button>
        <button class="icon-btn" id="sendGo" type="button" title="发送" aria-label="发送">
          <svg viewBox="0 0 24 24"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>
        </button>
        </div>
      </div>
    </div>
    <div class="cta-box" id="ctaBox" hidden>
      <p id="ctaCopy">${SUMMONER_L0_CHROME_DOWN}</p>
      <div class="cta-actions">
        <button type="button" id="attachSilent" title="${SUMMONER_ATTACH_PRIMARY}" aria-label="${SUMMONER_ATTACH_PRIMARY}">${SUMMONER_ATTACH_PRIMARY}</button>
        <button type="button" id="attachFront" title="${SUMMONER_ATTACH_SECONDARY}" aria-label="${SUMMONER_ATTACH_SECONDARY}">${SUMMONER_ATTACH_SECONDARY}</button>
        <button type="button" id="openConfirm" hidden title="${SUMMONER_OPEN_CONFIRM}" aria-label="${SUMMONER_OPEN_CONFIRM}">${SUMMONER_OPEN_CONFIRM}</button>
      </div>
      <p class="cta-foot">${SUMMONER_ATTACH_FOOTNOTE}</p>
    </div>
    <div class="privacy-sheet" id="voicePrivacy" hidden>
      <p>本机听写</p>
      <ol>
        ${VOICE_PRIVACY_ACK_V2_CLAUSES.map((c) => `<li>${escHtml(c)}</li>`).join("\n        ")}
      </ol>
      <div class="cta-actions">
        <button type="button" id="voicePrivacyAck">我已了解</button>
      </div>
    </div>
  </div>
  <div class="ghosts">
    <button class="ghost" id="send" type="button">发送</button>
    <button class="ghost" id="steer" type="button">纠偏</button>
    <button class="ghost" id="queue" type="button">排队</button>
    <button class="ghost" id="stop" type="button">停止</button>
  </div>
    <div class="privacy-sheet" id="meetingPrivacy" hidden>
      <div id="meetingVoiceSection">
        <p>本机听写</p>
        <ol>
          ${VOICE_PRIVACY_ACK_V2_CLAUSES.map((c) => `<li>${escHtml(c)}</li>`).join("\n          ")}
        </ol>
      </div>
      <p>会议隐私说明</p>
      <ol>
        ${MEETING_PRIVACY_ACK_V1_CLAUSES.map((c) => `<li>${escHtml(c)}</li>`).join("\n        ")}
      </ol>
      <div class="cta-actions">
        <button type="button" id="meetingPrivacyAck">我已了解</button>
      </div>
    </div>
  <div class="meeting-desk" id="meetingDesk" hidden>
    <div class="meeting-head">
      <strong>会议记录</strong>
      <button type="button" class="meeting-back" id="meetingBack">返回对话</button>
    </div>
    <div class="meeting-status">
      <span class="meeting-dot" aria-hidden="true"></span>
      <span id="meetingHint">未录制</span>
      <span id="meetingVoiceMeta"></span>
      <span id="recordingScope" hidden></span>
      <label>保存 <select id="meetingRecordingMode"><option value="audio">录音（WAV）</option><option value="transcript">仅转写</option></select></label>
      <label id="meetingVideoSourceWrap" hidden>画面 <select id="meetingVideoSource"><option value="monitor">整个桌面（默认，系统选屏）</option><option value="window">指定窗口</option></select></label>
      <label>转写语言 <select id="meetingLanguage"></select></label>
    </div>
    <div class="meeting-tools">
      <button type="button" id="meetingNew">新会议</button>
      <button type="button" id="meetingRetry" hidden>重试保存 / 继续录制</button>
      <button type="button" id="meetingHistToggle" aria-pressed="false">历史会议</button>

    </div>
    <div class="meeting-hist" id="meetingHistList" hidden></div>
    <div id="meetingVideoSourceStatus" role="status" aria-live="polite" hidden></div>
    <button type="button" id="meetingChooseSource" hidden>选择会议画面</button>
    <section id="meetingRecordings" aria-label="本地录制文件" hidden></section>
    <details id="meetingMaterials"><summary>录音与参考材料</summary>
    <div class="meeting-tools">
      <button type="button" id="meetingAudioImport">导入录音</button>
      <input type="file" id="meetingAudioFile" accept="audio/*,.wav,.mp3,.m4a,.ogg,.webm" hidden>
      <button type="button" id="meetingReferenceImport">导入参考笔记</button>
      <input type="file" id="meetingReferenceFile" accept=".docx,.md,.txt" hidden>
    </div>
    <details id="meetingReferenceSection"><summary>参考笔记（Word / MD / TXT，最多 7 MiB）</summary>
      <div id="meetingReferenceName"></div>
      <textarea id="meetingReferenceNotes" aria-label="参考笔记" maxlength="100000" placeholder="独立保存参考笔记，用于核对术语；原始转写保留。"></textarea>
      <button type="button" id="meetingReferenceSave">保存参考笔记</button>
    </details>
    <small class="meeting-diarize-hint">说话人标注请在侧栏会议面板使用</small>
    </details>
    <div id="meetingWorkflowStatus" role="status" aria-live="polite"></div>
    <nav id="meetingViews" aria-label="会议内容" hidden>
      <button type="button" id="meetingTranscriptTab" aria-pressed="true">转写</button>
      <button type="button" id="meetingSummaryTab" aria-pressed="false">AI 纪要</button>
      <button type="button" id="meetingChapterTab" aria-pressed="false" hidden>章节</button>
    </nav>
    <div id="meetingChapters" hidden></div>
    <div class="meeting-live" id="meetingLive" role="log" aria-live="polite">
      <div class="empty-live" id="meetingEmpty">开始录制后，发言会按顺序显示在这里。</div>
    </div>
    <details id="meetingProgress" hidden><summary>转写进度</summary>
    <div class="meeting-partial" id="meetingQueue" role="status" aria-live="polite"></div>
    <div id="meetingSourceRange" role="status" aria-live="polite"></div>
    </details>
    <div id="meetingPartial"></div>
    <div class="meeting-minutes" id="meetingMinutes" hidden></div>
    <details id="meetingOriginal" hidden><summary>原始语音识别存档</summary><pre id="meetingOriginalText"></pre></details>
    <div id="meetingEvidence" hidden></div>
    <label title="取消勾选即为「仅转写生成」，不会读取或发送已保存的画面证据"><input type="checkbox" id="meetingIncludeVisual" checked> 生成时包含画面证据（更完整但更慢）</label>
    <section id="meetingAssistant" aria-label="实时纪要设置"></section>
    <div class="meeting-actions">
      <button type="button" id="meetingRec" aria-pressed="false">开始录制</button>
      <button type="button" id="meetingCancel" hidden title="立即停止采集并放弃尚未处理的音频；正常结束请用「结束录制」">紧急停止（放弃未处理音频）</button>
      <button type="button" id="meetingMinutesBtn" hidden>生成会议纪要</button>
    </div>
    <section class="privacy-sheet" id="meetingMinutesConfirm" aria-labelledby="meetingMinutesConfirmTitle" hidden>
      <strong id="meetingMinutesConfirmTitle">确认发送会议材料</strong>
      <p id="meetingMinutesDestination"></p>
      <p id="meetingMinutesMaterial"></p>
      <div class="cta-actions">
        <button type="button" id="meetingMinutesCancel">取消</button>
        <button type="button" id="meetingMinutesSend">确认并生成</button>
      </div>
    </section>
  </div>
</div>
<script>
try{
(function(){
  let document=window.document; // Follows the live controls when the user pins the window.
  const chatSurface=document.getElementById("hud");
  const opensInMeeting=location.hash==="#meeting";
  var wanted=(location.search.match(/[?&]thread=([^&]+)/)||[])[1]||"";
  try{if(wanted) wanted=decodeURIComponent(wanted)}catch(e){}
  function url(path){return path}
  var threadId="";
  var threadReady=null;
  var sendShortcut="Enter";
  var conversationFontMetrics={small:[13,12],standard:[15,13],large:[17,15]};
  function applyConversationSettings(d){
    var s=d&&d.send_shortcut;
    if(s==="Enter"||s==="Cmd+Enter"||s==="Ctrl+Enter") sendShortcut=s;
    var size=d&&d.conversation_font_size;
    var metrics=conversationFontMetrics[size]||conversationFontMetrics.standard;
    chatSurface.style.setProperty("--conversation-font-size",metrics[0]+"px");
    chatSurface.style.setProperty("--conversation-code-font-size",metrics[1]+"px");
    syncBusyUi();
  }
  function loadConversationSettings(){return api("/api/send-shortcut").then(applyConversationSettings).catch(function(){})}
  loadConversationSettings();
  var voiceSettings={sttEngine:"browser",localModelId:"medium",lang:"zh-CN"};
  function paintMeetingVoiceMeta(){
    var el=$("meetingVoiceMeta");
    if(!el) return;
    var engine=voiceSettings.sttEngine==="system"?"系统":"本机";
    el.textContent=engine+" · "+voiceSettings.localModelId;
  }
  function loadVoiceSettings(captureId){
    return api("/api/voice-settings"+(captureId?"?capture_id="+encodeURIComponent(captureId):"")).then(function(d){
      if(!d||typeof d!=="object"||d.error)throw new Error("无法读取录制设置，请重新开始录制");
      if(d.sttEngine==="browser"||d.sttEngine==="local"||d.sttEngine==="system") voiceSettings.sttEngine=d.sttEngine;
      if(d.localModelId==="small"||d.localModelId==="medium"||d.localModelId==="large-v3-turbo") voiceSettings.localModelId=d.localModelId;
      if(typeof d.lang==="string"&&d.lang) voiceSettings.lang=d.lang;
      paintMeetingVoiceMeta();
      return d.meeting_pcm_contract===1;
    }).catch(function(e){if(captureId)throw e});
  }
  loadVoiceSettings();
  var busy=false;
  var threads=[];
  var poll=null;
  var streamMsg=null;
  var streamTimer=null, pendingStreamText="";
  function $(id){return document.getElementById(id)}
  function setStatus(t){$("status").textContent=t||""}
  var CHROME_DOWN={
    l0:${JSON.stringify(SUMMONER_L0_CHROME_DOWN)},
    cdp:${JSON.stringify(SUMMONER_CDP_NEEDED)},
    renter:${JSON.stringify(SUMMONER_RENTER_CHROME_DOWN)}
  };
  function showChromeCta(kind){
    var box=$("ctaBox"); if(!box) return;
    box.hidden=false;
    $("ctaCopy").textContent=kind==="renter"?CHROME_DOWN.renter:kind==="cdp"?CHROME_DOWN.cdp:CHROME_DOWN.l0;
    $("attachSilent").hidden=false;
    $("attachFront").hidden=false;
    $("openConfirm").hidden=true;
  }
  function showConfirmCta(){
    showHistory(false);
    var box=$("ctaBox"); if(!box) return;
    box.hidden=false;
    $("ctaCopy").textContent=${JSON.stringify(SUMMONER_CONFIRM_NEED)};
    $("attachSilent").hidden=true;
    $("attachFront").hidden=true;
    $("openConfirm").hidden=false;
  }
  function hideChromeCta(){ var box=$("ctaBox"); if(box) box.hidden=true; }
  function attachChrome(foreground){
    api("/api/attach",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({foreground:!!foreground})}).then(function(d){
      setStatus(d&&(d.message||d.error)||"");
    });
  }
  function esc(s){return String(s).replace(/[&<>"']/g,function(c){return c==="&"?"&amp;":c==="<"?"&lt;":c===">"?"&gt;":c==='"'?"&quot;":"&#39;"})}
  ${OVERLAY_RENDER_MD_JS}
  ${QUICK_CHAT_MESSAGES_JS}
  ${QUICK_CHAT_RUN_JS}
  function placeWindow(compact){
    // The native Mini window ignores window.resizeTo. Ask it to animate instead;
    // a plain browser overlay keeps the old path.
    var mode=compact?"compact":"expanded";
    try{ if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.miniQuickChatResize){ window.webkit.messageHandlers.miniQuickChatResize.postMessage({mode:mode}); return } }catch(e){}
    var w=${OVERLAY_WINDOW_SIZE.w},h=${OVERLAY_WINDOW_SIZE.h};
    if(!compact){w=1040;h=760}
    var sw=screen.availWidth||screen.width||w;
    var sh=screen.availHeight||screen.height||h;
    w=Math.min(w,sw);h=Math.min(h,sh);
    try{window.resizeTo(w,h)}catch(e){}
  }
  function setExpanded(on){
    $("hud").classList.add("expanded");
  }
  function api(path, opts){
    opts=opts||{};
    var headers=Object.assign({"X-CMspark-Overlay-Token":"%%OVERLAY_SESSION%%"},opts.headers||{});
    return fetch(url(path),Object.assign({},opts,{credentials:"include",headers:headers})).then(function(r){
      return r.text().then(function(t){
        var d;
        try{d=JSON.parse(t)}catch(e){d={error:(t&&t.replace(/^Forbidden:\\s*/,"").trim())||r.statusText}}
        // #230 B4：被拒的管理动作按 error_code 显示侧栏引导，不显示通用失败。
        if(d&&d.error_code==="SUMMONER_ACL"){d=Object.assign({},d,{error:"请在侧栏操作"})}
        return d;
      });
    });
  }
  var voiceAck=false;
  var meetingAck=false;
  var meetingId="";
  var lastMeetingId="";
  var sttLive=false;
  var sttSid="";
  var sttSeq=0;
  var sttBuf=new Uint8Array(0);
  var sttFloat=new Float32Array(0);
  var sttStream=null;
  var sttCtx=null;
  var sttSrc=null;
  var sttProc=null;
  var sttMute=null;
  var sttTimer=null;
  var sttPartialTimer=null;
  var sttFeatsBySid={};
  var meetingFeats=[];
  var meetingLines=[];
  var STT_RATE=16000;
  var STT_FLUSH=32000;
  var STT_CHUNK=256*1024;
  var STT_DICTATION_MS=45000;
  var STT_MEETING_MS=8000;
  var STT_MIC_FAIL="请在系统设置中打开 127.0.0.1 的麦克风";
  var STT_NEED_MODEL="侧栏 ⋯ → 设置 → 输入与语音 → 下载组件/模型";
  function sttUserCopy(code, fallback){
    var c=String(code||"").toLowerCase();
    if(c.indexOf("model")>=0 || c.indexOf("binary")>=0 || c.indexOf("engine")>=0) return STT_NEED_MODEL;
    return fallback || "听写失败";
  }
  function uint8ToB64(u8){
    var binary="";
    var step=0x8000;
    for(var i=0;i<u8.length;i+=step){
      binary+=String.fromCharCode.apply(null, Array.prototype.slice.call(u8.subarray(i, Math.min(i+step, u8.length))));
    }
    return btoa(binary);
  }
  function concatU8(a,b){
    var o=new Uint8Array(a.length+b.length);
    o.set(a,0); o.set(b,a.length); return o;
  }
  function concatF32(a,b){
    var o=new Float32Array(a.length+b.length);
    o.set(a,0); o.set(b,a.length); return o;
  }
  function extractFeat(samples){
    var n=samples.length;
    if(!n) return [0,0,0];
    var energy=0,zc=0,prev=samples[0]||0,diffSum=0;
    for(var i=0;i<n;i++){
      var x=samples[i]||0;
      energy+=x*x;
      if(i>0){
        if((prev>=0&&x<0)||(prev<0&&x>=0)) zc++;
        diffSum+=Math.abs(x-prev);
      }
      prev=x;
    }
    return [Math.log1p(energy/n), zc/n, Math.min(1, diffSum/(n*0.5+1e-9))];
  }
  function floatToS16(input){
    var out=new Uint8Array(input.length*2);
    var view=new DataView(out.buffer);
    for(var i=0;i<input.length;i++){
      var s=input[i];
      if(s>1)s=1; else if(s<-1)s=-1;
      view.setInt16(i*2, s<0?Math.round(s*0x8000):Math.round(s*0x7fff), true);
    }
    return out;
  }
  function resampleMono(input, fromRate, toRate){
    if(fromRate===toRate || !input.length) return input;
    var outLen=Math.max(1, Math.round((input.length*toRate)/fromRate));
    var out=new Float32Array(outLen);
    var ratio=fromRate/toRate;
    for(var i=0;i<outLen;i++){
      var src=i*ratio;
      var i0=Math.floor(src);
      var i1=Math.min(i0+1, input.length-1);
      var t=src-i0;
      out[i]=input[i0]*(1-t)+input[i1]*t;
    }
    return out;
  }
  function teardownStt(){
    sttLive=false;
    if(sttTimer){clearTimeout(sttTimer);sttTimer=null}
    if(sttPartialTimer){clearTimeout(sttPartialTimer);sttPartialTimer=null}
    try{ if(sttProc){sttProc.onaudioprocess=null;sttProc.disconnect()} }catch(e){}
    try{ if(sttMute) sttMute.disconnect(); }catch(e){}
    try{ if(sttSrc) sttSrc.disconnect(); }catch(e){}
    try{ if(sttStream) sttStream.getTracks().forEach(function(t){t.stop()}); }catch(e){}
    try{ if(sttCtx) sttCtx.close(); }catch(e){}
    sttProc=sttMute=sttSrc=sttStream=sttCtx=null;
    sttBuf=new Uint8Array(0);
    sttFloat=new Float32Array(0);
    var mic=$("mic");
    if(mic) mic.setAttribute("aria-pressed","false");
  }
  function beginPcm(sid, stream){
    var AC=window.AudioContext||window.webkitAudioContext;
    if(!AC){ setStatus(STT_MIC_FAIL); stopStt(true); return; }
    var ctx=new AC();
    sttCtx=ctx;
    var go=function(){
      if(!sttLive || sttSid!==sid){ teardownStt(); return; }
      if(typeof ctx.createScriptProcessor!=="function"){ setStatus("无法捕获麦克风音频"); stopStt(true); return; }
      var src=ctx.createMediaStreamSource(stream);
      sttSrc=src;
      var proc=ctx.createScriptProcessor(4096,1,1);
      sttProc=proc;
      var mute=ctx.createGain();
      mute.gain.value=0;
      sttMute=mute;
      proc.onaudioprocess=function(ev){
        if(!sttLive || sttSid!==sid) return;
        var ch=ev.inputBuffer.getChannelData(0);
        if(!ch||!ch.length) return;
        var copy=new Float32Array(ch.length);
        copy.set(ch);
        var rate=ctx.sampleRate||48000;
        var mono=rate===STT_RATE?copy:resampleMono(copy,rate,STT_RATE);
        if(!mono.length) return;
        sttFloat=concatF32(sttFloat, mono);
        sttBuf=concatU8(sttBuf, floatToS16(mono));
        if(sttBuf.length>=STT_FLUSH) flushStt(false);
      };
      src.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);
      var windowMs=meetingId?STT_MEETING_MS:STT_DICTATION_MS;
      sttTimer=setTimeout(function(){
        if(!sttLive || sttSid!==sid) return;
        stopStt(false);
      }, windowMs);
      if(meetingId){
        var poll=function(){
          if(!sttLive || sttSid!==sid) return;
          api("/api/stt/partial",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionId:sid})});
          sttPartialTimer=setTimeout(poll,1400);
        };
        sttPartialTimer=setTimeout(poll,1400);
      }
    };
    if(ctx.state==="suspended") ctx.resume().then(go).catch(go);
    else go();
  }
  ${SUMMONER_THREAD_MANAGEMENT_JS}
  ${SUMMONER_PROJECT_JS}
  function quickThreadTitle(t){
    return t.alias||t.title||(t.first_user_preview||"").trim().slice(0,32)||(t.message_count?"未命名对话":"新对话");
  }
  function renderThreads(filter){
    var selected=threads.find(function(t){return t.id===threadId});
    $("workspaceTitle").textContent=selected?quickThreadTitle(selected):"快速对话";
    $("workspaceTitle").title=$("workspaceTitle").textContent;
    var q=(filter===undefined?$("threadSearch").value:filter||"").trim().toLocaleLowerCase();
    var box=$("threads");
    box.innerHTML="";
    var view=$("threadView").value, previousGroup=null;
    var listed=threadEntries(threads,view);
    listed.forEach(function(entry){
      var t=entry.thread;
      var projectFilter=$("projectFilter").value;if(projectFilter!=="*"&&(t.project_id||"")!==projectFilter)return;
      var title=quickThreadTitle(t);
      var search=[title,t.alias,t.topic_folder].concat(t.user_tags||[],t.digest&&t.digest.tags||[]).join(" ").toLocaleLowerCase();
      if(q && search.indexOf(q)<0) return;
      if(view!=="recent"){
        var group=entry.group;
        if(group!==previousGroup){var heading=document.createElement("h3");heading.className="thread-group-heading";heading.textContent=group;box.appendChild(heading);previousGroup=group}
      }
      var row=document.createElement("div");
      row.className="trow";
      var b=document.createElement("button");
      b.className="item"+(t.id===threadId?" active":"");
      b.innerHTML="<strong>"+esc(title)+"</strong>";
      var details=[t.topic_folder?"分组 · "+t.topic_folder:"",(t.user_tags||[]).map(function(tag){return "#"+tag}).join(" ")].filter(Boolean).join(" · ");
      if(details){var meta=document.createElement("small");meta.textContent=details;b.appendChild(meta)}
      b.onclick=function(){closeThreadMetadata();selectThread(t.id);$("text").focus()};
      var classify=document.createElement("button");classify.className="icon-mini thread-classify";classify.type="button";classify.dataset.threadId=t.id;classify.textContent="分类";classify.setAttribute("aria-label","分类 · "+title);classify.onclick=function(){openThreadMetadata(t,classify)};
      var rn=document.createElement("button");
      rn.className="icon-mini";
      rn.title="重命名";
      rn.setAttribute("aria-label","重命名");
      rn.innerHTML='<svg viewBox="0 0 24 24"><path d="M4 20h4l11-11-4-4L4 16v4z"/></svg>';
      rn.onclick=function(ev){
        ev.stopPropagation();
        var alias=window.prompt("重命名", title);
        if(!alias||!String(alias).trim()) return;
        api("/api/thread?id="+encodeURIComponent(t.id),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({alias:String(alias).trim()})}).then(function(d){
          if(d&&(d.error||d.type==="error")){setStatus(d.error||"无法重命名");return}
          return refresh();
        });
      };
      var tr=document.createElement("button");
      tr.className="icon-mini";
      tr.title="移到回收站";
      tr.setAttribute("aria-label","移到回收站");
      tr.innerHTML='<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M8 7l1 12h6l1-12"/></svg>';
      tr.onclick=function(ev){
        ev.stopPropagation();
        if(!window.confirm("把「"+title+"」移到回收站？")) return;
        api("/api/thread?id="+encodeURIComponent(t.id),{method:"DELETE"}).then(function(d){
          if(d&&(d.error||d.type==="error")){setStatus(d.error||"无法移到回收站");return}
          var gone=threadId===t.id;
          return refresh().then(function(){
            if(!gone) return;
            if(threads[0]) return selectThread(threads[0].id);
            $("newThread").click();
          });
        });
      };
      row.appendChild(b);
      row.appendChild(classify);
      row.appendChild(rn);
      row.appendChild(tr);
      box.appendChild(row);
    });
  }
  const welcome=$("empty").cloneNode(true);
  const transcript=$("log"), jumpLatest=$("jumpLatest");
  function nearLatest(){return transcript.scrollHeight-transcript.clientHeight-transcript.scrollTop<32}
  function jumpToLatest(){transcript.scrollTop=transcript.scrollHeight;jumpLatest.hidden=true}
  transcript.addEventListener("scroll",function(){jumpLatest.hidden=nearLatest()},{passive:true});
  jumpLatest.onclick=function(){jumpToLatest();$("text").focus()};
  transcript.addEventListener("click",function(event){
    const starter=event.target.closest("button[data-prompt]");
    if(!starter)return;
    const input=$("text");
    input.value=starter.dataset.prompt+String.fromCharCode(10,10)+input.value;
    input.dispatchEvent(new Event("input",{bubbles:true}));input.focus();
    input.setSelectionRange(input.value.length,input.value.length);
  });
  const speaker='<span class="speaker">CMspark</span>';
  function legacyQuickChatCopy(text){
    return new Promise(function(resolve,reject){
      var area=document.createElement("textarea"),active=document.activeElement;
      area.value=text;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";
      document.body.appendChild(area);area.select();
      var ok=false;
      try{ok=document.execCommand("copy")}catch(e){}
      area.parentNode.removeChild(area);
      if(active&&typeof active.focus==="function")active.focus();
      if(ok)resolve();else reject(new Error("copy failed"));
    });
  }
  function copyQuickChatText(text){
    if(navigator.clipboard&&typeof navigator.clipboard.writeText==="function"){
      return navigator.clipboard.writeText(text).catch(function(){return legacyQuickChatCopy(text)});
    }
    return legacyQuickChatCopy(text);
  }
  const messageRenderer=createQuickChatMessageRenderer({
    speaker:speaker,renderMd:renderMd,copy:copyQuickChatText,status:setStatus,
    owner:function(){return threadId},
    canEdit:function(){return !busy},regenerate:regenerateMessage,fork:forkMessage,
  });
  function clearStreamMsg(keepVisible){
    clearTimeout(streamTimer);
    if(keepVisible && streamTimer!==null && streamMsg) paintStreamMsg(pendingStreamText);
    streamTimer=null;
    if(keepVisible && streamMsg) streamMsg.classList.remove("streaming");
    else if(streamMsg&&streamMsg.parentNode) streamMsg.parentNode.removeChild(streamMsg);
    streamMsg=null;
  }
  function showStreamMsg(text){
    var log=$("log");
    if(!streamMsg||!streamMsg.parentNode){
      var empty=$("empty");
      if(empty&&empty.parentNode) empty.parentNode.removeChild(empty);
      streamMsg=document.createElement("div");
      streamMsg.className="msg assistant streaming";
      streamMsg.innerHTML=speaker+'<div class="reply"></div>';
      var follow=nearLatest();
      log.appendChild(streamMsg);
      paintStreamMsg(text,follow);
      return;
    }
    pendingStreamText=text;
    if(streamTimer===null) streamTimer=setTimeout(function(){
      streamTimer=null;
      if(streamMsg) paintStreamMsg(pendingStreamText);
    },50);
  }
  function paintStreamMsg(text,follow=nearLatest()){
    streamMsg.lastElementChild.innerHTML=renderMd(text);
    if(follow) jumpToLatest();
  }
  function renderMsgs(messages,running){
    var log=$("log"), follow=nearLatest(), previousTop=log.scrollTop;
    messageRenderer.history(messages||[],!!running);
    clearStreamMsg();
    log.innerHTML="";
    var n=0;
    (messages||[]).forEach(function(m){
      if(!m||(m.role!=="user"&&m.role!=="assistant")) return;
      n++;
      log.appendChild(messageRenderer.render(m));
    });
    if(!n) log.appendChild(welcome.cloneNode(true));
    if(!n || follow) jumpToLatest();
    else {log.scrollTop=previousTop;jumpLatest.hidden=nearLatest()}
  }
  function syncBusyUi(){
    $("stopGo").hidden=!busy;
    var label=sendShortcut+(busy?" 追加指示":" 发送");
    $("sendHint").textContent=label;
    $("sendGo").title=busy?label+"；Shift+Enter 排队":label;
    $("sendGo").setAttribute("aria-label",busy?"追加指示":"发送");
  }
  function applyBusy(next){
    busy=!!next;syncBusyUi();
    if(busy)startPoll();else stopPoll();
  }
  var selectionRevision=0;
  var quickChatRun=createQuickChatRunCoordinator({
    owner:function(){return threadId},revision:function(){return selectionRevision},busy:function(){return busy},
    setBusy:applyBusy,status:setStatus,statusFromEvent:statusFromEvent,
    stopDisabled:function(disabled){$("stopGo").disabled=disabled;$("stop").disabled=disabled},
    clearStream:clearStreamMsg,streaming:function(){return !!streamMsg},
    render:function(messages,running){renderMsgs(messages,running)},
    post:function(route,body){return api(route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})},
    read:function(owner){return api("/api/thread",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:owner})})},
    refresh:refresh,select:selectThread,
  });
  function setBusy(next){quickChatRun.setBusy(next)}
  function reconcileThread(owner,revision){return quickChatRun.reconcile(owner,revision)}
  function selectThread(id){
    var changed=id!==threadId;
    var revision=++selectionRevision;
    quickChatRun.resetSelection(id);
    if(typeof summonerVoice!=="undefined" && summonerVoice) summonerVoice.cancel();
    composer.select(id);
    threadId=id;
    clearStreamMsg();
    showHistory(false);
    if(changed){setBusy(false);renderMsgs([])}
    renderThreads();
    return api("/api/lease",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:id})})
      .then(function(d){
        if(revision!==selectionRevision || threadId!==id) return null;
        if(d && (d.error || d.error_code || (d.data&&d.data.error_code) || d.type==="error" || d.type==="chat.error" || d.type==="composer.lease.error")){
          setStatus(statusFromEvent(d));
        }
        if(revision!==selectionRevision || threadId!==id) return null;
        return api("/api/thread",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:id})});
      })
      .then(function(d){
        if(!d || revision!==selectionRevision || threadId!==id) return;
        if(d.error||d.type==="error"){setStatus(d.error||"无法读取对话");return}
        renderMsgs(d.messages||[],d.run_status==="llm");
        setBusy(d.run_status==="llm");
      });
  }
  function startPoll(){
    if(poll) return;
    poll=setInterval(function(){
      if(!threadId) return;
      reconcileThread(threadId,selectionRevision);
    },1200);
  }
  function stopPoll(){if(poll){clearInterval(poll);poll=null}}
  function filesToPayload(list){
    var arr=[].slice.call(list||[]);
    return Promise.all(arr.map(function(f){
      return new Promise(function(resolve,reject){
        var r=new FileReader();
        r.onload=function(){
          var s=String(r.result||"");
          var i=s.indexOf(",");
          resolve({name:f.name,type:f.type||"application/octet-stream",content:i>=0?s.slice(i+1):s});
        };
        r.onerror=reject;
        r.readAsDataURL(f);
      });
    }));
  }
  function createThread(){
    return api("/api/threads",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(d){
      var id=d.thread&&d.thread.id;
      if(!id) return Promise.reject(new Error("没有当前对话"));
      return refresh().then(function(){ return selectThread(id); }).then(function(){ return id; });
    });
  }
  function ensureThread(){
    if(threadId) return Promise.resolve(threadId);
    var wait=threadReady||Promise.resolve();
    // A failed first load must not poison every later send with the same rejected promise.
    return wait.catch(function(){}).then(function(){
      if(threadId) return threadId;
      return createThread();
    });
  }
  ${QUICK_CHAT_COMPOSER_JS}
  // An accepted send must show up even when the receipt stream is interrupted:
  // start the poll on acceptance so the thread renders without chat.user.
  var composer=createQuickChatComposer({onAccepted:function(){applyBusy(true)}});
  function regenerateMessage(messageId,text){return quickChatRun.regenerate(messageId,text)}
  function forkMessage(messageId){return quickChatRun.fork(messageId)}
  function send(mode){return composer.submit(mode)}
  $("send").onclick=function(){send(busy?"steer":"create")};
  $("sendGo").onclick=function(){send(busy?"steer":"create")};
  $("steer").onclick=function(){send("steer")};
  $("queue").onclick=function(){send("enqueue")};
  function stopGeneration(){return quickChatRun.stop()}
  $("stopGo").onclick=stopGeneration;
  $("stop").onclick=stopGeneration;
  $("chev").onclick=function(){ setExpanded(true); };
  $("attachSilent").onclick=function(){attachChrome(false)};
  $("attachFront").onclick=function(){attachChrome(true)};
  $("openConfirm").onclick=function(){attachChrome(true)};
  $("settings").onclick=function(){
    alert("快捷键设置需要在 Chrome 侧栏的设置面板中配置。\\n\\n请打开 Chrome 侧栏，点击设置图标，在「模型与推理」部分找到「发送快捷键」设置。\\n\\n召唤器使用相同的快捷键配置。");
  };
  ${SUMMONER_DICTATION_JS}
  var summonerVoice=createSummonerDictation({
    api:api,mic:$("mic"),input:$("text"),threadId:function(){return threadId},blocked:function(){return sttLive||!!meetingId},
    privacy:function(engine){
      var sheet=$("voicePrivacy");
      var browser=engine==="browser";
      sheet.querySelector("p").textContent=browser?"浏览器听写":engine==="system"?"系统听写":"本机听写";
      sheet.querySelector("ol").hidden=browser;
      var notice=sheet.querySelector(".browser-privacy");
      if(!notice){notice=document.createElement("p");notice.className="browser-privacy";sheet.insertBefore(notice,sheet.querySelector(".cta-actions"))}
      notice.hidden=!browser;
      notice.textContent="可选麦克风：浏览器将语音转成文字后填入输入框，默认不自动发送。转写可能使用 Chrome 语音服务（音频可能经网络发送至浏览器厂商），不经过 CMspark Companion。发送后的文字与键入相同，仍受现有确认与信任设置约束。";
      sheet.hidden=false;
    }
  });
  $("mic").onclick=function(){summonerVoice.toggle()};
  $("voicePrivacyAck").onclick=function(){
    var sheet=$("voicePrivacy");
    if(sheet) sheet.hidden=true;
    summonerVoice.ack();
  };
  function setMeetingUi(on){
    var b=$("meetingStart");
    if(!b) return;
    b.textContent=on?"会议中":"开始会议";
    b.setAttribute("aria-pressed", on?"true":"false");
  }
  var recStartedAt=0;
  var recTimer=null;
  function fmtElapsed(ms){
    var s=Math.floor(ms/1000);
    if(s<0) s=0;
    var m=Math.floor(s/60);
    s=s%60;
    return (m<10?"0":"")+m+":"+(s<10?"0":"")+s;
  }
  function stopRecClock(){
    if(recTimer){ clearInterval(recTimer); recTimer=null; }
    recStartedAt=0;
  }
  function startRecClock(){
    stopRecClock();
    recStartedAt=Date.now();
    recTimer=setInterval(function(){
      var hint=$("meetingHint");
      if(hint && meetingId && (sttLive || meetingContinuous?.active)) hint.textContent="录制中 "+fmtElapsed(Date.now()-recStartedAt);
    },250);
  }
  function setRecordingUi(on){
    var desk=$("meetingDesk");
    var rec=$("meetingRec");
    var mins=$("meetingMinutesBtn");
    if(desk){
      var scope=$("recordingScope"), mode=$("meetingRecordingMode");
      scope.hidden=!on;
      if(on) scope.textContent="麦克风 · "+mode.selectedOptions[0].textContent+" · "+$("meetingLanguage").selectedOptions[0].textContent;
      $("meetingProgress").hidden=!on && !$("meetingQueue").textContent && !$("meetingSourceRange").textContent;
      if(on || $("meetingMinutes").hidden) selectMeetingView(false);
      if(on) desk.classList.add("recording");
      else desk.classList.remove("recording");
    }
    if(rec){
      rec.textContent=on?"结束录制":"开始录制";
      rec.setAttribute("aria-pressed", on?"true":"false");
      rec.disabled=meetingWorkBusy || !!meetingEnding;
    }
    if(mins){
      if(on || lastMeetingId){
        mins.hidden=false;
        mins.disabled=meetingWorkBusy || !!meetingEnding || meetingMinutesUpToDate();
        mins.textContent=on?"结束并生成纪要":meetingMinutesUpToDate()?"纪要已是最新":meetingHasMinutes?"重新生成纪要":"生成会议纪要";
      } else {
        mins.hidden=true;
      }
    }
    setMeetingUi(!!meetingId || on);
  }
  function selectMeetingView(summary,chapters){
    var available=!$("meetingMinutes").hidden;
    $("meetingViews").hidden=!available;
    var active=!!(available && summary);
    var outline=!!(available && chapters && !$("meetingChapterTab").hidden);
    $("meetingChapters").hidden=!outline;
    $("meetingDesk").classList.toggle("read-chapters",outline);
    $("meetingChapterTab").setAttribute("aria-pressed",String(outline));
    $("meetingDesk").classList.toggle("read-minutes",active);
    $("meetingTranscriptTab").setAttribute("aria-pressed",String(!active && !outline));
    $("meetingSummaryTab").setAttribute("aria-pressed",String(active));
  }
  $("meetingTranscriptTab").onclick=function(){selectMeetingView(false)};
  $("meetingSummaryTab").onclick=function(){selectMeetingView(true)};
  $("meetingChapterTab").onclick=function(){selectMeetingView(false,true)};
  function displayMeetingMinutes(md, title, generated, original){
    var turns=original||meetingLines.slice();
    function focusTurn(index){
      selectMeetingView(false);
      paintTranscript(turns);
      var turn=$("meetingLive").querySelectorAll("p")[index];
      if(turn){turn.tabIndex=-1;turn.focus()}
    }
    var list=$("meetingChapters");
    list.replaceChildren();
    CMsparkMeetingPcm.meetingChapters(md||"",turns).forEach(function(chapter){
      var button=document.createElement("button");
      button.type="button";button.textContent=CMsparkMeetingPcm.turnTime(chapter.time)+"　"+chapter.title;
      button.onclick=function(){focusTurn(chapter.index)};list.appendChild(button);
    });
    $("meetingChapterTab").hidden=!list.childElementCount;
    var box=$("meetingMinutes");box.hidden=!md;box.replaceChildren();
    if(md){
      var header=document.createElement("header"),heading=document.createElement("h2");
      heading.textContent=title||"会议纪要";header.appendChild(heading);
      if(generated && Number.isFinite(Date.parse(generated))){
        var date=document.createElement("time");date.dateTime=generated;date.textContent=new Date(generated).toLocaleString();header.appendChild(date);
      }
      var body=document.createElement("div");
      var mQuotes=[];
      var qPrefix="CMquote"+((window.crypto&&crypto.randomUUID)?crypto.randomUUID().replace(/-/g,""):(Math.random().toString(36).slice(2)+Date.now().toString(36)))+"q";
      var maskedMd=String(md||"").replace(/〔[^〔〕\\r\\n]+〕/g,function(q){mQuotes.push(q);return qPrefix+mQuotes.length+"q"});
      body.innerHTML=renderMd(maskedMd);
      if(mQuotes.length){
        var qRe=new RegExp("("+qPrefix+"[0-9]+q)","g");
        var walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
        var qNodes=[];
        while(walker.nextNode()){if(walker.currentNode.nodeValue&&walker.currentNode.nodeValue.indexOf(qPrefix)!==-1)qNodes.push(walker.currentNode)}
        qNodes.forEach(function(node){
          node.nodeValue=node.nodeValue.replace(qRe,function(tok){
            var q=mQuotes[Number(tok.slice(qPrefix.length,-1))-1];
            return q!==undefined?q:tok;
          });
        });
      }
      var edit=document.createElement("button");edit.type="button";edit.textContent="在工作台校订或提问";
      var owner=meetingId||lastMeetingId;
      edit.onclick=function(){meetingPost("/api/meeting/open-workbench",{id:owner}).catch(meetingProblem)};
      header.appendChild(edit);
      body.querySelectorAll("h1,h2,h3,h4").forEach(function(h){if(h.textContent==="TL;DR")h.textContent="会议概览"});
      CMsparkMeetingPcm.linkMeetingQuotes(body,turns);
      body.onclick=function(event){var link=event.target.closest("button[data-turn]");if(link)focusTurn(Number(link.dataset.turn))};
      box.append(header,body);
    }
    selectMeetingView(!!md);
  }
  function showMeetingDesk(on){
    var d=$("meetingDesk");
    if(!d) return;
    if(on){
      releaseLeaseAsync();
      d.hidden=false;
      d.removeAttribute("hidden");
      d.style.display="flex";
      $("meetingBack").focus();
      paintMeetingVoiceMeta();
      var hint=$("meetingHint");
      if(hint && !meetingId && !lastMeetingId) hint.textContent="准备录制";
      var empty=$("meetingEmpty");
      var live=$("meetingLive");
      if(empty && live && !live.querySelector("p")) empty.hidden=false;
      loadMeetingHistory();
    } else {
      d.hidden=true;
      d.style.display="none";
      showMeetingHistory(false);
      $("meetingOpen").focus();
    }
  }
  function showMeetingHistory(on){
    var list=$("meetingHistList");
    var btn=$("meetingHistToggle");
    if(!list) return;
    if(on){
      list.hidden=false;
      if(btn) btn.setAttribute("aria-pressed","true");
      loadMeetingHistory();
    } else {
      list.hidden=true;
      if(btn) btn.setAttribute("aria-pressed","false");
    }
  }
  function fmtMeetingWhen(iso){
    var s=String(iso||"");
    if(s.length>=16) return s.slice(0,16).replace("T"," ");
    return s||"";
  }
  function loadMeetingHistory(){
    var list=$("meetingHistList");
    if(!list) return;
    api("/api/meetings").then(function(d){
      var items=(d&&d.meetings)||[];
      list.innerHTML="";
      if(!items.length){
        list.innerHTML="<div class=\\"empty-live meeting-hist-empty\\">还没有历史会议</div>";
        return;
      }
      items.forEach(function(m){
        if(!m||!m.id) return;
        var b=document.createElement("button");
        b.type="button";
        if(m.id===(meetingId||lastMeetingId)) b.className="active";
        var title=(m.title||"会议").trim()||"会议";
        var when=fmtMeetingWhen(m.started_at);
        var st=m.status||"";
        b.innerHTML="<strong>"+esc(title)+"</strong><small>"+esc(when+(st?" · "+st:""))+"</small>";
        b.onclick=function(){ openPastMeeting(m.id); };
        list.appendChild(b);
      });
    }).catch(function(){});
  }
  function paintTranscript(lines){
    var box=$("meetingLive");
    if(!box) return;
    box.innerHTML="";
    meetingLines=[];
    if(!lines||!lines.length){
      box.innerHTML="<div class=\\"empty-live\\" id=\\"meetingEmpty\\">开始录制后，发言会按顺序显示在这里。</div>";
      return;
    }
    lines.forEach(function(l){
      var text=typeof l==="string"?l:(l&&l.text)||"";
      var sp=l&&typeof l.speaker==="string"?l.speaker:"";
      if(text) appendMeetingLive(text, sp, l.t0);
    });
  }
  function openPastMeeting(id){
    if(meetingWorkBusy) return;
    var viewRev=++meetingViewRev;
    meetingWorkBusy=true;meetingControls(true);
    prepareMeetingSwitch().then(function(){
      // Ordered with every other read of a meeting by the moment it is issued: a reply to
      // the restore read of this page that arrives later is older than this one.
      var seq=++meetingReadIssued;
      return meetingRequest("/api/meeting?id="+encodeURIComponent(id)).then(function(d){ return {reply:d,seq:seq}; });
    }).then(function(read){
      if(viewRev!==meetingViewRev)return;
      var d=read&&read.reply,m=d&&d.meeting;
      if(!m||!m.id){ setStatus("打不开这场会议"); return; }
      lastMeetingId=m.id;
      loadRecordingFiles(m.id);
      meetingId="";
      meetingFeats=[];
      showMeetingHistory(false);
      paintTranscript(m.transcript||[]);
      applyMeetingMaterials(m,undefined,read.seq);
      displayMeetingMinutes(m.minutes&&(m.minutes.raw_md||m.minutes.md),m.title,m.minutes&&m.minutes.generated_at,m.original_transcript);
      var hint=$("meetingHint");
      if(hint) hint.textContent=(m.title||"会议")+" · "+(m.status||"历史");
      setRecordingUi(false);
      setStatus("");
    }).catch(meetingProblem).finally(function(){meetingWorkBusy=false;meetingControls(false)});
  }
  function paintDiarized(d){
    var m=d&&d.meeting;
    if(!m||!Array.isArray(m.transcript)) return;
    paintTranscript(m.transcript);
    var method=d.diarize&&d.diarize.method||m.diarize&&m.diarize.method;
    var k=d.diarize&&d.diarize.k||m.diarize&&m.diarize.k;
    var kPart=typeof k==="number"&&k>=1?" · K="+Math.floor(k):"";
    setStatus((method==="text_gap"?"已弱标说话人（按行交替 · 非声学）":"已标匿名发言人（实验 · 非身份识别）")+kPart);
  }
  function appendMeetingLive(text, speaker, time){
    var box=$("meetingLive");
    if(!box||!text) return;
    var empty=$("meetingEmpty");
    if(empty) empty.hidden=true;
    var p=document.createElement("p");
    if(speaker || typeof time==="number"){
      var label=document.createElement("small");
      label.textContent=[speaker,typeof time==="number"?fmtElapsed(time*1000):""].filter(Boolean).join(" · ");
      p.appendChild(label);
    }
    p.appendChild(document.createTextNode(text));
    box.appendChild(p);
    box.scrollTop=box.scrollHeight;
    meetingLines.push({text:text,speaker:speaker||"",t0:time});
  }
  ${MEETING_PCM_BROWSER_JS}
  var miniPlatform="%%OVERLAY_PLATFORM%%";
  if(window.webkit?.messageHandlers?.meetingVideo)$("meetingRecordingMode").add(new Option("视频会议（MP4＋录音）","video"),1);
  else if(["win32","linux"].includes(miniPlatform) && navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder?.isTypeSupported("video/webm")){
    $("meetingRecordingMode").add(new Option("视频会议（WebM＋录音）","video"),1);
    $("meetingVideoSource").add(new Option("浏览器标签页","browser"));
  }
  for (const [value,label] of CMsparkMeetingPcm.meetingLanguages) $("meetingLanguage").add(new Option(label,value));
  ${SUMMONER_MEETING_MEDIA_JS}
  ${SUMMONER_MEETING_WORKFLOW_JS}
  $("meetingRecordingMode").onchange=paintMeetingVideoSource;
  $("meetingVideoSource").onchange=paintMeetingVideoSource;
  paintMeetingVideoSource();
  if(opensInMeeting)showMeetingDesk(true);
  window.finishMiniMeeting = async function(){
    // A reference file this page has accepted and is still importing does not refuse the
    // close: prepareMeetingSwitch waits for it, so the window closes only once the file is
    // stored, and stays open with the reason when it is not. Any other running work, a
    // recording import included, refuses the close until it has finished.
    if((meetingWorkBusy&&!meetingReferenceImport) || meetingEnding || (meetingContinuous && !meetingId)){meetingSay("请等待当前会议操作完成");return false}
    // Tell the native window we are alive so a long drain is not torn down; the
    // watchdog only closes the window when these heartbeats stop arriving.
    var beat=setInterval(function(){try{window.webkit.messageHandlers.miniMeeting.postMessage({action:"heartbeat"})}catch(e){}},400);
    // Closing may leave only the native video stop unconfirmed; the recorder keeps that
    // capture, so endMeetingCapture lets the meeting end and the next page offers the stop.
    try{await prepareMeetingSwitch(true);return true}catch(e){meetingProblem(e);return false}finally{clearInterval(beat)}
  };
  $("meetingStart").onclick=function(){
    if(!meetingAck){
      var sheet=$("meetingPrivacy");
      var vsec=$("meetingVoiceSection");
      if(!voiceAck){
        if(vsec) vsec.hidden=false;
      } else if(vsec) vsec.hidden=true;
      if(sheet){sheet.hidden=false;$("meetingPrivacyAck").focus()}
      return;
    }
    showMeetingDesk(true);
    startMeetingCapture();
  };
  $("meetingPrivacyAck").onclick=function(){
    meetingAck=true;
    voiceAck=true;
    var sheet=$("meetingPrivacy");
    if(sheet) sheet.hidden=true;
    showMeetingDesk(true);
    if(meetingConsentResume){var resume=meetingConsentResume;meetingConsentResume=null;resume();return}
    startMeetingCapture();
  };
  $("meetingRec").onclick=function(){
    if(meetingId){ endMeetingCapture().catch(function(){}); return; }
    startMeetingCapture();
  };
  $("meetingHistToggle").onclick=function(){
    var list=$("meetingHistList");
    showMeetingHistory(!(list && !list.hidden));
  };
  $("meetingMinutesBtn").onclick=function(){ requestMeetingMinutes(); };
  $("meetingBack").onclick=function(){
    if(cancelMeetingMinutesConfirmation){cancelMeetingMinutesConfirmation();return}
    if(meetingWorkBusy)return;
    showMeetingDesk(false);
    if(threadReady && threadId){
      api("/api/lease",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:threadId})}).catch(function(){});
    } else {
      initializeChat();
    }
  };
  $("cruiseChip").onclick=function(){ $("operateOpen").click(); };
  $("operateOpen").onclick=function(){
    setStatus("正在打开侧栏…");
    api("/api/operate",{method:"POST"}).then(function(d){
      if(d && (d.type==="error" || d.error)){
        setStatus("请点工具栏 C");
        return;
      }
      setStatus("已请浏览器打开侧栏");
    }).catch(function(){setStatus("请点工具栏 C")});
  };
  const actions=$("quickActions"), more=$("moreActions");
  function isVisibleFocusable(el){
    if(!el || el.hidden || el.disabled) return false;
    var view=document.defaultView;
    for(var n=el;n&&n.nodeType===1;n=n.parentElement){
      if(n.hidden) return false;
      if(view && typeof view.getComputedStyle==="function"){
        var style=view.getComputedStyle(n);
        if(style && (style.display==="none" || style.visibility==="hidden")) return false;
      }
    }
    return true;
  }
  function firstVisibleAction(){
    var buttons=actions.querySelectorAll("button");
    for(var i=0;i<buttons.length;i++){
      if(isVisibleFocusable(buttons[i])) return buttons[i];
    }
    return null;
  }
  function focusHistoryEntry(){
    var candidates=[$("threadSearch"),$("historyClose"),$("newThread")];
    for(var i=0;i<candidates.length;i++){
      if(isVisibleFocusable(candidates[i])){candidates[i].focus();return}
    }
  }
  function focusInitialInput(){
    if(opensInMeeting) return;
    var hud=$("hud");
    if(!actions.hidden || (hud && hud.classList.contains("history"))) return;
    var active=document.activeElement;
    if(active && active!==document.body && active!==document.documentElement && active!==$("text")) return;
    var input=$("text");
    if(isVisibleFocusable(input)) input.focus();
  }
  window.__cmsparkFocusInitialInput=focusInitialInput;
  function showHistory(on,moveFocus){
    var hud=$("hud");
    if(!hud) return;
    if(on){
      if(!actions.hidden) showActions(false,false);
      hud.classList.add("history");
      if(sec==="threads") refresh().catch(function(){setStatus("无法刷新对话列表")});
      if(moveFocus) focusHistoryEntry();
    } else {
      hud.classList.remove("history");
    }
    $("historyOpen").setAttribute("aria-expanded",String(on));
  }
  function showActions(open,restore){
    if(open && $("hud").classList.contains("history")) showHistory(false);
    actions.hidden=!open;
    more.setAttribute("aria-expanded",String(open));
    if(open) (firstVisibleAction() || more).focus();
    else if(restore) more.focus();
  }
  more.onclick=function(){showActions(actions.hidden,true)};
  actions.addEventListener("click",function(e){
    if(e.target.closest("button")) showActions(false,actions.contains(document.activeElement));
  });
  chatSurface.addEventListener("pointerdown",function(e){
    if(!actions.hidden && !actions.contains(e.target) && !more.contains(e.target)) showActions(false,false);
  });
  chatSurface.addEventListener("focusin",function(e){
    if(!actions.hidden && !actions.contains(e.target) && e.target!==more) showActions(false,false);
  });
  // Remember the requested size ourselves. matchMedia lags behind the native
  // window animation, so reading it here made a second click expand again.
  var windowExpanded=window.matchMedia("(min-width:760px)").matches;
  function updateWindowMode(){
    var label=windowExpanded?"收起":"展开";
    $("sizeLabel").textContent=label;
    $("windowMode").title=label;
  }
  updateWindowMode();
  $("windowMode").onclick=function(){
    windowExpanded=!windowExpanded;
    placeWindow(!windowExpanded);
    if(windowExpanded) showHistory(true);
    updateWindowMode();
    setStatus(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.miniQuickChatResize?"":"如窗口大小未改变，可拖动窗口边缘调整。");
  };
  const pinButton=$("pinChat"), pinnedNotice=$("pinnedNotice");
  if(window.documentPictureInPicture){
    pinButton.hidden=false;
    let pinnedWindow=null;
    $("returnChat").onclick=function(){pinnedWindow?.close()};
    pinButton.onclick=async function(){
      if(pinnedWindow){window.focus();pinnedWindow.close();return}
      pinButton.disabled=true;
      try{
        const pinned=await window.documentPictureInPicture.requestWindow({width:520,height:500});
        pinnedWindow=pinned;
        pinned.addEventListener("pagehide",function(){
          document=window.document;
          document.body.insertBefore(chatSurface,pinnedNotice);
          pinnedNotice.hidden=true;
          pinnedWindow=null;
          $("pinLabel").textContent="置顶显示";
          $("windowMode").hidden=false;
          $("text").focus();
        },{once:true});
        pinned.document.documentElement.lang=document.documentElement.lang;
        pinned.document.title=document.title;
        pinned.document.addEventListener("keydown",quickChatKeydown);
        pinned.document.head.appendChild(document.querySelector("style").cloneNode(true));
        pinned.document.body.appendChild(chatSurface);
        document=pinned.document;
        pinnedNotice.hidden=false;
        $("pinLabel").textContent="取消置顶";
        $("windowMode").hidden=true;
        $("text").focus();
      }catch(error){
        pinnedWindow?.close();
        setStatus("当前宿主无法置顶，可以继续在此窗口对话。");
      }finally{pinButton.disabled=false}
    };
  }
  $("historyOpen").onclick=function(){ var next=!$("hud").classList.contains("history"); showHistory(next,next); };
  $("threadSearch").oninput=function(){renderThreads()};
  $("threadView").onchange=function(){renderThreads()};
  document.addEventListener("keydown",quickChatKeydown);
  if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.miniQuickChatResize) document.body.classList.add("mini-host");
  document.addEventListener("click",function(e){
    var copy=e.target.closest&&e.target.closest(".copy-code");
    if(!copy) return;
    var code=copy.parentNode.querySelector("pre");
    if(code&&navigator.clipboard) navigator.clipboard.writeText(code.innerText).then(function(){var old=copy.textContent;copy.textContent="已复制";setTimeout(function(){copy.textContent=old},1200)});
  });
  function quickChatKeydown(e){if(e.key!=="Escape" || e.isComposing || e.keyCode===229) return;
    if(!actions.hidden){e.preventDefault();showActions(false,true)}
    else if($("hud").classList.contains("history")){e.preventDefault();closeNavigation()}}
  function closeNavigation(){showHistory(false);(document.defaultView.matchMedia("(min-width:760px)").matches?$("newChat"):$("historyOpen")).focus()}
  $("historyClose").onclick=closeNavigation;
  $("newChat").onclick=function(){ $("newThread").click(); };
  $("newThreadBar").onclick=function(){$("newThread").click()};
  $("newThread").onclick=function(){
    summonerVoice.cancel();
    api("/api/threads",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}).then(function(d){
      var id=d.thread&&d.thread.id;
      if(!id){setStatus("新建失败");return}
      showHistory(false);
      $("text").focus();
      return refresh().then(function(){return selectThread(id)});
    });
  };
  $("attachFile").addEventListener("click",function(){ $("files").click(); });
  $("text").addEventListener("keydown",function(e){
    if(e.key!=="Enter" || e.altKey || e.isComposing || e.keyCode===229) return;
    if(e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey){
      if(busy){e.preventDefault();send("enqueue")}
      return;
    }
    var go=false;
    if(sendShortcut==="Enter") go=!e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
    else if(sendShortcut==="Cmd+Enter") go=e.metaKey && !e.ctrlKey;
    else if(sendShortcut==="Ctrl+Enter") go=e.ctrlKey && !e.metaKey;
    if(!go) return;
    e.preventDefault();
    send(busy?"steer":"create");
  });
  function refresh(){
    return api("/api/threads").then(function(d){
      threads=(d.threads||[]).slice().sort(function(a,b){
        return String(b.last_message_at||b.created_at||"").localeCompare(String(a.last_message_at||a.created_at||""));
      });
      renderThreads();
      renderProjects();
    });
  }
  var sec="threads";
  function showSec(name){
    sec=name;
    document.querySelectorAll(".list [data-sec]").forEach(function(b){
      if(b.getAttribute("data-sec")===name) b.setAttribute("aria-current","true");
      else b.removeAttribute("aria-current");
    });
    setExpanded(true);
    var heads={threads:"对话",packs:"场景",knowledge:"知识",skills:"技能",mcp:"MCP",browser:"浏览器"};
    $("threadSearchLabel").hidden=name!=="threads";
    $("threadOrganization").hidden=name!=="threads";
    $("projectOrganization").hidden=name!=="threads";
    if(name!=="threads") closeThreadMetadata();
    $("secHead").textContent=heads[name]||name;
    $("newThread").style.display=name==="threads"?"":"none";
    $("threads").style.display=name==="threads"?"":"none";
    $("composeList").style.display=name==="threads"?"none":"";
    if(name==="threads") return refresh();
    loadCompose(name);
  }
  var composeRevision=0;
  function loadCompose(name){
    var revision=++composeRevision,ownerThread=threadId;
    var target=$("composeList"),box=document.createElement("div");
    target.textContent="加载中…";
    function load(){
    function markEmpty(){
      if(box.children.length) return;
      var p=document.createElement("div");
      p.className="row muted";
      p.innerHTML="<strong>这一栏是空的</strong><small>没有可显示的项目</small>";
      box.appendChild(p);
    }
    if(name==="packs"){
      return api("/api/packs").then(function(d){
        (d.packs||[]).forEach(function(p){
          var b=document.createElement("button");
          b.className="row"+(p.overlay_eligible?"":" muted");
          b.innerHTML="<strong>"+esc(p.name||p.id)+"</strong><small>"+(p.overlay_eligible?"套到当前对话":"召唤器不可用")+"</small>";
          b.onclick=function(){
            if(threadId!==ownerThread){loadCompose(name);return}
            if(!threadId){setStatus("没有当前对话");return}
            if(!p.overlay_eligible){setStatus("这个场景不能在召唤器套用");return}
            api("/api/packs/apply",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pack_id:p.id,thread_id:threadId})}).then(function(r){
              setStatus((r&&r.error)||"已套到当前对话");
            });
          };
          box.appendChild(b);
        });
      }).catch(function(e){setStatus(String(e&&e.message||e))}).then(markEmpty);
    }
    if(name==="browser"){
      box.innerHTML='<p class="resource-note">连接现有 Chrome。后台连接会尽量避免展示窗口；需要查看操作时展示浏览器。网页操作仍需要已连接的 CMspark 扩展。</p>';
      [["后台连接",false],["展示浏览器",true]].forEach(function(item){var b=document.createElement("button");b.className="row";b.textContent=item[0];b.onclick=function(){attachChrome(item[1])};box.appendChild(b)});
      return api("/api/browser-status").then(function(d){if(d.error||d.type==="error"||typeof d.connected!=="boolean") throw new Error("无法读取浏览器连接状态");var p=document.createElement("p");p.className="resource-note";p.textContent=d.connected===true?"CMspark 扩展已连接":"尚未连接 CMspark 扩展";box.prepend(p)}).catch(function(){setStatus("无法读取浏览器连接状态")});
    }
    if(name==="mcp"){
      return api("/api/mcp").then(function(d){
        if(d.error||d.type==="error") throw new Error(d.error||"无法读取 MCP");
        var note=document.createElement("p");note.className="resource-note";note.textContent="查看已配置的服务。桌面配置编辑将在工作台管理功能中提供。";box.appendChild(note);
        (d.servers||[]).forEach(function(s){
          var row=document.createElement("div");row.className="row resource-readonly";
          row.innerHTML="<strong>"+esc(s.name||"")+"</strong><small>"+esc(({connected:"已连接",connecting:"连接中",disconnected:"未连接",error:"连接失败",dead:"已停止"})[s.connection&&s.connection.status]||"状态未知")+"</small>";
          box.appendChild(row);
        });
        if(!(d.servers||[]).length){var empty=document.createElement("p");empty.className="resource-note";empty.textContent="尚未配置 MCP 服务";box.appendChild(empty)}
      }).catch(function(e){setStatus(String(e&&e.message||e))});
    }
    if(name==="skills"){
      return Promise.all([api("/api/skills"), threadId?api("/api/thread",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:threadId})}):Promise.resolve({})]).then(function(pair){
        var ids=pair[1].active_skill_ids||[];
        // #230 overlay-acl：只读列表 + 入口说明；不再提供挂/摘按钮。
        // 文案只写已核实的行为：/技能名 只把技能挂到当前对话（pinSlashSkill 只增不删），
        // 停用走侧栏技能列表的勾选（ContextPanelBody → thread.update active_skill_ids）。
        var hint=document.createElement("div");
        hint.className="row";
        hint.style.cursor="default";
        hint.innerHTML="<small>输入 /技能名 可把该技能挂到当前对话；停用请在侧栏技能列表取消勾选</small>";
        box.appendChild(hint);
        (pair[0].skills||[]).forEach(function(s){
          var on=ids.indexOf(s.name)>=0;
          var row=document.createElement("div");
          row.className="row";
          row.style.cursor="default";
          row.innerHTML="<strong>"+esc(s.title||s.name)+"</strong><small>"+(on?"已用于本对话":"未用")+"</small>";
          box.appendChild(row);
        });
      }).catch(function(e){setStatus(String(e&&e.message||e))}).then(markEmpty);
    }
    if(name==="knowledge"){
      return Promise.all([api("/api/knowledge"), threadId?api("/api/thread",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:threadId})}):Promise.resolve({})]).then(function(pair){
        var cur=pair[1].active_knowledge_ids||[];
        (pair[0].docs||[]).forEach(function(k){
          var id=k.name||k.id;
          var on=cur.indexOf(id)>=0;
          var b=document.createElement("button");
          b.className="row";
          b.innerHTML="<strong>"+esc(k.title||id)+"</strong><small>"+(on?"已挂到本对话":"点击挂上")+"</small>";
          b.onclick=function(){
            if(threadId!==ownerThread){loadCompose(name);return}
            if(!threadId){setStatus("没有当前对话");return}
            var next=on?cur.filter(function(x){return x!==id}):cur.concat([id]);
            api("/api/knowledge/active",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:threadId,ids:next})}).then(function(d){if(d.error||d.type==="error") throw new Error(d.error||"保存失败");loadCompose("knowledge")}).catch(function(e){setStatus(String(e&&e.message||e))});
          };
          box.appendChild(b);
        });
      }).catch(function(e){setStatus(String(e&&e.message||e))}).then(markEmpty);
    }
    }
    return Promise.resolve(load()).then(function(){if(revision===composeRevision && sec===name && threadId===ownerThread){target.replaceChildren();while(box.firstChild)target.appendChild(box.firstChild)}});
  }
  document.querySelectorAll(".list [data-sec]").forEach(function(b){
    b.onclick=function(){showSec(b.getAttribute("data-sec"))};
  });
  $("composeList").style.display="none";
  function releaseLease(){
    if(!threadId) return;
    try{
      var body=new Blob([JSON.stringify({thread_id:threadId})],{type:"application/json"});
      navigator.sendBeacon(url("/api/lease/release"), body);
    }catch(e){}
  }
  function releaseLeaseAsync(){
    if(!threadId) return;
    try{
      api("/api/lease/release",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({thread_id:threadId})}).catch(function(){});
    }catch(e){}
  }
  window.addEventListener("pagehide", function(){
    meetingAssistant?.destroy();
    summonerVoice.cancel();
    if(meetingContinuous&&meetingContinuous.capture)meetingContinuous.capture.destroy();
    if(sttLive) stopStt(true);
    // A close that left only the video stop unconfirmed already ended the meeting, and so
    // did an earlier page when this one restored a meeting that its read found no longer
    // recording. A second end would reset a meeting that is already finished.
    if(meetingId && !(meetingContinuous && meetingContinuous.meetingEnded)){
      try{
        var body=new Blob([JSON.stringify({id:meetingId})],{type:"application/json"});
        navigator.sendBeacon(url("/api/meeting/end"), body);
      }catch(e){}
    }
    releaseLease();
  });
  function statusFromEvent(d){
    if(!d||typeof d!=="object") return "出错了";
    var data=d.data&&typeof d.data==="object"?d.data:{};
    var raw=String(d.error_code||data.error_code||d.error||"");
    var code=raw.indexOf("OVERLAY_STANDBY")>=0?"OVERLAY_STANDBY": raw.indexOf("LEASE_REV_MISMATCH")>=0?"LEASE_REV_MISMATCH": raw;
    var labels=Object.assign({}, ${JSON.stringify(SUMMONER_STATUS_LABELS)}, {BROWSER_UNAVAILABLE:CHROME_DOWN.cdp});
    if(code==="BROWSER_UNAVAILABLE"||String(raw).indexOf("BROWSER_UNAVAILABLE")>=0){
      showChromeCta("cdp");
      return CHROME_DOWN.cdp;
    }
    return labels[code]||d.error||d.message||raw||"出错了";
  }
  try{
    var es=new EventSource(url(opensInMeeting ? "/api/events?role=meeting" : "/api/events?role=chat"));
    es.onopen=function(){noteMeetingSseOpen();loadConversationSettings()};
    es.onerror=function(){noteMeetingSseError()};
    es.onmessage=function(ev){
      var d; try{d=JSON.parse(ev.data)}catch(e){return}
      var t=d&&d.type;
      if(t==="composer.lease"){
        if(d.thread_id && threadId && d.thread_id===threadId && d.holder==="panel"){
          setStatus("已在侧栏继续输入");
        }
        return;
      }
      composer.receive(d);
      messageRenderer.receive(d);
      if(t==="thread.updated" && d.thread){
        var updated=threads.find(function(item){return item.id===d.thread.id});
        if(updated){Object.assign(updated,d.thread);renderThreads()}
        return;
      }
      if(t==="thread.messages"){
        if(!threadId||d.thread_id!==threadId||!Array.isArray(d.messages))return;
        renderMsgs(d.messages,false);
        return;
      }
      if(t==="shell.meeting"){
        showMeetingDesk(true);window.focus();return;
      }
      if(t==="shell.close"){
        try{window.close()}catch(e){}
        return;
      }
      if(t==="overlay.cruise"){
        var lab=typeof d.cruise_label==="string"?d.cruise_label.trim():"";
        var chip=$("cruiseLabel");
        if(chip && lab){ chip.textContent=lab.slice(0,40); }
        return;
      }
      if(t==="overlay.settings"){
        applyConversationSettings(d);
        return;
      }
      if(t==="error"||t==="chat.error"||t==="file.upload_error"){
        if(d.thread_id&&threadId&&d.thread_id!==threadId) return;
        clearStreamMsg();
        setStatus(statusFromEvent(d));
        // Errors can be terminal OR a rejected steer while the old run continues.
        // The companion's run_status, not the error kind, owns the Stop/send state.
        reconcileThread(threadId,selectionRevision);
        return;
      }
      if(t==="chat.token"){
        if(d.thread_id&&threadId&&d.thread_id!==threadId) return;
        var tok=typeof d.content==="string"?d.content:"";
        if(threadId&&tok){setBusy(true);showStreamMsg(tok)}
        return;
      }
      if(t==="chat.user"||t==="chat.steered"||t==="chat.enqueued"){
        if(!threadId || d.thread_id!==threadId) return;
        if(t!=="chat.enqueued")setBusy(true);else startPoll();
      }
      if(t==="meeting.live.delta"){meetingAssistant?.event(d);return}
      if(t==="meeting.capture.status"){meetingSttEvent(d);return}
      if(t.indexOf("voice.stt.")===0 && summonerVoice.onEvent(d)) return;
      if(t==="voice.stt.partial" || t==="voice.stt.result"){
        meetingSttEvent(d);
        return;
      }
      if(t==="meeting.diarized"){
        paintDiarized(d);
        return;
      }
      if(t==="voice.stt.error"){
        meetingSttEvent(d);
        return;
      }
      // Meeting HTTP requests own their ACK/result. Uncorrelated SSE cannot switch
      // meetings, clear capture early, or display an older generation.
      if(t.indexOf("meeting.")===0) return;
      if(t==="mcp.confirm.pending"){
        setStatus(${JSON.stringify(SUMMONER_CONFIRM_NEED)});
        showConfirmCta();
        return;
      }
      if(t==="run_status"){
        if(d.thread_id&&threadId&&d.thread_id!==threadId) return;
        quickChatRun.runStatus(d.status==="llm");
      }
      if(t==="chat.done"||t==="chat.aborted"){
        if(d.thread_id&&threadId&&d.thread_id!==threadId) return;
        quickChatRun.terminal(d);
        return;
      }
      if(threadId && (t==="chat.user"||t==="file.uploaded")){
        reconcileThread(threadId,selectionRevision);
      }
    };
  }catch(e){}
  setExpanded(true);
  function initializeChat(){
    if(threadReady) return;
    threadReady=refresh().then(function(){
      if(wanted) return selectThread(wanted);
      if(threads[0]) return selectThread(threads[0].id);
    }).catch(function(e){setStatus(String(e&&e.message||e))});
  }
  // Selecting a thread takes its composer lease. Wait for an explicit return
  // to chat when this window was opened for meeting records.
  if(!opensInMeeting){ initializeChat(); focusInitialInput(); }
})();
}catch(e){try{var s=document.getElementById("status");if(s)s.textContent=String(e&&e.message||e)}catch(x){}}
</script>
</body>
</html>`
