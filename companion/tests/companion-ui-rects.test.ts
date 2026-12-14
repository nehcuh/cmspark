import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { ComputerError } from "../src/computer/types"

afterEach(() => {
  clearCompanionUiRects()
})
import {
  clearCompanionUiRects,
  setCompanionUiRect,
  screenPointHitsCompanionUi,
  assertClickClearsCompanionUi,
  applyCompanionUiRectEvent,
  companionUiSurfacesFor,
  getCompanionUiRects,
  getTrustedCompanionUiRects,
  releaseCompanionUiRects,
  COMPANION_UI_RECT_TTL_MS,
} from "../src/computer/companion-ui-rects"

test("screen point inside overlay rect is a hard S23 hit", () => {
  clearCompanionUiRects()
  setCompanionUiRect({ surface: "overlay", x: 100, y: 200, width: 420, height: 180 })
  assert.equal(screenPointHitsCompanionUi(100, 200), "overlay")
  assert.equal(screenPointHitsCompanionUi(519, 379), "overlay")
  assert.equal(screenPointHitsCompanionUi(99, 200), null)
  assert.equal(screenPointHitsCompanionUi(520, 200), null)
  assert.throws(
    () => assertClickClearsCompanionUi(150, 250),
    (err: unknown) =>
      err instanceof ComputerError &&
      err.code === "COMPANION_UI_CLICK_DENIED" &&
      /overlay/.test(err.message),
  )
})

test("hidden surface does not hit; pairing/hud/tray do", () => {
  clearCompanionUiRects()
  setCompanionUiRect({ surface: "overlay", x: 0, y: 0, width: 10, height: 10 })
  setCompanionUiRect({ surface: "overlay", hidden: true })
  assert.equal(screenPointHitsCompanionUi(5, 5), null)
  setCompanionUiRect({ surface: "hud", x: 10, y: 10, width: 20, height: 20 })
  setCompanionUiRect({ surface: "pairing", x: 50, y: 50, width: 10, height: 10 })
  setCompanionUiRect({ surface: "tray", x: 0, y: 780, width: 24, height: 24 })
  assert.equal(screenPointHitsCompanionUi(15, 15), "hud")
  assert.equal(screenPointHitsCompanionUi(55, 55), "pairing")
  assert.equal(screenPointHitsCompanionUi(2, 790), "tray")
  assert.equal(assertClickClearsCompanionUi(0, 0), undefined)
})

test("summoner surface cannot apply hud rects; huge rects are rejected", () => {
  const { applyCompanionUiRectEvent, getCompanionUiRects, clearCompanionUiRects } =
    require("../src/computer/companion-ui-rects") as typeof import("../src/computer/companion-ui-rects")
  clearCompanionUiRects()
  assert.equal(
    applyCompanionUiRectEvent(
      { type: "companion.ui.rect", surface: "hud", x: 0, y: 0, width: 10, height: 10 },
      { allowSurfaces: new Set(["overlay"]) },
    ),
    false,
  )
  assert.equal(getCompanionUiRects().length, 0)
  assert.equal(
    applyCompanionUiRectEvent({
      type: "companion.ui.rect",
      surface: "overlay",
      x: 0,
      y: 0,
      width: 9000,
      height: 10,
    }),
    false,
  )
})

test("companion.ui.rect is a known WS type for daemon apply", () => {
  const { validateWsMessage } = require("../src/ws/validate") as typeof import("../src/ws/validate")
  assert.equal(
    validateWsMessage({ type: "companion.ui.rect", surface: "overlay", x: 1, y: 2, width: 3, height: 4 }).valid,
    true,
  )
})

test("menu-bar-agent routes Swift rects by surface (pairing/tray/hud off the summoner socket)", () => {
  const fs = require("node:fs") as typeof import("node:fs")
  const path = require("node:path") as typeof import("node:path")
  const candidates = [
    path.resolve(__dirname, "..", "src", "menu-bar-agent.ts"),
    path.resolve(__dirname, "..", "..", "src", "menu-bar-agent.ts"),
  ]
  const srcPath = candidates.find((p) => fs.existsSync(p)) ?? candidates[0]
  const src = fs.readFileSync(srcPath, "utf8")
  const start = src.indexOf("onCompanionUiRect?.(")
  assert.ok(start >= 0, "onCompanionUiRect wiring missing")
  const body = src.slice(start, start + 800)
  // S23: Tray.swift's pairing/tray/hud rects are silently dropped by the
  // daemon's summoner-surface allowSurfaces gate — they must be routed by
  // surface instead of blindly forwarded over the summoner socket.
  assert.match(body, /forwardCompanionUiRect/)
  assert.doesNotMatch(body, /summonerClient\?\.sendAppMessage\("companion\.ui\.rect"/)
})

test("applyCompanionUiRectEvent updates and hides surfaces", () => {
  clearCompanionUiRects()
  assert.equal(
    applyCompanionUiRectEvent({
      type: "companion.ui.rect",
      surface: "overlay",
      x: 1,
      y: 2,
      width: 10,
      height: 10,
    }),
    true,
  )
  assert.equal(screenPointHitsCompanionUi(5, 5), "overlay")
  assert.equal(
    applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "overlay", hidden: true }),
    true,
  )
  assert.equal(screenPointHitsCompanionUi(5, 5), null)
  assert.equal(applyCompanionUiRectEvent({ type: "summoner.ready" }), false)
})

