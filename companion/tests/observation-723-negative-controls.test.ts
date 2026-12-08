/** #723 D2 negative controls: every acceptance hole the independent review found
 * must be rejected by the very helpers the Windows acceptance runs, on any
 * platform, from fabricated receipts only. No pixels, titles or real windows.
 */
import test from "node:test"
import assert from "node:assert/strict"
import cp from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { captureObservation } from "../src/computer/observation"
import { assertHwndOwnedByEntry, isCompanionCockpitWindow } from "../src/computer/policy"
import { ComputerError } from "../src/computer/types"
import {
  assertIdentityD2_723, assertObservationD2_723, assertOcrProvenanceD2_723, assertScenarioGateD2_723,
  assertUnchangedD2_723, finishObservationD2_723, planOcr723, receiptD2_723, type CaseD2_723, type CaptureD2_723,
  type Entry723, type HintRow723, type IdentityInfo723, type ObservationD2_723, type ReceiptD2_723, type Rect723,
} from "./helpers/observation-723-assertions"

const testsRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../tests" : ".")
const fixtureSource = fs.readFileSync(path.join(testsRoot, "fixtures/win/observation-723.ps1"), "utf8")
const acceptanceSource = fs.readFileSync(path.join(testsRoot, "computer-observation-native-723.test.ts"), "utf8")

// The controls are tied to the fixture's own geometry, not to a convenient copy.
const TARGET: Rect723 = { x: 80, y: 80, width: 420, height: 240 }
const OVERLAY_OCCLUDED: Rect723 = { x: 140, y: 140, width: 260, height: 120 }
const OVERLAY_CLEAR: Rect723 = { x: 600, y: 400, width: 260, height: 120 }
/** The real production policy on a fabricated owned target: the LOLBIN host the
 * fixture actually runs under is structurally denied, exactly as on the lane. */
const REAL_TARGET: IdentityInfo723 = {
  hwnd: 1, pid: 4242, exePath: "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
  title: "CMspark fixed observation acceptance 723", rect: TARGET, alive: true,
}
const identity = {
  // The acceptance runs on Windows; the cockpit refusal is pinned to that platform
  // with production's own predicate, everything else is the real policy.
  owned: (info: IdentityInfo723, entry: Entry723) => {
    if (isCompanionCockpitWindow(info, "win32")) throw new ComputerError("HWND_NOT_OWNED", "computer: refusing the confirmation cockpit as an application target")
    assertHwndOwnedByEntry(info, entry)
  },
  isComputerError: (error: unknown) => error instanceof ComputerError,
}

test("723 D2 controls stay tied to the fixture geometry", () => {
  assert.ok(fixtureSource.includes("w.Left=80; w.Top=80; w.Width=420; w.Height=240"))
  assert.ok(fixtureSource.includes('if (mode == "clear") { w.Left=600; w.Top=400; } else { w.Left=140; w.Top=140; }'))
  assert.ok(fixtureSource.includes("w.Width=260; w.Height=120"))
  assert.ok(fixtureSource.includes('Text = overlay ? "OVERLAY723" : "TARGET723"'))
})

const CASES: Array<CaseD2_723 & { ocr: { target: boolean | null; overlay: boolean } }> = [
  { id: "OCCLUDED_PRINTWINDOW", mode: "occluded", method: "printwindow", quality: "ok", ocr: { target: true, overlay: false } },
  { id: "OCCLUDED_FALLBACK", mode: "occluded", method: "bitblt", quality: "occluded", ocr: { target: null, overlay: true } },
  { id: "CLEAR_PRINTWINDOW", mode: "clear", method: "printwindow", quality: "ok", ocr: { target: true, overlay: false } },
  { id: "CLEAR_FALLBACK", mode: "clear", method: "bitblt", quality: "partial", ocr: { target: true, overlay: false } },
]
const caseOf = (id: string) => CASES.find(c => c.id === id)!

