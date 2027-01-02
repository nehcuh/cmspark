import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { TaskWindows } from "../src/background/task-windows"
import { TabQueue } from "../src/background/tab-queue"
import { workspaceSenderAllowed } from "../src/background/workspace-sender"

const url = "https://owned.example.test/page?q=unshared#private"
const threadId = "owned"
const message = { threadId, clientMessageId: "draft", message: "fill one field", backgroundUrl: url }
const execution = "9242887a-4bcd-4ce9-a74a-42f2113b8af2"
const original = Object.getOwnPropertyDescriptor(globalThis, "chrome")

function harness(t: TestContext) {
  const handlers = new Map<string, Function>()
  const hooks = (keys: string[]) => Object.fromEntries(keys.map(k => [k, {
    addListener: (fn: Function) => handlers.set(k, fn),
  }]))
  const event = (k: string, ...args: any[]) => handlers.get(k)!(...args)
  const sent: any[] = [], notices: any[] = [], creations: any[] = [], focus: any[] = [], actions: any[] = []
  const revocations: any[] = []
  const sw = new TaskWindows()
  const tab = { id: 27, windowId: 91, active: true, pinned: false, url, status: "complete", incognito: false }
  const win = { id: 91, focused: false, type: "normal", tabs: [tab], incognito: false }
  const state = {
    active: true, supported: true, doc: "doc-1", manual: false, duplicate: false, senderId: "extension",
    atAction: () => {}, afterPermission: () => {}, beforeCreate: () => {}, beforeLookup: () => {},
  }
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    extension: { inIncognitoContext: false },
    runtime: { id: "extension", sendMessage: async (m: any) => { notices.push(m) } },
    tabs: {
      ...hooks(["onActivated", "onRemoved", "onDetached", "onReplaced", "onAttached", "onCreated", "onUpdated"]),
      sendMessage: async (id: number, m: any, opts: any) => { revocations.push({ id, ...m, ...opts }) },
    },
    windows: {
      ...hooks(["onFocusChanged"]),
      async create(opts: object) { creations.push(opts); state.beforeCreate(); return win },
      async get(id: number) { assert.equal(id, win.id); state.beforeLookup(); return win },
      async update(id: number, params: object) { focus.push([id, params]) },
    },
    scripting: { async executeScript({ target, world, args }: any) {
      assert.equal(target.tabId, tab.id)
      assert.equal(world, "ISOLATED")
      const [href, action, grant] = args
      assert.equal(href, url)
      if (target.documentIds) assert.deepEqual(target.documentIds, ["doc-1"])
      else assert.deepEqual(target.frameIds, [0])
      if (action.name !== "check") {
        state.atAction()
        const sender = { id: state.senderId, frameId: 0, documentId: state.doc, url, tab } as chrome.runtime.MessageSender
        assert.equal(await sw.beforeAction("random", sender), false)
        assert.equal(await sw.beforeAction(grant, { ...sender, frameId: 7 }), false)
        assert.equal(await sw.beforeAction(grant, { ...sender, documentId: "expired" }), false)
        assert.equal(await sw.beforeAction(grant, { ...sender, url: "https://other.test" }), false)
        if (await sw.beforeAction(grant, sender)) {
          assert.equal(await sw.beforeAction(grant, sender), false)
          state.afterPermission()
          const revoked = revocations.some(r => r.type === "task.window.revoke" && r.id === tab.id &&
            r.grant === grant && r.documentId === sender.documentId)
          if (!revoked) actions.push(action)
        } else state.manual = true
      }
      const row = { result: { status: state.manual ? "manual" : "ok" }, frameId: 0, documentId: state.doc }
      return state.duplicate ? [row, row] : [row]
    } },
  } })
  sw.listen()
  t.after(() => {
    sw.disconnect()
    if (original) Object.defineProperty(globalThis, "chrome", original)
    else Reflect.deleteProperty(globalThis, "chrome")
  })
  const peer = {
    supportsTaskWindows: () => state.supported,
    desktopBrowserConnectionCurrent: () => () => state.active,
    send: (frame: object) => { sent.push(frame); return state.active },
  }
  const queue = new TabQueue()
  let serial = 0
  const frame = (name: string, args: object) => ({
    tool_name: name, tool_call_id: "op-" + (++serial),
    params: { ...args, __thread_id: threadId },
    task_context: { thread_id: threadId, execution_id: execution, task_window: sent[0]?.task_window.nonce },
  })
  const run = (f: any) => sw.execute(f, (id, fn) => queue.run(id, fn))
  const open = () => run(frame("create_tab", { url, active: false, keep_open: true }))
  const click = () => frame("click", { tabId: 27, selector: "button" })
  const begin = () => {
    const admission = sw.begin(peer, message)
    assert.equal(admission.ok, true)
    return admission.status!.id
  }
  return { revocations, sw, peer, win, tab, queue, sent, notices, creations, actions, focus, state, event, run, open, click, begin, frame }
}

