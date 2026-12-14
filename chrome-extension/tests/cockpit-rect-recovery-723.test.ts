// GitHub: #723. PR #1082 review items 6.3 and 6.4 on the extension side: the
// registration comes back by itself after the service worker is restarted, and
// the worker asks for the rect on its own clock, so a covered cockpit page
// never has to keep the registration fresh with throttled timers alone.
//
// Before: a worker that Chrome restarted while the cockpit stayed open held no
// owner record, dropped every rect the page reported, and re-sent nothing on
// reconnect; the registration only came back after an open, a focus or a
// close. `ensureHydrated()` ran in those three actions alone.
//
// Only `chrome` is stubbed. The real cockpit-window module is loaded fresh for
// every test, which is what a restarted worker starts from. Fictional values.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"

const SESSION_KEY = "cmspark.cockpitWindowId"
const BASE = "chrome-extension://test/"
const COCKPIT = BASE + "tabs/cockpit.html"
const RECT = { x: 120, y: 80, width: 720, height: 560, scale: 1.5 }
const page = (windowId = 7, tabId = windowId * 10 + 3) => ({ id: "test", url: COCKPIT, tab: { id: tabId, windowId } })
const placed = (rect = RECT) => ({ type: "companion.ui.rect", surface: "cockpit", x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: rect.scale })
const HIDDEN = { type: "companion.ui.rect", surface: "cockpit", hidden: true }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

type Win = { id: number; type: string; tabs: Array<{ id: number; url: string }> }
type Stub = ReturnType<typeof stubChrome>

function stubChrome(opts: {
  open?: Array<{ id: number; tabId?: number; url?: string; type?: string }>
  stored?: number
  create?: { id: number; tabId: number }
  createGate?: Promise<unknown>
} = {}) {
  const windows = new Map<number, Win>()
  for (const w of opts.open ?? []) {
    windows.set(w.id, { id: w.id, type: w.type ?? "popup", tabs: [{ id: w.tabId ?? w.id * 10 + 3, url: w.url ?? COCKPIT }] })
  }
  const session = new Map<string, unknown>(opts.stored === undefined ? [] : [[SESSION_KEY, opts.stored]])
  const removed: Array<(id: number) => void> = []
  const messages: Array<{ tabId: number; message: unknown }> = []
  // What the worker did, counted: the tests assert that recovery opens, focuses and closes nothing.
  const did = { creates: 0, gets: 0, getAlls: 0, updates: 0, removes: 0, storageReads: 0 }
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: "test", getURL: (p: string) => BASE + p },
    storage: { session: {
      get: async (key: string) => { did.storageReads++; return session.has(key) ? { [key]: session.get(key) } : {} },
      set: async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) session.set(k, v) },
      remove: async (key: string) => { session.delete(key) },
    } },
    windows: {
      create: async () => {
        did.creates++
        if (opts.createGate) await opts.createGate
        const w: Win = { id: opts.create?.id ?? 7, type: "popup", tabs: [{ id: opts.create?.tabId ?? 73, url: COCKPIT }] }
        windows.set(w.id, w)
        return w
      },
      get: async (id: number) => { did.gets++; const w = windows.get(id); if (!w) throw new Error("No window with id"); return w },
      getAll: async () => { did.getAlls++; return [...windows.values()] },
      update: async (id: number) => { did.updates++; return windows.get(id) },
      remove: async (id: number) => { did.removes++; windows.delete(id); for (const cb of [...removed]) cb(id) },
      onRemoved: { addListener: (cb: (id: number) => void) => { removed.push(cb) } },
    },
    tabs: { sendMessage: (tabId: number, message: unknown) => { messages.push({ tabId, message }); return Promise.resolve(undefined) } },
  }
  return { windows, session, did, messages, stored: () => session.get(SESSION_KEY), listeners: () => removed.length,
    fireRemoved(id: number) { windows.delete(id); for (const cb of [...removed]) cb(id) } }
}

