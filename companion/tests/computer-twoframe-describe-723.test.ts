/** GitHub #723 native Windows acceptance: the product `describe` entry under a
 * visible confirmation cockpit, and the two-frame common mask on real captures.
 *
 * Windows-only, repo-owned fictional windows from a compiled non-LOLBIN host:
 *   - describe with our cockpit covering the page  → occluded, and neither the
 *     cockpit text nor the page text may reach the model;
 *   - describe with the cockpit closed             → ok, and the page text is read;
 *   - the cockpit is never an owned target, a foreign exe is refused;
 *   - a cockpit that moves inside registered self-UI rects no longer pauses the
 *     task when its window belongs to a listed self-UI host, while an
 *     unregistered move, a stale rect and a stable foreign dialog still do.
 * No pixels, titles or raw text leave this test: only structured receipts and the
 * three fixed fictional markers are asserted.
 */
import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import cp from "node:child_process"
import { runComputerTask, type ComputerExecutorDeps, type ComputerStepResult, type ComputerTaskResult } from "../src/computer/executor"
import { PsLocator, PsScreenCapturer, PsWindowEnumerator } from "../src/computer/win-adapters"
import { resolveWinScript, runPs } from "../src/host-use/win/powershell"
import { assertHwndOwnedByEntry } from "../src/computer/policy"
import { applyCompanionUiRectEvent, clearCompanionUiRects } from "../src/computer/companion-ui-rects"
import { forcedFallback723 } from "./helpers/capture-native-723"
import type { CompanionConfig } from "../src/config"
import type { EvidenceActionRecord, EvidenceSink } from "../src/computer/evidence"
import type { SecurityConfirmationDetails } from "../src/security-confirmation"
import type { ComputerAction, InputInjector, Locator, LocateHit, OcrResult, WindowInfo } from "../src/computer/types"

const testsRoot = path.resolve(__dirname, path.basename(path.dirname(__dirname)) === ".test-dist" ? "../../tests" : ".")
const companionRoot = path.resolve(testsRoot, "..")
const captureScript = path.resolve(companionRoot, "src/host-use/win/scripts/computer-capture.ps1")