function receipt(mode: "occluded" | "clear", override: Partial<ReceiptD2_723> = {}): ReceiptD2_723 {
  const other = mode === "occluded" ? OVERLAY_OCCLUDED : OVERLAY_CLEAR
  return {
    hwnd: 1, other: 2, foreground: 1, minimized: false, desktop51: true,
    targetRect: TARGET, otherRect: other,
    occluders: mode === "occluded" ? [{ hwnd: 2, rect: other, owned: true }] : [],
    occludersTruncated: false,
    ...override,
  }
}
const shift = (rect: Rect723, dx: number, dy: number): Rect723 => ({ ...rect, x: rect.x + dx, y: rect.y + dy })
function frame(c: CaseD2_723, o: { metaRect?: Rect723; rows?: HintRow723[]; realOther?: Rect723; before?: ReceiptD2_723 } = {}) {
  const other = o.realOther ?? (c.mode === "occluded" ? OVERLAY_OCCLUDED : OVERLAY_CLEAR)
  const rows = o.rows ?? (c.method === "bitblt" && c.mode === "occluded" ? [{ hwnd: 2, rect: other, className: "HwndWrapper" }] : [])
  const meta: CaptureD2_723 = {
    rect: o.metaRect ?? TARGET, capture_method: c.method, observation_quality: c.quality,
    occludedBy: rows, fallbackUsed: c.method === "bitblt", black: false, path: "frame.png",
  }
  const observation: ObservationD2_723 = { capture_method: c.method, observation_quality: c.quality, occludedBy: rows }
  return { before: o.before ?? receipt(c.mode), meta, observation, realTarget: { hwnd: 1, rect: TARGET }, realOther: { hwnd: 2, rect: other } }
}
const rejected = (name: string, run: () => void) => {
  assert.throws(run, () => true, `${name} must be rejected`)
}

test("723 D2 healthy frames satisfy the closed schema and the observation assertions", () => {
  for (const c of CASES) {
    const f = frame(c)
    assert.ok(captureObservation(f.meta), `${c.id} healthy frame must pass the production closed schema`)
    assertObservationD2_723({ c, ...f })
  }
})

test("723 D2 geometry controls reject translated origins, size-only rows and fixture drift", () => {
  // Both reported rects moved together while the real windows stayed put.
  rejected("translated-origins", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { metaRect: shift(TARGET, 5000, 5000), rows: [{ hwnd: 2, rect: shift(OVERLAY_OCCLUDED, 5000, 5000), className: "HwndWrapper" }] }),
  }))
  // Same size, different origin: a size-only comparison used to accept this.
  rejected("size-only-row", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { rows: [{ hwnd: 2, rect: shift(OVERLAY_OCCLUDED, 40, 40), className: "HwndWrapper" }] }),
  }))
  rejected("fixture-target-rect-drift", () => assertObservationD2_723({
    c: caseOf("CLEAR_PRINTWINDOW"),
    ...frame(caseOf("CLEAR_PRINTWINDOW"), { before: receipt("clear", { targetRect: shift(TARGET, 8, 0) }) }),
  }))
  rejected("fixture-overlay-rect-drift", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("occluded", { otherRect: shift(OVERLAY_OCCLUDED, 0, 8) }) }),
  }))
})

test("723 D2 occlusion controls reject a scenario that does not really overlap", () => {
  // The occluded PrintWindow scenario with the overlay parked at the clear spot.
  rejected("missing-overlap", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_PRINTWINDOW"),
    ...frame(caseOf("OCCLUDED_PRINTWINDOW"), { realOther: OVERLAY_CLEAR, before: receipt("clear") }),
  }))
  // Real overlap present, but the fixture's own Z-order query saw nothing above.
  rejected("fixture-saw-no-occluder", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("clear") }),
  }))
  rejected("row-does-not-intersect", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { rows: [{ hwnd: 2, rect: OVERLAY_CLEAR, className: "HwndWrapper" }] }),
  }))
  rejected("clear-scenario-overlaps", () => assertObservationD2_723({
    c: caseOf("CLEAR_FALLBACK"),
    ...frame(caseOf("CLEAR_FALLBACK"), { realOther: OVERLAY_OCCLUDED }),
  }))
})

