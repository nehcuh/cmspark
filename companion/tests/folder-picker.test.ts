import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import nativeOs = require("node:os")
import {
  buildWindowsFilePickScript,
  buildWindowsFolderPickScript,
  parsePickerStdout,
  resolveWindowsPowerShell,
  WORKSPACE_FOLDER_PROMPT,
  pickFolderNative,
} from "../src/obsidian/folder-picker"

const execFileP = promisify(execFile)

test("Linux workspace picker missing zenity offers installation recovery instead of an unusable manual bind", async t => {
  const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "picker-no-zenity-"))
  const previousPath = process.env.PATH
  t.mock.method(nativeOs, "platform", () => "linux")
  process.env.PATH = emptyPath
  try {
    const result = await pickFolderNative(WORKSPACE_FOLDER_PROMPT)
    assert.equal(result.path, undefined)
    assert.match(result.error || "", /zenity/)
    assert.match(result.error || "", /对话.*安装/)
    assert.match(result.error || "", /安装.*重新选择工作区/)
    assert.doesNotMatch(result.error || "", /手动输入路径/)
  } finally {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    fs.rmSync(emptyPath, { recursive: true, force: true })
  }
})

test("windows picker runner must not use CREATE_NO_WINDOW (windowsHide)", () => {
  const raw = fs.readFileSync(path.join("src", "obsidian", "folder-picker.ts"), "utf8")
  const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1")
  assert.match(src, /windowsHide:\s*false/)
  assert.match(src, /-WindowStyle/)
  assert.doesNotMatch(src, /windowsHide:\s*true/)
})

test("windows folder pick script is a single on-screen FolderBrowserDialog (no BrowseForFolder short-circuit)", () => {
  const script = buildWindowsFolderPickScript(WORKSPACE_FOLDER_PROMPT)
  assert.match(script, /UTF8Encoding/)
  assert.match(script, /\[Console\]::OutputEncoding/)
  assert.match(script, /FolderBrowserDialog/)
  assert.match(script, /CenterScreen/)
  assert.match(script, /TopMost/)
  assert.match(script, /选择工作区文件夹/)
  assert.match(script, /\[Console\]::Out\.Write/)
  assert.doesNotMatch(script, /Write-Output/)
  assert.doesNotMatch(script, /BrowseForFolder/)
  assert.doesNotMatch(script, /CmsparkPick/)
  assert.doesNotMatch(script, /IFileOpenDialog/)
  assert.doesNotMatch(script, /-32000/)
  assert.match(script, /exit 3/)
})

test("windows folder pick script escapes PowerShell single quotes in the prompt", () => {
  const script = buildWindowsFolderPickScript("it's a folder")
  assert.match(script, /'it''s a folder'/)
})

test("windows file pick script uses the same owner + UTF-8 contract", () => {
  const script = buildWindowsFilePickScript("选择 Python", "Executable|*.exe")
  assert.match(script, /UTF8Encoding/)
  assert.match(script, /OpenFileDialog/)
  assert.match(script, /ShowDialog\(\$f\)/)
  assert.match(script, /CenterScreen/)
  assert.match(script, /选择 Python/)
  assert.match(script, /exit 3/)
  assert.doesNotMatch(script, /-32000/)
})

test("parsePickerStdout strips BOM, CR, and trailing newline", () => {
  assert.equal(parsePickerStdout("\uFEFFC:\\Users\\HuChen\\proj\r\n"), "C:\\Users\\HuChen\\proj")
  assert.equal(parsePickerStdout(Buffer.from("C:\\tmp\\a\n", "utf8")), "C:\\tmp\\a")
})

test("windows PowerShell UTF-8 stdout round-trips a Chinese path", {
  skip: process.platform !== "win32" ? "Windows-only encoding contract" : false,
}, async () => {
  const dir = path.join(os.tmpdir(), `工作区测试-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  try {
    const exe = resolveWindowsPowerShell()
    const escaped = dir.replace(/'/g, "''")
    const script = [
      "$utf8 = Microsoft.PowerShell.Utility\\New-Object System.Text.UTF8Encoding $false",
      "[Console]::OutputEncoding = $utf8",
      "$OutputEncoding = $utf8",
      `[Console]::Out.Write('${escaped}')`,
    ].join("; ")
    const { stdout } = await execFileP(exe, ["-NoProfile", "-STA", "-Command", script], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    })
    const parsed = parsePickerStdout(stdout)
    assert.equal(parsed, dir)
    assert.equal(fs.existsSync(parsed), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


// #542: error classification for the macOS pick (timeout vs cancel vs automation denial)
test("classifyMacOSPickError: cancel / timeout / denied / other", async () => {
  const { classifyMacOSPickError } = await import("../src/obsidian/folder-picker")
  assert.equal(classifyMacOSPickError({ stderr: "User canceled. (-128)" }).kind, "cancel")
  assert.equal(classifyMacOSPickError({ killed: true, signal: "SIGTERM" }).kind, "timeout")
  assert.equal(classifyMacOSPickError({ message: "ETIMEDOUT" }).kind, "timeout")
  assert.equal(
    classifyMacOSPickError({ stderr: "error -1743" }).kind,
    "denied",
  )
  assert.equal(classifyMacOSPickError({ message: "boom" }).kind, "other")
  // timeout message tells the user the dialog may be behind other windows
  assert.match(classifyMacOSPickError({ killed: true }).message, /其它窗口后面|重试/)
})

test("macOS picker default location never points at a not-yet-created folder (-1700)", async () => {
  const { macOSPickerInitialPath } = await import("../src/obsidian/folder-picker")
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "picker-initial-"))
  try {
    const missing = path.join(base, "CMspark-project", "nested")
    assert.equal(macOSPickerInitialPath(missing), base)
    assert.equal(macOSPickerInitialPath(base), base)
    assert.equal(macOSPickerInitialPath(""), undefined)
    assert.equal(macOSPickerInitialPath(undefined), undefined)
    const raw = fs.readFileSync(path.join("src", "obsidian", "folder-picker.ts"), "utf8")
    assert.match(raw, /macOSDefaultLocationClause\(initialPath\)/)
    assert.doesNotMatch(raw, /default location \(POSIX file "\$\{escapeAppleScriptString\(initialPath\)\}"\)/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// grok NIT: killed with the full script echoed in the message must still classify as timeout
test("classifyMacOSPickError: killed + full command line in message => timeout", async () => {
  const { classifyMacOSPickError } = await import("../src/obsidian/folder-picker")
  const r = classifyMacOSPickError({
    killed: true,
    message: 'Command failed: /usr/bin/osascript -e POSIX path of (choose folder with prompt "选择工作区文件夹")',
  })
  assert.equal(r.kind, "timeout")
  assert.equal(classifyMacOSPickError({ killed: true, message: 'Command failed: choose folder with prompt "cancel automation"' }).kind, "timeout")
  assert.equal(classifyMacOSPickError({ stderr: "unexpected failure", message: 'Command failed: choose folder with prompt "User canceled"' }).kind, "other")
})
