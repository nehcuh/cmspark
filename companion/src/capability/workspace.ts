// DevSec workspace — path containment + list/read under thread.workspace_root.
// Unbound threads resolve user default_root, then the built-in ~/CMspark-project.

import * as fs from "fs"
import * as path from "path"
import * as os from "os"
import { requireModule } from "./modules"
import { ensureBuiltinProjectRoot, verifyUserProjectRoot } from "./project-dir"
import { getConfig } from "../config"

const MAX_READ_BYTES = 512 * 1024
const MAX_LIST_ENTRIES = 500
const PICK_TTL_MS = 5 * 60 * 1000

/** Paths returned by native folder-picker; workspace.set may only bind these. */
let lastNativePick: { path: string; at: number } | null = null

export function recordNativePick(absPath: string): void {
  lastNativePick = { path: absPath, at: Date.now() }
}

/** Strip Windows `\\?\` long-path prefix so bind compares the same filesystem path. */
export function stripWinLongPathPrefix(p: string): string {
  return p.replace(/^\\\\\?\\/i, "").replace(/^\/\/\?\//, "")
}

/**
 * Compare two real paths for native-pick bind.
 * NTFS is case-insensitive; Node `realpathSync` preserves the *input* drive-letter
 * casing (`c:\` !== `C:\`), so a strict `!==` rejects a valid picker result on Windows.
 */
export function pathsEqualForBind(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const na = stripWinLongPathPrefix(path.normalize(a))
  const nb = stripWinLongPathPrefix(path.normalize(b))
  if (platform === "win32") return na.toLowerCase() === nb.toLowerCase()
  return na === nb
}

export function consumeNativePick(absPath: string): boolean {
  if (!lastNativePick) return false
  if (Date.now() - lastNativePick.at > PICK_TTL_MS) {
    lastNativePick = null
    return false
  }
  let a: string
  let b: string
  try {
    a = fs.realpathSync(absPath)
    b = fs.realpathSync(lastNativePick.path)
  } catch {
    return false
  }
  if (!pathsEqualForBind(a, b)) return false
  lastNativePick = null
  return true
}

/** Backward-compatible name for the built-in, application-owned root. */
export function ensureDefaultSandboxRoot(
  home = os.homedir(),
): { ok: true; path: string } | { ok: false; error: string } {
  return ensureBuiltinProjectRoot(home)
}

/**
 * Resolve explicit thread root → user default_root → built-in sandbox.
 * Explicit/user roots are only re-verified: never chmod or silently recreate them.
 */
export function resolveEffectiveWorkspaceRoot(
  workspaceRoot: string | null | undefined,
  home = os.homedir(),
  defaultRoot?: string | null,
): { ok: true; path: string; source: "explicit" | "default" | "sandbox" } | { ok: false; error: string } {
  if (typeof workspaceRoot === "string") {
    const explicit = workspaceRoot.trim()
    if (explicit) {
      const verified = verifyUserProjectRoot(explicit)
      if (!verified.ok) return verified
      // Preserve the existing explicit-path projection; list/read and PTY canonicalize below.
      return { ok: true, path: explicit, source: "explicit" }
    }
  }
  const configured = defaultRoot === undefined ? getConfig().project_directory?.default_root : defaultRoot
  if (typeof configured === "string" && configured.trim()) {
    const verified = verifyUserProjectRoot(configured)
    if (!verified.ok) return verified
    return { ok: true, path: verified.path, source: "default" }
  }
  const ensured = ensureDefaultSandboxRoot(home)
  if (!ensured.ok) return ensured
  return { ok: true, path: ensured.path, source: "sandbox" }
}

/**
 * Effective root for list/read: explicit thread.workspace_root wins;
 * else user default_root, else built-in ~/CMspark-project (created only for that built-in root).
 * Does NOT bind/write thread.workspace_root.
 */
export function effectiveWorkspaceRoot(
  workspaceRoot: string | null | undefined,
): string | null {
  const r = resolveEffectiveWorkspaceRoot(workspaceRoot)
  return r.ok ? r.path : null
}

export function resolveUnderWorkspace(
  workspaceRoot: string | null | undefined,
  relPath: string,
): { ok: true; abs: string } | { ok: false; error: string } {
  const rootRes = resolveEffectiveWorkspaceRoot(workspaceRoot)
  if (!rootRes.ok) {
    return { ok: false, error: rootRes.error }
  }
  const root = rootRes.path

  let rootReal: string
  try {
    rootReal = fs.realpathSync(root)
  } catch {
    return { ok: false, error: `workspace_root does not exist: ${root}` }
  }
  const st = fs.statSync(rootReal)
  if (!st.isDirectory()) return { ok: false, error: "workspace_root is not a directory" }

  const rel = relPath || "."
  if (path.isAbsolute(rel)) {
    return { ok: false, error: "absolute paths not allowed; use path relative to workspace_root" }
  }
  const joined = path.resolve(rootReal, rel)
  let targetReal: string
  try {
    targetReal = fs.existsSync(joined) ? fs.realpathSync(joined) : joined
  } catch {
    return { ok: false, error: `cannot resolve path: ${rel}` }
  }
  const relToRoot = path.relative(rootReal, targetReal)
  if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
    return { ok: false, error: "path escapes workspace_root" }
  }
  return { ok: true, abs: targetReal }
}

