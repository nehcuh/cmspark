// GitHub: #723. Two-frame self-UI proof for the dialog detector.
// Inert production entry controls: no PowerShell/Win32 execution, fixed synthetic
// frames only. The executor path runs with injected fakes and REAL PNG bytes, so
// the proof is exercised through the same decode/compare the product uses.
//
// The invariant under test: masking may only suppress the pixel channels when
// the pair is PROVEN to differ solely inside our own registered self-UI, and it
// must never make an existing pause, a re-confirm or the self-UI-yield recovery
// easier than the unmasked detection.
import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import nativeOs from "node:os"
import * as fs from "node:fs"
import * as path from "node:path"

import { runComputerTask, type ComputerExecutorDeps, type ComputerTaskResult } from "../src/computer/executor"
import { PsLocator } from "../src/computer/win-adapters"
import {
  applyCompanionUiRectEvent, assertClickClearsCompanionUi, clearCompanionUiRects, COMPANION_UI_RECT_TTL_MS,
  getCompanionUiRects, getTrustedCompanionUiRects, screenPointHitsCompanionUi,
} from "../src/computer/companion-ui-rects"
import { framesEqualOutsideSelfUi, selfUiOccluderRows } from "../src/computer/companion-ui-mask"
import { decodePngToRgba } from "../src/computer/png-decode"
import { encodePngRgba } from "../src/llm/image-preview"
import {
  DIALOG_BLOB_THRESHOLD, DIALOG_DIFF_THRESHOLD, DIALOG_ZONE_THRESHOLD,
  type CaptureMeta, type ComputerAction, type InputInjector, type Locator, type OcrResult, type ScreenCapturer,
  type WindowEnumerator, type WindowInfo,
} from "../src/computer/types"
import type { EvidenceActionRecord, EvidenceSink } from "../src/computer/evidence"
import type { CompanionConfig } from "../src/config"
import type { SecurityConfirmationDetails } from "../src/security-confirmation"

const EXE = "C:\\Program Files\\TestApp\\app.exe"
const HWND = 424242
const FRAME = { x: 100, y: 100, width: 640, height: 480 }
type Rect = { x: number; y: number; width: number; height: number }
/** Our cockpit, registered in physical screen pixels with its measured scale. */
const COCKPIT_BEFORE: Rect = { x: 100, y: 100, width: 400, height: 300 }
const COCKPIT_AFTER: Rect = { x: 340, y: 280, width: 400, height: 300 }
const FOREIGN: Rect = { x: 100, y: 100, width: 400, height: 300 }
const image = (rect: Rect): Rect => ({ x: rect.x - FRAME.x, y: rect.y - FRAME.y, width: rect.width, height: rect.height })

type Change = { rect: Rect; value: number }
function frame(changes: Change[]): Uint8Array {
  const rgba = new Uint8Array(FRAME.width * FRAME.height * 4).fill(255)
  for (const { rect, value } of changes) {
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        if (x < 0 || y < 0 || x >= FRAME.width || y >= FRAME.height) continue
        const i = (y * FRAME.width + x) * 4
        rgba[i] = value
        rgba[i + 1] = value
        rgba[i + 2] = value
      }
    }
  }
  return rgba
}

function winInfo(overrides: Partial<WindowInfo> = {}): WindowInfo {
  return { hwnd: HWND, pid: 1234, exePath: EXE, title: "Test App", rect: FRAME, alive: true, ...overrides }
}

function testConfig(selfUiBasenames?: string[]): CompanionConfig {
  return {
    apps: {
      enabled: true,
      entries: {
        "win.app.test": {
          token: "win.app.test", kind: "gui", display_name: "Test App", source: "user",
          policy: "manual", enabled: true, added_at: "2026-07-18T10:00:00.000Z",
          exe: { path: EXE, signer: "CN=Test", user_writable_dir: false },
          coordinateAllowed: true,
        },
      },
    },
    computer: { coordinateEnabled: true },
    ...(selfUiBasenames ? { security: { companion_ui_exe_basenames: selfUiBasenames } } : {}),
  } as unknown as CompanionConfig
}

