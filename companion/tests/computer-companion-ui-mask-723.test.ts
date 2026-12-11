// GitHub: #723. Two-frame common self-UI masking + the cockpit surface.
// Inert production entry controls: no PowerShell/Win32 execution, fixed synthetic
// frames only. The executor path runs with injected fakes and REAL PNG bytes, so
// masking is exercised through the same decode/fill/encode the product uses.
import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import nativeOs from "node:os"
import * as fs from "node:fs"
import * as path from "node:path"

import { runComputerTask, type ComputerExecutorDeps, type ComputerTaskResult } from "../src/computer/executor"
import { PsLocator, PsScreenCapturer } from "../src/computer/win-adapters"
import {
  applyCompanionUiRectEvent, assertClickClearsCompanionUi, clearCompanionUiRects,
  getCompanionUiRects, screenPointHitsCompanionUi,
} from "../src/computer/companion-ui-rects"
import { fillRects, imageRectsForFrame, maskCompanionUiFrames } from "../src/computer/companion-ui-mask"
import { decodePngToRgba } from "../src/computer/png-decode"
import { encodePngRgba } from "../src/llm/image-preview"
import {
  DIALOG_BLOB_THRESHOLD, DIALOG_DIFF_THRESHOLD, DIALOG_ZONE_THRESHOLD,
  type CaptureMeta, type ComputerAction, type DiffMetrics, type InputInjector,
  type Locator, type OcrResult, type OcrWord, type ScreenCapturer, type WindowEnumerator, type WindowInfo,
} from "../src/computer/types"
import type { EvidenceActionRecord, EvidenceSink } from "../src/computer/evidence"
import type { CompanionConfig } from "../src/config"
import type { SecurityConfirmationDetails } from "../src/security-confirmation"

const EXE = "C:\\Program Files\\TestApp\\app.exe"
const HWND = 424242
const FRAME = { x: 100, y: 100, width: 640, height: 480 }
/** Registered cockpit rect in SCREEN pixels; the frame origin is FRAME.x/FRAME.y. */
const COCKPIT_SCREEN = { surface: "cockpit" as const, x: 100, y: 100, width: 400, height: 300 }
const COCKPIT_IMAGE = { x: COCKPIT_SCREEN.x - FRAME.x, y: COCKPIT_SCREEN.y - FRAME.y, width: COCKPIT_SCREEN.width, height: COCKPIT_SCREEN.height }
const OUTSIDE_IMAGE = { x: 400, y: 0, width: 240, height: 480 }

