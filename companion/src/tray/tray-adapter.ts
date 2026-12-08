// Unified Tray Adapter — abstracts Swift / systray2 / readline backends
//
// Every backend implements the same `UnifiedTray` interface so that
// `menu-bar-agent.ts` only talks to one contract regardless of platform.

import * as path from "path"
import * as fs from "fs"
import { getPlatform } from "../platform"
import { getSwiftTrayPath as resolveSwiftTrayPath } from "../paths"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TrayBackend = "swift" | "systray2" | "readline"

export type TrayActionType =
  | "start" | "stop" | "restart"
  | "status" | "logs" | "chrome" | "settings"
  | "autostart" | "quit"
  | "quick-action" | "recent-thread"
  | "show-pairing"
  | "summoner"
  | "summoner-toggle"
  | "mini-action"
  | "mini-toggle"
  | "mini-hotkeys"
  | "desktop"

export interface TrayMenuAction {
  type: TrayActionType
  payload?: Record<string, any>
  /** Present only on a Windows quick-chat menu selection, for the browser this selection starts. */
  onQuickChatWindowSpawned?: (browserPid: number, executable: string, startupTitle?: string) => void
}

export interface QuickActionItem {
  id: string
  title: string
  icon?: string
}

export interface RecentThreadItem {
  id: string
  title: string
  lastActivity?: string
}

export interface TrayConfig {
  wsPort: number
  wsHost: string
  pollIntervalMs: number
  statusFile: string
  configDir: string
}

export interface TrayDataProvider {
  getQuickActions(): QuickActionItem[] | Promise<QuickActionItem[]>
  getRecentThreads(): RecentThreadItem[] | Promise<RecentThreadItem[]>
}

// ---------------------------------------------------------------------------
// P0a Tray native confirmation — parallel channel to the WS Side Panel.
// ---------------------------------------------------------------------------

export interface TrayConfirmRequest {
  /** confirmationId from SecurityConfirmationManager — must echo back in response. */
  id: string
  toolName: string
  riskLevel: "low" | "medium" | "high" | "critical"
  /** Human-readable summary (from `fullPreview` / `code_preview`); user content. */
  summary: string
  /** Critical-API subset — drives "不可逆操作" badge. */
  criticalApis: string[]
  /** Milliseconds before auto-deny (mirrors SecurityConfirmationManager timeout). */
  timeoutMs: number
}

export interface TrayConfirmResponse {
  id: string
  approved: boolean
}

/** P3a HUD elevated confirm request (Swift HUD window; not tray popover). */
export interface HudConfirmRequest {
  id: string
  toolName: string
  riskLevel: string
  summary: string
  timeoutMs: number
}

export interface HudConfirmResponse {
  id: string
  approved: boolean
}

// ---------------------------------------------------------------------------
// Unified interface
// ---------------------------------------------------------------------------