test("the one-use task requires an ordinary paired panel and never forwards page context or a UI nonce", t => {
  const f = harness(t)
  for (const target of ["file:///tmp/private", "data:text/plain,a", "chrome://version", "javascript:void(0)",
      "https://name:pass@example.org/", "", "https://example.org/" + "a".repeat(4100)]) {
    assert.equal(f.sw.begin(f.peer, { ...message, backgroundUrl: target }).ok, false)
  }
  for (const extra of [{ steer: true }, { enqueue: true }, { skillIds: ["browse"] }, { files: [{}] },
      { context_refs: ["ref"] }, { threadId: "" }, { message: " " }])
    assert.equal(f.sw.begin(f.peer, { ...message, ...extra }).ok, false)
  f.state.supported = false
  assert.equal(f.sw.begin(f.peer, message).ok, false)
  f.state.supported = true
  assert.equal(f.sent.length, 0)
  const id = f.begin()
  const request = f.sent[0]
  assert.deepEqual(request, {
    type: "chat.create", thread_id: threadId, clientMessageId: "draft", message: "fill one field",
    task_window: { nonce: request.task_window.nonce, url },
    chat_context: { include_page: false, automatic_knowledge: false, skill_ids: [] },
  })
  assert.ok(id !== request.task_window.nonce)
  assert.equal(f.sw.begin(f.peer, { ...message, threadId: "other" }).ok, false)
  assert.equal(JSON.stringify(f.notices).includes(request.task_window.nonce), false)
  assert.doesNotMatch(JSON.stringify(f.notices), /private|unshared/)
  assert.equal(f.sw.stop(threadId, "foreign"), false)
  assert.equal(f.sw.stop(threadId, id), true)
  assert.deepEqual(f.sent[1], { type: "chat.abort", thread_id: threadId, task_window_nonce: request.task_window.nonce })
  f.begin()
  f.sw.finish(threadId, request.task_window.nonce, true)
  assert.equal(f.sw.stop(threadId, id), false)
  assert.equal(f.sw.status(threadId)?.phase, "waiting")
})

test("only the scoped page can redeem one action, and only explicit reveal may focus its window", async t => {
  const f = harness(t), id = f.begin()
  assert.equal((await f.open()).success, true)
  assert.deepEqual(f.creations, [{ url, focused: false, type: "normal" }])
  assert.equal((await f.open()).success, false)
  f.event("onFocusChanged", 14)
  f.event("onActivated", { windowId: 14, tabId: 61 })
  assert.ok(f.sw.handles({ params: { tabId: 27 } }))
  assert.ok(f.sw.handles({ params: { __thread_id: threadId } }))
  assert.equal(f.sw.handles({ params: { tabId: 61 } }), false)
  const call = f.click()
  assert.equal((await f.run(call)).success, true)
  assert.equal((await f.run(call)).success, false)
  assert.equal(f.actions.length, 1)
  assert.deepEqual(f.focus, [])
  assert.equal(await f.sw.reveal(threadId, "foreign"), false)
  assert.ok(await f.sw.reveal(threadId, id))
  assert.deepEqual(f.focus, [[91, { focused: true }]])
  assert.deepEqual(f.revocations, [], "completed grants must be forgotten")
  assert.equal(f.sent.at(-1).type, "chat.abort")
  assert.equal((await f.run(f.click())).success, false)
  assert.equal(f.actions.length, 1)
})

test("model requests cannot redirect a window, broaden a command, inject script or use a lost owner", async t => {
  const f = harness(t)
  f.begin()
  for (const extra of [{ url: url + "x" }, { active: true }, { keep_open: false }, { tabId: 27 }])
    assert.equal((await f.run(f.frame("create_tab", { url, active: false, keep_open: true, ...extra }))).success, false)
  assert.equal(f.creations.length, 0)
  assert.equal((await f.open()).success, true)
  for (const fields of [{ thread_id: "else" }, { task_window: "" }, { task_window: undefined },
      { execution_id: "b2a4b020-3d6d-4c6c-861e-6cca92215777" }]) {
    const c = f.click()
    assert.equal((await f.run({ ...c, task_context: { ...c.task_context, ...fields } })).success, false)
  }
  for (const params of [{ tabId: 41 }, { tabId: "27" }, { snapshot_id: "foreign" }, { selector: "x", text: "same" },
    { selector: "" }, { __thread_id: "different" }, { code: "0" }, { __enterprise_guard: true }]) {
    const c = f.click()
    assert.equal((await f.run({ ...c, params: { ...c.params, ...params } })).success, false)
  }
  for (const name of ["evaluate", "navigate", "list_tabs", "host_computer", "screenshot", "close_tab", "constructor"])
    assert.equal((await f.run({ ...f.click(), tool_name: name })).success, false)
  assert.equal((await f.run({ ...f.click(), locator_scope: {} })).success, false)
  f.sw.finish(threadId, f.sent[0].task_window.nonce, true)
  assert.equal(f.sw.status(threadId)?.phase, "finished")
  assert.equal((await f.run(f.click())).success, false)
  assert.equal(f.actions.length, 0)
  assert.equal(f.sent.length, 1)
  assert.equal(f.focus.length, 0)
})