// ---- #723, PR #1082 review item 6.2: a registration follows its sender ------------

test("#723 a registration follows the connection that last sent it", t => {
  let clock = 1_700_000_000_000
  t.mock.method(Date, "now", () => clock)
  clearCompanionUiRects()
  const panel = { peer: "panel" }, tray = { peer: "tray" }, next = { peer: "next" }
  const cockpit = { type: "companion.ui.rect", surface: "cockpit", x: 1, y: 2, width: 300, height: 200, scale: 1 }
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "pairing", x: 400, y: 0, width: 24, height: 24 }, { owner: tray }), true)
  // A connection that registered nothing releases nothing.
  assert.deepEqual(releaseCompanionUiRects(next), [])
  assert.deepEqual(releaseCompanionUiRects(undefined), [])
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit", "pairing"])
  // The tray connection goes away: only what it sent goes with it.
  assert.deepEqual(releaseCompanionUiRects(tray), ["pairing"])
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"])
  // The extension reconnects and registers on its new socket. The close of the
  // old one releases nothing: the registration now follows the new socket.
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: next }), true)
  assert.deepEqual(releaseCompanionUiRects(panel), [])
  assert.equal(screenPointHitsCompanionUi(100, 100), "cockpit")
  // The cockpit is the exception: its registration does not follow the close of
  // its own connection either — only the sender is forgotten. The next tests
  // cover what does end it.
  assert.deepEqual(releaseCompanionUiRects(next), [])
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"])
  // A hidden report clears the registration together with its sender.
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: next }), true)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", hidden: true }, { owner: next }), true)
  assert.deepEqual(releaseCompanionUiRects(next), [])
  // An expired registration takes its sender with it.
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  clock += COMPANION_UI_RECT_TTL_MS + 1
  assert.deepEqual(getCompanionUiRects(), [])
  assert.deepEqual(releaseCompanionUiRects(panel), [])
  // A registration stored without a sender belongs to no connection.
  setCompanionUiRect({ surface: "hud", x: 0, y: 0, width: 10, height: 10 })
  for (const connection of [panel, tray, next]) assert.deepEqual(releaseCompanionUiRects(connection), [])
  assert.equal(screenPointHitsCompanionUi(5, 5), "hud")
})

test("#723 the cockpit registration outlives the connection that sent it, and the guard still denies", t => {
  let clock = 1_700_000_000_000
  t.mock.method(Date, "now", () => clock)
  clearCompanionUiRects()
  const panel = { peer: "panel" }, tray = { peer: "tray" }
  const cockpit = { type: "companion.ui.rect", surface: "cockpit", x: 1, y: 2, width: 300, height: 200, scale: 1 }
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "pairing", x: 400, y: 0, width: 24, height: 24 }, { owner: tray }), true)
  // The worker's socket goes away, as it does every time Chrome suspends it.
  assert.deepEqual(releaseCompanionUiRects(panel), [], "the cockpit's registration is not released with its socket")
  // The tray's own registration still leaves with the tray's connection.
  assert.deepEqual(releaseCompanionUiRects(tray), ["pairing"])
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"])
  assert.deepEqual(getTrustedCompanionUiRects().map(r => r.surface), ["cockpit"],
    "the dialog frame-pair proof keeps its registration too")
  assert.equal(screenPointHitsCompanionUi(100, 100), "cockpit")
  assert.throws(() => assertClickClearsCompanionUi(100, 100), { code: "COMPANION_UI_CLICK_DENIED" })
  // A connection of another origin still cannot end it, not even after its sender left.
  assert.equal(applyCompanionUiRectEvent(
    { type: "companion.ui.rect", surface: "cockpit", hidden: true },
    { allowSurfaces: companionUiSurfacesFor("tray"), owner: tray },
  ), false)
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"])
  // The extension's next worker lifetime reports the cockpit hidden: that ends it at once.
  assert.equal(applyCompanionUiRectEvent(
    { type: "companion.ui.rect", surface: "cockpit", hidden: true },
    { allowSurfaces: companionUiSurfacesFor("extension"), owner: { peer: "next-worker" } },
  ), true)
  assert.deepEqual(getCompanionUiRects(), [])
  assert.doesNotThrow(() => assertClickClearsCompanionUi(100, 100))
})

