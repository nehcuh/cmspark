/** #364: a window-title read must not keep the tool call from settling. */
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { runBoundedFile } from "../src/host-use/win/powershell"

const execFileAsync = promisify(execFile) as ((file: string, args: string[], opts: { timeout: number; killSignal: NodeJS.Signals }) => Promise<{ stdout: string }> & { child?: { kill(signal: NodeJS.Signals): boolean } })

function holdScript(dir: string): string {
  const file = path.join(dir, "hold.cjs")
  fs.writeFileSync(file, "process.on('SIGTERM', function () {})\nsetInterval(function () {}, 500)\n")
  return file
}

test("execFile timeout does not settle when the child ignores the kill", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-364-"))
  const file = holdScript(dir)
  const pending = execFileAsync(process.execPath, [file], { timeout: 300, killSignal: "SIGTERM" })
  const outcome = await Promise.race([
    pending.then(() => "settled", () => "settled"),
    new Promise(resolve => setTimeout(() => resolve("pending"), 1000)),
  ])
  try { pending.child?.kill("SIGKILL") } catch { /* already gone */ }
  assert.equal(outcome, "pending")
})

test("bounded file rejects at its own timeout when the child ignores SIGTERM", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-364-"))
  const file = holdScript(dir)
  const started = Date.now()
  await assert.rejects(runBoundedFile(process.execPath, [file], { timeoutMs: 400, windowsHide: false }), (error: unknown) => {
    const failed = error as { killed?: boolean; code?: string }
    return failed.killed === true || failed.code === "ETIMEDOUT"
  })
  assert.ok(Date.now() - started < 1200)
})

test("bounded file still returns stdout when the child exits", async () => {
  const text = await runBoundedFile(process.execPath, ["-e", "process.stdout.write('ready')"], { timeoutMs: 2000, windowsHide: false })
  assert.equal(text, "ready")
})

test("window enumeration reads a title only after the image path matches, and the read cannot wait forever", () => {
  const root = path.resolve(__dirname, "../../src/host-use/win/scripts")
  const windows = fs.readFileSync(path.join(root, "computer-windows.ps1"), "utf8")
  const capture = fs.readFileSync(path.join(root, "computer-capture.ps1"), "utf8")
  assert.equal(windows.includes("GetWindowText"), false)
  assert.equal(capture.includes("GetWindowText"), false)
  assert.equal(windows.includes("SMTO_ABORTIFHUNG"), true)
  assert.equal(capture.includes("SMTO_ABORTIFHUNG"), true)
  const loop = windows.slice(windows.indexOf('if ($ExePath -ne "")'))
  const exe = loop.indexOf("Get-ExePath")
  const title = loop.indexOf("Get-WindowInfo")
  assert.ok(exe >= 0 && title > exe)
})