type Change = { rect: { x: number; y: number; width: number; height: number }; value: number }
function frame(changes: Change | Change[] | null): Uint8Array {
  const rgba = new Uint8Array(FRAME.width * FRAME.height * 4).fill(255)
  for (const { rect, value } of changes === null ? [] : Array.isArray(changes) ? changes : [changes]) {
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++) {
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

function testConfig(): CompanionConfig {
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

/** Real PNG frames on disk; `diff` compares the two paths it is handed. */
class FrameCapturer implements ScreenCapturer {
  captures = 0
  /** Set by the injector: every later frame carries the post-action content. */
  afterAction = false
  diffInputs: Array<[string, string]> = []
  constructor(private readonly dir: string, private readonly after: Uint8Array) {}
  async captureWindow(): Promise<CaptureMeta> {
    this.captures += 1
    const p = path.join(this.dir, `cap-${this.captures}.png`)
    fs.writeFileSync(p, encodePngRgba(this.afterAction ? this.after : frame(null), FRAME.width, FRAME.height))
    return {
      hwnd: HWND, rect: FRAME, client: { x: 0, y: 0, width: FRAME.width, height: FRAME.height }, dpi: 96,
      path: p, sha256: "deadbeef", black: false, fallbackUsed: false, osrBlackSuspected: false,
      capture_method: "printwindow", observation_quality: "ok", occludedBy: [],
    } as CaptureMeta
  }
  async crop(_s: string, _r: unknown, out: string): Promise<string> { return out }
  async diff(aPath: string, bPath: string): Promise<DiffMetrics> {
    this.diffInputs.push([aPath, bPath])
    const a = decodePngToRgba(fs.readFileSync(aPath))
    const b = decodePngToRgba(fs.readFileSync(bPath))
    assert.equal(a.width, b.width); assert.equal(a.height, b.height)
    let changed = 0
    for (let i = 0; i < a.rgba.length; i += 4) if (a.rgba[i] !== b.rgba[i] || a.rgba[i + 1] !== b.rgba[i + 1] || a.rgba[i + 2] !== b.rgba[i + 2]) changed += 1
    return { diffRatio: changed / (a.width * a.height) }
  }
  async diffRegion(): Promise<{ diffRatio: number }> { return { diffRatio: 0 } }
}

const realLocate = PsLocator.prototype.locate
class FakeLocator implements Locator {
  async ensureLanguage(): Promise<void> {}
  // Image coordinates outside the registered cockpit rect, so the click itself
  // is allowed and only the post-action frame change is under test.
  async ocr(): Promise<OcrResult> { return { language: "en-US", words: [{ text: "OK", x: 500, y: 400, w: 40, h: 20 }] as OcrWord[] } }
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
  async enumerateByExe(): Promise<WindowInfo[]> { return [winInfo()] }
  async infoForHwnd(): Promise<WindowInfo> { return winInfo() }
}

const CLICK: ComputerAction = { action: "click", target: "OK" }

async function runClick(t: TestContext, opts: { register: boolean; after: Uint8Array; onAction?: () => void }): Promise<{
  result: ComputerTaskResult
  confirms: number
  removed: string[]
  diffInputs: Array<[string, string]>
}> {
  t.mock.method(nativeOs, "platform", () => "win32")
  clearCompanionUiRects()
  if (opts.register) assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", ...COCKPIT_SCREEN }), true)
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-mask-723-"))
  t.after(() => { clearCompanionUiRects(); fs.rmSync(dir, { recursive: true, force: true }) })
  const capturer = new FrameCapturer(dir, opts.after)
  const injector = new FakeInjector(capturer, opts.onAction ?? (() => {}))
  const removed: string[] = []
  let confirms = 0
  const deps: ComputerExecutorDeps = {
    capturer,
    locator: new FakeLocator(),
    injector,
    windows: new FakeWindows(),
    securityEnv: { assertInjectable: async () => {} },
    evidenceFactory: () => new FakeEvidence(),
    // The executor asks only on re-L2 here; every ask is denied so a pause is
    // observable as DIALOG_PAUSED_DENIED instead of a silent continue.
    confirm: async (_details: SecurityConfirmationDetails) => {
      confirms += 1
      return { confirmationId: `c${confirms}`, approved: false, reason: "denied" as const }
    },
    config: testConfig(),
    now: () => 1000000,
    sleep: async () => {},
    removeFile: async (p: string) => { removed.push(p); await fs.promises.rm(p, { force: true }) },
  }
  const result = await runComputerTask({ task: "click", app: "win.app.test", actions: [CLICK] }, deps)
  return { result, confirms, removed, diffInputs: capturer.diffInputs }
}

test("#723 cockpit surface registers, clears and refuses clicks inside it", () => {
  clearCompanionUiRects()
  assert.deepEqual(getCompanionUiRects(), [])
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", ...COCKPIT_SCREEN }), true)
  assert.deepEqual(getCompanionUiRects(), [COCKPIT_SCREEN])
  assert.equal(screenPointHitsCompanionUi(COCKPIT_SCREEN.x + 1, COCKPIT_SCREEN.y + 1), "cockpit")
  assert.equal(screenPointHitsCompanionUi(COCKPIT_SCREEN.x - 1, COCKPIT_SCREEN.y), null)
  assert.throws(() => assertClickClearsCompanionUi(COCKPIT_SCREEN.x + 5, COCKPIT_SCREEN.y + 5), { code: "COMPANION_UI_CLICK_DENIED" })
  assert.doesNotThrow(() => assertClickClearsCompanionUi(0, 0))
  // The summoner allow-list still only admits the overlay surface.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", ...COCKPIT_SCREEN }, { allowSurfaces: new Set(["overlay"]) }), false)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", hidden: true }), true)
  assert.deepEqual(getCompanionUiRects(), [])
  clearCompanionUiRects()
})

test("#723 mask geometry clamps to the frame and fills one constant", () => {
  assert.deepEqual(imageRectsForFrame(FRAME, [COCKPIT_SCREEN]), [COCKPIT_IMAGE])
  assert.deepEqual(imageRectsForFrame(FRAME, [{ surface: "cockpit", x: 0, y: 0, width: 10, height: 10 }]), [])
  const rgba = new Uint8Array(4 * 4 * 4).fill(255)
  const filled = fillRects(rgba, 4, 4, [{ x: 1, y: 1, width: 2, height: 2 }])
  assert.equal(filled, 4)
  assert.deepEqual(Array.from(rgba.subarray(0, 4)), [255, 255, 255, 255])
  assert.deepEqual(Array.from(rgba.subarray(20, 24)), [0, 0, 0, 255])
  assert.equal(fillRects(rgba, 4, 4, [{ x: -5, y: -5, width: 2, height: 2 }]), 0)
})

test("#723 masking is fail-safe and never touches the sealed frames", async () => {
  const dir = fs.mkdtempSync(path.join(nativeOs.tmpdir(), "selfui-mask-unit-723-"))
  try {
    const beforePath = path.join(dir, "before.png")
    const afterPath = path.join(dir, "after.png")
    fs.writeFileSync(beforePath, encodePngRgba(frame(null), FRAME.width, FRAME.height))
    fs.writeFileSync(afterPath, encodePngRgba(frame({ rect: COCKPIT_IMAGE, value: 0 }), FRAME.width, FRAME.height))
    const before = fs.readFileSync(beforePath)
    const read = async (p: string) => fs.promises.readFile(p)
    const write = async (tag: "before" | "after", bytes: Uint8Array) => {
      const p = path.join(dir, `masked-${tag}.png`)
      await fs.promises.writeFile(p, bytes)
      return p
    }
    const frames = { before: { path: beforePath, rect: FRAME }, after: { path: afterPath, rect: FRAME } }
    // No registered rect, no overlap, unreadable frame and a size mismatch all fall back.
    assert.equal(await maskCompanionUiFrames({ ...frames, rects: [], read, write }), null)
    assert.equal(await maskCompanionUiFrames({ ...frames, rects: [{ surface: "cockpit", x: 0, y: 0, width: 8, height: 8 }], read, write }), null)
    assert.equal(await maskCompanionUiFrames({ ...frames, rects: [COCKPIT_SCREEN], read: async () => { throw new Error("unreadable") }, write }), null)
    assert.equal(await maskCompanionUiFrames({
      before: { path: beforePath, rect: { ...FRAME, width: FRAME.width - 1 } },
      after: { path: afterPath, rect: FRAME },
      rects: [COCKPIT_SCREEN], read, write,
    }), null)
    // A real overlap masks BOTH frames; the sealed originals stay byte-identical.
    const masked = await maskCompanionUiFrames({ ...frames, rects: [COCKPIT_SCREEN], read, write })
    assert.ok(masked)
    assert.notEqual(masked.before, beforePath)
    assert.notEqual(masked.after, afterPath)
    assert.ok(before.equals(fs.readFileSync(beforePath)), "the sealed before frame must stay untouched")
    const mb = decodePngToRgba(fs.readFileSync(masked.before))
    const ma = decodePngToRgba(fs.readFileSync(masked.after))
    assert.deepEqual(Buffer.from(mb.rgba), Buffer.from(ma.rgba), "a change confined to the self-UI rect must not survive masking")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("#723 a repainting cockpit no longer pauses the task once its rect is registered", async t => {
  const inside = await runClick(t, { register: true, after: frame({ rect: COCKPIT_IMAGE, value: 0 }) })
  assert.equal(inside.result.success, true, "a change confined to the registered cockpit rect must not raise a dialog")
  assert.equal(inside.confirms, 0, "no re-L2 may be requested")
  assert.equal(inside.diffInputs.length, 1)
  assert.notEqual(inside.diffInputs[0][0], inside.diffInputs[0][1])
  assert.ok(inside.removed.length >= 2, "masked copies must be swept")
  for (const p of inside.removed) assert.ok(!fs.existsSync(p), `masked copy ${p} lingered`)
})

test("#723 a cockpit that moves and re-registers is masked on both sides", async t => {
  // The before frame shows the cockpit at its old rect, the after frame at the
  // new one; the extension re-registers the moved rect during the action.
  // The move is large enough that the area left outside the stale rect alone
  // exceeds the whole-window dialog threshold.
  const moved = { surface: "cockpit" as const, x: COCKPIT_SCREEN.x + 240, y: COCKPIT_SCREEN.y + 180, width: COCKPIT_SCREEN.width, height: COCKPIT_SCREEN.height }
  const movedImage = { x: moved.x - FRAME.x, y: moved.y - FRAME.y, width: moved.width, height: moved.height }
  const after = frame([{ rect: COCKPIT_IMAGE, value: 0 }, { rect: movedImage, value: 0 }])
  const masked = await runClick(t, {
    register: true, after,
    onAction: () => { assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", ...moved }), true) },
  })
  assert.equal(masked.result.success, true, "a move covered by both registered rects must not raise a dialog")
  assert.equal(masked.confirms, 0)
  const stale = await runClick(t, { register: true, after })
  assert.equal(stale.result.errorCode, "DIALOG_PAUSED_DENIED", "a move the extension never re-registered must still pause")
  assert.equal(stale.confirms, 1)
})

test("#723 an unregistered repaint and a change outside the rect still pause the task", async t => {
  const unregistered = await runClick(t, { register: false, after: frame({ rect: COCKPIT_IMAGE, value: 0 }) })
  assert.equal(unregistered.result.errorCode, "DIALOG_PAUSED_DENIED", "without a registered rect the pixel channel must still fire")
  assert.equal(unregistered.confirms, 1)
  const outside = await runClick(t, { register: true, after: frame({ rect: OUTSIDE_IMAGE, value: 0 }) })
  assert.equal(outside.result.errorCode, "DIALOG_PAUSED_DENIED", "a change outside the self-UI rect must still fire")
  assert.equal(outside.confirms, 1)
})

test("#723 masking leaves every dialog threshold and channel in place", () => {
  assert.equal(DIALOG_DIFF_THRESHOLD, 0.3)
  assert.equal(DIALOG_ZONE_THRESHOLD, 0.5)
  assert.equal(DIALOG_BLOB_THRESHOLD, 0.05)
})