export interface UnifiedTray {
  start(config: TrayConfig): Promise<void>
  updateStatus(status: "running" | "stopped" | "unknown", wsConnected: boolean, pid: number | null): void
  updateAutostart(enabled: boolean): void
  setMiniVisible?(visible: boolean): void
  setQuickActions(actions: QuickActionItem[]): void
  setRecentThreads(threads: RecentThreadItem[]): void
  onAction(callback: (action: TrayMenuAction) => void): void
  setDataProvider(provider: TrayDataProvider): void
  /**
   * Pop up a native window showing the WS pairing secret (Swift backend). Non-Swift
   * backends no-op here — the launcher falls back to clipboard-copy + notification.
   * `paired` hints whether the extension has ever paired (drives the window copy). */
  showPairingWindow(secret: string, paired: boolean): void
  /**
   * P0a — Pop a native confirmation dialog (Swift backend only). Resolves when the
   * user clicks Allow/Deny, when the timeout expires, or when cancelConfirm() is
   * called for this id. Non-Swift backends reject (caller falls back to WS only).
   *
   * Why: Side Panel confirmation makes Chrome frontmost → target app loses
   * foreground → CGEvent click lands wrong. Tray is a separate process; clicking
   * Allow here does not change foreground. See `tcc_cdhash_vs_activate` memory +
   * `capability-token-round1-synthesis` §P0a.
   */
  showConfirmDialog(req: TrayConfirmRequest): Promise<TrayConfirmResponse>
  /** Notify tray that a confirmation was resolved via another channel (close dialog). */
  cancelConfirm(id: string): void
  /**
   * P3a Native HUD spike — optional; only Swift implements for real.
   * Non-Swift backends may omit (callers use optional chaining).
   */
  openHud?(threadId: string, reason?: "spike" | "debug" | "escalate" | "tray"): void
  openHudAsync?(
    threadId: string,
    reason?: "spike" | "debug" | "escalate" | "tray",
    timeoutMs?: number,
  ): Promise<void>
  hydrateHud?(snapshot: import("../hud/protocol").HudHydratePayload): void
  showHudConfirm?(req: HudConfirmRequest): Promise<HudConfirmResponse>
  cancelHudConfirm?(id: string): void
  notifyHudConfirmResolved?(id: string, outcome: string): void
  standbyHud?(threadId: string, activeShell: "hud" | "cockpit", message: string): void
  /**
   * Summoner overlay stdin (Task 8 Node path / Task 9 Swift window).
   * Non-Swift backends omit these — callers use optional chaining (no-op).
   */
  sendSummoner?(cmd: import("../summoner/protocol").SummonerOutboundCmd): void
  openMiniMeeting?(port: number): void
  /** Swift WKWebView quick chat. Returns false when the native command cannot be sent. */
  openQuickChat?(port: number, threadId?: string): boolean
  openSummoner?(threadId: string): void
  hydrateSummoner?(payload: import("../summoner/protocol").SummonerHydratePayload): void
  /** Swift overlay → Node. Non-Swift backends omit (callers use optional chaining). */
  onSummonerEvent?(callback: (evt: import("../summoner/protocol").SummonerInboundEvt) => void): void
  /** Forward Swift companion.ui.rect into the companion daemon (S23). */
  onCompanionUiRect?(callback: (raw: unknown) => void): void
  stop(): Promise<void>
}

// ---------------------------------------------------------------------------
// Backend detection
// ---------------------------------------------------------------------------

/** Path to the compiled Swift tray binary */
function getSwiftTrayPath(): string {
  return resolveSwiftTrayPath()
}

/** Check whether the Swift tray binary exists on disk */
export function isSwiftTrayAvailable(): boolean {
  const binPath = getSwiftTrayPath()
  return fs.existsSync(binPath)
}

/**
 * Detect the best tray backend for the current platform.
 *
 * Priority:
 *  1. macOS with packaged Swift binary → 'swift'
 *  2. macOS without Swift / Windows (x64 + ARM64 via emulation) / Linux → 'systray2'
 *
 * Never returns 'readline': the readline terminal menu is only reachable as
 * an automatic fallback in startMenuBarAgent's tryOrder (menu-bar-agent.ts)
 * when the selected backend throws on start (e.g. systray2 spawn ENOENT, or
 * the helper exits before it prints ready). A crash after ready still
 * self-restarts via the bridge onExit handler instead of falling back.
 */
export function detectTrayBackend(): TrayBackend {
  const platform = getPlatform()

  if (platform === "darwin" && isSwiftTrayAvailable()) {
    return "swift"
  }

  // systray2 works on darwin-x86, win32 (x64 native + ARM64 via x86-64 emulation), linux-x64
  return "systray2"
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export async function createTray(backend?: TrayBackend): Promise<UnifiedTray> {
  const detected = backend || detectTrayBackend()

  switch (detected) {
    case "swift": {
      const { SwiftTrayAdapter } = require("./swift-tray-bridge") as typeof import("./swift-tray-bridge")
      return new SwiftTrayAdapter()
    }
    case "systray2": {
      const { SysTray2Adapter } = require("./systray2-bridge") as typeof import("./systray2-bridge")
      return new SysTray2Adapter()
    }
    case "readline": {
      const { ReadlineTrayAdapter } = require("./readline-tray") as typeof import("./readline-tray")
      return new ReadlineTrayAdapter()
    }
  }
}