test("723 D2 occluder-set controls reject unknown, extra and foreign windows", () => {
  rejected("wrong-hwnd", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { rows: [{ hwnd: 3, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" }] }),
  }))
  rejected("extra-hwnd", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), {
      rows: [
        { hwnd: 2, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" },
        { hwnd: 3, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" },
      ],
    }),
  }))
  rejected("false-occluder-clear", () => assertObservationD2_723({
    c: caseOf("CLEAR_FALLBACK"),
    ...frame(caseOf("CLEAR_FALLBACK"), { rows: [{ hwnd: 2, rect: OVERLAY_CLEAR, className: "HwndWrapper" }] }),
  }))
  rejected("false-occluder-printwindow", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_PRINTWINDOW"),
    ...frame(caseOf("OCCLUDED_PRINTWINDOW"), { rows: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" }] }),
  }))
  rejected("foreign-window", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("occluded", { occluders: [{ hwnd: 9, rect: OVERLAY_OCCLUDED, owned: false }] }) }),
  }))
  rejected("extra-owned-window", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), {
      before: receipt("occluded", { occluders: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, owned: true }, { hwnd: 4, rect: OVERLAY_OCCLUDED, owned: true }] }),
    }),
  }))
  rejected("truncated-occluders", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("occluded", { occludersTruncated: true }) }),
  }))
  rejected("hint-row-carries-a-title", () => assertObservationD2_723({
    c: caseOf("OCCLUDED_FALLBACK"),
    ...frame(caseOf("OCCLUDED_FALLBACK"), { rows: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, className: "HwndWrapper", title: "secret" } as unknown as HintRow723] }),
  }))
})

test("723 D2 receipt parsing stays closed", () => {
  const healthy = receipt("occluded")
  assert.deepEqual(receiptD2_723(JSON.stringify(healthy)), healthy)
  const broken: Array<[string, unknown]> = [
    ["extra key", { ...healthy, extra: "secret" }],
    ["missing key", { hwnd: 1, other: 2, foreground: 1, minimized: false, desktop51: true }],
    ["same hwnd pair", { ...healthy, other: 1 }],
    ["boolean minimized", { ...healthy, minimized: 0 }],
    ["desktop51 false", { ...healthy, desktop51: false }],
    ["non-integer rect", { ...healthy, targetRect: { ...TARGET, x: 1.5 } }],
    ["empty rect", { ...healthy, otherRect: { ...OVERLAY_OCCLUDED, width: 0 } }],
    ["rect extra key", { ...healthy, targetRect: { ...TARGET, right: 1 } }],
    ["duplicate occluder", { ...healthy, occluders: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, owned: true }, { hwnd: 2, rect: OVERLAY_OCCLUDED, owned: true }] }],
    ["occluder is the target", { ...healthy, occluders: [{ hwnd: 1, rect: OVERLAY_OCCLUDED, owned: true }] }],
    ["occluder extra key", { ...healthy, occluders: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, owned: true, title: "secret" }] }],
    ["seven occluders", { ...healthy, occluders: Array.from({ length: 7 }, (_, i) => ({ hwnd: 10 + i, rect: OVERLAY_OCCLUDED, owned: true })) }],
  ]
  for (const [name, value] of broken) rejected(name, () => receiptD2_723(JSON.stringify(value)))
  rejected("oversized receipt", () => receiptD2_723(JSON.stringify(healthy) + " ".repeat(1025)))
})

test("723 D2 identity re-check compares every published field", () => {
  const before = receipt("occluded")
  assertUnchangedD2_723(before, receipt("occluded"))
  rejected("foreground changed", () => assertUnchangedD2_723(before, receipt("occluded", { foreground: 2 })))
  rejected("target rect changed", () => assertUnchangedD2_723(before, receipt("occluded", { targetRect: shift(TARGET, 1, 0) })))
  rejected("occluder set changed", () => assertUnchangedD2_723(before, receipt("occluded", { occluders: [] })))
  rejected("truncation changed", () => assertUnchangedD2_723(before, receipt("occluded", { occludersTruncated: true })))
})

