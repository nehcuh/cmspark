// SysTray2 Bridge — manages the systray2 cross-platform tray
//
// systray2 does not support submenus, so Quick Actions and Recent Threads
// are rendered as flat items with emoji prefixes and separator dividers.

import * as path from "path"
import * as fs from "fs"
import * as os from "os"
import { execFile, type ChildProcess } from "node:child_process"
import { resolvePowerShellExe, resolveWinScript } from "../host-use/win/powershell"

import {
  UnifiedTray,
  TrayConfig,
  TrayMenuAction,
  TrayDataProvider,
  QuickActionItem,
  RecentThreadItem,
} from "./tray-adapter"
import { ignoreBrokenPipe } from "./linux-service"

type TrayHelper = {
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown
}

/**
 * systray2's ready() resolves only after a `{type:"ready"}` line and rejects
 * only on the spawn `error` event. A helper that exits before that line does
 * neither, so the process can fall off the event loop with status 0 and never
 * reach the readline fallback. Stop the watcher once ready resolves: a later
 * crash still belongs to onExit.
 */
export function helperExitBeforeReady(
  current: () => TrayHelper | null | undefined,
): { promise: Promise<never>; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let helper: TrayHelper | null = null
  let stopped = false
  let rejectPromise: (error: Error) => void = () => {}
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (stopped) return
    stopped = true
    rejectPromise(new Error(
      `systray2 helper exited before ready (code ${code ?? "null"}, signal ${signal ?? "null"})`,
    ))
  }
  const watch = () => {
    if (stopped) return
    const child = current()
    if (!child) {
      // Keep the loop alive until the helper exists. An unref'd poll lets Node
      // exit 0 in the gap before the child is observable, which is the bug.
      timer = setTimeout(watch, 15)
      return
    }
    helper = child
    if (child.exitCode !== null || child.signalCode !== null) {
      onExit(child.exitCode, child.signalCode)
      return
    }
    child.once("exit", onExit)
  }
  const promise = new Promise<never>((_, reject) => {
    rejectPromise = reject
    watch()
  })
  return {
    promise,
    stop() {
      stopped = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      helper?.off("exit", onExit)
    },
  }
}

// ---------------------------------------------------------------------------
// Icon loading (base64 for systray2) — ICO → PNG → inline fallback
// ---------------------------------------------------------------------------

const FALLBACK_ICON = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

// systray2's resolveIcon() calls fs.pathExists() on the icon value —
// if it's a file path it reads & base64-encodes it, otherwise it's skipped.
// On Windows we MUST pass the file path; raw base64 is silently ignored.
function resolveIconPath(name: string): string {
  try {
    const { getAssetsDir } = require("../paths")
    const iconPath = path.join(getAssetsDir(), name)
    if (fs.existsSync(iconPath)) return iconPath
  } catch { /* fall through */ }
  console.warn(`[systray2] Icon file not found: ${name}, using fallback`)
  return FALLBACK_ICON
}

function getPlatformIconFile(status: string): string {
  if (process.platform === "win32") {
    return resolveIconPath(`tray-icon-${status}.ico`)
  }
  return resolveIconPath(`tray-icon-${status}.png`)
}

const SEP = { title: "---" }

function getIcon(status: string): string {
  switch (status) {
    case "running": return getPlatformIconFile("green")
    case "stopped": return getPlatformIconFile("red")
    default: return getPlatformIconFile("yellow")
  }
}

function getTooltip(status: string): string {
  switch (status) {
    case "running": return "CMspark — 运行中"
    case "stopped": return "CMspark — 已停止"
    default: return "CMspark — 状态未知"
  }
}

// ---------------------------------------------------------------------------
// SysTray2Adapter
// ---------------------------------------------------------------------------

export class SysTray2Adapter implements UnifiedTray {
  private systray: any = null
  private actionCallback: ((action: TrayMenuAction) => void) | null = null
  private dataProvider: TrayDataProvider | null = null
  private shuttingDown = false
  private respawnTimer: ReturnType<typeof setTimeout> | null = null

  // Cached state
  private status: string = "unknown"
  private autostartEnabled = false
  private miniVisible = false
  private quickActions: QuickActionItem[] = []
  private recentThreads: RecentThreadItem[] = []

  // seq_id → action mapping (rebuilt each time menu is constructed)
  private seqMap: TrayMenuAction[] = []

  // Debounce rebuild to avoid rapid kill/recreate cycles
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null

  // --- UnifiedTray ---