type Rect = { x: number; y: number; width: number; height: number }
type Receipt = {
  hwnd: number
  cockpit: number
  dialog: number
  foreground: number
  minimized: boolean
  targetRect: Rect
  cockpitRect: Rect
  dialogRect: Rect
  /** The display scale the fixture measured its rects in. */
  scale: number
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

const spawned: Array<() => void> = []

function workspace(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.CMSPARK_DATA_DIR ?? os.tmpdir()), "twoframe-723-"))
  t.after(() => {
    // A live fixture holds its own exe open; kill first, then remove.
    for (const kill of spawned.splice(0)) kill()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  return dir
}

function buildFixture(dir: string): string {
  const r = cp.spawnSync(process.execPath, [path.join(companionRoot, "scripts/build-twoframe-723-windows.mjs"), dir], { encoding: "utf8", timeout: 240_000 })
  if (r.status !== 0) assert.fail(`TWOFRAME_723_BUILD_FAILED ${r.stdout ?? ""}${r.stderr ?? ""}`)
  return path.join(dir, "twoframe-723.exe")
}

async function startFixture(t: TestContext, exe: string, dir: string, mode: "occluded" | "clear") {
  const tag = `${mode}-${Math.random().toString(36).slice(2)}`
  const ready = path.join(dir, `ready-${tag}.json`)
  const cmd = path.join(dir, `cmd-${tag}.txt`)
  const ack = path.join(dir, `cmd-${tag}.ack`)
  const verifyRequest = path.join(dir, `verify-${tag}.req`)
  const verified = path.join(dir, `verified-${tag}.json`)
  // No stdio pipes: an unkilled fixture must never keep the test runner alive.
  // Product default: the cockpit popup is not topmost.
  const child = cp.spawn(exe, ["-Mode", mode, "-Topmost", "0", "-Ready", ready, "-Cmd", cmd, "-Ack", ack, "-VerifyRequest", verifyRequest, "-Verified", verified], { windowsHide: true, stdio: "ignore" })
  child.unref()
  const kill = () => { try { child.kill() } catch { /* already gone */ } }
  spawned.push(kill)
  t.after(kill)
  process.once("exit", kill)
  const deadline = Date.now() + 30_000
  // A real child process publishes its receipt; there is no event to await here.
  while (!fs.existsSync(ready)) {
    if (Date.now() > deadline) assert.fail("TWOFRAME_723_READY_TIMEOUT")
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  // The fixture publishes atomically, so a complete UTF-8 receipt is always read.
  const receipt = JSON.parse(fs.readFileSync(ready, "utf8")) as Receipt
  assert.ok(receipt.hwnd > 0, "TWOFRAME_723_PAGE_WINDOW")
  assert.equal(receipt.minimized, false)
  return {
    receipt,
    // The fixture polls its command file; the post-action capture must not race
    // it, so every command waits for the fixture's own acknowledgement.
    command: async (value: string) => {
      fs.rmSync(ack, { force: true })
      fs.writeFileSync(cmd, value)
      const deadline = Date.now() + 15_000
      while (!fs.existsSync(ack)) {
        if (Date.now() > deadline) assert.fail("TWOFRAME_723_COMMAND_ACK_TIMEOUT")
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    },
    stop: () => { try { fs.writeFileSync(cmd, "quit"); child.kill() } catch { /* best-effort */ } },
  }
}

/** Registrations travel in device-independent pixels plus the measured scale. */
function dip(rect: Rect, scale: number): Rect {
  return { x: rect.x / scale, y: rect.y / scale, width: rect.width / scale, height: rect.height / scale }
}

/**
 * `selfUiHosts` lists the executables that host our UI
 * (`security.companion_ui_exe_basenames`). The dialog frame-pair mask only
 * counts an occluder row whose window belongs to one of them.
 */
function configFor(exePath: string, selfUiHosts: readonly string[] = []): CompanionConfig {
  return {
    apps: {
      enabled: true,
      entries: {
        "win.app.twoframe": {
          token: "win.app.twoframe", kind: "gui", display_name: "Two-frame fixture", source: "user",
          policy: "manual", enabled: true, added_at: "2026-12-11T00:00:00.000Z",
          exe: { path: exePath, signer: "CN=Test", user_writable_dir: false },
          coordinateAllowed: true,
        },
      },
    },
    computer: { coordinateEnabled: true },
    ...(selfUiHosts.length > 0 ? { security: { companion_ui_exe_basenames: [...selfUiHosts] } } : {}),
  } as unknown as CompanionConfig
}

/** The fixture's cockpit is a window of the fixture host itself. The product masks an occluder row only when the window behind it belongs to a program that hosts its UI (the browser, in the product), so the fixture host stands in for the browser. */
function fixtureHost(exe: string): string[] {
  const base = path.basename(exe).replace(/\.exe$/i, "").toLowerCase()
  assert.ok(base.length > 0, "TWOFRAME_723_HOST_NAME")
  return [base]
}

/** The action's effect is a command file; no real input is injected. */
class CommandInjector implements InputInjector {
  constructor(
    private readonly page: number,
    private readonly command: (cmd: string) => Promise<void>,
    private readonly actionCommand: string,
    private readonly onAction: () => void,
  ) {}
  async click(): Promise<void> { this.onAction(); await this.command(this.actionCommand) }
  async typeText(): Promise<void> {}
  async keyChord(): Promise<void> {}
  async scroll(): Promise<void> {}
  async drag(): Promise<void> {}
  async probeWindow(): Promise<WindowInfo> {
    return { hwnd: this.page, pid: 1, exePath: "", title: "", rect: { x: 0, y: 0, width: 1, height: 1 }, alive: true }
  }
  async foregroundHwnd(): Promise<number> { return this.page }
  async forceForeground(): Promise<boolean> { return true }
}

/** Locate is not under test here; the hit is fixed so the post-action frame pair is. */
class FixedLocator implements Locator {
  async ensureLanguage(): Promise<void> {}
  async ocr(): Promise<OcrResult> { return { language: "en-US", words: [{ text: "PAGE723", x: 300, y: 400, w: 80, h: 30 }] } }
  locate(): LocateHit {
    return { layer: "ocr", confidence: 1, x: 340, y: 415, bbox: { x: 300, y: 400, width: 80, height: 30 }, matchedText: "PAGE723" }
  }
}

/** The real OCR needs an installed pack; the D2 lane proved en-US on this image. */
async function ocrLanguage(): Promise<string> {
  try {
    const parsed = JSON.parse(await runPs(resolveWinScript("computer-ocr.ps1"), ["-ListLanguages"])) as { languages?: unknown }
    const list = Array.isArray(parsed.languages) ? parsed.languages.filter((tag): tag is string => typeof tag === "string") : []
    return list.find(tag => /^en-US$/i.test(tag)) ?? list.find(tag => /^en(-|$)/i.test(tag)) ?? list[0] ?? "en-US"
  } catch {
    return "en-US"
  }
}

async function runTask(t: TestContext, input: {
  exe: string
  page: number
  actions: ComputerAction[]
  forcedFallback: boolean
  command: (cmd: string) => Promise<void>
  actionCommand: string
  onAction?: () => void
  locator?: Locator
  /** Executables that host our UI; without them the dialog frame-pair mask stays off. */
  selfUiHosts?: string[]
}): Promise<{ result: ComputerTaskResult; confirms: number }> {
  const variant = path.join(path.dirname(captureScript), `.twoframe-forced-${process.pid}-${Math.random().toString(36).slice(2)}.ps1`)
  if (input.forcedFallback) fs.writeFileSync(variant, forcedFallback723(fs.readFileSync(captureScript).toString("utf8")), { mode: 0o600 })
  t.after(() => fs.rmSync(variant, { force: true }))
  // Only the capture script may be swapped: diff/crop/protect must keep running
  // the real scripts, or the diff call would be handed capture arguments.
  const capturer = input.forcedFallback
    ? new PsScreenCapturer((file, args, opts) => runPs(path.basename(String(file)) === "computer-capture.ps1" ? variant : file, args, opts))
    : new PsScreenCapturer()
  const observedDiff = capturer.diff.bind(capturer)
  capturer.diff = async (aPath: string, bPath: string, crop?: unknown) => {
    const metrics = await observedDiff(aPath, bPath, crop as never)
    console.log(`TWOFRAME_723_DIFF a=${path.basename(aPath)} b=${path.basename(bPath)} ratio=${metrics.diffRatio} zone=${String(metrics.maxZoneRatio)} blob=${String(metrics.maxBlobRatio)}`)
    return metrics
  }
  const windows = new PsWindowEnumerator()
  // The entry must carry the path the enumerator actually reports, not the path
  // we compiled to; otherwise enumerateByExe finds nothing.
  const info = await windows.infoForHwnd(input.page)
  let confirms = 0
  const deps: ComputerExecutorDeps = {
    capturer,
    locator: input.locator ?? new PsLocator(runPs, await ocrLanguage()),
    injector: new CommandInjector(input.page, input.command, input.actionCommand, input.onAction ?? (() => {})),
    windows,
    securityEnv: { assertInjectable: async () => {} },
    evidenceFactory: () => new FakeEvidence(),
    // Every re-L2 ask is denied, so a pause is observable as DIALOG_PAUSED_DENIED.
    confirm: async (_details: SecurityConfirmationDetails) => {
      confirms += 1
      return { confirmationId: `c${confirms}`, approved: false, reason: "denied" as const }
    },
    config: configFor(info.exePath ?? input.exe, input.selfUiHosts),
    now: () => Date.now(),
    sleep: async () => {},
  }
  const result = await runComputerTask({ task: "observe", app: "win.app.twoframe", actions: input.actions }, deps)
  return { result, confirms }
}

// Directed-only: the fixture creates and activates real windows, so it must not
// run inside the shared Windows lanes where it would disturb focus-sensitive tests.
const DIRECTED_ONLY = process.env.CMSPARK_TWOFRAME_723 === "1"
const NATIVE_SKIP = process.platform !== "win32" ? "D2_723_REMOTE_WINDOWS_ONLY" : !DIRECTED_ONLY ? "D2_723_DIRECTED_WORKFLOW_ONLY" : false

const DESCRIBE: ComputerAction[] = [{ action: "describe" }]
const CLICK: ComputerAction[] = [{ action: "click", target: "PAGE723" }]
/** The fixture moves its cockpit by this much, so the changed area really fires. */
const MOVE = { dx: 200, dy: 100 }

test("723 D2 native describe under the product-default non-topmost cockpit never passes its text off as page text", { skip: NATIVE_SKIP, timeout: 180_000 }, async t => {
  const dir = workspace(t)
  const exe = buildFixture(dir)
  const occluded = await startFixture(t, exe, dir, "occluded")
  assert.ok(occluded.receipt.cockpit > 0, "TWOFRAME_723_COCKPIT_WINDOW")
  const covered = await runTask(t, { exe, page: occluded.receipt.hwnd, actions: DESCRIBE, forcedFallback: true, command: occluded.command, actionCommand: "cockpit-repaint" })
  assert.equal(covered.result.success, true, JSON.stringify(covered.result).slice(0, 400))
  const step = covered.result.steps[0]
  assert.equal(step.observation_quality, "occluded")
  assert.ok(step.untrustedText!.includes("[host observation: occluded;"), "the fixed quality label must reach the model")
  assert.ok(!step.untrustedText!.includes("COCKPIT723"), "cockpit text must never be presented as page text")
  assert.ok(!step.untrustedText!.includes("PAGE723"), "an occluded frame must not carry page text")
  occluded.stop()
})

test("723 D2 native describe with the cockpit closed reads the page", { skip: NATIVE_SKIP, timeout: 180_000 }, async t => {
  const dir = workspace(t)
  const exe = buildFixture(dir)
  const clear = await startFixture(t, exe, dir, "clear")
  assert.equal(clear.receipt.cockpit, 0, "TWOFRAME_723_NO_COCKPIT")
  const read = await runTask(t, { exe, page: clear.receipt.hwnd, actions: DESCRIBE, forcedFallback: false, command: clear.command, actionCommand: "cockpit-repaint" })
  assert.equal(read.result.success, true, JSON.stringify(read.result).slice(0, 400))
  const step = read.result.steps[0]
  assert.equal(step.observation_quality, "ok")
  assert.ok(step.untrustedText!.includes("[host observation: ok;"), "the fixed quality label must reach the model")
  assert.ok(step.untrustedText!.includes("PAGE723"), "an unoccluded frame must carry the page text")
  clear.stop()
})

test("723 D2 the cockpit is never an owned target and a foreign exe is refused", { skip: NATIVE_SKIP, timeout: 180_000 }, async t => {
  const dir = workspace(t)
  const exe = buildFixture(dir)
  const fixture = await startFixture(t, exe, dir, "occluded")
  const windows = new PsWindowEnumerator()
  const page = await windows.infoForHwnd(fixture.receipt.hwnd)
  const cockpit = await windows.infoForHwnd(fixture.receipt.cockpit)
  const entry = configFor(page.exePath ?? exe).apps!.entries["win.app.twoframe"]
  assert.throws(() => assertHwndOwnedByEntry(cockpit, entry), { code: "HWND_NOT_OWNED" }, "our own cockpit must never be a coordinate target")
  assert.throws(() => assertHwndOwnedByEntry(page, configFor("C:\\Windows\\System32\\notepad.exe").apps!.entries["win.app.twoframe"]), { code: "HWND_NOT_OWNED" })
  assert.doesNotThrow(() => assertHwndOwnedByEntry(page, entry), "the repo-owned non-LOLBIN host is an ordinary owned target")
  fixture.stop()
})

test("723 D2 a cockpit that moves and re-registers no longer pauses the task", { skip: NATIVE_SKIP, timeout: 240_000 }, async t => {
  const dir = workspace(t)
  const exe = buildFixture(dir)
  const fixture = await startFixture(t, exe, dir, "occluded")
  t.after(() => clearCompanionUiRects())
  clearCompanionUiRects()
  const before = fixture.receipt.cockpitRect
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...dip(before, fixture.receipt.scale), scale: fixture.receipt.scale }), true)
  const masked = await runTask(t, {
    exe, page: fixture.receipt.hwnd, actions: CLICK, forcedFallback: true, command: fixture.command, actionCommand: "cockpit-move",
    locator: new FixedLocator(),
    selfUiHosts: fixtureHost(exe),
    // The extension re-registers the moved rect on its bounds event.
    onAction: () => { applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...dip({ x: before.x + MOVE.dx, y: before.y + MOVE.dy, width: before.width, height: before.height }, fixture.receipt.scale), scale: fixture.receipt.scale }) },
  })
  assert.equal(masked.result.success, true, JSON.stringify(masked.result).slice(0, 400))
  assert.equal(masked.confirms, 0, "a move confined to registered self-UI rects must not re-L2")
  fixture.stop()
})