/** The module as a worker that just started sees it, with the two links to the socket and to the page recorded. */
async function cockpit() {
  const mod = await import("../src/background/cockpit-window")
  ;(mod as any)._resetCockpitWindowStateForTests()
  const frames: unknown[] = []
  const requests: number[] = []
  mod.setCockpitRectSink(frame => frames.push(frame))
  if (typeof mod.setCockpitRectRequester === "function") mod.setCockpitRectRequester(tabId => requests.push(tabId))
  return { mod: mod as any, frames, requests }
}

test("#723 a restarted worker takes the cockpit back and is registered again without open, focus or close", async () => {
  // The cockpit was opened by an earlier worker lifetime and is still open.
  const chrome = stubChrome({ open: [{ id: 7 }], stored: 7 })
  const { mod, frames, requests } = await cockpit()
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null }, "a restarted worker starts with no owner")

  assert.equal(await mod.refreshCockpitRect(), true)
  assert.deepEqual(requests, [73], "the cockpit page is asked for its rect")
  assert.deepEqual(mod.cockpitStatus(), { open: true, windowId: 7 })
  // The page answers through the same verified report as always.
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true)
  assert.deepEqual(frames, [placed()])

  assert.deepEqual({ creates: chrome.did.creates, updates: chrome.did.updates, removes: chrome.did.removes, getAlls: chrome.did.getAlls },
    { creates: 0, updates: 0, removes: 0, getAlls: 0 }, "nothing was opened, focused, closed or enumerated for that")
  assert.ok(chrome.did.storageReads <= 1 && chrome.did.gets <= 1, `one look at the stored id is enough: ${JSON.stringify(chrome.did)}`)

  // A window taken back is listened to: closing it by hand clears the rect.
  assert.equal(chrome.listeners(), 1)
  chrome.fireRemoved(7)
  await settle()
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null })
  assert.deepEqual(frames.at(-1), HIDDEN)
  mod._resetCockpitWindowStateForTests()
})

test("#723 the page's next report alone recovers a restarted worker", async () => {
  const chrome = stubChrome({ open: [{ id: 7 }], stored: 7 })
  const { mod, frames } = await cockpit()
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true, "the page that is still open is heard")
  assert.deepEqual(mod.cockpitStatus(), { open: true, windowId: 7 })
  assert.deepEqual(frames, [placed()])
  assert.deepEqual({ creates: chrome.did.creates, updates: chrome.did.updates, removes: chrome.did.removes }, { creates: 0, updates: 0, removes: 0 })
  chrome.fireRemoved(7)
  await settle()
  assert.deepEqual(frames.at(-1), HIDDEN, "taken back this way, the window is listened to as well")
  assert.deepEqual(chrome.stored(), undefined)
  mod._resetCockpitWindowStateForTests()
})

test("#723 a report that arrives before the opening has adopted the window waits for it", async () => {
  const gate = deferred<void>()
  const chrome = stubChrome({ create: { id: 7, tabId: 73 }, createGate: gate.promise })
  const { mod, frames } = await cockpit()
  const opening = mod.openOrFocusCockpit()
  await settle()
  assert.equal(chrome.did.creates, 1, "the window is being created")
  // Chrome can run the new page before windows.create has answered.
  const first = mod.reportCockpitPageRect(RECT, page())
  gate.resolve()
  assert.equal(await opening, 7, "the opening still adopts its own window")
  assert.equal(await first, true, "the page's first report is not dropped")
  assert.deepEqual(frames, [placed()])
  assert.deepEqual(mod.cockpitStatus(), { open: true, windowId: 7 })
  await settle()
  assert.equal(chrome.stored(), 7)
  mod._resetCockpitWindowStateForTests()
})

test("#723 a wake-up during an opening waits for it, then asks the new page", async () => {
  const gate = deferred<void>()
  const chrome = stubChrome({ create: { id: 7, tabId: 73 }, createGate: gate.promise })
  const { mod, frames, requests } = await cockpit()
  const opening = mod.openOrFocusCockpit()
  await settle()
  const wakeUp = mod.refreshCockpitRect()
  gate.resolve()
  assert.equal(await opening, 7, "the wake-up does not take the window away from its opening")
  assert.equal(await wakeUp, true)
  assert.deepEqual(requests, [73])
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true)
  assert.deepEqual(frames, [placed()])
  mod._resetCockpitWindowStateForTests()
})

