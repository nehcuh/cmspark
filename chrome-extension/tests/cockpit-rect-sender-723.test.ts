// GitHub: #723. PR #1082 review item 6.5: the background takes a cockpit rect
// only from the cockpit page itself, in the window it owns. `cockpit.self_rect`
// reaches the service worker from every extension page and every content
// script, and the rect it places denies clicks and can stand in for a human
// confirmation in the frame-pair mask. The real `handleRuntimeMessage` is
// compiled from the background's source and run against the real
// cockpit-window module; only `chrome` is a stub. Fictional values only.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

const SESSION_KEY = "cmspark.cockpitWindowId"
const BASE = "chrome-extension://test/"
const COCKPIT = BASE + "tabs/cockpit.html"
const page = (windowId = 7, tabId = 73) => ({ id: "test", url: COCKPIT, tab: { id: tabId, windowId } })
const report = (x: number, y: number) => ({ type: "cockpit.self_rect", x, y, width: 720, height: 560, scale: 1.5 })
const placed = (x: number, y: number) => ({ type: "companion.ui.rect", surface: "cockpit", x, y, width: 720, height: 560, scale: 1.5 })
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)) }

type Win = { id: number; type: string; tabs: Array<{ id: number; url: string }> }

function stubChrome(opts: { open?: Array<{ id: number }>; stored?: number } = {}) {
  const windows = new Map<number, Win>()
  for (const w of opts.open ?? []) windows.set(w.id, { id: w.id, type: "popup", tabs: [{ id: w.id * 10 + 3, url: COCKPIT }] })
  const session = new Map<string, unknown>(opts.stored === undefined ? [] : [[SESSION_KEY, opts.stored]])
  const removed: Array<(id: number) => void> = []
  const updates: Array<{ id: number; info: unknown }> = []
  const reads = { windows: 0, storage: 0 }
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { id: "test", getURL: (p: string) => BASE + p },
    storage: { session: {
      get: async (key: string) => { reads.storage++; return session.has(key) ? { [key]: session.get(key) } : {} },
      set: async (obj: Record<string, unknown>) => { for (const [k, v] of Object.entries(obj)) session.set(k, v) },
      remove: async (key: string) => { session.delete(key) },
    } },
    windows: {
      create: async () => {
        const w: Win = { id: 7, type: "popup", tabs: [{ id: 73, url: COCKPIT }] }
        windows.set(7, w)
        return w
      },
      get: async (id: number) => { reads.windows++; const w = windows.get(id); if (!w) throw new Error("No window with id"); return w },
      getAll: async () => { reads.windows++; return [...windows.values()] },
      update: async (id: number, info: unknown) => { updates.push({ id, info }); return windows.get(id) },
      remove: async (id: number) => { windows.delete(id); for (const cb of [...removed]) cb(id) },
      onRemoved: { addListener: (cb: (id: number) => void) => { removed.push(cb) } },
    },
  }
  return { updates, reads, fireRemoved(id: number) { windows.delete(id); for (const cb of [...removed]) cb(id) } }
}

