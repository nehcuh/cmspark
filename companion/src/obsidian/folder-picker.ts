// Native OS folder-picker for selecting the Obsidian vault path.
//
// Chrome extensions can't read the real absolute path of a user-selected folder (the
// File.path property is unreliable/hidden for security in MV3), so the picker runs in the
// companion — a local Node process with full FS access. macOS uses osascript `choose folder`
// (CMspark already drives osascript elsewhere); Linux uses zenity; Windows uses PowerShell's
// FolderBrowserDialog. Each surfaces the platform's real native dialog and returns the chosen
// absolute path; the UI just triggers it and adopts the result.

import { execFile } from "child_process"
import { promisify } from "util"
import * as fs from "fs"
import * as os from "os"
import * as nodePath from "path"
import { isLinux, isMacOS, isWindows } from "../platform"
import { OSASCRIPT_BIN } from "../process-path"

const execFileP = promisify(execFile)
const PICK_TIMEOUT_MS = 120000 // the dialog blocks until the user picks/cancels
/** Native dialog title — export is Markdown; this folder is optional convention source. */
const MARKDOWN_FOLDER_PROMPT = "选择 Markdown 笔记文件夹"
/** Dialog title for 编程接力 / 场景「选择工作区」. */
export const WORKSPACE_FOLDER_PROMPT = "选择工作区文件夹"

export interface PickResult {
  path?: string
  error?: string
}

function escapeAppleScriptString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

/** `choose folder default location` must be an existing directory; a not-yet-created
 *  workspace (e.g. ~/CMspark-project) cannot coerce to alias and raises -1700. Fall back
 *  to the nearest existing ancestor, then the home directory. */
export function macOSPickerInitialPath(initialPath?: string): string | undefined {
  const raw = (initialPath || "").trim()
  if (!raw) return undefined
  let candidate = nodePath.resolve(raw)
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate
    } catch { /* keep walking up */ }
    const parent = nodePath.dirname(candidate)
    if (parent === candidate) break
    candidate = parent
  }
  try {
    const home = os.homedir()
    if (fs.statSync(home).isDirectory()) return home
  } catch { /* no usable default */ }
  return undefined
}

function macOSDefaultLocationClause(initialPath?: string): string {
  const safe = macOSPickerInitialPath(initialPath)
  return safe ? ` default location (POSIX file "${escapeAppleScriptString(safe)}")` : ""
}

