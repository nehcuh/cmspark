// GitHub: #723. PR #1082 review item 6.4, the page side: the registration is
// kept fresh by the worker's clock, not by the covered page's throttled one.
//
// Before: the cockpit page reported its rect when a 1 s timer found a change,
// or when 30 s had passed since its last report. A page whose window is
// covered has its timers throttled, so its reports came 46 to 80 s apart
// against a registration that expires after 90 s, and a page that became
// visible again waited for its next timer tick.
//
// Now the worker asks the page for its rect on each of its own wake-ups, and
// the page also reports when it becomes visible again. The reporter is plain
// logic with injected clock and timers; the component that binds it to the
// page is executed from its source. Fictional values only.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"
import { createSelfRectReporter, SELF_RECT_CHECK_MS, SELF_RECT_HEARTBEAT_MS, type SelfRect } from "../src/cockpit/self-rect-reporter"

const T0 = 1_700_000_000_000
const RECT: SelfRect = { x: 120, y: 80, width: 720, height: 560, scale: 1.5 }

/** A reporter on a fake clock whose own timer only runs when the test says so. */
function harness() {
  let now = T0
  let current: SelfRect = { ...RECT }
  const sent: Array<SelfRect & { at: number; type: string }> = []
  const timers: Array<{ tick: () => void; ms: number; stopped: boolean }> = []
  const reporter = createSelfRectReporter({
    measure: () => current,
    send: message => { sent.push({ ...message, at: now }) },
    every: (tick, ms) => { const timer = { tick, ms, stopped: false }; timers.push(timer); return () => { timer.stopped = true } },
    now: () => now,
  })
  return {
    sent, timers, reporter,
    at: (ms: number) => { now += ms },
    move: (patch: Partial<SelfRect>) => { current = { ...current, ...patch } },
    /** Lets the page's own timer run `seconds` times, once a second, as it does while the page is visible. */
    run: (seconds: number) => {
      for (let i = 0; i < seconds; i++) { now += 1000; for (const timer of timers) if (!timer.stopped) timer.tick() }
    },
    /** When each report left the page, relative to its first one. */
    times: () => sent.map(message => message.at - T0),
  }
}

test("#723 the page answers the worker's request at once, although none of its own timers ran", () => {
  const h = harness()
  h.reporter.report()
  assert.deepEqual(h.times(), [0], "the first report does not wait for the timer")
  assert.deepEqual(h.timers.map(timer => timer.ms), [SELF_RECT_CHECK_MS], "the page keeps its own 1 s check")

  // The window is covered: time passes and the page's timer is not run once.
  h.at(30_000); h.reporter.request()
  h.at(1_000); h.reporter.request()
  h.at(500); h.reporter.visible()
  // A request is never held back by the 30 s rule nor by an unchanged rect.
  assert.deepEqual(h.times(), [0, 30_000, 31_000, 31_500])
  for (const message of h.sent) {
    assert.equal(message.type, "cockpit.self_rect")
    assert.deepEqual({ x: message.x, y: message.y, width: message.width, height: message.height, scale: message.scale }, RECT)
  }
})

test("#723 a page that is covered and then visible again reports at once", () => {
  const h = harness()
  h.reporter.report()
  h.at(4_000); h.reporter.visible()
  assert.deepEqual(h.times(), [0, 4_000], "visible again is reported at once, not at the next 1 s tick or 30 s heartbeat")

  h.reporter.stop()
  h.at(1_000)
  h.reporter.request(); h.reporter.visible(); h.reporter.report()
  assert.deepEqual(h.times(), [0, 4_000], "a page that stopped reports nothing more")
  assert.deepEqual(h.timers.map(timer => timer.stopped), [true], "and its timer is stopped")
})

test("#723 on its own the page still reports a change at its next check and an unchanged rect every 30 seconds", () => {
  assert.equal(SELF_RECT_HEARTBEAT_MS, 30_000)
  const h = harness()
  h.reporter.report()
  h.run(29)
  assert.deepEqual(h.times(), [0], "unchanged and under 30 s: nothing is sent")
  h.run(1)
  assert.deepEqual(h.times(), [0, 30_000], "the heartbeat")
  h.run(9); h.move({ x: 300 }); h.run(1)
  assert.deepEqual(h.times(), [0, 30_000, 40_000], "a move is reported at the next 1 s check")
  h.run(29)
  assert.deepEqual(h.times(), [0, 30_000, 40_000], "the heartbeat counts from the last report, not from the wall clock")
  h.run(1)
  assert.deepEqual(h.times(), [0, 30_000, 40_000, 70_000])
})