/** The background's real message dispatcher, with its one cockpit dependency supplied. */
function realHandler(reportCockpitPageRect: unknown) {
  const file = path.join(process.cwd(), "src/background/index.ts"), source = fs.readFileSync(file, "utf8")
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const fn = tree.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === "handleRuntimeMessage")
  if (!fn) throw Error("handleRuntimeMessage is missing from the background")
  const js = ts.transpileModule(fn.getText(tree) + "\nreturn handleRuntimeMessage", {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  return new Function("deps", "const { chrome, reportCockpitPageRect } = deps\n" + js)({ chrome: (globalThis as unknown as { chrome: unknown }).chrome, reportCockpitPageRect }) as
    (message: unknown, sendResponse: (r?: unknown) => void, sender?: unknown) => boolean
}

/** Sends one message and returns the answer, whenever the dispatcher gives it. */
async function ask(handler: ReturnType<typeof realHandler>, message: unknown, sender?: unknown): Promise<unknown> {
  let answer: unknown = undefined
  let answered = false
  handler(message, (r?: unknown) => { answer = r; answered = true }, sender)
  for (let i = 0; i < 50 && !answered; i++) await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(answered, true, "the dispatcher must answer")
  return answer
}

test("#723 the background takes the rect only from the cockpit page, in the window it owns", async () => {
  const chrome = stubChrome()
  const mod = await import("../src/background/cockpit-window")
  mod._resetCockpitWindowStateForTests()
  const frames: unknown[] = []
  mod.setCockpitRectSink(frame => frames.push(frame))
  const handler = realHandler(mod.reportCockpitPageRect)
  assert.equal(await mod.openOrFocusCockpit(), 7)
  await settle()
  const opened = { ...chrome.reads }

  assert.deepEqual(await ask(handler, report(10, 20), page()), { ok: true })
  const kept = placed(10, 20)
  assert.deepEqual(frames, [kept])

  const strangers: Array<[string, unknown]> = [
    ["no sender at all", undefined],
    ["a content script", { id: "test", url: "https://example.invalid/", tab: { id: 9, windowId: 7 } }],
    ["a content script whose address ends like the cockpit", { id: "test", url: "https://example.invalid/tabs/cockpit.html", tab: { id: 9, windowId: 7 } }],
    ["another page of this extension", { id: "test", url: BASE + "sidepanel.html" }],
    ["another extension at the cockpit address", { id: "other", url: COCKPIT, tab: { id: 73, windowId: 7 } }],
    ["the cockpit address in a tab of another window", { id: "test", url: COCKPIT, tab: { id: 74, windowId: 8 } }],
    ["the cockpit address with no tab", { id: "test", url: COCKPIT }],
    ["the cockpit address in a tab whose id is not a number", { id: "test", url: COCKPIT, tab: { id: "73", windowId: 7 } }],
  ]
  for (const [who, sender] of strangers) {
    assert.deepEqual(await ask(handler, report(900, 900), sender), { ok: false }, `${who}: refused`)
    assert.deepEqual(frames, [kept], `${who}: nothing is registered, the last good rect stands`)
  }
  assert.deepEqual(chrome.reads, opened, "neither an accepted nor a refused report looks at a window or at storage while the owner is known")

  // The page itself goes on registering.
  assert.deepEqual(await ask(handler, report(300, 400), page()), { ok: true })
  assert.deepEqual(frames, [kept, placed(300, 400)])
  // Registration never changes visibility: no hidden or minimized window update.
  assert.deepEqual(chrome.updates, [])
  mod._resetCockpitWindowStateForTests()
})

test("#723 a stranger's report never makes a restarted worker take the window back; the page's report does", async () => {
  // The cockpit was opened by an earlier worker lifetime: the window is still
  // there, the new worker holds nothing.
  const chrome = stubChrome({ open: [{ id: 7 }], stored: 7 })
  const mod = await import("../src/background/cockpit-window")
  mod._resetCockpitWindowStateForTests()
  const frames: unknown[] = []
  mod.setCockpitRectSink(frame => frames.push(frame))
  const handler = realHandler(mod.reportCockpitPageRect)
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null })

  assert.deepEqual(await ask(handler, report(900, 900), { id: "test", url: "https://example.invalid/", tab: { id: 9, windowId: 7 } }), { ok: false })
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null }, "a stranger's report must not make the worker adopt a window")
  assert.equal(chrome.reads.windows, 0, "the sender is judged before any window is read")
  assert.equal(chrome.reads.storage, 0)
  assert.deepEqual(frames, [])

  assert.deepEqual(await ask(handler, report(10, 20), page()), { ok: true })
  assert.deepEqual(mod.cockpitStatus(), { open: true, windowId: 7 })
  assert.deepEqual(frames, [placed(10, 20)])
  // A window taken back this way is listened to: closing it by hand clears the rect.
  chrome.fireRemoved(7)
  await settle()
  assert.deepEqual(mod.cockpitStatus(), { open: false, windowId: null })
  assert.deepEqual(frames.at(-1), { type: "companion.ui.rect", surface: "cockpit", hidden: true })
  assert.deepEqual(chrome.updates, [], "nothing was focused for that")
  mod._resetCockpitWindowStateForTests()
})