test("723 D2 OCR envelope controls keep every wrong shape a failure", () => {
  const failures: Array<[string, unknown, string]> = [
    ["enumeration threw", undefined, "D2_723_OCR_ENUMERATION_FAILED"],
    ["not an object", "en-US", "D2_723_OCR_ENVELOPE_INVALID"],
    ["array envelope", ["en-US"], "D2_723_OCR_ENVELOPE_INVALID"],
    ["null envelope", null, "D2_723_OCR_ENVELOPE_INVALID"],
    ["failed status", { ok: false }, "D2_723_OCR_ENVELOPE_NOT_OK"],
    ["failed status with pack", { ok: false, languages: ["en-US"] }, "D2_723_OCR_ENVELOPE_NOT_OK"],
    ["missing ok", { languages: ["en-US"] }, "D2_723_OCR_ENVELOPE_NOT_OK"],
    ["missing languages", { ok: true }, "D2_723_OCR_ENVELOPE_UNEXPECTED_FIELD"],
    ["extra field", { ok: true, languages: ["en-US"], extra: 1 }, "D2_723_OCR_ENVELOPE_UNEXPECTED_FIELD"],
    ["languages not an array", { ok: true, languages: "en-US" }, "D2_723_OCR_LANGUAGES_NOT_ARRAY"],
    ["unusable tag", { ok: true, languages: ["!!"] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["empty tag", { ok: true, languages: [""] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["non-string tag", { ok: true, languages: [1] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["two-digit region", { ok: true, languages: ["en-12"] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["invalid tag next to a valid one", { ok: true, languages: ["en-US", "en-12"] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["private-use extension", { ok: true, languages: ["en-US-x1"] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
    ["grandfathered tag", { ok: true, languages: ["i-klingon"] }, "D2_723_OCR_LANGUAGE_TAG_INVALID"],
  ]
  for (const [name, envelope, reason] of failures) {
    const plan = planOcr723(envelope, envelope === undefined ? new Error("ps failed") : undefined)
    assert.deepEqual(plan, { state: "fail", language: null, reason }, `${name} must fail with ${reason}`)
  }
  // Only a successful enumeration with a validly empty list is a skip.
  assert.deepEqual(planOcr723({ ok: true, languages: [] }, undefined), { state: "skip", language: null, reason: "D2_723_OCR_NO_LANGUAGE_PACK" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["en-US"] }, undefined), { state: "assert", language: "en-US", reason: "D2_723_OCR_ASSERT" })
  // Legal baseline: every tag is structurally valid, so a usable one is selected.
  assert.deepEqual(planOcr723({ ok: true, languages: ["zh-Hans-CN", "en-US"] }, undefined), { state: "assert", language: "en-US", reason: "D2_723_OCR_ASSERT" })
  assert.deepEqual(planOcr723({ ok: true, languages: ["es-419", "sr-Cyrl-RS"] }, undefined), { state: "assert", language: "es-419", reason: "D2_723_OCR_ASSERT" })
})

test("723 D2 OCR provenance controls reject every marker mismatch", () => {
  for (const c of CASES) {
    const healthy = c.ocr.overlay ? ["OVERLAY723"] : ["TARGET723"]
    assertOcrProvenanceD2_723({ target: c.ocr.target, overlay: c.ocr.overlay, words: healthy })
  }
  rejected("no-overlay-word", () => assertOcrProvenanceD2_723({ target: null, overlay: true, words: ["TARGET723"] }))
  rejected("occluded-print-contaminated", () => assertOcrProvenanceD2_723({ target: true, overlay: false, words: ["TARGET723", "OVERLAY723"] }))
  rejected("clear-print-missing-target", () => assertOcrProvenanceD2_723({ target: true, overlay: false, words: [] }))
  rejected("clear-bitblt-contaminated", () => assertOcrProvenanceD2_723({ target: true, overlay: false, words: ["TARGET723", "OVERLAY723"] }))
})

test("723 D2 the OCR path gates its own frame before any recognition call", async () => {
  // Healthy: the gate passes and recognition runs exactly once.
  for (const c of CASES) {
    let calls = 0
    assertScenarioGateD2_723({ c, ...frame(c), realTarget: REAL_TARGET, identity })
    calls++
    assert.equal(calls, 1, `${c.id} healthy gate must reach recognition once`)
  }
  const broken: Array<[string, CaseD2_723, ReturnType<typeof frame>]> = [
    // The occluded PrintWindow scenario with the owned overlay really parked clear.
    ["occluded-printwindow-not-overlapping", caseOf("OCCLUDED_PRINTWINDOW"),
      frame(caseOf("OCCLUDED_PRINTWINDOW"), { realOther: OVERLAY_CLEAR, before: receipt("clear") })],
    // The windows overlap, but the overlay is below the target: no witness occluder.
    ["overlay-below-target", caseOf("OCCLUDED_FALLBACK"), frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("clear") })],
    // The witness carries a foreign window on the isolated desktop.
    ["witness-foreign-window", caseOf("OCCLUDED_FALLBACK"),
      frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("occluded", { occluders: [{ hwnd: 9, rect: OVERLAY_OCCLUDED, owned: false }] }) })],
    // The witness was truncated: more windows than it published.
    ["witness-truncated", caseOf("OCCLUDED_FALLBACK"),
      frame(caseOf("OCCLUDED_FALLBACK"), { before: receipt("occluded", { occludersTruncated: true }) })],
    // BitBlt with an extra foreign window on both sides, so the sets agree.
    ["bitblt-both-sides-extra-foreign", caseOf("OCCLUDED_FALLBACK"),
      frame(caseOf("OCCLUDED_FALLBACK"), {
        before: receipt("occluded", { occluders: [{ hwnd: 2, rect: OVERLAY_OCCLUDED, owned: true }, { hwnd: 3, rect: OVERLAY_OCCLUDED, owned: false }] }),
        rows: [
          { hwnd: 2, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" },
          { hwnd: 3, rect: OVERLAY_OCCLUDED, className: "HwndWrapper" },
        ],
      })],
  ]
  for (const [name, c, f] of broken) {
    let calls = 0
    await assert.rejects(
      async () => {
        assertScenarioGateD2_723({ c, ...f, realTarget: REAL_TARGET, identity })
        calls++
      },
      () => true,
      `${name} must be rejected before recognition`,
    )
    assert.equal(calls, 0, `${name}: recognition must never be reached`)
  }
})

test("723 D2 identity controls keep the real policy refusals mandatory", () => {
  assertIdentityD2_723({ realTarget: REAL_TARGET, ...identity })
  rejected("no real exe identity", () => assertIdentityD2_723({ realTarget: { ...REAL_TARGET, exePath: null }, ...identity }))
  rejected("dead window is not an owned target", () => assertIdentityD2_723({ realTarget: { ...REAL_TARGET, alive: false }, ...identity }))
  // A policy that stops refusing must fail the gate, not pass it.
  rejected("identity not enforced", () => assertIdentityD2_723({ realTarget: REAL_TARGET, owned: () => {}, isComputerError: () => true }))
})

function runSkipOrderControl(stages: string, markSkipFirst = false): { code: number; output: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "observation-723-skip-"))
  const file = path.join(dir, "skip-order.test.js")
  const helper = JSON.stringify(path.resolve(__dirname, "helpers/observation-723-assertions.js"))
  const body = markSkipFirst
    ? `test("control", async t => {\n  t.skip("D2_723_OCR_NO_LANGUAGE_PACK")\n${stages}\n})\n`
    : `test("control", async t => {\n  const lines = []\n${stages}\n  finishObservationD2_723(t, { skip: "D2_723_OCR_NO_LANGUAGE_PACK" }, line => { lines.push(line); t.diagnostic(line) }, "D2_723_CONTROL")\n  assert.deepEqual(lines, ["D2_723_CONTROL_NATIVE_SKIP"])\n})\n`
  fs.writeFileSync(file, `const test = require("node:test")\nconst assert = require("node:assert/strict")\nconst { finishObservationD2_723 } = require(${helper})\n${body}`)
  // A child test process inherits NODE_TEST_CONTEXT and would report through the
  // parent instead of its own exit code; the control needs the real exit code.
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = cp.spawnSync(process.execPath, ["--test", file], { encoding: "utf8", env })
  fs.rmSync(dir, { recursive: true, force: true })
  return { code: result.status ?? -1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

test("723 D2 skip is marked last, so a post-hoc failure still exits non-zero", () => {
  const identity = `  assert.equal(1, 2, "D2_723_IDENTITY_RECHECK_FAILED")`
  const cleanup = `  throw new Error("D2_723_CLEANUP_IDENTITY")`
  const lease = `  throw new Error("OWNED_NATIVE_SURFACE_UNSETTLED")`
  for (const [name, stages] of [["identity re-check", identity], ["cleanup", cleanup], ["lease release", lease]] as const) {
    const failed = runSkipOrderControl(stages)
    assert.notEqual(failed.code, 0, `${name} failure after the flow must exit non-zero`)
    assert.match(failed.output, /not ok 1/, `${name} failure must be a real failure, not a skip`)
  }
  const healthy = runSkipOrderControl(`  assert.ok(true)`)
  assert.equal(healthy.code, 0, "a completed no-language-pack flow stays a skip")
  assert.match(healthy.output, /# skipped 1/)
  assert.match(healthy.output, /D2_723_OCR_NO_LANGUAGE_PACK/)
  assert.match(healthy.output, /D2_723_CONTROL_NATIVE_SKIP/)
  // Documented hazard this ordering exists for: Node counts a throw after
  // t.skip() as skipped and exits 0.
  const hazard = runSkipOrderControl(identity, true)
  assert.equal(hazard.code, 0, "skip-before-validation is the hole this ordering removes")
})

test("723 D2 acceptance keeps skip-last ordering and OCR-only enumeration", () => {
  assert.ok(!/t\.skip\(/.test(acceptanceSource), "the acceptance must never mark a skip directly")
  assert.equal(acceptanceSource.split('"-ListLanguages"').length - 1, 1, "language enumeration exists once, inside the OCR closure")
  const baseStart = acceptanceSource.indexOf("test(`723 D2 native observation ${c.id} base`")
  const ocrStart = acceptanceSource.indexOf("test(`723 D2 native observation ${c.id} ocr`")
  assert.ok(baseStart > 0 && ocrStart > baseStart)
  assert.ok(!acceptanceSource.slice(baseStart, ocrStart).includes("enumerateOcr"), "the base part must never enumerate languages")
  const gate = acceptanceSource.indexOf("assertScenarioGateD2_723({")
  const bodyCall = acceptanceSource.indexOf("await body({")
  assert.ok(gate > 0 && bodyCall > gate, "the scenario gate must run on this frame before any part body")
  assert.ok(!acceptanceSource.slice(baseStart, ocrStart).includes("assertObservationD2_723"), "the base part must not re-verify a frame the shared gate already verified")
  const call = acceptanceSource.indexOf("finishObservationD2_723(t, outcome")
  assert.ok(call > 0, "the final receipt helper must be called")
  const tail = acceptanceSource.slice(call)
  const end = tail.indexOf("\n}")
  assert.ok(end > 0)
  const after = tail.slice(0, end)
  assert.ok(!after.includes("assert.") && !after.includes("await ") && !after.includes("throw"), "nothing may run after the final receipt")
})

test("723 D2 final receipt helper marks the skip as its last action", () => {
  const lines: string[] = []
  let skipped: string | null = null
  finishObservationD2_723({ skip: reason => { skipped = reason } }, { skip: "D2_723_OCR_NO_LANGUAGE_PACK" }, line => lines.push(line), "D2_723_CONTROL")
  assert.deepEqual(lines, ["D2_723_CONTROL_NATIVE_SKIP"])
  assert.equal(skipped, "D2_723_OCR_NO_LANGUAGE_PACK")
  lines.length = 0
  finishObservationD2_723({ skip: () => assert.fail("a passing observation must not skip") }, {}, line => lines.push(line), "D2_723_CONTROL")
  assert.deepEqual(lines, ["D2_723_CONTROL_NATIVE_PASS"])
})
