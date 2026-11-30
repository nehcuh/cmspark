import * as fs from "node:fs"
import * as path from "node:path"
import { ptyMigrationSnapshot } from "../pty/session"
import { desktopWorkspaceMigrationActivity, type DirectoryActivity } from "../desktop/workspace-activity"

export type { DirectoryActivity }

function pathInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel))
}

/** A live PTY outside the source is unknown: the start cwd is not a sandbox. */
export function ptyDirectoryActivity(source: string): DirectoryActivity {
  try {
    const snap = ptyMigrationSnapshot()
    if (!snap) return "idle"
    if (!snap.cwd) return "unknown"
    let cwd = ""
    try { cwd = fs.realpathSync(snap.cwd) } catch { return "unknown" }
    return pathInside(source, cwd) ? "busy" : "unknown"
  } catch {
    return "unknown"
  }
}

export function acpDirectoryActivity(source: string, threadIds: readonly string[]): DirectoryActivity {
  try {
    const { getAcpManager } = require("../acp/manager") as typeof import("../acp/manager")
    return getAcpManager().migrationActivity(source, threadIds, pathInside)
  } catch {
    return "unknown"
  }
}

export function combineDirectoryActivity(parts: DirectoryActivity[]): DirectoryActivity {
  if (parts.some(part => part !== "idle" && part !== "busy" && part !== "unknown")) return "unknown"
  if (parts.includes("unknown")) return "unknown"
  if (parts.includes("busy")) return "busy"
  return "idle"
}

/** ACP, embedded PTY, and desktop workspace. Any unknown or busy state blocks deletion. */
export function projectDirectoryActivity(source: string, threadIds: readonly string[]): DirectoryActivity {
  try {
    return combineDirectoryActivity([
      ptyDirectoryActivity(source),
      acpDirectoryActivity(source, threadIds),
      desktopWorkspaceMigrationActivity(threadIds),
    ])
  } catch {
    return "unknown"
  }
}