for (const loss of ["stop", "focus", "detach", "disconnect", "policy"]) {
  test("a granted action still in transit is revoked in the original document on " + loss, async t => {
    const f = harness(t), id = f.begin()
    assert.ok((await f.open()).success)
    f.state.afterPermission = () => {
      if (loss === "stop") f.sw.stop(threadId, id)
      if (loss === "focus") f.event("onFocusChanged", f.win.id)
      if (loss === "detach") f.event("onDetached", f.tab.id)
      if (loss === "disconnect") f.sw.disconnect()
      if (loss === "policy") f.sw.finish(threadId, f.sent[0].task_window.nonce, false)
    }
    assert.equal((await f.run(f.click())).success, false)
    assert.deepEqual(f.actions, [])
    assert.equal(f.revocations.length, 1)
    const grant = f.revocations[0].grant
    assert.ok(grant)
    assert.ok(!JSON.stringify(f.notices).includes(grant))
    assert.deepEqual(f.revocations[0], { id: 27, type: "task.window.revoke", grant, documentId: "doc-1" })
    assert.deepEqual(f.focus, [])
  })
}

for (const loss of ["stopped", "policy", "adopted", "other tab", "detached", "pinned", "new window", "navigation",
  "replaced", "login", "lost socket", "different document", "wrong sender", "duplicate injection", "disconnect"]) {
  test("authority is checked after queued work and at mutation — " + loss, async t => {
    const f = harness(t), id = f.begin()
    assert.equal((await f.open()).success, true)
    let done!: () => void
    const blocker = new Promise<void>(resolve => { done = resolve })
    const hold = f.queue.run(27, () => blocker)
    const waiting = f.run(f.click())
    if (loss === "stopped") f.sw.stop(threadId, id)
    if (loss === "policy") f.sw.finish(threadId, f.sent[0].task_window.nonce, false)
    if (loss === "adopted") f.event("onFocusChanged", f.win.id)
    if (loss === "other tab") f.event("onActivated", { windowId: 91, tabId: 99 })
    if (loss === "detached") f.event("onDetached", 27)
    if (loss === "pinned") f.event("onUpdated", 27, { pinned: true })
    if (loss === "new window") f.event("onCreated", { openerTabId: 27, windowId: 11 })
    if (loss === "navigation") f.event("onUpdated", 27, { status: "loading" })
    if (loss === "replaced") f.event("onReplaced", 28, 27)
    if (loss === "login") f.state.manual = true
    if (loss === "lost socket") f.state.active = false
    if (loss === "different document") f.state.doc = "doc-2"
    if (loss === "wrong sender") f.state.senderId = "else"
    if (loss === "duplicate injection") f.state.duplicate = true
    if (loss === "disconnect") f.sw.disconnect()
    done()
    await hold
    assert.equal((await waiting).success, false)
    assert.deepEqual(f.actions, [])
    assert.deepEqual(f.focus, [])
    if (["detached", "other tab", "pinned", "replaced"].includes(loss)) assert.equal(await f.sw.reveal(threadId, id), false)
  })
}

for (const loss of ["focus", "disconnect", "more tabs", "renavigation"]) {
  test("between checking a document and redeeming its grant — " + loss, async t => {
    const f = harness(t)
    f.begin()
    assert.ok((await f.open()).success)
    f.state.atAction = () => {
      if (loss === "focus") f.win.focused = true
      if (loss === "disconnect") f.sw.disconnect()
      if (loss === "more tabs") f.win.tabs.push({ ...f.tab, id: 47 })
      if (loss === "renavigation") f.tab.url += "/moved"
    }
    assert.equal((await f.run(f.click())).success, false)
    assert.equal(f.actions.length, 0)
  })
}

test("adoption before create resolves, late replies and ordinary web senders are refused", async t => {
  const f = harness(t)
  f.begin()
  f.state.beforeCreate = () => f.event("onFocusChanged", f.win.id)
  assert.equal((await f.open()).success, false)
  assert.equal(f.sw.status(threadId)?.phase, "failed")
  assert.equal((await f.run(f.click())).success, false)
  for (const url of ["https://owned.example.test/", "chrome-extension://ext/other.html",
    "chrome-extension://else/sidepanel.html"]) assert.equal(workspaceSenderAllowed({ id: "ext", url, frameId: 0 }, "ext"), false)
  assert.equal(workspaceSenderAllowed({ id: "ext", url: "chrome-extension://ext/sidepanel.html", frameId: 0 }, "ext"), true)
})