test("723 D2 an unregistered move, a stale rect and a stable foreign dialog still pause the task", { skip: NATIVE_SKIP, timeout: 300_000 }, async t => {
  const dir = workspace(t)
  const exe = buildFixture(dir)
  t.after(() => clearCompanionUiRects())
  // The mask is armed in every case (the fixture host is a listed self-UI
  // host), so each pause below comes from its stated reason.
  const hosts = fixtureHost(exe)

  const unregistered = await startFixture(t, exe, dir, "occluded")
  clearCompanionUiRects()
  const paused = await runTask(t, { exe, page: unregistered.receipt.hwnd, actions: CLICK, forcedFallback: true, command: unregistered.command, actionCommand: "cockpit-move", locator: new FixedLocator(), selfUiHosts: hosts })
  const movedInfo = await new PsWindowEnumerator().infoForHwnd(unregistered.receipt.cockpit)
  console.log(`TWOFRAME_723_COCKPIT before=${JSON.stringify(unregistered.receipt.cockpitRect)} after=${JSON.stringify(movedInfo.rect)}`)
  assert.notDeepEqual(movedInfo.rect, unregistered.receipt.cockpitRect, "the fixture must really have moved its cockpit")
  assert.equal(paused.result.errorCode, "DIALOG_PAUSED_DENIED", "without a registered rect the pixel channel must still fire")
  assert.equal(paused.confirms, 1)
  unregistered.stop()

  const stale = await startFixture(t, exe, dir, "occluded")
  clearCompanionUiRects()
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...dip(stale.receipt.cockpitRect, stale.receipt.scale), scale: stale.receipt.scale }), true)
  const stillPaused = await runTask(t, { exe, page: stale.receipt.hwnd, actions: CLICK, forcedFallback: true, command: stale.command, actionCommand: "cockpit-move", locator: new FixedLocator(), selfUiHosts: hosts })
  assert.equal(stillPaused.result.errorCode, "DIALOG_PAUSED_DENIED", "a move the extension never re-registered must still pause")
  stale.stop()

  const dialog = await startFixture(t, exe, dir, "occluded")
  clearCompanionUiRects()
  const rect = dialog.receipt.cockpitRect
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", ...dip(rect, dialog.receipt.scale), scale: dialog.receipt.scale }), true)
  const detected = await runTask(t, {
    exe, page: dialog.receipt.hwnd, actions: CLICK, forcedFallback: true, command: dialog.command, actionCommand: "dialog-open",
    locator: new FixedLocator(), selfUiHosts: hosts,
  })
  assert.equal(detected.result.errorCode, "DIALOG_PAUSED_DENIED", "a stable foreign dialog must still be detected")
  assert.equal(detected.confirms, 1)
  dialog.stop()
})
