// PowerShell invocation layer for the Windows HostAdapter — the ONLY place
// powershell.exe is spawned. Security contract (plan §D.10):
//   - execFile argv ONLY: "-NoProfile -NonInteractive -ExecutionPolicy Bypass
//     -File <script> ...args". No -Command, no string interpolation of
//     LLM-controlled values — they travel exclusively as argv elements.
//   - Scripts emit a single-line JSON document on stdout and exit 0; any
//     failure is a non-zero exit + stderr message.
//   - COM ProgID unregistered (0x80040154, e.g. New Outlook) is signalled via
//     the stderr prefix "CLASSNOTREG:<app-token>|<hint>" which rethrowPsError
//     maps to a typed WinAppNotAvailable.

import * as path from "path"
import * as fs from "fs"
import { execFile, type ExecFileException } from "child_process"
import { WinAppNotAvailable } from "../types"

export const PS_DEFAULT_TIMEOUT_MS = 15000
export const PS_HELLO_TIMEOUT_MS = 60000 // 60s for user to interact with Hello dialog (darwin parity)

/**
 * Resolve powershell.exe. Prefer the absolute System32 path:
 *   1. Robustness — the launcher environment may have a stripped PATH (e.g.
 *      Git Bash lacks WindowsPowerShell\v1.0; spawn then fails ENOENT).
 *   2. Security — an absolute path is immune to PATH-hijack (a malicious
 *      "powershell.exe" placed earlier in PATH).
 * Falls back to bare "powershell.exe" when the SystemRoot candidate is absent
 * (exotic layouts); the ENOENT then surfaces honestly at execFile time.
 */
export function resolvePowerShellExe(): string {
  const sysroot = process.env.SystemRoot || process.env.windir || "C:\\Windows"
  const candidate = path.join(
    sysroot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  )
  try {
    if (fs.existsSync(candidate)) return candidate
  } catch {
    // fall through to PATH lookup
  }
  return "powershell.exe"
}

export type PsRunner = (
  script: string,
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<string>

/**
 * Resolve a .ps1 script path. Search order: staged (packaged layout) → dist
 * (npm dev mode) → src (tsx dev / repo checkout). CMSPARK_WIN_SCRIPTS is a
 * dual-opt-in override (CMSPARK_ALLOW_WIN_SCRIPTS_OVERRIDE=1), same shape as
 * Darwin CMSPARK_HOST_BIN. NODE_ENV is not a switch — packaged SEA often
 * leaves it unset.
 */
export function resolveWinScript(name: string): string {
  if (process.env.CMSPARK_WIN_SCRIPTS) {
    if (process.env.CMSPARK_ALLOW_WIN_SCRIPTS_OVERRIDE === "1") {
      return path.join(process.env.CMSPARK_WIN_SCRIPTS, name)
    }
    throw new Error(
      "host-use/win: CMSPARK_WIN_SCRIPTS override ignored. " +
        "Set CMSPARK_ALLOW_WIN_SCRIPTS_OVERRIDE=1 to enable (dev/test only).",
    )
  }
  const candidates = [
    // 0. SEA exe layout: scripts staged next to the executable itself
    //    (dist-package/cmspark-windows-x64/host-scripts-win/). process.execPath
    //    is deterministic for a SEA; __dirname semantics vary, so this comes first.
    path.resolve(path.dirname(process.execPath), "host-scripts-win", name),
    // 1. Packaged: scripts staged next to the bundled companion entry.
    path.resolve(__dirname, "../../host-scripts-win", name),
    // 2. npm dev mode: companion/dist/host-use/win/ → companion/dist/host-scripts-win/.
    path.resolve(__dirname, "../host-scripts-win", name),
    // 3a. tsx dev: running from src/host-use/win/.
    path.resolve(__dirname, "scripts", name),
    // 3b. Built dev tree: companion/dist/host-use/win/ → companion/src/host-use/win/scripts.
    //     THREE levels up: dist/host-use/win → dist/host-use → dist → companion root.
    path.resolve(__dirname, "../../../src/host-use/win/scripts", name),
    // 3c. .test-dist runs are the same tree nested ONE level deeper
    //     (companion/.test-dist/src/host-use/win/), so they need FOUR. Without this the
    //     `.test-dist` case resolved to `.test-dist/src/host-use/win/scripts` (never exists)
    //     and silently fell through to the last-resort candidate, which is why tests that
    //     exercise a real script got an unexplained ENOENT. Found while adding the #572
    //     real-integration test.
    path.resolve(__dirname, "../../../../src/host-use/win/scripts", name),
  ]
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c
    } catch {
      // ignore — try next candidate
    }
  }
  // Fall back to the staged path (will ENOENT at execFile with a clear error
  // pointing at the missing script; better than a silent wrong path).
  return candidates[0]
}

/** Fixed first-party built DLL; never search PATH or the source scripts directory.
 * Missing output still yields the deterministic staged path for fake runners;
 * the real PS loader validates/refuses before any action.
 */