test("#723 a cockpit closed while no worker was listening is recorded as gone, and nothing is asked for again", async () => {
  const chrome = stubChrome({ open: [{ id: 8, type: "normal", url: "https://example.invalid/" }], stored: 7 })
  const { mod, frames, requests } = await cockpit()
  assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(requests, [], "no page is asked")
  assert.deepEqual(frames, [HIDDEN],
    "the window is gone, so the registration the companion kept past this worker's socket is ended here, not at its expiry")
  assert.deepEqual(chrome.stored(), undefined, "the dead id is not left behind")
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null })
  const afterFirst = { ...chrome.did }
  assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(chrome.did, { ...afterFirst, storageReads: afterFirst.storageReads + 1 }, "the next wake-up reads the stored id alone")
  assert.deepEqual(frames, [HIDDEN], "and reports nothing more: the hidden report went out already")
  assert.deepEqual({ creates: chrome.did.creates, updates: chrome.did.updates, removes: chrome.did.removes, getAlls: chrome.did.getAlls },
    { creates: 0, updates: 0, removes: 0, getAlls: 0 })
  mod._resetCockpitWindowStateForTests()
})

test("#723 a hidden report that could not go out is repeated on the first authenticated connection", async () => {
  // The window was closed while no worker was listening; the stored id is dead.
  stubChrome({ open: [{ id: 8, type: "normal", url: "https://example.invalid/" }], stored: 7 })
  const { mod } = await cockpit()
  const sent: unknown[] = [], dropped: unknown[] = []
  let authenticated = false
  // The background's sink answers whether the frame went out: on an
  // authenticated connection only, exactly as index.ts wires it.
  mod.setCockpitRectSink((frame: unknown) => {
    if (!authenticated) { dropped.push(frame); return false }
    sent.push(frame); return true
  })
  assert.equal(await mod.refreshCockpitRect(), false, "the worker finds the remembered window gone")
  assert.deepEqual(dropped, [HIDDEN], "the hidden report is attempted at once, before the socket is authenticated")
  assert.deepEqual(sent, [])
  // The socket authenticates: the background re-publishes on "connected".
  authenticated = true
  mod.republishCockpitRect()
  assert.deepEqual(sent, [HIDDEN], "the registration the companion kept is ended here, not at its expiry")
  mod.republishCockpitRect()
  assert.deepEqual(sent, [HIDDEN], "once it went out it is not repeated")
  // The same wake-up then asks for the rect as usual; nothing more is reported.
  assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(sent, [HIDDEN])
  // A cockpit opened afterwards registers normally, and a later reconnect
  // republishes its rect instead of hiding it again.
  assert.equal(await mod.openOrFocusCockpit(), 7)
  await settle()
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true)
  assert.deepEqual(sent.at(-1), placed())
  mod.republishCockpitRect()
  assert.deepEqual(sent.at(-1), placed(), "a live registration is never replaced by the old hidden report")
  mod._resetCockpitWindowStateForTests()
})

test("#723 a rect accepted before a pending hidden report goes out cancels that hidden report", async () => {
  // The window was closed while no worker was listening; its hidden report
  // cannot leave before the socket is authenticated.
  stubChrome({ open: [{ id: 8, type: "normal", url: "https://example.invalid/" }], stored: 7 })
  const { mod } = await cockpit()
  const sent: unknown[] = [], dropped: unknown[] = []
  let authenticated = false
  mod.setCockpitRectSink((frame: unknown) => {
    if (!authenticated) { dropped.push(frame); return false }
    sent.push(frame); return true
  })
  assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(dropped, [HIDDEN])
  assert.deepEqual(sent, [])
  // The cockpit is reopened and its page's rect is accepted before the
  // pending hidden report goes out.
  assert.equal(await mod.openOrFocusCockpit(), 7)
  await settle()
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true)
  assert.deepEqual(dropped, [HIDDEN, placed()], "the rect is accepted while the socket is still unauthenticated")
  assert.deepEqual(sent, [])
  authenticated = true
  mod.republishCockpitRect()
  assert.deepEqual(sent, [placed()], "only the live rect goes out; the pending hidden report is not sent")
  mod.republishCockpitRect()
  assert.deepEqual(sent, [placed(), placed()], "the cancelled hidden report stays cancelled on a later reconnect")
  mod._resetCockpitWindowStateForTests()
})