test("#723 a cockpit registration kept past its connection expires at 90 seconds; a new report restarts that clock", t => {
  let clock = 1_700_000_000_000
  t.mock.method(Date, "now", () => clock)
  clearCompanionUiRects()
  const panel = { peer: "panel" }, next = { peer: "next" }
  const cockpit = { type: "companion.ui.rect", surface: "cockpit", x: 1, y: 2, width: 300, height: 200, scale: 1 }
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  releaseCompanionUiRects(panel)
  clock += COMPANION_UI_RECT_TTL_MS - 1
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"], "still live one millisecond before its expiry")
  assert.throws(() => assertClickClearsCompanionUi(100, 100), { code: "COMPANION_UI_CLICK_DENIED" })
  clock += 2
  assert.deepEqual(getCompanionUiRects(), [], "a registration nothing refreshes ends at its expiry")
  assert.doesNotThrow(() => assertClickClearsCompanionUi(100, 100))
  // The new worker's connection republished it: that report starts a fresh 90 seconds.
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  releaseCompanionUiRects(panel)
  clock += COMPANION_UI_RECT_TTL_MS - 10_000
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: next }), true, "the page answers the new worker's request")
  releaseCompanionUiRects(next)
  clock += COMPANION_UI_RECT_TTL_MS - 1
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["cockpit"], "the republish restarted the clock")
  clock += 2
  assert.deepEqual(getCompanionUiRects(), [])
  // A companion restart empties the in-memory table, as before.
  assert.equal(applyCompanionUiRectEvent(cockpit, { owner: panel }), true)
  releaseCompanionUiRects(panel)
  clearCompanionUiRects()
  assert.deepEqual(getCompanionUiRects(), [])
  assert.doesNotThrow(() => assertClickClearsCompanionUi(100, 100))
})

test("#723 only the surface that heartbeats expires; a rect sent on show and hide alone keeps guarding", t => {
  let clock = 1_700_000_000_000
  t.mock.method(Date, "now", () => clock)
  clearCompanionUiRects()
  // The tray client reports its windows when they are shown or hidden, never on a timer.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "pairing", x: 10, y: 10, width: 200, height: 150 }), true)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "tray", x: 0, y: 780, width: 24, height: 24 }), true)
  // The cockpit page heartbeats its rect, in device-independent pixels.
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 300, y: 200, width: 400, height: 300, scale: 1 }), true)
  clock += COMPANION_UI_RECT_TTL_MS + 1
  // A task step reads the live registrations.
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["pairing", "tray"],
    "the cockpit, which stopped heartbeating, expires; the others have no heartbeat to miss")
  assert.throws(() => assertClickClearsCompanionUi(100, 100), { code: "COMPANION_UI_CLICK_DENIED" })
  assert.throws(() => assertClickClearsCompanionUi(10, 790), { code: "COMPANION_UI_CLICK_DENIED" })
  assert.doesNotThrow(() => assertClickClearsCompanionUi(400, 300))
})

test("#723 every surface but the cockpit keeps its sender rules; the cockpit is the extension's alone", () => {
  clearCompanionUiRects()
  assert.equal(companionUiSurfacesFor("extension"), undefined)
  assert.deepEqual([...companionUiSurfacesFor("summoner")!], ["overlay"])
  assert.deepEqual([...companionUiSurfacesFor("tray")!].sort(), ["hud", "mini", "overlay", "pairing", "tray"])
  const tray = { peer: "tray" }
  const allowed = { allowSurfaces: companionUiSurfacesFor("tray"), owner: tray }
  for (const surface of ["overlay", "hud", "tray", "pairing", "mini"] as const) {
    assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface, x: 0, y: 0, width: 10, height: 10 }, allowed), true, surface)
  }
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", x: 0, y: 0, width: 10, height: 10, scale: 1 }, allowed), false)
  assert.equal(applyCompanionUiRectEvent({ type: "companion.ui.rect", surface: "cockpit", hidden: true }, allowed), false)
  assert.deepEqual(getCompanionUiRects().map(r => r.surface), ["overlay", "hud", "tray", "pairing", "mini"])
  assert.equal(applyCompanionUiRectEvent(
    { type: "companion.ui.rect", surface: "cockpit", x: 0, y: 0, width: 10, height: 10, scale: 1 },
    { allowSurfaces: companionUiSurfacesFor("extension"), owner: tray },
  ), true)
})