export function resolveComputerUiaNoFocusDll(): string {
  const name = "computer-uia-no-focus.dll"
  if (process.env.CMSPARK_WIN_SCRIPTS) {
    if (process.env.CMSPARK_ALLOW_WIN_SCRIPTS_OVERRIDE !== "1") throw new Error("host-use/win: DLL override requires CMSPARK_ALLOW_WIN_SCRIPTS_OVERRIDE=1")
    return path.resolve(process.env.CMSPARK_WIN_SCRIPTS, name)
  }
  const candidates = [
    path.resolve(path.dirname(process.execPath), "host-scripts-win", name),
    path.resolve(__dirname, "host-scripts-win", name),
    path.resolve(__dirname, "../../host-scripts-win", name),
    path.resolve(__dirname, "../host-scripts-win", name),
    path.resolve(__dirname, "../../../dist/host-scripts-win", name),
    path.resolve(__dirname, "../../../../dist/host-scripts-win", name),
  ]
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate } catch { /* try next fixed built layout */ }
  }
  return candidates[0]
}

/**
 * Default PsRunner. Spawns Windows PowerShell 5.1 (guaranteed on Win10/11 —
 * no pwsh dependency) with the hardened flag set. Resolves with stdout on
 * exit 0; rejects with the execFile error (carries .code exit code and
 * .stderr) otherwise.
 */
/**
 * `execFile`'s timeout kills the child and then waits for `close`. A Windows
 * PowerShell stuck in `GetWindowText` can ignore that kill, so the promise
 * never settles and the tool result is never posted. This timer rejects at
 * `timeoutMs` even when `close` does not arrive. The limit itself is unchanged.
 */
export function runBoundedFile(file: string, args: string[], opts: {
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  maxBuffer?: number
  windowsHide?: boolean
}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? PS_DEFAULT_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }
    const child = execFile(file, args, {
      encoding: "utf-8",
      env: opts.env,
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
      windowsHide: opts.windowsHide !== false,
    }, (err: ExecFileException | null, stdout, stderr) => {
      finish(() => {
        if (err) {
          const error = err as ExecFileException & { stdout?: string; stderr?: string }
          error.stdout = stdout
          error.stderr = stderr
          reject(error)
        } else resolve(String(stdout))
      })
    })
    const timer = setTimeout(() => {
      finish(() => {
        try { child.kill("SIGKILL") } catch { /* already gone */ }
        child.stdout?.destroy()
        child.stderr?.destroy()
        const error = new Error("powershell timed out") as NodeJS.ErrnoException & { killed?: boolean; stdout?: string; stderr?: string }
        error.code = "ETIMEDOUT"
        error.killed = true
        error.stdout = ""
        error.stderr = ""
        reject(error)
      })
    }, timeoutMs)
    timer.unref?.()
  })
}

export const runPs: PsRunner = async (script, args, opts) => {
  // PS7 -> Node -> Windows PowerShell inherits PS7 module search paths. Let
  // Windows PowerShell rebuild its own defaults; never mutate the parent env.
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") delete env[key]
  return runBoundedFile(resolvePowerShellExe(), [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args,
  ], {
    timeoutMs: opts?.timeoutMs ?? PS_DEFAULT_TIMEOUT_MS,
    env,
    // Y6 (WP3): execFile's default maxBuffer is 1MB — a dense full-window
    // OCR JSON (4K, CJK per-char words) can exceed it, and truncation
    // surfaces as a misleading JSON.parse crash. 16MB is bounded headroom;
    // a runaway script still dies at the timeout with a bounded buffer.
    maxBuffer: 16 * 1024 * 1024,
    // W8-windows: suppress the PowerShell console window on every ps1 call.
    // Without this, each spawn briefly shows a console window that:
    //   (a) is visible to the user (bad UX), and
    //   (b) steals the foreground — the post-injection foregroundHwnd()
    //       check then sees a PowerShell HWND instead of the target app,
    //       triggering a false-positive "foreground hijacked" task pause.
    windowsHide: true,
  })
}

/**
 * Parse the single-line JSON contract. Strict: the whole trimmed stdout must
 * be one JSON document — anything else means the script broke its contract.
 */
export function parsePsJson<T>(stdout: string, label: string): T {
  const trimmed = String(stdout).trim()
  try {
    return JSON.parse(trimmed) as T
  } catch (err) {
    throw new Error(`${label}: invalid JSON from powershell (${(err as Error).message})`)
  }
}

const CLASSNOTREG_PREFIX = "CLASSNOTREG:"

/**
 * Map a rejected runPs call to a typed error. CLASSNOTREG:<token>|<hint>
 * stderr → WinAppNotAvailable (typed New-Outlook/no-COM surface); any other
 * stderr → Error with the script's message preserved. Never swallows the
 * original error when no stderr is present.
 */
export function rethrowPsError(err: any, label: string): never {
  const stderr =
    err && typeof err === "object" && "stderr" in err && err.stderr
      ? String(err.stderr)
      : ""
  const classNotRegLine = stderr
    .split(/\r?\n/)
    .find((l) => l.startsWith(CLASSNOTREG_PREFIX))
  if (classNotRegLine) {
    const rest = classNotRegLine.slice(CLASSNOTREG_PREFIX.length)
    const sep = rest.indexOf("|")
    const token = (sep >= 0 ? rest.slice(0, sep) : rest).trim() || label
    const hint =
      (sep >= 0 ? rest.slice(sep + 1) : "").trim() ||
      "COM class not registered (0x80040154)"
    throw new WinAppNotAvailable(token, hint)
  }
  if (stderr.trim()) {
    throw new Error(`${label}: ${stderr.trim()}`)
  }
  throw err
}
