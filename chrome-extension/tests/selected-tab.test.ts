import test from "node:test"
import assert from "node:assert/strict"
import { freshConsent, makeProof, parseCode, SelectedTab, tabURL, type View } from "../src/sidepanel/selected-tab"

type Cleanup = { after(fn: () => void): void }
function inSession(name: string, run: (t: Cleanup) => Promise<void>) {
  test(name, async () => {
    const cleanup: Array<() => void> = []
    try { await run({ after: fn => cleanup.push(fn) }) }
    finally { for (const fn of cleanup) fn() }
  })
}
function assertThrows(run: () => unknown) {
  let threw = false
  try { run() } catch { threw = true }
  assert.ok(threw)
}
const id = "abcdefghijklmnopabcdefghijklmnop"
const key = "0123456789abcdef0123456789abcdef"
const code = "CM1-43210-" + key
const tab = {
  id: 7, windowId: 11, status: "complete", url: "https://site.test/path?SYNTHETIC#private",
  title: "Synthetic", active: true, incognito: false,
} as chrome.tabs.Tab

test("consent rejects double clicks, synthetic input and stale gestures queued before review", () => {
  const single = { isTrusted: true, detail: 1, timeStamp: 1000 }
  assert.ok(freshConsent(single, 999))
  assert.ok(freshConsent({ ...single, detail: 0 }, 999))
  assert.equal(freshConsent(single, Infinity), false)
  assert.equal(freshConsent(single, 1001), false)
  assert.equal(freshConsent({ ...single, detail: 2 }, 999), false)
  assert.equal(freshConsent({ ...single, isTrusted: false }, 999), false)
})

test("one-time code never accepts a host, path or extra material", () => {
  assert.deepEqual(parseCode(code), { port: 43210, key })
  for (const bad of ["", "ws://127.0.0.1:43210", code + "\n", code + "/extra", code.slice(0, -1),
    code.replace("43210", "65536"), code.replace("43210", "00000"), code.replace("CM1", "CM2")]) {
    assertThrows(() => parseCode(bad))
  }
})

test("HMAC binds both nonces, direction, port and pinned extension ID", async () => {
  const args = [43210, id, "a".repeat(32), "b".repeat(32)] as const
  assert.equal(await makeProof(key, "desktop", ...args), "ff7221244f3e22b7b6527cb3d65636528d4490f44d8d14e7314621e044b68126")
  assert.equal(await makeProof(key, "extension", ...args), "cbcda1d5e786dcf4be3dc0104cb2d5ea559b85f988a0070681ab3a779371ac83")
})

test("only the active, settled HTTP(S) tab in a regular window is eligible", () => {
  assert.equal(tabURL(tab), tab.url)
  for (const bad of [{ url: "chrome://extensions" }, { url: "https://user:pass@site.test" },
    { url: "http://other.test@site.test" }, { url: "file:///tmp/file" }, { url: "javascript:alert(1)" },
    { url: "about:blank" }, { status: "loading" }, { active: false }, { incognito: true }, { pendingUrl: "" },
    { discarded: true }, { id: -1 }]) {
    assertThrows(() => tabURL({ ...tab, ...bad } as chrome.tabs.Tab))
  }
})

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))
class EventHub {
  listeners = new Set<(...args: any[]) => void>()
  addListener(fn: (...args: any[]) => void) { this.listeners.add(fn) }
  removeListener(fn: (...args: any[]) => void) { this.listeners.delete(fn) }
  emit(...args: any[]) { for (const fn of this.listeners) fn(...args) }
}
class TestSocket {
  static OPEN = 1
  static instance: TestSocket
  readyState = 1
  onmessage!: (e: unknown) => void
  sent: any[] = []
  constructor(public url: string) { TestSocket.instance = this }
  send(s: string) { this.sent.push(JSON.parse(s)) }
  close() { this.readyState = 3 }
  receive(frame: unknown) { this.onmessage({ data: JSON.stringify(frame) }) }
}