test("#723 with no cockpit open a wake-up reads the stored id and nothing else", async () => {
  const chrome = stubChrome({ open: [{ id: 1, type: "normal", url: "https://example.invalid/" }, { id: 2, type: "normal", url: "https://example.invalid/" }, { id: 3, type: "normal", url: "https://example.invalid/" }] })
  const { mod, frames, requests } = await cockpit()
  for (let i = 0; i < 3; i++) assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(requests, [])
  assert.deepEqual(frames, [])
  // The wake-up runs twice a minute for every user: it must not cost more than one in-memory read.
  assert.deepEqual(chrome.did, { creates: 0, gets: 0, getAlls: 0, updates: 0, removes: 0, storageReads: 3 })
  mod._resetCockpitWindowStateForTests()
})

test("#723 a wake-up asks the open cockpit's page; a window that left without a notice is let go", async () => {
  const chrome = stubChrome()
  const { mod, frames, requests } = await cockpit()
  assert.equal(await mod.openOrFocusCockpit(), 7)
  await settle()
  assert.equal(await mod.reportCockpitPageRect(RECT, page()), true)
  frames.length = 0

  assert.equal(await mod.refreshCockpitRect(), true)
  assert.deepEqual(requests, [73])
  assert.deepEqual(chrome.messages, [], "the module hands the tab to the background and does not message the page itself")
  assert.deepEqual(frames, [], "asking does not re-send an old rect")
  // The page answers; the new rect replaces the old one.
  assert.equal(await mod.reportCockpitPageRect({ ...RECT, x: 300 }, page()), true)
  assert.deepEqual(frames, [placed({ ...RECT, x: 300 })])

  // The window stops being ours without chrome.windows.onRemoved saying so.
  chrome.windows.set(7, { id: 7, type: "normal", tabs: [{ id: 73, url: "https://example.invalid/" }] })
  frames.length = 0; requests.length = 0
  assert.equal(await mod.refreshCockpitRect(), false)
  assert.deepEqual(requests, [], "a page that is no longer the cockpit is not asked")
  assert.deepEqual(frames, [HIDDEN], "its rect does not keep guarding")
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null })
  mod._resetCockpitWindowStateForTests()
})

test("#723 a focus after a restart also leaves the window listened to", async () => {
  const chrome = stubChrome({ open: [{ id: 7 }], stored: 7 })
  const { mod, frames } = await cockpit()
  assert.equal(await mod.focusCockpit(), true)
  assert.deepEqual(mod.cockpitStatus(), { open: true, windowId: 7 })
  chrome.fireRemoved(7)
  await settle()
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null }, "a window the worker adopted is not left stale when it is closed by hand")
  assert.deepEqual(frames.at(-1), HIDDEN)
  mod._resetCockpitWindowStateForTests()
})

/**
 * Runs the background's real wiring: the module-level links to the socket and
 * to the page, then `init()` itself, compiled from the source. Everything the
 * rect does not concern is a no-op; what it does concern is recorded.
 */
