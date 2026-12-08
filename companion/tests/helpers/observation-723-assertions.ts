/** #723 D2 observation-correctness assertions; pure, no product or native effects.
 *
 * The Windows acceptance and the cross-platform negative controls share these
 * helpers on purpose: a control proves the very code the acceptance runs, never
 * a copy. Every receipt stays structured — no pixels, titles or raw text.
 */
import assert from "node:assert/strict"

export type Rect723 = { x: number; y: number; width: number; height: number }
export type HintRow723 = { hwnd: number; rect: Rect723; className: string }
export type FixtureOccluder723 = { hwnd: number; rect: Rect723; owned: boolean }
/** Fixture receipt: the two owned HWNDs plus the fixture's own OS queries. */
export type ReceiptD2_723 = {
  hwnd: number
  other: number
  foreground: number
  minimized: boolean
  desktop51: boolean
  targetRect: Rect723
  otherRect: Rect723
  /** Windows above the target in Z order that are visible, uncloked and intersect it. */
  occluders: FixtureOccluder723[]
  occludersTruncated: boolean
}
export type CaseD2_723 = {
  id: string
  mode: "occluded" | "clear"
  method: "printwindow" | "bitblt"
  quality: "ok" | "occluded" | "partial"
}
export type OcrPlan723 = { state: "assert" | "skip" | "fail"; language: string | null; reason: string }
export type ObservationD2_723 = { capture_method: string; observation_quality: string; occludedBy: HintRow723[] }
export type CaptureD2_723 = ObservationD2_723 & { rect: Rect723; path: string; fallbackUsed: boolean; black: boolean }

const RECEIPT_KEYS_D2_723 = "desktop51,foreground,hwnd,minimized,occluders,occludersTruncated,other,otherRect,targetRect"
/** Same closed bounds as production observationRect; a fixture receipt is not looser. */
function rect723(value: unknown): Rect723 {
  assert.ok(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === "height,width,x,y", "D2_723_RECT_SHAPE")
  const { x, y, width, height } = value as Rect723
  for (const n of [x, y, width, height]) assert.ok(typeof n === "number" && Number.isSafeInteger(n), "D2_723_RECT_SHAPE")
  assert.ok(Math.abs(x) <= 2147483647 && Math.abs(y) <= 2147483647 && width >= 1 && height >= 1 && width <= 8192 && height <= 8192, "D2_723_RECT_SHAPE")
  return { x, y, width, height }
}
export function positive723(rect: Rect723): boolean {
  return Number.isSafeInteger(rect.x) && Number.isSafeInteger(rect.y) && rect.width > 0 && rect.height > 0
}
/** ±2 px per edge: structured and OS rects may differ by DPI rounding only. */
export function sameRect723(a: Rect723, b: Rect723, tolerance = 2): boolean {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance && Math.abs(a.height - b.height) <= tolerance
}
export function intersects723(a: Rect723, b: Rect723): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

export function receiptD2_723(text: string): ReceiptD2_723 {
  assert.ok(Buffer.byteLength(text) <= 1024)
  const value = JSON.parse(text) as ReceiptD2_723
  assert.ok(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === RECEIPT_KEYS_D2_723)
  assert.ok([value.hwnd, value.other, value.foreground].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0))
  assert.ok(value.hwnd > 0 && value.other > 0 && value.other !== value.hwnd && value.foreground > 0)
  assert.ok(typeof value.minimized === "boolean" && value.desktop51 === true && typeof value.occludersTruncated === "boolean")
  rect723(value.targetRect); rect723(value.otherRect)
  assert.ok(Array.isArray(value.occluders) && value.occluders.length <= 6)
  const seen = new Set<number>()
  for (const row of value.occluders) {
    assert.ok(row && typeof row === "object" && !Array.isArray(row) && Object.keys(row).sort().join() === "hwnd,owned,rect")
    assert.ok(typeof row.hwnd === "number" && Number.isSafeInteger(row.hwnd) && row.hwnd > 0 && !seen.has(row.hwnd) && row.hwnd !== value.hwnd)
    assert.ok(typeof row.owned === "boolean")
    seen.add(row.hwnd); rect723(row.rect)
  }
  return value
}

/** Identity re-check: every published field of the first receipt must survive. */
export function assertUnchangedD2_723(before: ReceiptD2_723, after: ReceiptD2_723): void {
  for (const key of Object.keys(before) as Array<keyof ReceiptD2_723>) {
    assert.deepEqual(after[key], before[key], `passive capture must not change ${String(key)}`)
  }
}

const LANGUAGE_TAG_INVALID_723 = "D2_723_OCR_LANGUAGE_TAG_INVALID"
/**
 * RFC 5646 structure, checked by the runtime's own canonicalizer. A tag the
 * platform cannot canonicalize (e.g. the two-digit region in "en-12") is not a
 * language tag whatever pack list it arrived in, so every entry is validated
 * before any language is selected.
 */
