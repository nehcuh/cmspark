// GitHub: #723. Two-frame self-UI proof for the dialog detector.
// Inert production entry controls: no PowerShell/Win32 execution, fixed synthetic
// frames only. The executor path runs with injected fakes and REAL PNG bytes, so
// the proof is exercised through the same decode/compare the product uses.
//
// Invariants under test:
//   - masking may only suppress the pixel channels when the pair is PROVEN to
//     differ solely inside our own self-UI, and it must never make an existing
//     pause, a re-confirm or the self-UI-yield recovery easier;
//   - a FOREIGN window — even one that opens wholly or mostly inside the
//     registered cockpit rect — keeps the original pause and human confirmation;
//   - registration is device-independent pixels plus the measured scale, and
//     every consumer compares physical screen pixels.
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
  getCompanionUiRects, screenPointHitsCompanionUi,
} from "../src/computer/companion-ui-rects"
import { framesEqualOutsideSelfUi, selfUiOccluderRows, SELF_UI_ROW_MATCH_IOU } from "../src/computer/companion-ui-mask"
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
const SAMPLE = 64
const ZONE = 8
const CELL_THRESHOLD = 24
type Rect = { x: number; y: number; width: number; height: number }
/** Our cockpit in physical screen pixels. */
const COCKPIT_BEFORE: Rect = { x: 100, y: 100, width: 400, height: 300 }
const COCKPIT_AFTER: Rect = { x: 340, y: 280, width: 400, height: 300 }
/** A foreign window that opens wholly inside the registered rect (Q4 shape). */
const FOREIGN_INSIDE: Rect = { x: 180, y: 160, width: 200, height: 150 }
/** A foreign window of which about two thirds lie inside the registered rect (Q5 shape). */
const FOREIGN_MOSTLY_INSIDE: Rect = { x: 420, y: 330, width: 200, height: 150 }
const OUTSIDE_IMAGE: Rect = { x: 400, y: 0, width: 240, height: 480 }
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
  /** Mirrors computer-imgdiff.ps1: 64x64 luma cells, 8x8 macro-zones, largest blob. */
  async diff(aPath: string, bPath: string): Promise<{ diffRatio: number; maxZoneRatio: number; maxBlobRatio: number }> {
    this.diffInputs.push([aPath, bPath])
    const cells = (file: string): Float64Array => {
      const { rgba, width, height } = decodePngToRgba(fs.readFileSync(file))
      const out = new Float64Array(SAMPLE * SAMPLE)
      for (let cy = 0; cy < SAMPLE; cy++) {
        for (let cx = 0; cx < SAMPLE; cx++) {
          const x0 = Math.floor((cx * width) / SAMPLE), x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / SAMPLE))
          const y0 = Math.floor((cy * height) / SAMPLE), y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / SAMPLE))
          let sum = 0, n = 0
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * width + x) * 4
              sum += (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3
              n += 1
            }
          }
          out[cy * SAMPLE + cx] = n > 0 ? sum / n : 0
        }
      }
      return out
    }
    const a = cells(aPath), b = cells(bPath)
    const changedMap = new Uint8Array(SAMPLE * SAMPLE)
    let changed = 0
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(a[i] - b[i]) > CELL_THRESHOLD) { changedMap[i] = 1; changed += 1 }
    }
    let maxZone = 0
    for (let zy = 0; zy < SAMPLE / ZONE; zy++) {
      for (let zx = 0; zx < SAMPLE / ZONE; zx++) {
        let zoneChanged = 0
        for (let y = zy * ZONE; y < (zy + 1) * ZONE; y++) for (let x = zx * ZONE; x < (zx + 1) * ZONE; x++) zoneChanged += changedMap[y * SAMPLE + x]
        maxZone = Math.max(maxZone, zoneChanged / (ZONE * ZONE))
      }
    }
    const seen = new Uint8Array(SAMPLE * SAMPLE)
    let maxBlob = 0
    for (let start = 0; start < changedMap.length; start++) {
      if (changedMap[start] === 0 || seen[start] === 1) continue
      let size = 0
      const stack = [start]
      seen[start] = 1
      while (stack.length > 0) {
        const index = stack.pop() as number
        size += 1
        const x = index % SAMPLE, y = Math.floor(index / SAMPLE)
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, ny = y + dy
          if (nx < 0 || ny < 0 || nx >= SAMPLE || ny >= SAMPLE) continue
          const next = ny * SAMPLE + nx
          if (changedMap[next] === 1 && seen[next] === 0) { seen[next] = 1; stack.push(next) }
        }
      }
      maxBlob = Math.max(maxBlob, size / (SAMPLE * SAMPLE))
    }
    return { diffRatio: changed / (SAMPLE * SAMPLE), maxZoneRatio: maxZone, maxBlobRatio: maxBlob }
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
}): Promise<{ result: ComputerTaskResult; confirms: number; files: string[] }> {
  t.mock.method(nativeOs, "platform", () => "win32")
  clearCompanionUiRects()
  if (opts.register) {
    const payload: Record<string, unknown> = { type: "companion.ui.rect", surface: "cockpit", ...opts.register.rect, scale: opts.register.scale ?? 1 }
    assert.equal(applyCompanionUiRectEvent(payload), true)
  }
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-proof-723-"))
  t.after(() => { clearCompanionUiRects(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
  if (opts.register?.ageMs) {
    const realNow = Date.now
    t.mock.method(Date, "now", () => realNow() + (opts.register?.ageMs ?? 0))
  }
  const capturer = new FrameCapturer(dir, opts.before, opts.after)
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
    removeFile: async (p: string) => { await fs.promises.rm(p, { force: true }) },
  }
  const result = await runComputerTask({ task: "click", app: "win.app.test", actions: CLICK }, deps)
  return { result, confirms, files: fs.readdirSync(dir) }
}

const screenFrame = (content: Uint8Array, occluders: Rect[]): FrameScript => ({ content, method: "bitblt", occluders })
const ownFrame = (content: Uint8Array): FrameScript => ({ content, method: "printwindow", occluders: [] })
const beforeOwn = () => screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), [COCKPIT_BEFORE])