type Timer = { tick: () => void; ms: number; stopped: boolean }
type Mounted = {
  /** Runs the effect and returns its cleanup. */
  (): () => void
  /** The page as the component saw it, and what it did there. */
  page: {
    sent: unknown[]
    timers: Timer[]
    state: { visibility: string }
    window: { screenX: number }
    /** Delivers a message to the page's listener; `null` as sender delivers none at all. */
    request(type?: string, sender?: unknown | null): void
    visibilityChanged(): void
    listeners(): { messages: number; document: number }
  }
}

/** The real component's effect, compiled from the source of the page. */
function componentEffect(): Mounted {
  const filename = path.resolve(__dirname, "../../src/cockpit/self-rect.tsx")
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const component = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "CockpitSelfRect")
  if (!component) throw Error("CockpitSelfRect is missing from the page")
  const effects: ts.ArrowFunction[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useEffect") {
      const callback = node.arguments[0]
      if (!ts.isArrowFunction(callback)) throw Error("the effect must be an arrow")
      effects.push(callback)
    }
    ts.forEachChild(node, visit)
  }
  visit(component)
  if (effects.length !== 1) throw Error(`CockpitSelfRect must have exactly one effect, found ${effects.length}`)
  const code = ts.transpileModule(`module.exports = (${effects[0].getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  // The page as Chrome presents it to the component; nothing here is real.
  const page = {
    screenX: 120, screenY: 80, outerWidth: 720, outerHeight: 560, devicePixelRatio: 1.5,
    setInterval: (tick: () => void, ms: number) => { const timer = { tick, ms, stopped: false }; timers.push(timer); return timers.length },
    clearInterval: (id: number) => { cleared.push(id); if (timers[id - 1]) timers[id - 1].stopped = true },
  }
  const timers: Timer[] = []
  const cleared: number[] = []
  const sent: unknown[] = []
  const messages = new Set<(message: unknown, sender: unknown) => void>()
  const documentListeners = new Set<() => void>()
  const state = { visibility: "visible" }
  const document = {
    get visibilityState() { return state.visibility },
    addEventListener: (_type: string, listener: () => void) => { documentListeners.add(listener) },
    removeEventListener: (_type: string, listener: () => void) => { documentListeners.delete(listener) },
  }
  const chrome = {
    runtime: {
      id: "test",
      sendMessage: (message: unknown) => { sent.push(message); return Promise.resolve(undefined) },
      onMessage: { addListener: (fn: (message: unknown, sender: unknown) => void) => { messages.add(fn) }, removeListener: (fn: (message: unknown, sender: unknown) => void) => { messages.delete(fn) } },
    },
  }
  const sandbox = { module: { exports: {} }, createSelfRectReporter, chrome, document, window: page, Date,
    setInterval: page.setInterval, clearInterval: page.clearInterval }
  const effect = vm.runInNewContext(code, sandbox)
  if (typeof effect !== "function") throw Error("the page's effect must be a function")
  const api = {
    sent, timers, state, window: page,
    request: (type: string = "cockpit.rect.request", sender: unknown | null = { id: "test" }) => {
      for (const fn of [...messages]) fn({ type }, sender === null ? undefined : sender)
    },
    visibilityChanged: () => { for (const fn of [...documentListeners]) fn() },
    listeners: () => ({ messages: messages.size, document: documentListeners.size }),
  }
  return Object.assign(() => effect(), { page: api })
}

test("#723 the page binds the request, becoming visible and its own timer, and lets go of them when it stops", async () => {
  const mount = componentEffect()
  const api = mount.page
  const cleanup = mount()
  const rect = { x: 120, y: 80, width: 720, height: 560, scale: 1.5 }
  assert.deepEqual(api.sent.map(message => (message as { type: string }).type), ["cockpit.self_rect"], "reported once when the page starts")
  assert.deepEqual({ ...(api.sent[0] as object) }, { type: "cockpit.self_rect", ...rect })

  // The worker asks: answered at once, before any timer tick.
  api.request()
  assert.equal(api.sent.length, 2, "a request from the extension is answered at once")
  api.request("cockpit.status")
  api.request("cockpit.rect.request", { id: "another-extension" })
  api.request("cockpit.rect.request", null)
  assert.equal(api.sent.length, 2, "another message, another extension or no sender asks nothing")

  // Covered, then visible again.
  api.state.visibility = "hidden"
  api.visibilityChanged()
  assert.equal(api.sent.length, 2, "being covered sends nothing")
  api.visibilityChanged()
  assert.equal(api.sent.length, 2, "nor does a second event while still covered")
  api.state.visibility = "visible"
  api.visibilityChanged()
  assert.equal(api.sent.length, 3, "visible again is reported at once")

  // The page's own check is still there.
  assert.deepEqual(api.timers.map(timer => timer.ms), [1_000])
  api.window.screenX = 300
  for (const timer of api.timers) if (!timer.stopped) timer.tick()
  assert.equal(api.sent.length, 4, "a move is still seen by the 1 s check")
  assert.equal((api.sent[3] as { x: number }).x, 300)

  assert.deepEqual(api.listeners(), { messages: 1, document: 1 })
  cleanup()
  assert.deepEqual(api.listeners(), { messages: 0, document: 0 }, "the page lets go of both listeners")
  assert.deepEqual(api.timers.map(timer => timer.stopped), [true], "and of its timer")
  api.request(); api.visibilityChanged()
  for (const timer of api.timers) timer.tick()
  assert.equal(api.sent.length, 4, "a page that stopped reports nothing more")
})

/** The worker's keep-alive period, read from the alarm the background creates. */
function wakeUpPeriodMs(): number {
  const file = path.join(process.cwd(), "src/background/keep-alive.ts")
  const match = /create\(this\.ALARM_NAME,\s*\{\s*periodInMinutes:\s*([\d.]+)/.exec(fs.readFileSync(file, "utf8"))
  if (!match) throw Error("the keep-alive alarm was not found in the background")
  return Math.round(Number(match[1]) * 60_000)
}

/** How long the companion keeps a cockpit registration that is not refreshed. */
function registrationTtlMs(): number {
  const file = path.join(process.cwd(), "..", "companion", "src", "computer", "companion-ui-rects.ts")
  const match = /export const COMPANION_UI_RECT_TTL_MS\s*=\s*([\d_]+)/.exec(fs.readFileSync(file, "utf8"))
  if (!match) throw Error("the registration's time to live was not found in the companion")
  return Number(match[1].replace(/_/g, ""))
}

test("#723 a covered page: the worker's wake-up period alone keeps the rect well inside its expiry", async () => {
  const period = wakeUpPeriodMs(), ttl = registrationTtlMs()
  assert.ok(period >= 20_000 && period <= 60_000, `wake-up period read as ${period} ms`)
  assert.ok(ttl >= 60_000, `time to live read as ${ttl} ms`)

  /** Ten minutes of a covered cockpit: the real worker-side pull, the real page-side reporter, only `chrome` and the clock are fake. */
  const covered = async (skipEveryOtherWakeUp: boolean) => {
    let now = T0
    const registeredAt: number[] = []
    const windows = new Map([[7, { id: 7, type: "popup", tabs: [{ id: 73, url: "chrome-extension://test/tabs/cockpit.html" }] }]])
    const session: Record<string, unknown> = { "cmspark.cockpitWindowId": 7 }
    ;(globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: "test", getURL: (p: string) => "chrome-extension://test/" + p },
      storage: { session: { get: async (key: string) => (key in session ? { [key]: session[key] } : {}), set: async () => {}, remove: async () => {} } },
      windows: { get: async (id: number) => windows.get(id), getAll: async () => [...windows.values()], update: async () => ({}),
        remove: async () => {}, onRemoved: { addListener() {} } },
    }
    const mod = await import("../src/background/cockpit-window")
    mod._resetCockpitWindowStateForTests()
    mod.setCockpitRectSink(frame => { if (!("hidden" in frame)) registeredAt.push(now) })
    // The page: covered the whole time, so its own timer never runs once.
    const reporter = createSelfRectReporter({
      measure: () => ({ ...RECT }), send: rect => { void mod.reportCockpitPageRect(rect, { id: "test", url: "chrome-extension://test/tabs/cockpit.html", tab: { id: 73, windowId: 7 } }) },
      every: () => () => {}, now: () => now,
    })
    mod.setCockpitRectRequester(() => reporter.request())
    for (let elapsed = 0, wakeUp = 0; elapsed <= 600_000; elapsed += period, wakeUp++) {
      now = T0 + elapsed
      if (skipEveryOtherWakeUp && wakeUp % 2 === 1) continue
      assert.equal(await mod.refreshCockpitRect(), true, `wake-up at ${elapsed} ms asks the page`)
    }
    const gaps = registeredAt.slice(1).map((at, i) => at - registeredAt[i])
    reporter.stop()
    mod._resetCockpitWindowStateForTests()
    return { count: registeredAt.length, longest: Math.max(...gaps) }
  }

  const everyWakeUp = await covered(false)
  assert.ok(everyWakeUp.count >= 600_000 / period, `a report on every wake-up: ${JSON.stringify(everyWakeUp)}`)
  assert.equal(everyWakeUp.longest, period, "no two reports are further apart than one wake-up period")
  // The margin the 90 s expiry leaves: with every wake-up, two whole periods.
  assert.ok(ttl - everyWakeUp.longest >= 2 * period,
    `expiry ${ttl} ms, longest gap ${everyWakeUp.longest} ms: at least two wake-up periods must remain`)

  // One wake-up missed every time (a busy worker): still a full period to spare.
  const everyOther = await covered(true)
  assert.equal(everyOther.longest, 2 * period)
  assert.ok(ttl - everyOther.longest >= period,
    `expiry ${ttl} ms, longest gap ${everyOther.longest} ms: one missed wake-up must still leave a full period`)
})
