import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { promisify } from "node:util"
import { resolvePowerShellExe, resolveWinScript } from "../src/host-use/win/powershell"

// Diagnostic only, on the temporary isolated diagnostic branch; never merged.
// It asks which closed-set observations separate the phases of a first-line
// timeout of the real Windows PowerShell 5.1 WPF host (#1061, #1076).
//
// - The host script and the driver are the checked-out product files. Gates are
//   applied at run time to a copy of the host text; no product file is written.
// - The control takes the original 7 s verdict from the driver's own Expect.
//   A late receipt never changes it.
// - Each case keeps the original external limits: the control stands where the
//   driver stood (execFile timeout 50 s) and each case is one original case (60 s).
// - A test passes when the control behaved as designed. The observations are
//   the PHASE990 lines it prints, not the pass or fail.
const enabled = process.platform === "win32" && process.env.CMSPARK_MINI_STARTUP_PHASES_DIAG === "1"

const cases = [
  "ontime",
  "pending",
  "beforeWpf",
  "afterAssemblies",
  "inCompile",
  "afterCompile",
  "atRunEntry",
  "beforeAppRun",
  "atRender",
]

function runControl(dir: string, name: string) {
  return promisify(execFile)(resolvePowerShellExe(), [
    "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass",
    "-File", path.resolve("tests/fixtures/mini-orb-startup-phase-control.ps1"),
    "-Case", name,
    "-Driver", path.resolve("tests/fixtures/mini-orb-driver.ps1"),
    "-HostScript", resolveWinScript("mini-orb.ps1"),
    "-WorkDir", dir,
  ], { windowsHide: true, timeout: 50_000 })
}

type Fields = Record<string, string>

function parse(line: string): Fields {
  const fields: Fields = {}
  for (const match of line.matchAll(/(\w+)=(?:"([^"]*)"|(\S+))/g)) fields[match[1]!] = match[2] ?? match[3]!
  return fields
}

for (const name of cases) {
  test(`Windows Mini first-receipt startup phase control ${name}`, {
    skip: !enabled, timeout: 60_000,
  }, async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "cmspark-mini-phase-"))
    try {
      let stdout = ""
      let stderr = ""
      let code = 0
      try {
        ;({ stdout, stderr } = await runControl(dir, name))
      } catch (error) {
        const failed = error as { stdout?: string; stderr?: string; code?: number | null }
        stdout = failed.stdout ?? ""
        stderr = failed.stderr ?? ""
        code = failed.code ?? 1
      }
      // The control reduces the host's stderr to a class and a size class.
      // Whatever is printed here is the control's own text.
      const lines: Record<string, Fields> = {}
      for (const line of `${stdout}\n${stderr}`.split(/\r?\n/)) {
        if (!line.trim()) continue
        t.diagnostic(line)
        const match = /^PHASE990 (\w+) (.*)$/.exec(line)
        if (match) lines[match[1]!] = parse(match[2]!)
      }
      assert.equal(code, 0, `control exit code ${code}`)

      const result = lines.result ?? {}
      const time = lines.time ?? {}
      const view = lines.view ?? {}
      const watch = lines.watch ?? {}
      assert.ok(result.case && time.t_verdict && watch.kind && view.pf, "control result lines")
      assert.equal(result.case, name)

      // The verdict came from the driver's own 7 s wait.
      const waited = Number(time.t_verdict) - Number(time.t_read0)
      const held = name === "inCompile" && result.hold === "held"
      if (name === "ontime" || (name === "inCompile" && !held)) {
        // Not gated. A missed 7 s verdict here would be a natural observation,
        // not a fixture fault, so it is recorded and does not fail this test.
        if (result.verdict !== "ok") {
          t.diagnostic(`PHASE990 note case=${name} hold=${result.hold} verdict=${result.verdict} release=${watch.release} late=${watch.kind}`)
          assert.equal(watch.release, "none", "nothing is released on an ungated host")
        } else {
          assert.ok(waited < 7000, `verdict after ${waited} ms`)
          if (name === "inCompile") {
            t.diagnostic(`PHASE990 note case=${name} hold=${result.hold}: the compile child was not held, so this case gives no in-compile sample`)
          }
        }
        return
      }

      assert.equal(result.verdict, "no-receipt", result.orig)
      assert.match(result.orig ?? "", /^no receipt at startup \(read=deadline host=running wpfgfx=(?:not-listed|loaded)\)$/)
      assert.ok(waited >= 6999, `verdict after ${waited} ms`)
      if (name === "pending") {
        // Nothing is ever written, so the same read stays pending to the end of the bound.
        assert.equal(watch.release, "none")
        assert.equal(watch.kind, "none")
        return
      }
      // Gated: the same pending read receives the real receipt once the gate opens.
      assert.equal(watch.release, held ? "resume-csc" : "stdin", `release ${watch.release}`)
      assert.equal(watch.kind, "ready", `late ${watch.kind}; final exit ${lines.final?.exit ?? "?"}`)
      assert.equal(watch.read_id, time.read_id, "the late receipt arrived on the same read task")
      if (held) assert.equal(view.csc, "y", "the held compile child is listed at the deadline")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