test("#723 registration requires a basis and is stored in physical pixels", () => {
  clearCompanionUiRects()
  assert.deepEqual(getCompanionUiRects(), [])
  // Device-independent pixels plus the measured scale become physical pixels.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 240, y: 120, width: 720, height: 560, scale: 1.5 }), true)
  assert.deepEqual(getCompanionUiRects().map(({ x, y, width, height, scale }) => ({ x, y, width, height, scale })), [
    { x: 360, y: 180, width: 1080, height: 840, scale: 1.5 },
  ])
  assert.equal(screenPointHitsCompanionUi(370, 190), "cockpit")
  assert.equal(screenPointHitsCompanionUi(300, 140), null)
  assert.throws(() => assertClickClearsCompanionUi(370, 190), { code: "COMPANION_UI_CLICK_DENIED" })
  assert.doesNotThrow(() => assertClickClearsCompanionUi(300, 140))
  // No basis, or an implausible one: refused outright, so it can neither deny a
  // legitimate click nor let a protected one through.
  clearCompanionUiRects()
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 240, y: 120, width: 720, height: 560 }), false)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 240, y: 120, width: 720, height: 560, scale: 0 }), false)
  assert.deepEqual(getCompanionUiRects(), [])
  // The summoner allow-list still only admits the overlay surface.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 0, y: 0, width: 10, height: 10, scale: 1 }, { allowSurfaces: new Set(["overlay"]) }), false)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", hidden: true }), true)
  clearCompanionUiRects()
})