class FakeEvidence implements EvidenceSink {
  readonly dir = "evidence-dir"
  sealedRaws: string[] = []
  records: EvidenceActionRecord[] = []
  async init(): Promise<void> {}
  async sealScreenshot(raw: string): Promise<{ sha256: string }> { this.sealedRaws.push(raw); return { sha256: "sha" } }
  async appendAction(r: EvidenceActionRecord): Promise<void> { this.records.push(r) }
  async finalize(): Promise<void> {}
}

type FrameScript = { content: Uint8Array; method: "printwindow" | "bitblt"; occluders: Rect[] }

/** Real PNG frames on disk; `diff` compares the two paths it is handed. */
class FrameCapturer implements ScreenCapturer {
  captures = 0
  afterAction = false
  diffInputs: Array<[string, string]> = []
  constructor(private readonly dir: string, private readonly before: FrameScript, private readonly after: FrameScript) {}
  async captureWindow(): Promise<CaptureMeta> {
    this.captures += 1
    const script = this.afterAction ? this.after : this.before
    const p = path.join(this.dir, `cap-${this.captures}.png`)
    fs.writeFileSync(p, encodePngRgba(script.content, FRAME.width, FRAME.height))
    const occluded = script.method === "bitblt" && script.occluders.length > 0
    return {
      hwnd: HWND, rect: FRAME, client: { x: 0, y: 0, width: FRAME.width, height: FRAME.height }, dpi: 96,
      path: p, sha256: "deadbeef", black: false, fallbackUsed: script.method === "bitblt", osrBlackSuspected: false,
      capture_method: script.method,
      observation_quality: script.method === "printwindow" ? "ok" : occluded ? "occluded" : "partial",
      occludedBy: script.method === "printwindow" ? [] : script.occluders.map((rect, index) => ({ hwnd: 900 + index, rect, className: "HwndWrapper" })),
    } as CaptureMeta
  }
  async crop(_s: string, _r: unknown, out: string): Promise<string> { return out }
  async diff(aPath: string, bPath: string): Promise<{ diffRatio: number }> {
    this.diffInputs.push([aPath, bPath])
    const a = decodePngToRgba(fs.readFileSync(aPath))
    const b = decodePngToRgba(fs.readFileSync(bPath))
    let changed = 0
    for (let i = 0; i < a.rgba.length; i += 4) if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) changed += 1
    return { diffRatio: changed / (a.width * a.height) }
  }
  async diffRegion(): Promise<{ diffRatio: number }> { return { diffRatio: 0 } }
}

const realLocate = PsLocator.prototype.locate
class FakeLocator implements Locator {
  async ensureLanguage(): Promise<void> {}
  // Image coordinates outside every registered rect, so the click itself is allowed.
  async ocr(): Promise<OcrResult> { return { language: "en-US", words: [{ text: "OK", x: 560, y: 430, w: 40, h: 20 }] } }
  locate(result: OcrResult, text: string) { return realLocate.call(this, result, text) }
}

class FakeInjector implements InputInjector {
  foreground: number = HWND
  constructor(private readonly capturer: FrameCapturer, private readonly onAction: () => void) {}
  async click(): Promise<void> { this.onAction(); this.capturer.afterAction = true }
  async typeText(): Promise<void> {}
  async keyChord(): Promise<void> {}
  async scroll(): Promise<void> {}
  async drag(): Promise<void> {}
  async probeWindow(): Promise<WindowInfo> { return winInfo() }
  async foregroundHwnd(): Promise<number> { return this.foreground }
  async forceForeground(hwnd: number): Promise<boolean> { this.foreground = hwnd; return true }
}