function languageTag723(entry: unknown): string | null {
  if (typeof entry !== "string" || entry.length === 0 || entry.length > 64) return null
  try { return Intl.getCanonicalLocales(entry)[0] ?? null } catch { return null }
}
/**
 * Closed-set OCR accounting. Only a successful enumeration whose language list
 * is validly empty may report "no pack"; a wrong envelope, an unexpected field,
 * a non-array list or any structurally invalid tag stays a failure with its own
 * reason, and an enumeration exception is never a skip and never a pass.
 */
export function planOcr723(envelope: unknown, failure: unknown): OcrPlan723 {
  if (failure !== undefined) return { state: "fail", language: null, reason: "D2_723_OCR_ENUMERATION_FAILED" }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_INVALID" }
  const { ok, languages } = envelope as { ok?: unknown; languages?: unknown }
  if (ok !== true) return { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_NOT_OK" }
  if (Object.keys(envelope).sort().join() !== "languages,ok") return { state: "fail", language: null, reason: "D2_723_OCR_ENVELOPE_UNEXPECTED_FIELD" }
  if (!Array.isArray(languages)) return { state: "fail", language: null, reason: "D2_723_OCR_LANGUAGES_NOT_ARRAY" }
  const tags: string[] = []
  for (const entry of languages) {
    const tag = languageTag723(entry)
    if (tag === null) return { state: "fail", language: null, reason: LANGUAGE_TAG_INVALID_723 }
    tags.push(tag)
  }
  if (tags.length === 0) return { state: "skip", language: null, reason: "D2_723_OCR_NO_LANGUAGE_PACK" }
  const usable = tags.find(tag => /^en-US$/i.test(tag)) ?? tags.find(tag => /^en(-|$)/i.test(tag)) ?? tags[0]
  return { state: "assert", language: usable, reason: "D2_723_OCR_ASSERT" }
}

/**
 * Capture source, occlusion hint, geometry basis and occluder set against the
 * real OS windows. `expectRows` follows production semantics: PrintWindow
 * renders the window itself and reports no screen occluder, the BitBlt fallback
 * reports exactly the windows above the target that intersect it.
 */
export function assertObservationD2_723(input: {
  c: CaseD2_723
  before: ReceiptD2_723
  meta: CaptureD2_723
  observation: ObservationD2_723
  realTarget: { hwnd: number; rect: Rect723 }
  realOther: { hwnd: number; rect: Rect723 }
}): void {
  const { c, before, meta, observation, realTarget, realOther } = input

  // 1) closed hint schema: hwnd/rect/className only, never a title.
  for (const row of observation.occludedBy) {
    assert.deepEqual(Object.keys(row).sort(), ["className", "hwnd", "rect"], "D2_723_HINT_CARRIES_NO_TITLE")
    assert.ok(row.className.length > 0 && positive723(row.rect), "D2_723_HINT_ROW_SHAPE")
  }

  // 2) full physical rects of both owned HWNDs, from two independent queries.
  assert.equal(realTarget.hwnd, before.hwnd, "D2_723_TARGET_HWND")
  assert.equal(realOther.hwnd, before.other, "D2_723_OVERLAY_HWND")
  assert.ok(sameRect723(meta.rect, realTarget.rect), "D2_723_TARGET_RECT_FULL")
  assert.ok(sameRect723(before.targetRect, realTarget.rect), "D2_723_FIXTURE_TARGET_RECT_FULL")
  assert.ok(sameRect723(before.otherRect, realOther.rect), "D2_723_FIXTURE_OVERLAY_RECT_FULL")

  // 3) the fixture's own scenario must really overlap (or really not).
  assert.equal(intersects723(realTarget.rect, realOther.rect), c.mode === "occluded", "D2_723_REAL_OVERLAP_MISMATCH")

  // 4) the fixture's independent Z-order query: exactly the owned overlay above
  //    the target in the occluded scenario, nothing in the clear one, and never
  //    a foreign or truncated window on the isolated desktop.
  assert.equal(before.occludersTruncated, false, "D2_723_UNEXPECTED_WINDOW")
  for (const row of before.occluders) assert.equal(row.owned, true, "D2_723_UNEXPECTED_WINDOW")
  assert.deepEqual(before.occluders.map(row => row.hwnd), c.mode === "occluded" ? [before.other] : [], "D2_723_FIXTURE_OCCLUDER_SET")
  for (const row of before.occluders) {
    if (row.hwnd === before.other) assert.ok(sameRect723(row.rect, realOther.rect), "D2_723_FIXTURE_OCCLUDER_RECT_FULL")
    assert.ok(intersects723(row.rect, realTarget.rect), "D2_723_FIXTURE_OCCLUDER_INTERSECTS_TARGET")
  }

  // 5) production rows: exact set, full rects, real intersection with the target.
  const rows = observation.occludedBy
  const expectRows = c.method === "bitblt" && c.mode === "occluded"
  if (!expectRows) {
    assert.equal(rows.length, 0, "D2_723_NO_FALSE_OCCLUDER")
    return
  }
  assert.deepEqual(rows.map(row => row.hwnd), [before.other], "D2_723_OCCLUDER_SET")
  const row = rows[0]
  assert.ok(sameRect723(row.rect, realOther.rect), "D2_723_OCCLUDER_RECT_FULL")
  assert.ok(sameRect723(row.rect, before.occluders[0].rect), "D2_723_OCCLUDER_RECT_FIXTURE_BASIS")
  assert.ok(intersects723(row.rect, meta.rect), "D2_723_OCCLUDER_INTERSECTS_TARGET")
}

export type IdentityInfo723 = { hwnd: number; pid: number; exePath: string | null; title: string; rect: Rect723; alive: boolean }
export type Entry723 = {
  token: string
  kind: "gui"
  display_name: string
  source: "user"
  policy: "manual"
  enabled: boolean
  added_at: string
  exe: { path: string; signer: string; user_writable_dir: boolean }
}
export function entry723(exePath: string): Entry723 {
  return {
    token: "win.obs.test", kind: "gui", display_name: "Observation Fixture", source: "user",
    policy: "manual", enabled: true, added_at: "2026-12-08T00:00:00.000Z",
    exe: { path: exePath, signer: "CN=Test", user_writable_dir: false },
  }
}
/**
 * Trusted window identity on this frame: a title may only deny, the exe path
 * anchors, and a LOLBIN host is structurally denied even when the path matches.
 * The production policy is injected so the same assertions run in the Windows
 * acceptance and in the cross-platform controls.
 */
export function assertIdentityD2_723(input: {
  realTarget: IdentityInfo723
  owned: (info: IdentityInfo723, entry: Entry723) => void
  isComputerError: (error: unknown) => boolean
}): void {
  assert.ok(typeof input.realTarget.exePath === "string" && input.realTarget.exePath.length > 0, "D2_723_REAL_EXE_IDENTITY")
  const realExe = input.realTarget.exePath as string
  const code = (error: unknown): unknown => {
    if (!input.isComputerError(error) || typeof error !== "object" || error === null || !("code" in error)) return undefined
    return error.code
  }
  assert.throws(
    () => input.owned({ ...input.realTarget, title: "CMspark Confirmation Cockpit [723]" }, entry723(realExe)),
    (error: unknown) => code(error) === "HWND_NOT_OWNED",
    "D2_723_COCKPIT_TITLE_REFUSED",
  )
  assert.throws(
    () => input.owned(input.realTarget, entry723("C:/Windows/System32/notepad.exe")),
    (error: unknown) => code(error) === "HWND_NOT_OWNED",
    "D2_723_FOREIGN_EXE_REFUSED",
  )
  assert.throws(
    () => input.owned(input.realTarget, entry723(realExe)),
    (error: unknown) => code(error) === "APP_COORDINATE_STRUCTURAL",
    "D2_723_LOLBIN_HOST_STRUCTURALLY_DENIED",
  )
}

/**
 * Scenario gate for one captured frame: capture source, occlusion hint, full
 * geometry, real overlap, Z order, locked occluder set and trusted identity.
 * The shared flow runs it on the very frame the part under test will use, so an
 * OCR part cannot pass on a scenario its own capture never established.
 */
export function assertScenarioGateD2_723(input: {
  c: CaseD2_723
  before: ReceiptD2_723
  meta: CaptureD2_723
  observation: ObservationD2_723
  realTarget: IdentityInfo723
  realOther: { hwnd: number; rect: Rect723 }
  identity: { owned: (info: IdentityInfo723, entry: Entry723) => void; isComputerError: (error: unknown) => boolean }
}): void {
  assertObservationD2_723(input)
  assertIdentityD2_723({ realTarget: input.realTarget, owned: input.identity.owned, isComputerError: input.identity.isComputerError })
}

/** OCR provenance: only the two fixed fictional markers are ever read. */
export function assertOcrProvenanceD2_723(input: { target: boolean | null; overlay: boolean; words: string[] }): void {
  const hasTarget = input.words.some(word => /TARGET\s*723/i.test(word))
  const hasOverlay = input.words.some(word => /OVERLAY\s*723/i.test(word))
  if (input.target !== null) assert.equal(hasTarget, input.target, "D2_723_OCR_TARGET_PROVENANCE")
  assert.equal(hasOverlay, input.overlay, "D2_723_OCR_OVERLAY_CONTAMINATION")
}

/**
 * Final receipt. This must be the last action of a test: Node counts a throw
 * after `t.skip()` as skipped and exits 0, so the skip is marked only after the
 * identity re-check, the cleanup and the lease release have already succeeded.
 */
export function finishObservationD2_723(
  t: { skip(reason: string): void },
  outcome: { skip?: string },
  diagnostic: (line: string) => void,
  label: string,
): void {
  if (outcome.skip !== undefined) {
    diagnostic(`${label}_NATIVE_SKIP`)
    t.skip(outcome.skip)
    return
  }
  diagnostic(`${label}_NATIVE_PASS`)
}