test("#723 the click guard decides in physical pixels at 150 percent", () => {
  clearCompanionUiRects()
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 240, y: 120, width: 720, height: 560, scale: 1.5 }), true)
  // U1: inside the reported DIP rect, outside the physical cockpit → allowed.
  assert.doesNotThrow(() => assertClickClearsCompanionUi(310, 141))
  // U2: outside the DIP rect, on the physical cockpit → refused.
  assert.throws(() => assertClickClearsCompanionUi(1300, 899), { code: "COMPANION_UI_CLICK_DENIED" })
  clearCompanionUiRects()
})

test("#723 only an occluder that geometrically IS our registration counts", () => {
  const rows = (rects: Rect[]) => rects.map((rect, index) => ({ hwnd: 900 + index, rect, className: "HwndWrapper" }))
  const observation = (occluders: Rect[]) => ({ capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: rows(occluders) })
  const ours = [{ surface: "cockpit" as const, ...COCKPIT_BEFORE, scale: 1 }]
  assert.deepEqual(selfUiOccluderRows(observation([COCKPIT_BEFORE]), ours), [COCKPIT_BEFORE])
  // Q4: a foreign window wholly inside the registered rect is not ours.
  assert.deepEqual(selfUiOccluderRows(observation([COCKPIT_BEFORE, FOREIGN_INSIDE]), ours), [COCKPIT_BEFORE])
  // Q5: a foreign window mostly inside the registered rect is not ours.
  assert.deepEqual(selfUiOccluderRows(observation([COCKPIT_BEFORE, FOREIGN_MOSTLY_INSIDE]), ours), [COCKPIT_BEFORE])
  // A foreign window alone, however it overlaps, is never ours.
  assert.deepEqual(selfUiOccluderRows(observation([FOREIGN_INSIDE]), ours), [])
  assert.deepEqual(selfUiOccluderRows(observation([FOREIGN_MOSTLY_INSIDE]), ours), [])
  assert.deepEqual(selfUiOccluderRows(null, ours), [])
  assert.equal(SELF_UI_ROW_MATCH_IOU, 0.85)
})

test("#723 the proof is in memory and refuses every unproven pair", async () => {
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-proof-unit-723-"))
  try {
    const beforePath = path.join(dir, "before.png")
    const afterPath = path.join(dir, "after.png")
    fs.writeFileSync(beforePath, encodePngRgba(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), FRAME.width, FRAME.height))
    fs.writeFileSync(afterPath, encodePngRgba(frame([{ rect: image(COCKPIT_AFTER), value: 0 }]), FRAME.width, FRAME.height))
    const beforeBytes = fs.readFileSync(beforePath)
    const read = async (p: string) => fs.promises.readFile(p)
    const rectsBefore = [{ surface: "cockpit" as const, ...COCKPIT_BEFORE, scale: 1 }]
    const rectsAfter = [{ surface: "cockpit" as const, ...COCKPIT_AFTER, scale: 1 }]
    const row = (rect: Rect) => ({ hwnd: 1, rect, className: "HwndWrapper" })
    const observed = { capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: [row(COCKPIT_BEFORE)] }
    const moved = { capture_method: "bitblt" as const, observation_quality: "occluded" as const, occludedBy: [row(COCKPIT_AFTER)] }
    const pair = { before: { path: beforePath, rect: FRAME, observation: observed }, after: { path: afterPath, rect: FRAME, observation: moved } }
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore, rectsAfter, read }), true)
    // Nothing is written: the only files are the two frames we created.
    assert.deepEqual(fs.readdirSync(dir).sort(), ["after.png", "before.png"])
    assert.ok(beforeBytes.equals(fs.readFileSync(beforePath)), "the sealed before frame must stay untouched")
    // Target-rendered frames, empty registrations and unreadable frames keep the
    // original detection.
    const own = { capture_method: "printwindow" as const, observation_quality: "ok" as const, occludedBy: [] }
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, before: { ...pair.before, observation: own }, rectsBefore, rectsAfter, read }), false)
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore: [], rectsAfter: [], read }), false)
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, rectsBefore, rectsAfter, read: async () => { throw new Error("unreadable") } }), false)
    // A foreign occluder reported inside our own rect makes ownership uncertain.
    const withForeign = { ...moved, occludedBy: [row(COCKPIT_AFTER), row(FOREIGN_INSIDE)] }
    assert.equal(await framesEqualOutsideSelfUi({ ...pair, after: { ...pair.after, observation: withForeign }, rectsBefore, rectsAfter, read }), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("#723 a proven self-UI move no longer pauses the task", async t => {
  const run = await runClick(t, {
    before: beforeOwn(),
    after: screenFrame(frame([{ rect: image(COCKPIT_AFTER), value: 0 }]), [COCKPIT_AFTER]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
    onAction: () => { assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...COCKPIT_AFTER, scale: 1 }), true) },
  })
  assert.equal(run.result.success, true, JSON.stringify(run.result).slice(0, 300))
  assert.equal(run.confirms, 0, "a change proven to be our own self-UI must not re-L2")
  assert.deepEqual(run.files.filter(name => name.includes("selfui")), [], "no extra frame copy may be written")
})

