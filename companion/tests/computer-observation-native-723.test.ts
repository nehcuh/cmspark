/** GitHub #723 D2 native observation-correctness acceptance; fixed generated content only.
 *
 * Closes the three natively unverified observation facts on an isolated Windows
 * desktop with repo-owned fictional windows and the existing program entries:
 *   1. capture source + structured occlusion hint (no titles, closed schema);
 *   2. geometry basis against the real OS windows;
 *   3. trusted window identity (title may only deny; exe path anchors; LOLBIN is
 *      structurally denied) — plus real OCR provenance per state.
 *
 * Receipts are split so the census can read each scope separately:
 *   - `<id> base` — capture source, occlusion hint, marker, geometry, identity.
 *     Never depends on OCR.
 *   - `<id> ocr` — OCR provenance only, with three distinct outcomes:
 *     executed+asserted, explicit skip (no language pack), and enumeration
 *     failure (a real failure, never a pass).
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
import { forcedFallback723, remaining723, waitReceipt723, assertUnchanged723, cleanup723, type Child723, type Receipt723 } from "./helpers/capture-native-723"

const testsRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../tests" : ".")
const script = path.resolve(testsRoot, "../src/host-use/win/scripts/computer-capture.ps1")
const fixture = path.join(testsRoot, "fixtures/win/observation-723.ps1")
const ps = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"

type Rect = { x: number; y: number; width: number; height: number }
type HintRow = { hwnd: number; rect: Rect; className: string }
type Observation = { capture_method: string; observation_quality: string; occludedBy: HintRow[] }
type Capture = Observation & { rect: Rect; path: string; fallbackUsed: boolean; black: boolean }
type WindowInfo = { hwnd: number; pid: number; exePath: string | null; title: string; rect: Rect; alive: boolean }
type OcrPlan = { state: "assert" | "skip" | "fail"; language: string | null; reason: string }

/** ocr.target === null means "not asserted": an occluder may hide part of it. */
const CASES = [
  { id: "OCCLUDED_PRINTWINDOW", mode: "occluded", force: false, method: "printwindow", quality: "ok", occluder: false, ocr: { target: true, overlay: false } },
  { id: "OCCLUDED_FALLBACK", mode: "occluded", force: true, method: "bitblt", quality: "occluded", occluder: true, ocr: { target: null, overlay: true } },
  { id: "CLEAR_PRINTWINDOW", mode: "clear", force: false, method: "printwindow", quality: "ok", occluder: false, ocr: { target: true, overlay: false } },
  { id: "CLEAR_FALLBACK", mode: "clear", force: true, method: "bitblt", quality: "partial", occluder: false, ocr: { target: true, overlay: false } },
] as const

/**
 * Closed-set OCR accounting: an enumeration failure, an installed-but-unusable
 * pack list, and a usable pack are three distinct receipts, so "not executed"
 * can never be reported as an executed assertion.
 */