  async start(_config: TrayConfig): Promise<void> {
    const Tray = this.loadModule()
    const menu = this.buildMenu()

    const instance = new Tray({ menu, debug: !!process.env.CMSPARK_DEBUG, copyDir: process.platform !== "linux" })
    const early = helperExitBeforeReady(() => instance._process)
    try {
      await Promise.race([instance.ready(), early.promise])
    } finally {
      early.stop()
    }
    ignoreBrokenPipe(instance._process?.stdin)
    console.log("[tray] Started with systray2 backend")
    console.log("[tray] Platform:", process.platform, "Arch:", process.arch)

    instance.onClick((action: any) => {
      const seqId = action?.seq_id
      console.log("[systray2] onClick seq_id:", seqId, "seqMap length:", this.seqMap.length)
      if (typeof seqId !== "number" || seqId < 0 || seqId >= this.seqMap.length) {
        console.error("[systray2] Invalid seq_id:", seqId, "seqMap length:", this.seqMap.length)
        return
      }
      const mapped = this.seqMap[seqId]
      console.log("[systray2] Mapped action:", mapped?.type)
      if (mapped && this.actionCallback) {
        const onQuickChatWindowSpawned = process.platform === "win32" && mapped.type === "summoner"
          ? this.quickChatForegroundHandoff(instance) : undefined
        this.actionCallback(onQuickChatWindowSpawned ? { ...mapped, onQuickChatWindowSpawned } : mapped)
      }
      if (mapped?.type === "quit") {
        this.shuttingDown = true
        // kill(false): let handleAction('quit') call process.exit(0) explicitly,
        // don't let systray2 do it — that would skip our cleanup.
        instance.kill(false).catch(() => {})
      }
    })

    instance.onExit(() => {
      this.systray = null
      if (this.shuttingDown) return
      console.warn("[systray2] Tray process exited unexpectedly, attempting restart in 3s...")
      this.respawnTimer = setTimeout(async () => {
        if (this.shuttingDown) return
        try {
          await this.start({} as TrayConfig)
          console.log("[systray2] Tray restarted successfully")
        } catch (err: any) {
          console.error("[systray2] Tray restart failed:", err.message)
        }
      }, 3000)
    })

    instance.onError((err: any) => console.error("[systray2] Error:", err))
    this.systray = instance
  }

  updateStatus(status: "running" | "stopped" | "unknown", _wsConnected: boolean, _pid: number | null): void {
    if (this.status === status) return
    this.status = status
    this.rebuild()
  }

  updateAutostart(enabled: boolean): void {
    if (this.autostartEnabled === enabled) return
    this.autostartEnabled = enabled
    this.rebuild()
  }

  setMiniVisible(visible: boolean): void {
    if (this.miniVisible === visible) return
    this.miniVisible = visible
    this.rebuild()
  }

  setQuickActions(actions: QuickActionItem[]): void {
    if (JSON.stringify(this.quickActions) === JSON.stringify(actions)) return
    this.quickActions = actions
    this.rebuild()
  }

  setRecentThreads(threads: RecentThreadItem[]): void {
    if (JSON.stringify(this.recentThreads) === JSON.stringify(threads)) return
    this.recentThreads = threads
    this.rebuild()
  }

  onAction(callback: (action: TrayMenuAction) => void): void {
    this.actionCallback = callback
  }

  setDataProvider(provider: TrayDataProvider): void {
    this.dataProvider = provider
  }

  // systray2 is menu-only (no rich window). The launcher handles the pairing-code
  // popup for this backend itself via clipboard-copy + notification.
  showPairingWindow(_secret: string, _paired: boolean): void { /* no-op */ }

  // P0a: systray2 has no native confirmation dialog. Returns a promise that never
  // resolves so Promise.race falls back to the WS Side Panel. Swift is the only
  // backend that implements showConfirmDialog for real.
  showConfirmDialog(): Promise<never> { return new Promise(() => {}) }
  cancelConfirm(_id: string): void { /* no-op */ }

  // Native overlay chrome is Swift-only. C-thin HTML shell is opened via menu action "summoner".
  sendSummoner(_cmd: import("../summoner/protocol").SummonerOutboundCmd): void { /* no-op */ }
  openSummoner(_threadId: string): void {
    this.actionCallback?.({ type: "summoner" })
  }
  hydrateSummoner(_payload: import("../summoner/protocol").SummonerHydratePayload): void { /* no-op */ }