test("#723 a foreign window inside our registered rect keeps the pause and the human confirm", async t => {
  // Q4: the foreign window opens wholly inside the registered cockpit rect.
  const inside = await runClick(t, {
    before: beforeOwn(),
    after: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }, { rect: image(FOREIGN_INSIDE), value: 120 }]), [COCKPIT_BEFORE, FOREIGN_INSIDE]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(inside.result.errorCode, "DIALOG_PAUSED_DENIED", "a foreign window inside our rect must still pause")
  assert.equal(inside.confirms, 1)
  // Q5: about two thirds of the foreign window lies inside the registered rect.
  const mostly = await runClick(t, {
    before: beforeOwn(),
    after: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }, { rect: image(FOREIGN_MOSTLY_INSIDE), value: 120 }]), [COCKPIT_BEFORE, FOREIGN_MOSTLY_INSIDE]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(mostly.result.errorCode, "DIALOG_PAUSED_DENIED", "a foreign window mostly inside our rect must still pause")
  assert.equal(mostly.confirms, 1)
})

test("#723 every other unproven pair keeps the original pause and re-confirm", async t => {
  const changed = [{ rect: image(COCKPIT_AFTER), value: 0 }]
  const before = beforeOwn()
  const after = screenFrame(frame(changed), [COCKPIT_AFTER])
  const own = await runClick(t, {
    before: ownFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }])),
    after: ownFrame(frame(changed)),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(own.result.errorCode, "DIALOG_PAUSED_DENIED", "a self-rendered frame pair must keep the original detection")
  const unregistered = await runClick(t, { before, after })
  assert.equal(unregistered.result.errorCode, "DIALOG_PAUSED_DENIED")
  const expired = await runClick(t, { before, after, register: { rect: COCKPIT_BEFORE, scale: 1, ageMs: COMPANION_UI_RECT_TTL_MS + 1000 } })
  assert.equal(expired.result.errorCode, "DIALOG_PAUSED_DENIED")
  const noOccluder = await runClick(t, {
    before: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }]), []),
    after: screenFrame(frame(changed), []),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(noOccluder.result.errorCode, "DIALOG_PAUSED_DENIED")
  const outside = await runClick(t, {
    before: beforeOwn(),
    after: screenFrame(frame([{ rect: image(COCKPIT_BEFORE), value: 0 }, { rect: OUTSIDE_IMAGE, value: 120 }]), [COCKPIT_BEFORE]),
    register: { rect: COCKPIT_BEFORE, scale: 1 },
  })
  assert.equal(outside.result.errorCode, "DIALOG_PAUSED_DENIED", "a change outside our own UI must still pause")
  for (const run of [own, unregistered, expired, noOccluder, outside]) assert.equal(run.confirms, 1)
})

test("#723 masking never makes the self-UI-yield recovery easier", async t => {
  const run = await runClick(t, {
    before: beforeOwn(),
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