function planOcr723(languages: unknown, failure: unknown): OcrPlan {
  if (failure !== undefined) return { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" }
  const list = Array.isArray(languages) ? languages.map(String) : []
  const usable = list.find(tag => /^en-US$/i.test(tag))
    ?? list.find(tag => /^en(-|$)/i.test(tag))
    ?? list.find(tag => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(tag))
    ?? null
  return usable === null
    ? { state: "skip", language: null, reason: "D2_723_OCR_NO_LANGUAGE_PACK" }
    : { state: "assert", language: usable, reason: "D2_723_OCR_ASSERT" }
}

test("723 D2 OCR accounting distinguishes executed, no-language skip and enumeration failure", () => {
  const executed = planOcr723(["en-US", "zh-Hans-CN"], undefined)
  assert.deepEqual(executed, { state: "assert", language: "en-US", reason: "D2_723_OCR_ASSERT" })
  // A non-English installed pack is still an executable OCR scope.
  assert.deepEqual(planOcr723(["zh-Hans-CN"], undefined), { state: "assert", language: "zh-Hans-CN", reason: "D2_723_OCR_ASSERT" })
  // No pack, an absent field and an unusable tag are all an explicit skip.
  for (const languages of [[], undefined, null, "en-US", ["!!"], [""]]) {
    assert.deepEqual(planOcr723(languages, undefined), { state: "skip", language: null, reason: "D2_723_OCR_NO_LANGUAGE_PACK" })
  }
  // An enumeration exception is a failure, never a skip and never a pass.
  assert.deepEqual(planOcr723(undefined, new Error("ps failed")), { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" })
  assert.deepEqual(planOcr723(["en-US"], new Error("ps failed")), { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" })
  const receipts = new Set([executed, planOcr723([], undefined), planOcr723(undefined, new Error("x"))].map(plan => `${plan.state}:${plan.reason}`))
  assert.equal(receipts.size, 3, "executed / skip / failure must stay three distinct receipts")
})

function positive(rect: Rect): boolean {
  return Number.isSafeInteger(rect.x) && Number.isSafeInteger(rect.y) && rect.width > 0 && rect.height > 0
}
/** ±2 px: the structured rect and the OS rect may differ by DPI rounding only. */
function sameSize(a: Rect, b: Rect, tolerance = 2): boolean {
  return Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance
}
function entry(exePath: string) {
  return {
    token: "win.obs.test", kind: "gui" as const, display_name: "Observation Fixture", source: "user" as const,
    policy: "manual" as const, enabled: true, added_at: "2026-12-08T00:00:00.000Z",
    exe: { path: exePath, signer: "CN=Test", user_writable_dir: false },
  }
}

type Observed = {
  before: Receipt723
  meta: Capture
  observation: Observation
  realTarget: WindowInfo
  realOther: WindowInfo
  ocrPlan: OcrPlan
  runOcr: (language: string) => Promise<string[]>
}

async function withObservation723(t: TestContext, c: typeof CASES[number], part: "base" | "ocr", body: (observed: Observed) => Promise<void>): Promise<void> {
  assert.ok(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_OS === "Windows", "D2_723_REMOTE_WINDOWS_ONLY")
  await withSurface650(t, async (owned, lease) => {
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
    let stage = "SETUP", primary: unknown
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
      const before = await waitReceipt723(ready, owner, deadline, owned.signal)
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
      const meta = await capturer.captureWindow(before.hwnd, { passive: true }) as unknown as Capture
      try {
        const observation = captureObservation(meta) as Observation | null
        assert.ok(observation, "D2_723_CLOSED_OBSERVATION")
        const windows = new PsWindowEnumerator()
        const realTarget = await windows.infoForHwnd(before.hwnd) as unknown as WindowInfo
        const realOther = await windows.infoForHwnd(before.other) as unknown as WindowInfo
        let languages: unknown, failure: unknown
        try { languages = parsePsJson<{ languages?: unknown }>(await runPs(resolveWinScript("computer-ocr.ps1"), ["-ListLanguages"]), "computer.ocr.languages").languages } catch (error) { failure = error }
        const ocrPlan = planOcr723(languages, failure)
        console.log(`D2_723_RESULT ${JSON.stringify({ id: c.id, part, ocr: ocrPlan.state, reason: ocrPlan.reason, language: ocrPlan.language, method: meta.capture_method, quality: meta.observation_quality })}`)
        await body({
          before, meta, observation, realTarget, realOther, ocrPlan,
          runOcr: async language => (await new PsLocator(runPs, language).ocr(meta.path)).words.map(word => word.text),
        })
      } finally { fs.rmSync(meta.path, { force: true }) }
      stage = "VERIFY"
      lease.checkpoint(); remaining723(deadline)
      const check = waitReceipt723(verified, owner, deadline, owned.signal)
      fs.writeFileSync(request, "VERIFY", { flag: "wx", mode: 0o600 })
      assertUnchanged723(before, await check)
      assert.ok(fs.readFileSync(script).equals(originalScript), "D2_723_PRODUCTION_SCRIPT_UNCHANGED")
      owned.diagnostic(`D2_723_${c.id}_${part.toUpperCase()}_NATIVE_PASS`)
    } catch (error) {
      // Keep the real failure: the stage only labels it.
      primary = error
      try { owned.diagnostic(`D2_723_${c.id}_${part.toUpperCase()}_${stage}_FAILED`) } catch { /* diagnostic only */ }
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
  })
}

for (const c of CASES) {
  test(`723 D2 native observation ${c.id} base`, { skip: process.platform !== "win32", timeout: 45_000 }, async t => {
    await withObservation723(t, c, "base", async ({ before, meta, observation, realTarget, realOther }) => {
      const { assertHwndOwnedByEntry } = await import("../src/computer/policy")
      const { observationMarker } = await import("../src/computer/observation")
      const { ComputerError } = await import("../src/computer/types")
      // 1) capture source + structured occlusion hint.
      assert.equal(meta.capture_method, c.method, "D2_723_CAPTURE_SOURCE")
      assert.equal(meta.observation_quality, c.quality, "D2_723_OBSERVATION_QUALITY")
      assert.equal(meta.fallbackUsed, c.method === "bitblt", "D2_723_FALLBACK_FLAG")
      assert.equal(meta.black, false)
      assert.equal(observation.observation_quality, c.quality)
      if (c.occluder) assert.ok(observation.occludedBy.some(row => row.hwnd === before.other), "D2_723_EXACT_OWNED_OCCLUDER")
      else assert.equal(observation.occludedBy.length, 0, "D2_723_NO_FALSE_OCCLUDER")
      for (const row of observation.occludedBy) {
        assert.deepEqual(Object.keys(row).sort(), ["className", "hwnd", "rect"], "D2_723_HINT_CARRIES_NO_TITLE")
        assert.ok(row.className.length > 0 && positive(row.rect), "D2_723_HINT_ROW_SHAPE")
      }
      assert.equal(
        observationMarker(meta),
        c.quality === "ok"
          ? "[host observation: ok; window render source only, not semantic verification]"
          : `[host observation: ${c.quality}; screen text is not verified target-page content]`,
        "D2_723_FIXED_MARKER",
      )

      // 2) geometry basis against the real OS windows (size is origin-space independent).
      assert.equal(realTarget.hwnd, before.hwnd)
      assert.equal(realOther.hwnd, before.other)
      assert.ok(positive(meta.rect) && positive(realTarget.rect) && positive(realOther.rect), "D2_723_REAL_RECTS")
      assert.ok(sameSize(meta.rect, realTarget.rect), "D2_723_TARGET_RECT_BASIS")
      for (const row of observation.occludedBy) {
        const intersects = row.rect.x < meta.rect.x + meta.rect.width && meta.rect.x < row.rect.x + row.rect.width &&
          row.rect.y < meta.rect.y + meta.rect.height && meta.rect.y < row.rect.y + row.rect.height
        assert.ok(intersects, "D2_723_OCCLUDER_INTERSECTS_TARGET")
        assert.ok(sameSize(row.rect, realOther.rect), "D2_723_OCCLUDER_RECT_BASIS")
      }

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
    await withObservation723(t, c, "ocr", async ({ meta, observation, ocrPlan, runOcr }) => {
      // The OCR expectation is defined by this capture state; the base case owns the rest.
      assert.equal(meta.capture_method, c.method, "D2_723_OCR_PRECONDITION_SOURCE")
      assert.equal(observation.observation_quality, c.quality, "D2_723_OCR_PRECONDITION_QUALITY")
      if (ocrPlan.state === "fail") assert.fail(`${ocrPlan.reason}: language enumeration threw — OCR scope cannot be reported as executed`)
      if (ocrPlan.state === "skip") { t.skip(ocrPlan.reason); return }
      const words = await runOcr(ocrPlan.language as string)
      const hasTarget = words.some(word => /TARGET\s*723/i.test(word))
      const hasOverlay = words.some(word => /OVERLAY\s*723/i.test(word))
      if (c.ocr.target !== null) assert.equal(hasTarget, c.ocr.target, "D2_723_OCR_TARGET_PROVENANCE")
      assert.equal(hasOverlay, c.ocr.overlay, "D2_723_OCR_OVERLAY_CONTAMINATION")
    })
  })
}
