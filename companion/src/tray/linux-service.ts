import { execFileSync } from "child_process"
import type { EventEmitter } from "events"

/** Packaged Linux Companion unit. The desktop entry starts this same unit. */
export const LINUX_COMPANION_UNIT = "cmspark-companion.service"

/**
 * systemd sets INVOCATION_ID on the service it is stopping or restarting.
 * That signal ends the tray unit only. Menu "quit" is what stops Companion.
 * A terminal Ctrl+C has no INVOCATION_ID and still stops Companion.
 */
export function traySignalStopsCompanion(platform: string, env: NodeJS.ProcessEnv): boolean {
  if (platform !== "linux") return true
  const id = env.INVOCATION_ID
  return typeof id !== "string" || id.length === 0
}

export function companionUnitLoaded(platform: string, loadState: string | null): boolean {
  return platform === "linux" && loadState === "loaded"
}

/**
 * An active user unit has to be stopped with systemctl. `daemon stop` is
 * ExecStop, so calling it from the tray drops the unit and the next launch
 * can leave a process systemd does not supervise. inactive/failed falls
 * through to `daemon stop` so a stray process can still be quit.
 */
export function stopThroughUserUnit(activeState: string | null): boolean {
  return activeState === "active" || activeState === "activating" || activeState === "deactivating"
}

export function userUnitArgv(verb: "start" | "stop"): [string, ...string[]] {
  return ["systemctl", "--user", verb, LINUX_COMPANION_UNIT]
}

/**
 * systray2 writes its menu protocol to the child stdin and never handles
 * EPIPE. systemd stops the whole tray cgroup, so that write happens after
 * the child is already gone and Node exits 1. A listener keeps the exit
 * code on the explicit process.exit path.
 */
export function ignoreBrokenPipe(stream: Pick<EventEmitter, "on"> | null | undefined): void {
  stream?.on("error", (err: NodeJS.ErrnoException) => {
    if (err?.code === "EPIPE") return
    console.error("[tray] pipe error:", err)
  })
}

export function readSystemctlUserShow(property: "LoadState" | "ActiveState"): string | null {
  if (process.platform !== "linux") return null
  try {
    const out = execFileSync(
      "systemctl",
      ["--user", "show", "-p", property, "--value", LINUX_COMPANION_UNIT],
      { encoding: "utf-8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] },
    )
    const value = out.trim()
    return value.length > 0 ? value : null
  } catch {
    return null
  }
}