  /** Service-manager teardown: the child is already being killed. Do not write to it. */
  abandon(): void {
    this.shuttingDown = true
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer)
      this.respawnTimer = null
    }
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer)
      this.rebuildTimer = null
    }
    this.systray = null
  }

  async stop(): Promise<void> {
    this.shuttingDown = true
    if (this.systray) {
      // kill(false): caller (stopMenuBarAgent/handleAction) handles process.exit(0)
      await this.systray.kill(false).catch(() => {})
      this.systray = null
    }
  }

  // --- Internals ---

  private quickChatForegroundHandoff(instance: { process?: ChildProcess }): TrayMenuAction["onQuickChatWindowSpawned"] {
    const tray = instance.process
    const trayPid = tray?.pid; console.log("FG_SOURCE", trayPid, this.systray === instance, Date.now())
    if (!tray || !trayPid || this.systray !== instance) return
    // On Windows Node 22's uv_uptime reads GetTickCount64, the clock used by GetLastInputInfo.
    const selectionTick = Math.round(os.uptime() * 1000)
    let used = false
    return (browserPid, executable) => {
      console.log("FG_SPAWN", browserPid, executable, this.systray === instance, tray.exitCode, tray.signalCode, selectionTick, Date.now()); if (used || this.systray !== instance || tray.exitCode !== null || tray.signalCode !== null) return
      used = true
      const unavailable = () => console.warn("[systray2] Quick-chat foreground handoff unavailable")
      try {
        execFile(resolvePowerShellExe(), [
          "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", resolveWinScript("quick-chat-foreground.ps1"),
          String(trayPid), String(browserPid), executable, String(selectionTick), String(Date.now()),
        ], { windowsHide: true, timeout: 10_000 }, (error, stdout, stderr) => { console.log("FG_RECEIPT", Date.now(), String(stdout).slice(-1600), String(stderr).slice(-500), error?.code); if (error) unavailable() })
      } catch {
        unavailable()
      }
    }
  }

  private buildMenu() {
    this.seqMap = []
    const running = this.status === "running"
    const items: any[] = []

    const push = (title: string, mapping: TrayMenuAction, opts?: { enabled?: boolean; checked?: boolean }) => {
      items.push({
        title,
        tooltip: title,
        checked: opts?.checked ?? false,
        enabled: opts?.enabled ?? true,
      })
      this.seqMap.push(mapping)
    }

    push("快速对话", { type: "summoner" })
    push("只读工作台…", { type: "desktop" })

    items.push(SEP)
    this.seqMap.push({ type: "status" })

    // Start / Stop / Restart
    push("启动 Companion", { type: "start" }, { enabled: !running })
    push("停止 Companion", { type: "stop" }, { enabled: running })
    push("重启 Companion", { type: "restart" }, { enabled: running })

    items.push(SEP)
    this.seqMap.push({ type: "status" })

    // Status detail
    push("状态详情", { type: "status" })
    if (process.platform === "linux" || process.platform === "win32") {
      push("显示 Mini 桌面小球", { type: "mini-toggle" }, { checked: this.miniVisible })
    }
    if (process.platform === "win32") {
      push("Mini 快捷键设置", { type: "mini-hotkeys" })
    }

    // Quick Actions
    if (this.quickActions.length > 0) {
      items.push(SEP)
      this.seqMap.push({ type: "status" })
      push("快速操作", { type: "status" }, { enabled: false })
      for (const qa of this.quickActions) {
        push(`  ${qa.title}`, { type: "quick-action", payload: { id: qa.id } })
      }
    }

    // Recent Threads
    if (this.recentThreads.length > 0) {
      items.push(SEP)
      this.seqMap.push({ type: "status" })
      push("最近对话", { type: "status" }, { enabled: false })
      for (const t of this.recentThreads) {
        push(`  > ${t.title}`, { type: "recent-thread", payload: { id: t.id } })
      }
    }

    items.push(SEP)
    this.seqMap.push({ type: "status" })

    push("打开日志目录", { type: "logs" })
    push("打开 Chrome", { type: "chrome" })
    push("显示配对码", { type: "show-pairing" })
    push("设置", { type: "settings" })

    items.push(SEP)
    this.seqMap.push({ type: "status" })

    push("开机自启", { type: "autostart" }, { checked: this.autostartEnabled })

    items.push(SEP)
    this.seqMap.push({ type: "status" })

    push("退出（停止服务）", { type: "quit" })

    return {
      icon: getIcon(this.status),
      title: "",
      tooltip: getTooltip(this.status),
      isTemplateIcon: false,
      items,
    }
  }

  private isRebuilding = false
  private needsRebuild = false

  private async rebuild(): Promise<void> {
    if (!this.systray) return
    if (this.isRebuilding) {
      // Coalesce concurrent rebuild requests while a rebuild is in flight
      this.needsRebuild = true
      return
    }
    if (this.rebuildTimer) {
      clearTimeout(this.rebuildTimer)
    }
    this.rebuildTimer = setTimeout(async () => {
      this.rebuildTimer = null
      this.isRebuilding = true
      // systray2's update-menu does not refresh the internalIdMap, causing click
      // events to map to stale items after the menu structure changes.
      // Work around by killing and recreating the tray instance.
      // IMPORTANT: kill(false) — do NOT let systray2 call process.exit(0).
      // The default kill() has exitNode=true which terminates the whole Node process,
      // which would kill the app on every status change that triggers a rebuild.
      const wasShuttingDown = this.shuttingDown
      this.shuttingDown = true
      try {
        await this.systray.kill(false)
      } catch {
        // ignore
      }
      this.systray = null
      this.shuttingDown = wasShuttingDown
      try {
        await this.start({} as TrayConfig)
      } catch (err: any) {
        console.error("[systray2] Failed to recreate tray:", err.message)
      } finally {
        this.isRebuilding = false
        if (this.needsRebuild) {
          this.needsRebuild = false
          this.rebuild()
        }
      }
    }, 500)
  }

  private loadModule(): any {
    // In Node.js SEA mode, the standard require() cannot resolve npm packages
    // from the filesystem — it only finds built-in modules.
    // __filename is the executable in SEA, the bundle in portable builds, and
    // this module in npm builds. Each resolves the dependencies of its own app.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Module = require("module") as typeof import("module")
    const localRequire = Module.createRequire(__filename)
    const mod = localRequire("systray2")
    return (mod as any).default || (mod as any).SysTray || mod
  }
}
