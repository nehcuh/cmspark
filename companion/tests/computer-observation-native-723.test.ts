/** GitHub #723 D2 native observation-correctness acceptance; fixed generated content only.
 *
 * Closes the three natively unverified observation facts on an isolated Windows
 * desktop with repo-owned fictional windows and the existing program entries:
 *   1. capture source + structured occlusion hint (no titles, closed schema);
 *   2. geometry basis against the real OS windows — full physical rects, real
 *      overlap per scenario, Z order and a locked occluder set, with every
 *      unexpected window rejected explicitly;
 *   3. trusted window identity (title may only deny; exe path anchors; LOLBIN is
 *      structurally denied) — plus real OCR provenance per state.
 *
 * Receipts are split so the census can read each scope separately:
 *   - `<id> base` — capture source, occlusion hint, marker, geometry, identity.
 *     Never enumerates OCR languages and never depends on OCR.
 *   - `<id> ocr` — OCR provenance only, with three distinct outcomes:
 *     executed+asserted, explicit skip (a successful enumeration whose language
 *     list is validly empty), and failure (a real failure, never a pass).
 * The skip is marked only after the identity re-check, the cleanup and the lease
 * release have succeeded, so a post-hoc failure can never exit zero.
 * No pixels, titles or raw text leave this test: assertions read structured
 * fields and the OCR words of the two fixed fictional markers only.
 */
import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import cp from "node:child_process"
import { withSurface650 } from "./fixtures/native-surface-650"
import { forcedFallback723, remaining723, waitReceipt723, cleanup723, type Child723 } from "./helpers/capture-native-723"
import {
  assertObservationD2_723, assertOcrProvenanceD2_723, assertUnchangedD2_723, finishObservationD2_723,
  planOcr723, receiptD2_723, type CaptureD2_723, type OcrPlan723, type ObservationD2_723, type ReceiptD2_723, type Rect723,
} from "./helpers/observation-723-assertions"

const testsRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../tests" : ".")
const script = path.resolve(testsRoot, "../src/host-use/win/scripts/computer-capture.ps1")
const fixture = path.join(testsRoot, "fixtures/win/observation-723.ps1")
const ps = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"

type WindowInfo = { hwnd: number; pid: number; exePath: string | null; title: string; rect: Rect723; alive: boolean }

/** ocr.target === null means "not asserted": an occluder may hide part of it. */
const CASES = [
  { id: "OCCLUDED_PRINTWINDOW", mode: "occluded", force: false, method: "printwindow", quality: "ok", ocr: { target: true, overlay: false } },
  { id: "OCCLUDED_FALLBACK", mode: "occluded", force: true, method: "bitblt", quality: "occluded", ocr: { target: null, overlay: true } },
  { id: "CLEAR_PRINTWINDOW", mode: "clear", force: false, method: "printwindow", quality: "ok", ocr: { target: true, overlay: false } },
  { id: "CLEAR_FALLBACK", mode: "clear", force: true, method: "bitblt", quality: "partial", ocr: { target: true, overlay: false } },
] as const