class FakeWindows implements WindowEnumerator {
  constructor(private readonly rows: WindowInfo[]) {}
  async enumerateByExe(): Promise<WindowInfo[]> { return this.rows }
  async infoForHwnd(hwnd: number): Promise<WindowInfo> { return this.rows.find(row => row.hwnd === hwnd) ?? this.rows[0] }
}

const CLICK: ComputerAction[] = [{ action: "click", target: "OK" }]

async function runClick(t: TestContext, opts: {
  before: FrameScript
  after: FrameScript
  register?: { rect: Rect; scale?: number; ageMs?: number }
  onAction?: () => void
  foreground?: number
  rows?: WindowInfo[]
  selfUiBasenames?: string[]
}): Promise<{ result: ComputerTaskResult; confirms: number; removed: string[]; files: string[] }> {
  t.mock.method(nativeOs, "platform", () => "win32")
  clearCompanionUiRects()
  if (opts.register) {
    const payload: Record<string, unknown> = { type: "companion.ui.rect", surface: "cockpit", ...opts.register.rect }
    if (opts.register.scale !== undefined) payload.scale = opts.register.scale
    assert.equal(applyCompanionUiRectEvent(payload), true)
  }
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-proof-723-"))
  t.after(() => { clearCompanionUiRects(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  if (opts.register?.ageMs) {
    // Age the registration past the TTL without waiting for wall-clock time.
    const realNow = Date.now
    t.mock.method(Date, "now", () => realNow() + (opts.register?.ageMs ?? 0))
  }
  const capturer = new FrameCapturer(dir, opts.before, opts.after)
  const removed: string[] = []
  let confirms = 0
  const deps: ComputerExecutorDeps = {
    capturer,
    locator: new FakeLocator(),
    injector: Object.assign(new FakeInjector(capturer, opts.onAction ?? (() => {})), { foreground: opts.foreground ?? HWND }),
    windows: new FakeWindows(opts.rows ?? [winInfo()]),
    securityEnv: { assertInjectable: async () => {} },
    evidenceFactory: () => new FakeEvidence(),
    // Every ask is denied: a pause is observable as DIALOG_PAUSED_DENIED.
    confirm: async (_details: SecurityConfirmationDetails) => {
      confirms += 1
      return { confirmationId: `c${confirms}`, approved: false, reason: "denied" as const }
    },
    config: testConfig(opts.selfUiBasenames),
    now: () => 1000000,
    sleep: async () => {},
    removeFile: async (p: string) => { removed.push(p); await fs.promises.rm(p, { force: true }) },
  }
  const result = await runComputerTask({ task: "click", app: "win.app.test", actions: CLICK }, deps)
  return { result, confirms, removed, files: fs.readdirSync(dir) }
}

const screenFrame = (content: Uint8Array, occluders: Rect[]): FrameScript => ({ content, method: "bitblt", occluders })
const ownFrame = (content: Uint8Array): FrameScript => ({ content, method: "printwindow", occluders: [] })

test("#723 registration basis, freshness and click guard", () => {
  clearCompanionUiRects()
  assert.deepEqual(getCompanionUiRects(), [])
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_BEFORE, scale: 1.5 }), true)
  assert.deepEqual(getTrustedCompanionUiRects().map(r => r.scale), [1.5])
  assert.equal(screenPointHitsCompanionUi(COCKPIT_BEFORE.x + 1, COCKPIT_BEFORE.y + 1), "cockpit")
  assert.throws(() => assertClickClearsCompanionUi(COCKPIT_BEFORE.x + 5, COCKPIT_BEFORE.y + 5), { code: "COMPANION_UI_CLICK_DENIED" })
  // No basis: usable for the click guard, never for masking.
  clearCompanionUiRects()
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_BEFORE }), true)
  assert.deepEqual(getTrustedCompanionUiRects(), [])
  // An implausible scale is refused outright.
  clearCompanionUiRects()
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_BEFORE, scale: 0 }), false)
  assert.deepEqual(getCompanionUiRects(), [])
  // The summoner allow-list still only admits the overlay surface.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_BEFORE, scale: 1 }, { allowSurfaces: new Set(["overlay"]) }), false)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", hidden: true }), true)
  assert.deepEqual(getCompanionUiRects(), [])
  clearCompanionUiRects()
})

