import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { promisify } from "node:util"
import { resolvePowerShellExe, resolveWinScript } from "../src/host-use/win/powershell"

// Uses a real interactive Windows desktop and targets only the HWND owned by the test.
const enabled = process.platform === "win32" && process.env.CMSPARK_MINI_NATIVE_ORB === "1"

function runDriver(dir: string, host: string) {
  return promisify(execFile)(resolvePowerShellExe(), [
    "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass",
    "-File", path.resolve("tests/fixtures/mini-orb-driver.ps1"),
    "-HostScript", host,
    "-PositionFile", path.join(dir, "position"),
  ], { windowsHide: true, timeout: 50_000 })
}

test("Windows Mini dispatches quick chat from its menu, shortcut and physical hold, routes every capture leaf and exits on EOF", {
  skip: !enabled, timeout: 60_000,
}, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cmspark-mini-orb-"))
  try {
    const { stdout } = await runDriver(dir, resolveWinScript("mini-orb.ps1"))
    assert.equal(stdout.trim(), "PASS")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("Windows Mini driver distinguishes a closed pipe, wrong line and pending first read", {
  skip: !enabled, timeout: 60_000,
}, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "cmspark-mini-receipt-"))
  const host = path.join(dir, "fixture.ps1")
  try {
    for (const { source, detail } of [
      {
        source: "exit 37",
        // EOF may reach the driver before the process handle signals exit.
        detail: /unexpected receipt at startup \(read=eof host=(?:exited exit=37|running wpfgfx=not-listed|unknown)\)/,
      },
      {
        source: '[Console]::WriteLine("READY"); $null=[Console]::ReadLine()',
        detail: /unexpected receipt at startup \(read=other-line host=running wpfgfx=not-listed\)/,
      },
      {
        source: "$null=[Console]::ReadLine()",
        detail: /no receipt at startup \(read=deadline host=running wpfgfx=not-listed\)/,
      },
    ]) {
      await writeFile(host, source)
      await assert.rejects(runDriver(dir, host), { code: 1, stderr: detail })
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
