// Session project directories — explicit thread root → user default_root →
// the built-in ~/CMspark-project. The legacy plural directory is migration-only.

import * as fs from "fs"
import * as path from "path"
import * as os from "os"

export const CMSPARK_PROJECT_DIRNAME = "CMspark-project"
/** @deprecated Runtime name alias kept for existing imports. */
export const CMSPARK_PROJECTS_DIRNAME = CMSPARK_PROJECT_DIRNAME
export const LEGACY_CMSPARK_PROJECTS_DIRNAME = "CMspark-projects"

/** Safe folder segment from user/LLM title (no path separators). */
export function sanitizeProjectName(name: string): string {
  const raw = (name || "").trim()
  if (!raw) return `project-${Date.now().toString(36)}`
  // Keep CJK, letters, numbers, dash, underscore; collapse junk to -
  let s = raw
    .replace(/[\/\\:\0<>"|?*]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80)
  if (!s || s === "." || s === "..") s = `project-${Date.now().toString(36)}`
  return s
}

export function cmsparkProjectRoot(home = os.homedir()): string {
  return path.join(home, CMSPARK_PROJECT_DIRNAME)
}

/** @deprecated Use cmsparkProjectRoot. This returns the new singular root. */
export function cmsparkProjectsRoot(home = os.homedir()): string {
  return cmsparkProjectRoot(home)
}

export function legacyCmsparkProjectsRoot(home = os.homedir()): string {
  return path.join(home, LEGACY_CMSPARK_PROJECTS_DIRNAME)
}

function pathInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))
}

/**
 * Create only the built-in root. A user-selected root is never passed here:
 * selecting a directory grants no permission to chmod or silently recreate it.
 */
export function ensureBuiltinProjectRoot(
  home = os.homedir(),
): { ok: true; path: string } | { ok: false; error: string } {
  let homeReal: string
  try {
    homeReal = fs.realpathSync(home)
    if (!fs.statSync(homeReal).isDirectory()) throw new Error("not a directory")
  } catch {
    return { ok: false, error: `cannot create default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: cannot resolve home directory [default_sandbox_unavailable]` }
  }
  const base = cmsparkProjectRoot(homeReal)
  if (!pathInside(homeReal, base) || base === homeReal) {
    return { ok: false, error: `cannot create default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: path escapes home [default_sandbox_unavailable]` }
  }
  try {
    if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  } catch (e: any) {
    return { ok: false, error: `cannot create default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: ${e?.message || String(e)} [default_sandbox_unavailable]` }
  }
  try {
    const lst = fs.lstatSync(base)
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      return { ok: false, error: `cannot use default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: path is a symbolic link or not a directory [default_sandbox_unavailable]` }
    }
  } catch (e: any) {
    return { ok: false, error: `cannot create default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: ${e?.message || String(e)} [default_sandbox_unavailable]` }
  }
  // Only the application-owned built-in root receives this best-effort mode.
  try { fs.chmodSync(base, 0o700) } catch { /* filesystem may not support chmod */ }
  let rootReal: string
  try {
    rootReal = fs.realpathSync(base)
    if (path.normalize(rootReal) !== path.normalize(base) || !pathInside(homeReal, rootReal) || !fs.statSync(rootReal).isDirectory()) {
      return { ok: false, error: `cannot use default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: resolved path diverges [default_sandbox_unavailable]` }
    }
  } catch (e: any) {
    return { ok: false, error: `cannot create default sandbox ~/${CMSPARK_PROJECT_DIRNAME}: ${e?.message || String(e)} [default_sandbox_unavailable]` }
  }
  return { ok: true, path: rootReal }
}

/** Re-verify a previously picked directory. Never creates it or changes its mode. */
export function verifyUserProjectRoot(
  rawRoot: string,
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof rawRoot !== "string" || !rawRoot.trim() || rawRoot.includes("\0")) {
    return { ok: false, error: "default_root must be a non-empty absolute path" }
  }
  const candidate = path.resolve(rawRoot.trim())
  if (!path.isAbsolute(candidate)) return { ok: false, error: "default_root must be absolute" }
  try {
    const lst = fs.lstatSync(candidate)
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      return { ok: false, error: "selected project root is a symbolic link or not a directory" }
    }
    const real = fs.realpathSync(candidate)
    if (!fs.statSync(real).isDirectory()) return { ok: false, error: "selected project root is not a directory" }
    return { ok: true, path: real }
  } catch (e: any) {
    return { ok: false, error: `selected project root is unavailable: ${e?.message || String(e)}` }
  }
}

export type ProjectBaseSource = "workspace" | "default" | "builtin"

export function resolveProjectBase(opts: {
  workspaceRoot?: string | null
  defaultRoot?: string | null
  home?: string
  prefer?: "auto" | "workspace" | "home"
}): { ok: true; path: string; source: ProjectBaseSource } | { ok: false; error: string } {
  const prefer = opts.prefer || "auto"
  const explicit = typeof opts.workspaceRoot === "string" ? opts.workspaceRoot.trim() : ""
  if (explicit && (prefer === "auto" || prefer === "workspace")) {
    const verified = verifyUserProjectRoot(explicit)
    return verified.ok ? { ok: true, path: verified.path, source: "workspace" } : verified
  }
  if (prefer === "workspace") return { ok: false, error: "workspace_root not set or missing — pick a folder in 场景 first" }
  const configured = typeof opts.defaultRoot === "string" ? opts.defaultRoot.trim() : ""
  if (configured) {
    const verified = verifyUserProjectRoot(configured)
    return verified.ok ? { ok: true, path: verified.path, source: "default" } : verified
  }
  const ensured = ensureBuiltinProjectRoot(opts.home || os.homedir())
  return ensured.ok ? { ok: true, path: ensured.path, source: "builtin" } : ensured
}

/** Create a project below the same base used by workspace and PTY resolution. */
export function ensureProjectDir(opts: {
  name: string
  workspaceRoot?: string | null
  defaultRoot?: string | null
  /** Test/embedding home override; production uses os.homedir(). */
  home?: string
  prefer?: "auto" | "workspace" | "home"
}):
  | {
      ok: true
      path: string
      created: boolean
      base: string
      source: "workspace" | "home"
      baseSource: ProjectBaseSource
      relative: string
    }
  | { ok: false; error: string } {
  const name = sanitizeProjectName(opts.name)
  const baseRes = resolveProjectBase(opts)
  if (!baseRes.ok) return baseRes
  const base = baseRes.path
  const target = path.join(base, name)
  if (!pathInside(base, target) || target === base) {
    return { ok: false, error: "project path escapes allowed base" }
  }

  let created = false
  try {
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: false, mode: 0o700 })
      created = true
    } else {
      const lst = fs.lstatSync(target)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        return { ok: false, error: `path exists and is not a real directory: ${target}` }
      }
    }
    const targetReal = fs.realpathSync(target)
    if (!pathInside(base, targetReal) || targetReal === base) {
      return { ok: false, error: "project path escapes allowed base" }
    }
    return {
      ok: true,
      path: targetReal,
      created,
      base,
      source: baseRes.source === "workspace" ? "workspace" : "home",
      baseSource: baseRes.source,
      relative: name,
    }
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) }
  }
}