test("#723 only capture-reported occluders inside our registration count", () => {
  const observation = { capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: [
    { hwnd: 1, rect: COCKPIT_BEFORE, className: "HwndWrapper" },
    { hwnd: 2, rect: { x: 900, y: 900, width: 50, height: 50 }, className: "HwndWrapper" },
  ] }
  assert.deepEqual(selfUiOccluderRows(observation, [{ surface: "cockpit", ...COCKPIT_BEFORE, scale: 1 }]), [COCKPIT_BEFORE])
  // A foreign occluder that merely touches our rect is not ours.
  assert.deepEqual(selfUiOccluderRows(observation, [{ surface: "cockpit", x: 950, y: 950, width: 10, height: 10, scale: 1 }]), [])
  assert.deepEqual(selfUiOccluderRows(null, [{ surface: "cockpit", ...COCKPIT_BEFORE, scale: 1 }]), [])
})

test("#723 the proof is in memory and refuses every unproven pair", async () => {
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-proof-unit-723-"))
  try {
    const beforePath = path.join(dir, "before.png")
    const afterPath = path.join(dir, "after.png")
    const beforeContent = frame([{ rect: image(COCKPIT_BEFORE), value: 0 }])
    const afterContent = frame([{ rect: image(COCKPIT_AFTER), value: 0 }])
    fs.writeFileSync(beforePath, encodePngRgba(beforeContent, FRAME.width, FRAME.height))
    fs.writeFileSync(afterPath, encodePngRgba(afterContent, FRAME.width, FRAME.height))
    const beforeBytes = fs.readFileSync(beforePath)
    const read = async (p: string) => fs.promises.readFile(p)
    const rectsBefore = [{ surface: "cockpit" as const, ...COCKPIT_BEFORE, scale: 1 }]
    const rectsAfter = [{ surface: "cockpit" as const, ...COCKPIT_AFTER, scale: 1 }]
    const observed = { capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: [{ hwnd: 1, rect: COCKPIT_BEFORE, className: "HwndWrapper" }] }
    const moved = { capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: [{ hwnd: 1, rect: COCKPIT_AFTER, className: "HwndWrapper" }] }
    const pair = { before: { path: beforePath, rect: FRAME, observation: observed }, after: { path: afterPath, rect: FRAME, observation: moved } }
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore, rectsAfter, read }), true)
    // Nothing is written: the only files are the two frames we created.
    assert.deepEqual(fs.readdirSync(dir).sort(), ["after.png", "before.png"])
    assert.ok(beforeBytes.equals(fs.readFileSync(beforePath)), "the sealed before frame must stay untouched")
    // Target-rendered frames, untrusted rects, foreign occluders and unreadable
    // frames all keep the original detection.
    const own = { capture_method: "printwindow" as const, observation_quality: "ok" as const, occludedBy: [] }
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, before: { ...pair.before, observation: own }, rectsBefore, rectsAfter, read }), false)
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore: [], rectsAfter: [], read }), false)
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore: [{ surface: "cockpit", ...COCKPIT_BEFORE }], rectsAfter: [], read }), false)
    assert.equal(await framesEqualOutsideSelfUi({
      ...pair,
      before: { ...pair.before, observation: { ...observed, occludedBy: [{ hwnd: 1, rect: FOREIGN, className: "HwndWrapper" }] } },
      rectsBefore: [{ surface: "cockpit", x: 900, y: 900, width: 10, height: 10, scale: 1 }],
      rectsAfter: [{ surface: "cockpit", x: 900, y: 900, width: 10, height: 10, scale: 1 }],
      read,
    }), false)
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore, rectsAfter, read: async () => { throw new Error("unreadable") } }), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("#723 a proven self-UI move no longer pauses the task", async t => {
  const run = await runClick(t, {
    before: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), [COCKPIT_BEFORE]),
    after: screenFrame(frame([{ rect: image(COCKPIT_AFTER), value: 0 }]), [COCKPIT_AFTER]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
    onAction: () => { assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_AFTER, scale: 1 }), true) },
  })
  assert.equal(run.result.success, true, JSON.stringify(run.result).slice(0, 300))
  assert.equal(run.confirms, 0, "a change proven to be our own self-UI must not re-L2")
  assert.deepEqual(run.files.filter(name => name.includes("selfui")), [], "no extra frame copy may be written")
})

