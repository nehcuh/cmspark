// Diagnostic only (non-author driver bring-up for PR #1082, #723): launch a
// driver script from Node exactly as driver.mjs does, under the inherited
// environment and under the driver's isolated environment, and print exit
// code, time and sanitized output (paths removed). No window title is printed.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCALE = Number(process.env.CMSPARK_SCALE || 0)
const WINDOWS = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows"
const POWERSHELL = path.join(WINDOWS, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

// The isolated child environment, copied from driver.mjs PREFLIGHT.
const keep = ["PATH", "Path", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "SystemDrive", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramFilesW6432", "ProgramData", "PSModulePath"]
const isolated = {}
for (const key of keep) {
  const actual = Object.keys(process.env).find(name => name.toLowerCase() === key.toLowerCase())
  if (actual && typeof process.env[actual] === "string" && process.env[actual]) isolated[actual] = process.env[actual]
}
const owned = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP && path.isAbsolute(process.env.RUNNER_TEMP) ? process.env.RUNNER_TEMP : os.tmpdir(), "cmspark-ind1082-diag-"))
const dataDir = path.join(owned, "data"), tmp = path.join(owned, "tmp"), home = path.join(owned, "home"), profile = path.join(owned, "profile")
for (const dir of [dataDir, tmp, home, profile]) fs.mkdirSync(dir, { recursive: true })
isolated.TEMP = tmp; isolated.TMP = tmp; isolated.HOME = home; isolated.USERPROFILE = home
isolated.HOMEDRIVE = path.parse(home).root.replace(/[\\/]+$/, "")
isolated.HOMEPATH = home.slice(path.parse(home).root.length - 1)
isolated.APPDATA = path.join(home, "AppData", "Roaming"); isolated.LOCALAPPDATA = path.join(home, "AppData", "Local")
isolated.CMSPARK_DATA_DIR = dataDir
isolated.CMSPARK_SKIP_LOGIN_ENV = "1"
const noModulePath = {}
for (const key of Object.keys(isolated)) if (key.toUpperCase() !== "PSMODULEPATH") noModulePath[key] = isolated[key]

const text = buffer => {
  if (!buffer || buffer.length < 2) return ""
  let zeros = 0
  for (const byte of buffer.subarray(0, Math.min(buffer.length, 64))) if (byte === 0) zeros += 1
  return zeros >= 8 ? buffer.toString("utf16le") : buffer.toString("utf8")
}
function head(value) {
  let out = String(value ?? "")
  out = out.replace(/[A-Za-z]:\\[^\s"'<>|*?|]*/g, "[path]")
  out = out.replace(/\\\\[^\s"'<>|*?|]+/g, "[unc]")
  out = out.replace(/\s+/g, " ").trim()
  return out.length > 420 ? out.slice(0, 420) : out
}
const hex = buffer => (buffer ? buffer.subarray(0, 12).toString("hex") : "")
function launch(variant, label, args, env) {
  const started = Date.now()
  const result = spawnSync(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { timeout: 120000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env })
  const out = text(result.stdout), err = text(result.stderr)
  const lines = out.split(/\r?\n/).map(part => part.trim()).filter(Boolean)
  let last = null
  try { last = JSON.parse(lines[lines.length - 1] || "") } catch { last = null }
  // Window rows carry process and class names; only counts and numbers leave.
  const summary = last && typeof last === "object" && !Array.isArray(last) && last.result && last.result.rows
    ? { perMonitorV2: last.perMonitorV2 === true, psVersion: typeof last.psVersion === "string" && /^\d+(\.\d+){1,3}$/.test(last.psVersion) ? last.psVersion : null, dpi: Number(last.dpi) || 0, screen: Array.isArray(last.screen) ? last.screen : null, rows: Array.isArray(last.result.rows) ? last.result.rows.length : null, topLevel: Number(last.result.topLevel) || null }
    : last && typeof last === "object" && !Array.isArray(last) && !last.result
      ? Object.fromEntries(["perMonitorV2", "psVersion", "requested", "modesListed", "modeAttempts", "afterModeChange", "scaleReadForDirect", "dpiAttempts", "scaleStep", "appliedDpiWritten", "after", "scaleAchieved", "note"].filter(key => key in last).map(key => [key, last[key]]))
      : null
  console.log(JSON.stringify({
    variant, label, ms: Date.now() - started, status: result.status === null ? null : Number(result.status), errorCode: result.error?.code || null,
    stdoutBytes: result.stdout?.length ?? 0, stderrBytes: result.stderr?.length ?? 0, stderrFirstBytes: hex(result.stderr),
    stderrHead: head(err), stdoutHead: summary ? undefined : head(out.slice(0, 420)), summary,
  }))
}
const script = name => path.join(HERE, name)

const dropped = Object.keys(process.env).filter(key => !(key in isolated)).sort()
console.log(JSON.stringify({ inheritedNames: Object.keys(process.env).length, isolatedNames: Object.keys(isolated).length, droppedByIsolation: dropped }))
console.log(JSON.stringify({ imageVersion: process.env.ImageVersion || null, node: process.version, scale: SCALE, powershellExists: fs.existsSync(POWERSHELL) }))

const one = ["-File", script("winctl.ps1"), "-Action", "one"]
launch("inherited", "bare", ["-Command", "exit 0"], process.env)
launch("isolated", "bare", ["-Command", "exit 0"], isolated)
launch("inherited", "winctl-one", one, process.env)
launch("isolated", "winctl-one", one, isolated)
launch("isolated-no-modulepath", "winctl-one", one, noModulePath)
if (SCALE > 0) {
  const display = ["-File", script("display.ps1"), "-ScalePercent", String(SCALE)]
  launch("inherited", "display", display, process.env)
  launch("isolated-no-modulepath", "display", display, noModulePath)
  launch("isolated-no-modulepath", "winctl-list", ["-File", script("winctl.ps1"), "-Action", "list"], noModulePath)
}
try { fs.rmSync(owned, { recursive: true, force: true }) } catch { /* owned temp */ }