function psSingleQuote(s: string): string {
  return s.replace(/\r?\n/g, " ").replace(/'/g, "''")
}

/** Decode picker stdout. PowerShell 5.1 may emit a BOM and CRLF. */
export function parsePickerStdout(stdout: string | Buffer): string {
  const s = Buffer.isBuffer(stdout) ? stdout.toString("utf8") : String(stdout)
  return s.replace(/^\uFEFF/, "").trim()
}

/**
 * Resolve Windows PowerShell 5.1 by absolute path. Bare `"powershell"` fails when
 * PATH is stripped (Git Bash / hidden VBS launcher) — same class as OSASCRIPT_BIN.
 */
export function resolveWindowsPowerShell(): string {
  const sysroot = process.env.SystemRoot || process.env.windir || "C:\\Windows"
  const candidate = nodePath.join(
    sysroot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  )
  try {
    if (fs.existsSync(candidate)) return candidate
  } catch {
    /* PATH fallback */
  }
  return "powershell.exe"
}

/**
 * Windows folder pick from a hidden user-session daemon.
 *
 * Must NOT: custom IFileOpenDialog vtable (AV), owner HWND from Chrome,
 * BrowseForFolder-null → exit 0 (skips fallback, looks like cancel),
 * or Node `windowsHide: true` (CREATE_NO_WINDOW, dialog never maps).
 * One path: FolderBrowserDialog + on-screen TopMost owner. PowerShell is
 * spawned with windowsHide:false / -WindowStyle Hidden (SW_HIDE, still a
 * desktop). UTF-8 stdout: PS 5.1 defaults to ANSI (CP936).
 */
export function buildWindowsFolderPickScript(prompt: string, initialPath?: string): string {
  const title = psSingleQuote(prompt)
  return [
    "$utf8 = New-Object System.Text.UTF8Encoding $false",
    "[Console]::OutputEncoding = $utf8",
    "$OutputEncoding = $utf8",
    `$title = '${title}'`,
    "$ErrorActionPreference = 'Stop'",
    "try {",
    "  Add-Type -AssemblyName System.Windows.Forms",
    "  Add-Type -AssemblyName System.Drawing",
    "  [System.Windows.Forms.Application]::EnableVisualStyles()",
    "  $d = New-Object System.Windows.Forms.FolderBrowserDialog",
    "  $d.Description = $title",
    "  $d.ShowNewFolderButton = $true",
    "  $d.RootFolder = [System.Environment+SpecialFolder]::Desktop",
    ...(initialPath ? [`  $d.SelectedPath = '${psSingleQuote(initialPath)}'`] : []),
    "  try { $d.UseDescriptionForTitle = $true } catch {}",
    "  $f = New-Object System.Windows.Forms.Form",
    "  $f.TopMost = $true",
    "  $f.ShowInTaskbar = $false",
    "  $f.StartPosition = 'CenterScreen'",
    "  $f.Size = New-Object System.Drawing.Size(40, 40)",
    "  $null = $f.Show()",
    "  try { $f.Activate() } catch {}",
    "  $r = $d.ShowDialog($f)",
    "  $f.Close(); $f.Dispose()",
    "  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) {",
    "    [Console]::Out.Write($d.SelectedPath)",
    "    exit 0",
    "  }",
    "  exit 3",
    "} catch {",
    "  $m = $_.Exception.Message",
    "  if (-not $m) { $m = $_.FullyQualifiedErrorId }",
    "  [Console]::Error.Write(('WinForms: ' + $m))",
    "  exit 2",
    "}",
  ].join("\n")
}

export function buildWindowsFilePickScript(prompt: string, filter?: string): string {
  const title = psSingleQuote(prompt)
  const flt = psSingleQuote(filter || "Executable|*.exe;python.exe;pythonw.exe|All files|*.*")
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "[System.Windows.Forms.Application]::EnableVisualStyles()",
    "$utf8 = New-Object System.Text.UTF8Encoding $false",
    "[Console]::OutputEncoding = $utf8",
    "$OutputEncoding = $utf8",
    "$d = New-Object System.Windows.Forms.OpenFileDialog",
    `$d.Title = '${title}'`,
    `$d.Filter = '${flt}'`,
    "$d.CheckFileExists = $true",
    "$f = New-Object System.Windows.Forms.Form",
    "$f.TopMost = $true",
    "$f.ShowInTaskbar = $false",
    "$f.StartPosition = 'CenterScreen'",
    "$f.Opacity = 0.01",
    "$f.Size = New-Object System.Drawing.Size(8, 8)",
    "$null = $f.Show()",
    "try { $f.Activate() } catch {}",
    "$r = $d.ShowDialog($f)",
    "$f.Close()",
    "$f.Dispose()",
    "if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.FileName) {",
    "  [Console]::Out.Write($d.FileName)",
    "  exit 0",
    "}",
    "exit 3",
  ].join("; ")
}

async function runWindowsFormsDialog(script: string, failLabel: string): Promise<PickResult> {
  const exe = resolveWindowsPowerShell()
  const tmp = nodePath.join(os.tmpdir(), `cmspark-pick-${process.pid}-${Date.now()}.ps1`)
  try {
    fs.writeFileSync(tmp, `\uFEFF${script}`, "utf8")
    // Hidden daemon uses CREATE_NO_WINDOW; a nested CREATE_NO_WINDOW child cannot
    // map a dialog onto the interactive desktop. -WindowStyle Hidden is SW_HIDE
    // (still a window station), not CREATE_NO_WINDOW.
    const { stdout } = await execFileP(
      exe,
      ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-File", tmp],
      {
        timeout: PICK_TIMEOUT_MS,
        windowsHide: false,
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
      },
    )
    const picked = parsePickerStdout(stdout)
    return picked ? { path: picked } : { error: "对话框未能显示，请重试" }
  } catch (e: any) {
    if (e.killed || e.signal) return { error: "选择超时，请重试" }
    const status = typeof e.status === "number" ? e.status : Number(e.code)
    if (status === 3) return { error: "cancelled" }
    const stderr = String(e.stderr || "").trim()
    const msg = String(e.message || "")
    const short = (stderr || msg.replace(/\s*Command failed:[\s\S]*$/, "").trim() || msg).slice(0, 200)
    return { error: `${failLabel}: ${short}` }
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* ignore */
    }
  }
}