test("#723 every unproven pair keeps the original pause and re-confirm", async t => {
  const changed = [{ rect: image(COCKPIT_AFTER), value: 0 }]
  const before = screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), [COCKPIT_BEFORE])
  const after = screenFrame(frame(changed), [COCKPIT_AFTER])
  // 1) The target renders itself: our cockpit cannot be in the frame.
  const own = await runClick(t, {
    before: ownFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }])),
    after: ownFrame(frame(changed)),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(own.result.errorCode, "DIALOG_PAUSED_DENIED", "a self-rendered frame pair must keep the original detection")
  // 2) No registration at all.
  const unregistered = await runClick(t, { before, after })
  assert.equal(unregistered.result.errorCode, "DIALOG_PAUSED_DENIED")
  // 3) A registration without a coordinate basis.
  const noBasis = await runClick(t, { before, after, register: { rect: COCKPIT_BEFORE } })
  assert.equal(noBasis.result.errorCode, "DIALOG_PAUSED_DENIED")
  // 4) A registration that expired.
  const expired = await runClick(t, { before, after, register: { rect: COCKPIT_BEFORE, scale: 1, ageMs: COMPANION_UI_RECT_TTL_MS + 1000 } })
  assert.equal(expired.result.errorCode, "DIALOG_PAUSED_DENIED")
  // 5) The capture reported no occluder of ours.
  const noOccluder = await runClick(t, {
    before: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), []),
    after: screenFrame(frame(changed), []),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(noOccluder.result.errorCode, "DIALOG_PAUSED_DENIED")
  // 6) The capture reported a foreign occluder, not ours.
  const foreign = await runClick(t, {
    before: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), [{ x: 900, y: 900, width: 50, height: 50 }]),
    after: screenFrame(frame(changed), [{ x: 900, y: 900, width: 50, height: 50 }]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(foreign.result.errorCode, "DIALOG_PAUSED_DENIED")
  for (const run of [own, unregistered, noBasis, expired, noOccluder, foreign]) assert.equal(run.confirms, 1)
})

test("#723 masking never makes the self-UI-yield recovery easier", async t => {
  // Foreground yields to our own UI host AND the change is confined to proven
  // self-UI: the raw metrics still gate the silent recovery, so a human decides.
  const run = await runClick(t, {
    before: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), [COCKPIT_BEFORE]),
    after: screenFrame(frame([{ rect: image(COCKPIT_AFTER), value: 0 }]), [COCKPIT_AFTER]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
    onAction: () => { applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_AFTER, scale: 1 }) },
    foreground: 777,
    rows: [winInfo(), winInfo({ hwnd: 777, exePath: "C:\\Program Files\\CMspark\\chrome.exe", title: "CMspark" })],
    selfUiBasenames: ["chrome.exe"],
  })
  assert.equal(run.result.errorCode, "DIALOG_PAUSED_DENIED", "a foreground yield must still reach a human")
  assert.equal(run.confirms, 1)
})

test("#723 masking leaves every dialog threshold in place", () => {
  assert.equal(DIALOG_DIFF_THRESHOLD, 0.3)
  assert.equal(DIALOG_ZONE_THRESHOLD, 0.5)
  assert.equal(DIALOG_BLOB_THRESHOLD, 0.05)
})