async function fixture(t: Cleanup, fakeProof = false) {
  const updated = new EventHub(), activated = new EventHub()
  const observed: View[] = []
  const injections: { mode: string; ids?: string[] }[] = []
  const current = { ...tab }
  const w = { id: tab.windowId, type: "normal", focused: true }
  const chromeFake = {
    runtime: { id }, windows: { getCurrent: async () => w, get: async () => w },
    tabs: {
      query: async () => [current], get: async () => current, onUpdated: updated, onActivated: activated,
      onRemoved: new EventHub(), onReplaced: new EventHub(), onDetached: new EventHub(),
    },
    scripting: {
      async executeScript(cmd: any) {
        assert.equal(cmd.world, "ISOLATED")
        assert.equal(cmd.target.tabId, tab.id)
        const mode = cmd.args[0].mode
        injections.push({ mode, ids: cmd.target.documentIds })
        return [{ documentId: "original", frameId: 0, result: mode === "read" ?
          { title: tab.title, text: "Synthetic", links: [{ label: "Next", href: "https://site.test/next" }], truncated: false } : true }]
      },
    },
  }
  const fakeDocument = new EventTarget()
  const env = { chrome: chromeFake, location: { origin: "chrome-extension://" + id, pathname: "/sidepanel.html" },
    document: fakeDocument, self: fakeDocument, top: fakeDocument, window: fakeDocument, WebSocket: TestSocket }
  const previous = Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis, env)
  const session = new SelectedTab(code, state => observed.push(state))
  t.after(() => {
    session.stop()
    for (const k of Object.keys(env)) {
      if (previous[k]) Object.defineProperty(globalThis, k, previous[k])
      else Reflect.deleteProperty(globalThis, k)
    }
  })
  const ws = TestSocket.instance
  assert.equal(ws.url, "ws://127.0.0.1:43210/cmspark/tab/v1")
  const nonce = "a".repeat(32)
  ws.receive({ op: "challenge", nonce })
  for (let i = 0; !ws.sent.length && i < 100; i++) await new Promise(r => setTimeout(r, 1))
  assert.equal(ws.sent[0].op, "auth")
  assert.deepEqual(injections, [])
  const proof = await makeProof(key, "desktop", 43210, id, nonce, ws.sent[0].nonce)
  ws.receive({ op: "ready", proof: fakeProof ? "invalid" : proof })
  await tick()
  return { session, ws, observed, injections, updated, activated, current }
}

inSession("forged server proof never probes the document", async t => {
  const f = await fixture(t, true)
  assert.equal(f.ws.readyState, 3)
  assert.equal(f.injections.length, 0)
})

inSession("one-time read cannot be upgraded by a desktop frame", async t => {
  const f = await fixture(t)
  assert.equal(f.observed.at(-1)?.stage, "review")
  assert.equal(f.ws.sent.length, 1)
  assert.deepEqual(f.injections.map(i => i.mode), ["identify"])
  await f.session.share(false)
  assert.deepEqual(f.ws.sent[1].page.links, [])
  assert.ok(!JSON.stringify(f.ws.sent).includes("SYNTHETIC"))
  f.ws.receive({ op: "propose", index: 0 })
  await tick()
  assert.equal(f.ws.readyState, 3)
  assert.deepEqual(f.injections.map(i => i.mode), ["identify", "read"])
})

inSession("one link needs an explicit second confirmation and live release tied to the original document", async t => {
  const f = await fixture(t)
  await f.session.share(true)
  assert.deepEqual(f.ws.sent[1].page.links, ["Next"])
  assert.ok(!JSON.stringify(f.ws.sent).includes("/next"))
  f.ws.receive({ op: "propose", index: 0 })
  await tick()
  assert.equal(f.observed.at(-1)?.stage, "confirm")
  await f.session.confirm()
  assert.equal(f.ws.sent[2].op, "accept")
  assert.equal(f.injections.length, 2)
  f.ws.receive({ op: "release", index: 0 })
  await tick()
  await f.session.confirm()
  assert.deepEqual(f.injections.slice(1), [{ mode: "read", ids: ["original"] }, { mode: "open", ids: ["original"] }])
  assert.equal(f.ws.sent[3].op, "issued")
  assert.equal(f.ws.readyState, 3)
  assert.equal(f.updated.listeners.size, 0)
})

for (const reason of ["switch", "reload", "url", "early release", "extra fields", "revoke"]) {
  inSession("revoke before navigation on " + reason, async t => {
    const f = await fixture(t)
    await f.session.share(true)
    f.ws.receive({ op: "propose", index: 0 })
    if (reason === "switch") f.activated.emit({ windowId: 11, tabId: 8 })
    if (reason === "reload") f.updated.emit(7, { status: "loading" })
    if (reason === "url") f.current.url = "https://site.test/new"
    if (reason === "early release") f.ws.receive({ op: "release", index: 0 })
    if (reason === "extra fields") f.ws.receive({ op: "propose", index: 0, url: "https://other.test" })
    if (reason === "revoke") f.session.stop()
    await tick()
    await f.session.confirm()
    assert.equal(f.ws.readyState, 3)
    assert.deepEqual(f.injections.map(i => i.mode), ["identify", "read"])
  })
}