/** Open the OS native folder-picker. Returns {path} on success, {error:"cancelled"} if the
 *  user dismissed it, or {error} describing the failure. */
export async function pickFolderNative(prompt?: string, initialPath?: string): Promise<PickResult> {
  const title = (prompt && prompt.trim()) || MARKDOWN_FOLDER_PROMPT
  try {
    if (isMacOS()) return await pickMacOS(title, initialPath)
    if (isLinux()) return await pickLinux(title, initialPath)
    if (isWindows()) return await pickWindows(title, initialPath)
    return { error: "当前平台不支持图形化选择文件夹,请手动输入路径" }
  } catch (e: any) {
    return { error: `选择文件夹失败: ${e.message || String(e)}` }
  }
}

function trimTrailingSlash(p: string): string {
  const s = p.trim()
  return s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s
}

/** Distinguish timeout from cancellation and Automation denial. */
export function classifyMacOSPickError(e: any): { kind: "cancel" | "timeout" | "denied" | "other"; message: string } {
  // execFile.message echoes the command, including the caller's prompt. Prefer
  // stderr so words in that prompt cannot masquerade as cancellation/denial.
  const msg = String(e?.stderr || e?.message || "").trim()
  // execFile timeout kills the child (killed=true) — the dialog was likely hidden behind
  // other windows and the user never saw it (real-run 2026-09-27).
  if (e?.killed || /timed? ?out|ETIMEDOUT/i.test(msg)) {
    return { kind: "timeout", message: `对话框超时（${Math.round(PICK_TIMEOUT_MS / 1000)} 秒未选择）。对话框可能开在其它窗口后面，请重试` }
  }
  if (/user cancel(?:ed|led)|\(-128\)|error\s+-128\b/i.test(msg)) return { kind: "cancel", message: "cancelled" }
  if (/-1743\b|not allowed to send|not authorized to send/i.test(msg)) return { kind: "denied", message: msg }
  return { kind: "other", message: msg }
}

async function pickMacOSPlain(prompt: string, initialPath?: string): Promise<PickResult> {
  // `choose folder` returns an alias; `POSIX path of` yields the path (with a trailing slash).
  // Cancel → osascript exits non-zero with "User canceled" / error -128 in stderr.
  const location = macOSDefaultLocationClause(initialPath)
  const script = `POSIX path of (choose folder with prompt "${escapeAppleScriptString(prompt)}"${location})`
  const { stdout } = await execFileP(OSASCRIPT_BIN, ["-e", script], { timeout: PICK_TIMEOUT_MS })
  const p = trimTrailingSlash(stdout)
  return p ? { path: p } : { error: "未选择文件夹" }
}

async function pickMacOS(prompt: string, initialPath?: string): Promise<PickResult> {
  // #542: a companion daemon spawned in the background shows the dialog BEHIND the
  // user's windows; the pick then times out and the relay panel start dies silently.
  // First try binding the dialog to the frontmost app so it actually appears in front.
  const location = macOSDefaultLocationClause(initialPath)
  const frontScript =
    `tell application (path to frontmost application as text) to ` +
    `POSIX path of (choose folder with prompt "${escapeAppleScriptString(prompt)}"${location})`
  try {
    const { stdout } = await execFileP(OSASCRIPT_BIN, ["-e", frontScript], { timeout: PICK_TIMEOUT_MS })
    const p = trimTrailingSlash(stdout)
    return p ? { path: p } : { error: "未选择文件夹" }
  } catch (e: any) {
    const c = classifyMacOSPickError(e)
    if (c.kind === "cancel") return { error: "cancelled" }
    if (c.kind === "timeout") return { error: c.message }
    // Any other front-tell failure (Automation denied -1743, no frontmost app, …):
    // degrade to the plain dialog exactly once rather than failing the whole pick.
    try {
      return await pickMacOSPlain(prompt, initialPath)
    } catch (e2: any) {
      const c2 = classifyMacOSPickError(e2)
      if (c2.kind === "cancel") return { error: "cancelled" }
      if (c2.kind === "timeout") return { error: c2.message }
      return { error: `macOS 文件夹对话框失败: ${c2.message.slice(0, 160)}` }
    }
  }
}