/**
 * Bind workspace_root. Path MUST come from a recent native folder-picker
 * (recordNativePick → consumeNativePick) — arbitrary WS paths are rejected.
 */
export function setWorkspaceRoot(rawPath: string): { ok: true; path: string } | { ok: false; error: string } {
  if (!rawPath || typeof rawPath !== "string") return { ok: false, error: "path required" }
  if (rawPath.includes("\0")) return { ok: false, error: "invalid path" }
  let abs = path.resolve(rawPath)
  try {
    abs = fs.realpathSync(abs)
  } catch {
    return { ok: false, error: `path does not exist: ${rawPath}` }
  }
  if (!fs.statSync(abs).isDirectory()) return { ok: false, error: "path is not a directory" }
  if (!consumeNativePick(abs)) {
    return {
      ok: false,
      error: "workspace path must come from a recent workspace.pick (native folder dialog)",
    }
  }
  return { ok: true, path: abs }
}

export function workspaceListDir(
  workspaceRoot: string | null | undefined,
  relPath: string = ".",
): { success: boolean; data?: any; error?: string } {
  const gate = requireModule("devsec-workspace")
  if (!gate.ok) return { success: false, error: gate.error }

  const resolved = resolveUnderWorkspace(workspaceRoot, relPath)
  if (!resolved.ok) return { success: false, error: resolved.error }

  try {
    const entries = fs.readdirSync(resolved.abs, { withFileTypes: true }).slice(0, MAX_LIST_ENTRIES)
    return {
      success: true,
      data: {
        path: relPath || ".",
        entries: entries.map((e) => ({
          name: e.name,
          type: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other",
        })),
        truncated: entries.length >= MAX_LIST_ENTRIES,
      },
    }
  } catch (e: any) {
    return { success: false, error: e?.message || String(e) }
  }
}

export function workspaceReadFile(
  workspaceRoot: string | null | undefined,
  relPath: string,
): { success: boolean; data?: any; error?: string } {
  const gate = requireModule("devsec-workspace")
  if (!gate.ok) return { success: false, error: gate.error }

  const resolved = resolveUnderWorkspace(workspaceRoot, relPath)
  if (!resolved.ok) return { success: false, error: resolved.error }

  try {
    if (!fs.existsSync(resolved.abs)) {
      // Agent-friendly message (matches classifyError recoverable "file not found" /
      // "not found") — avoid raw Node "ENOENT: no such file or directory, stat …"
      // which used to kill the turn as non_recoverable (thread n2486l).
      return {
        success: false,
        error: `file not found: ${relPath || "."} (list the directory with workspace_list_dir and pick an existing path)`,
      }
    }
    const st = fs.statSync(resolved.abs)
    if (!st.isFile()) return { success: false, error: "not a file" }
    if (st.size > MAX_READ_BYTES) {
      return {
        success: false,
        error: `file too large (${st.size} > ${MAX_READ_BYTES}); use a smaller file or external tools`,
        data: { error_code: "WORKSPACE_FILE_UNSUPPORTED" },
      }
    }
    const buf = fs.readFileSync(resolved.abs)
    // reject obvious binary
    if (buf.includes(0)) {
      return { success: false, error: "binary file not supported for workspace_read_file", data: { error_code: "WORKSPACE_FILE_UNSUPPORTED" } }
    }
    return {
      success: true,
      data: {
        path: relPath,
        size: st.size,
        content: buf.toString("utf-8"),
      },
    }
  } catch (e: any) {
    const code = e?.code as string | undefined
    if (code === "ENOENT") {
      return {
        success: false,
        error: `file not found: ${relPath || "."} (list the directory with workspace_list_dir and pick an existing path)`,
      }
    }
    return { success: false, error: e?.message || String(e) }
  }
}