function runRealInit() {
  const file = path.join(process.cwd(), "src/background/index.ts"), source = fs.readFileSync(file, "utf8")
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const init = tree.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === "init")
  if (!init) throw Error("init is missing from the background")
  const isLink = (n: ts.Node): n is ts.ExpressionStatement => ts.isExpressionStatement(n) && ts.isCallExpression(n.expression) &&
    ts.isIdentifier(n.expression.expression) && ["setCockpitRectSink", "setCockpitRectRequester"].includes(n.expression.expression.text)
  const links = tree.statements.filter(isLink)
  const js = ts.transpileModule(links.map(n => n.getText(tree)).join("\n") + "\n" + init.getText(tree) + "\ninit()", {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText

  const messages: Array<{ tabId: number; message: unknown }> = []
  const asked = { refresh: 0, republish: 0, reconnects: 0, connects: 0, states: [] as string[] }
  let socketOptions: { onStateChange: (state: string) => void } | null = null
  let wakeUp: (() => void) | null = null
  let requester: ((tabId: number) => void) | null = null
  let sink: unknown = null
  class WSClient {
    constructor(options: { onStateChange: (state: string) => void }) { socketOptions = options }
    // The background connects through the saved pairing (main since #1095).
    connectStored() { asked.connects++ }
    checkAndReconnect() { asked.reconnects++ }
  }
  class KeepAlive { start(onPing: () => void) { wakeUp = onPing } }
  const given: Record<string, unknown> = {
    chrome: { runtime: { onConnect: { addListener() {} } },
      tabs: { sendMessage: (tabId: number, message: unknown) => { messages.push({ tabId, message }); return Promise.resolve(undefined) } } },
    WSClient, KeepAlive,
    handleCompanionMessage() {},
    handleStateChange(state: string) { asked.states.push(state) },
    refreshCockpitRect() { asked.refresh++ },
    republishCockpitRect() { asked.republish++ },
    setCockpitRectSink(next: unknown) { sink = next },
    setCockpitRectRequester(next: (tabId: number) => void) { requester = next },
  }
  // Identifiers the rect does not concern resolve to a no-op that can be called
  // and constructed; the language's own objects stay what they are.
  const language = { Promise, Object, Array, JSON, Error, Math, Symbol, String, Number, Boolean, Date, Map, Set,
    setTimeout, clearTimeout, console, undefined, NaN, Infinity } as Record<string, unknown>
  const mocks = new Map<string, unknown>()
  const mock = (name: string): unknown => {
    if (!mocks.has(name)) {
      const handler: ProxyHandler<Function> = {
        get: (_target, key) => key === Symbol.toPrimitive ? () => name : mock(`${name}.${String(key)}`),
        apply: () => mock(`${name}()`),
        construct: () => mock(`new ${name}`) as object,
      }
      mocks.set(name, new Proxy(function () {}, handler))
    }
    return mocks.get(name)
  }
  const sandbox = new Proxy(given, {
    has: () => true,
    get: (target, key) => key in target ? target[key as string] : key in language ? language[key as string] : mock(String(key)),
    set: (target, key, value) => { target[key as string] = value; return true },
  })
  vm.runInNewContext(js, sandbox)
  return { messages, asked, socketOptions: () => socketOptions, wakeUp: () => wakeUp, requester: () => requester, sink: () => sink }
}

test("#723 the background asks for the rect when it starts, on every wake-up, and on every reconnect", async () => {
  const app = runRealInit()
  const counts = () => ({ refresh: app.asked.refresh, republish: app.asked.republish, reconnects: app.asked.reconnects, connects: app.asked.connects })
  assert.equal(typeof app.requester(), "function", "the background gives the cockpit module a way to ask its page")
  assert.equal(typeof app.sink(), "function", "the link to the socket is kept")
  assert.deepEqual(counts(), { refresh: 1, republish: 0, reconnects: 0, connects: 1 },
    "a worker that starts takes the cockpit back at once")

  // The page is asked through its tab, with the request the page answers.
  app.requester()!(73)
  // The objects were made inside the sandbox, whose prototypes are not this realm's: compare their content.
  assert.deepEqual(JSON.parse(JSON.stringify(app.messages)), [{ tabId: 73, message: { type: "cockpit.rect.request" } }])

  // Each keep-alive wake-up still checks the socket, and asks for the rect as well.
  assert.equal(typeof app.wakeUp(), "function")
  app.wakeUp()!(); app.wakeUp()!()
  assert.deepEqual(counts(), { refresh: 3, republish: 0, reconnects: 2, connects: 1 })

  // A reconnect re-sends what is known, then asks for the current rect.
  app.socketOptions()!.onStateChange("connected")
  assert.deepEqual(counts(), { refresh: 4, republish: 1, reconnects: 2, connects: 1 })
  assert.deepEqual(app.asked.states, ["connected"])
  for (const state of ["connecting", "disconnected"]) app.socketOptions()!.onStateChange(state)
  assert.deepEqual(counts(), { refresh: 4, republish: 1, reconnects: 2, connects: 1 }, "leaving the connected state asks for nothing")
  assert.deepEqual(app.asked.states, ["connected", "connecting", "disconnected"])
})