test("723 D2 OCR accounting distinguishes executed, no-language skip and enumeration failure", () => {
  // A usable pack is an executed assertion, English first.
  assert.deepEqual(planOcr723({ ok: true, languages: ["en-US", "zh-Hans-CN"] }, undefined), { state: "assert", language: "en-US", reason: "D2_723_OCR_ASSERT" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["zh-Hans-CN"] }, undefined), { state: "assert", language: "zh-Hans-CN", reason: "D2_723_OCR_ASSERT" })
  // Only a successful enumeration whose list is validly empty may report no pack.
  assert.deepEqual(planOcr723({ ok: true, languages: [] }, undefined), { state: "skip", language: null, reason: "D2_723_OCR_NO_LANGUAGE_PACK" })
  // An enumeration exception is a failure, never a skip and never a pass.
  assert.deepEqual(planOcr723(undefined, new Error("ps failed")), { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["en-US"] }, new Error("ps failed")), { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" })
  // Every other envelope shape keeps its own failure reason.
  assert.deepEqual(planOcr723({ ok: false }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_NOT_OK" })
  assert.deepEqual(planOcr723({ ok: false, languages: ["en-US"] }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_NOT_OK" })
  assert.deepEqual(planOcr723({ ok: true, languages: "en-US" }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_LANGUAGES_NOT_ARRAY" })
  assert.deepEqual(planOcr723({ ok: true }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_UNEXPECTED_FIELD" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["en-US"], extra: 1 }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_UNEXPECTED_FIELD" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["!!"] }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_LANGUAGE_TAG_INVALID" })
  assert.deepEqual(planOcr723({ ok: true, languages: [""] }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_LANGUAGE_TAG_INVALID" })
  assert.deepEqual(planOcr723({ ok: true, languages: [1] }, undefined), { state: "fail", language: null, reason: "D2_723_OCR_LANGUAGE_TAG_INVALID" })
  assert.deepEqual(planOcr723(["en-US"], undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_INVALID" })
  assert.deepEqual(planOcr723(null, undefined), { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_INVALID" })
  const receipts = new Set([
    planOcr723({ ok: true, languages: ["en-US"] }, undefined),
    planOcr723({ ok: true, languages: [] }, undefined),
    planOcr723(undefined, new Error("x")),
  ].map(plan => `${plan.state}:${plan.reason}`))
  assert.equal(receipts.size, 3, "executed / skip / failure must stay three distinct receipts")
})

function entry(exePath: string) {
  return {
    token: "win.obs.test", kind: "gui" as const, display_name: "Observation Fixture", source: "user" as const,
    policy: "manual" as const, enabled: true, added_at: "2026-12-08T00:00:00.000Z",
    exe: { path: exePath, signer: "CN=Test", user_writable_dir: false },
  }
}

type Observed = {
  before: ReceiptD2_723
  meta: CaptureD2_723
  observation: ObservationD2_723
  realTarget: WindowInfo
  realOther: WindowInfo
  /** OCR part only: the base part must never spend its budget on enumeration. */
  enumerateOcr: () => Promise<OcrPlan723>
  runOcr: (language: string) => Promise<string[]>
}

async function withObservation723(t: TestContext, c: typeof CASES[number], part: "base" | "ocr", body: (observed: Observed) => Promise<{ skip?: string } | void>): Promise<void> {
  assert.ok(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_OS === "Windows", "D2_723_REMOTE_WINDOWS_ONLY")
  const label = `D2_723_${c.id}_${part.toUpperCase()}`
  const diagnostic = (line: string) => { try { t.diagnostic(line) } catch { /* diagnostic only */ } }
  const outcome = await withSurface650(t, async (owned, lease) => {
    const deadline = performance.now() + 45_000
    const data = process.env.CMSPARK_DATA_DIR
    assert.ok(data && path.isAbsolute(data))
    const dir = fs.mkdtempSync(path.join(data, "observation-native-723-")), identity = fs.lstatSync(dir, { bigint: true })
    const ready = path.join(dir, "ready.json"), request = path.join(dir, "verify"), verified = path.join(dir, "verified.json"), variant = path.join(dir, "capture-forced.ps1")
    const tempBefore = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
    const temp = path.join(dir, "tmp")
    let originalScript: Buffer = Buffer.alloc(0)
    const children: Child723[] = [], actualChildren: cp.ChildProcess[] = []
    const track = (child: cp.ChildProcess): Child723 => {
      let ended = false
      // Same retained-child shape as the #723 D1 acceptance; this project's lib
      // target predates Promise.withResolvers, so the executor form stays.
      const closed = new Promise<void>(resolve => child.once("close", () => { ended = true; resolve() }))
      const tracked = { closed, isClosed: () => ended, terminate: () => child.exitCode !== null || child.signalCode !== null || child.kill() }
      children.push(tracked); actualChildren.push(child); return tracked
    }
    let stage = "SETUP", primary: unknown, skip: string | undefined
    const stop = () => { for (const [i, child] of actualChildren.entries()) if (!children[i].isClosed()) child.kill() }
    try {
      lease.retain()
      fs.mkdirSync(temp); process.env.TEMP = temp; process.env.TMP = temp; process.env.TMPDIR = temp
      originalScript = fs.readFileSync(script)
      owned.signal.addEventListener("abort", stop, { once: true })
      lease.checkpoint(); owned.signal.throwIfAborted()
      stage = "FIXTURE_READY"
      const child = cp.execFile(ps, ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", fixture, "-Mode", c.mode, "-Ready", ready, "-VerifyRequest", request, "-Verified", verified], {
        windowsHide: true, timeout: remaining723(deadline), maxBuffer: 4096,
      }, () => { /* retained close owns settlement */ })
      const owner = track(child)
      const before = await waitReceipt723(ready, owner, deadline, owned.signal, receiptD2_723)
      assert.equal(before.minimized, false, "D2_723_TARGET_NOT_MINIMIZED")
      assert.ok(before.hwnd > 0 && before.other > 0 && before.other !== before.hwnd, "D2_723_OWNED_PAIR")
      assert.equal(before.foreground, before.hwnd, "D2_723_TARGET_FOREGROUND")
      lease.checkpoint()
      stage = "CAPTURE"
      // Dynamic by necessity: these are the Windows-only production modules, and the
      // existing #723 D1 acceptance loads them only after the fixture child, the
      // desktop lease and the temp isolation are in place (a static import would pull
      // the win32 module graph into every platform's test process).
      const { PsScreenCapturer, PsLocator, PsWindowEnumerator } = await import("../src/computer/win-adapters")
      const { runPs, resolveWinScript, parsePsJson } = await import("../src/host-use/win/powershell")
      const { captureObservation } = await import("../src/computer/observation")
      assert.ok(path.resolve(resolveWinScript("computer-capture.ps1")) === script, "D2_723_ACTUAL_PRODUCTION_SCRIPT_REQUIRED")
      if (c.force) fs.writeFileSync(variant, forcedFallback723(originalScript.toString("utf8")), { flag: "wx", mode: 0o600 })
      const capturer = c.force ? new PsScreenCapturer((_file, args, opts) => runPs(variant, args, opts)) : new PsScreenCapturer()
      remaining723(deadline, performance.now(), 15_000)
      const meta = await capturer.captureWindow(before.hwnd, { passive: true }) as unknown as CaptureD2_723
      try {
        const observation = captureObservation(meta) as ObservationD2_723 | null
        assert.ok(observation, "D2_723_CLOSED_OBSERVATION")
        const windows = new PsWindowEnumerator()
        const realTarget = await windows.infoForHwnd(before.hwnd) as unknown as WindowInfo
        const realOther = await windows.infoForHwnd(before.other) as unknown as WindowInfo
        console.log(`D2_723_RESULT ${JSON.stringify({ id: c.id, part, ocr: part === "ocr" ? "pending" : "not-run", method: meta.capture_method, quality: meta.observation_quality })}`)
        const result = await body({
          before, meta, observation, realTarget, realOther,
          enumerateOcr: async () => {
            let envelope: unknown, failure: unknown
            try { envelope = parsePsJson<unknown>(await runPs(resolveWinScript("computer-ocr.ps1"), ["-ListLanguages"]), "computer.ocr.languages") } catch (error) { failure = error }
            const plan = planOcr723(envelope, failure)
            console.log(`D2_723_RESULT ${JSON.stringify({ id: c.id, part: "ocr", ocr: plan.state, reason: plan.reason, language: plan.language, method: meta.capture_method, quality: meta.observation_quality })}`)
            return plan
          },
          runOcr: async language => (await new PsLocator(runPs, language).ocr(meta.path)).words.map(word => word.text),
        })
        if (result && typeof result === "object" && typeof result.skip === "string") skip = result.skip
      } finally { fs.rmSync(meta.path, { force: true }) }
      stage = "VERIFY"
      lease.checkpoint(); remaining723(deadline)
      const check = waitReceipt723(verified, owner, deadline, owned.signal, receiptD2_723)
      fs.writeFileSync(request, "VERIFY", { flag: "wx", mode: 0o600 })
      assertUnchangedD2_723(before, await check)
      assert.ok(fs.readFileSync(script).equals(originalScript), "D2_723_PRODUCTION_SCRIPT_UNCHANGED")
    } catch (error) {
      // Keep the real failure: the stage only labels it.
      primary = error
      try { diagnostic(`${label}_${stage}_FAILED`) } catch { /* diagnostic only */ }
    } finally {
      owned.signal.removeEventListener("abort", stop)
      try {
        await cleanup723(children, () => {
          const current = fs.lstatSync(dir, { bigint: true })
          assert.ok(current.isDirectory() && !current.isSymbolicLink() && current.dev === identity.dev && current.ino === identity.ino, "D2_723_CLEANUP_IDENTITY")
          fs.rmSync(dir, { recursive: true, force: true }); lease.settled()
        }, primary)
      } finally {
        for (const key of ["TEMP", "TMP", "TMPDIR"] as const) { if (tempBefore[key] === undefined) delete process.env[key]; else process.env[key] = tempBefore[key] }
      }
    }
    return { skip }
  })
  // Identity re-check, cleanup and lease release all returned; only now may a
  // no-language-pack outcome be marked as a skip, and nothing runs after it.
  finishObservationD2_723(t, outcome, diagnostic, label)
}

for (const c of CASES) {
  test(`723 D2 native observation ${c.id} base`, { skip: process.platform !== "win32", timeout: 45_000 }, async t => {
    await withObservation723(t, c, "base", async ({ before, meta, observation, realTarget, realOther }) => {
      const { assertHwndOwnedByEntry } = await import("../src/computer/policy")
      const { observationMarker } = await import("../src/computer/observation")
      const { ComputerError } = await import("../src/computer/types")
      // 1) capture source + structured occlusion hint + fixed quality marker.
      assert.equal(meta.capture_method, c.method, "D2_723_CAPTURE_SOURCE")
      assert.equal(meta.observation_quality, c.quality, "D2_723_OBSERVATION_QUALITY")
      assert.equal(meta.fallbackUsed, c.method === "bitblt", "D2_723_FALLBACK_FLAG")
      assert.equal(meta.black, false)
      assert.equal(observation.observation_quality, c.quality)
      assert.equal(
        observationMarker(meta),
        c.quality === "ok"
          ? "[host observation: ok; window render source only, not semantic verification]"
          : `[host observation: ${c.quality}; screen text is not verified target-page content]`,
        "D2_723_FIXED_MARKER",
      )

      // 2) geometry basis against the real OS windows: full physical rects, real
      //    overlap per scenario, Z order, locked occluder set, unexpected windows.
      assertObservationD2_723({ c, before, meta, observation, realTarget, realOther })

      // 3) trusted window identity: a title may only deny, the exe path anchors,
      //    and a LOLBIN host is structurally denied even when the path matches.
      assert.ok(typeof realTarget.exePath === "string" && realTarget.exePath.length > 0, "D2_723_REAL_EXE_IDENTITY")
      const realExe = realTarget.exePath as string
      assert.throws(
        () => assertHwndOwnedByEntry({ ...realTarget, title: "CMspark Confirmation Cockpit [723]" }, entry(realExe)),
        (error: unknown) => error instanceof ComputerError && error.code === "HWND_NOT_OWNED",
        "D2_723_COCKPIT_TITLE_REFUSED",
      )
      assert.throws(
        () => assertHwndOwnedByEntry(realTarget, entry("C:/Windows/System32/notepad.exe")),
        (error: unknown) => error instanceof ComputerError && error.code === "HWND_NOT_OWNED",
        "D2_723_FOREIGN_EXE_REFUSED",
      )
      assert.throws(
        () => assertHwndOwnedByEntry(realTarget, entry(realExe)),
        (error: unknown) => error instanceof ComputerError && error.code === "APP_COORDINATE_STRUCTURAL",
        "D2_723_LOLBIN_HOST_STRUCTURALLY_DENIED",
      )
    })
  })

  test(`723 D2 native observation ${c.id} ocr`, { skip: process.platform !== "win32", timeout: 45_000 }, async t => {
    await withObservation723(t, c, "ocr", async ({ meta, observation, enumerateOcr, runOcr }) => {
      // The OCR expectation is defined by this capture state; the base case owns the rest.
      assert.equal(meta.capture_method, c.method, "D2_723_OCR_PRECONDITION_SOURCE")
      assert.equal(observation.observation_quality, c.quality, "D2_723_OCR_PRECONDITION_QUALITY")
      const plan = await enumerateOcr()
      if (plan.state === "fail") assert.fail(`${plan.reason}: language enumeration did not produce a usable success envelope`)
      // A validly empty pack list is not an OCR result: the flow still has to finish
      // its identity re-check, cleanup and lease release before this is reported.
      if (plan.state === "skip") return { skip: plan.reason }
      const words = await runOcr(plan.language as string)
      assertOcrProvenanceD2_723({ target: c.ocr.target, overlay: c.ocr.overlay, words })
    })
  })
}