async function pickLinux(prompt: string, initialPath?: string): Promise<PickResult> {
  // zenity exits 0 with the path on stdout; exit 1 if cancelled; non-zero/ENOENT if missing.
  try {
    const { stdout } = await execFileP(
      "zenity",
      ["--file-selection", "--directory", `--title=${prompt}`, ...(initialPath ? [`--filename=${initialPath.replace(/\/$/, "")}/`] : [])],
      { timeout: PICK_TIMEOUT_MS },
    )
    const p = trimTrailingSlash(stdout)
    return p ? { path: p } : { error: "cancelled" }
  } catch (e: any) {
    const msg = ((e.stderr || "") + " " + (e.message || "")).toString()
    if (e.code === "ENOENT") return { error: prompt === WORKSPACE_FOLDER_PROMPT
      ? "未安装 zenity。可在对话中请求助手安装（需启用 shell 并按现有规则确认）；安装成功后重新选择工作区"
      : "未安装 zenity,请手动输入路径(或在对话中请求助手安装 zenity)" }
    if (e.code === 1 || /cancel/i.test(msg)) return { error: "cancelled" }
    return { error: `zenity 失败: ${msg.slice(0, 160)}` }
  }
}

async function pickWindows(prompt: string, initialPath?: string): Promise<PickResult> {
  return runWindowsFormsDialog(buildWindowsFolderPickScript(prompt, initialPath), "Windows 文件夹对话框失败")
}

/**
 * Native OS file-picker (single file). Used for selecting a Python interpreter.
 * Same platform backends as pickFolderNative; returns absolute path.
 */
export async function pickFileNative(opts?: {
  prompt?: string
  /** macOS ofi types e.g. {"public.unix-executable"} — best-effort filter */
  macTypes?: string[]
  /** PowerShell OpenFileDialog.Filter */
  windowsFilter?: string
}): Promise<PickResult> {
  const prompt = opts?.prompt || "选择文件"
  try {
    if (isMacOS()) return await pickFileMacOS(prompt)
    if (isLinux()) return await pickFileLinux(prompt)
    if (isWindows()) return await pickFileWindows(prompt, opts?.windowsFilter)
    return { error: "当前平台不支持图形化选择文件,请手动输入路径" }
  } catch (e: any) {
    return { error: `选择文件失败: ${e.message || String(e)}` }
  }
}

async function pickFileMacOS(prompt: string): Promise<PickResult> {
  // Escape prompt for AppleScript string
  const p = prompt.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  const script = `POSIX path of (choose file with prompt "${p}")`
  try {
    const { stdout } = await execFileP(OSASCRIPT_BIN, ["-e", script], { timeout: PICK_TIMEOUT_MS })
    const path = stdout.trim()
    return path ? { path } : { error: "未选择文件" }
  } catch (e: any) {
    const msg = ((e.stderr || "") + " " + (e.message || "")).toString()
    if (/cancel|-128/i.test(msg)) return { error: "cancelled" }
    return { error: `macOS 文件对话框失败: ${msg.slice(0, 160)}` }
  }
}

async function pickFileLinux(prompt: string): Promise<PickResult> {
  try {
    const { stdout } = await execFileP(
      "zenity",
      ["--file-selection", `--title=${prompt}`],
      { timeout: PICK_TIMEOUT_MS },
    )
    const path = stdout.trim()
    return path ? { path } : { error: "cancelled" }
  } catch (e: any) {
    const msg = ((e.stderr || "") + " " + (e.message || "")).toString()
    if (e.code === "ENOENT") return { error: "未安装 zenity,请手动输入路径" }
    if (e.code === 1 || /cancel/i.test(msg)) return { error: "cancelled" }
    return { error: `zenity 失败: ${msg.slice(0, 160)}` }
  }
}

async function pickFileWindows(prompt: string, filter?: string): Promise<PickResult> {
  return runWindowsFormsDialog(
    buildWindowsFilePickScript(prompt, filter),
    "Windows 文件对话框失败",
  )
}
