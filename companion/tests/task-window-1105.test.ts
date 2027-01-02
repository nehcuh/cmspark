import test, { after, type TestContext } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import type { SessionCallbacks } from "../src/message-router"
import type { ThreadManager } from "../src/threads/thread-manager"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-task-window-"))
process.env.CMSPARK_DATA_DIR = process.env.HOME = root
after(() => fs.rmSync(root, { recursive: true, force: true }))

const { hasTaskWindow, taskWindowAvailable, TaskWindowTurn, stopTaskWindow, taskWindowReceipt, TASK_WINDOW_ERROR } =
  require("../src/llm/task-window") as typeof import("../src/llm/task-window")

const url = "https://site.example.test/form?key=unshared#private"
const request = (id: string) => ({
  type: "chat.create", thread_id: id, clientMessageId: randomUUID(), message: "填表",
  task_window: { nonce: randomUUID(), url },
  chat_context: { include_page: false, automatic_knowledge: false, skill_ids: [] },
})

function fixture() {
  const id = randomUUID(), exec = randomUUID(), peer = {}, req = request(id)
  const state = { session: true, ws: true, owner: true, denied: "", exists: true }
  const row: any = { id, created_at: new Date().toISOString(), last_run_execution_id: exec }
  const tm = {
    observeThreadAccess: () => () => {},
    get: (key: string) => key === id && state.exists ? row : undefined,
    isToolAllowed: (key: string, name: string) => key === id && name !== state.denied,
  } as unknown as ThreadManager
  const sent: any[] = []
  const session = { originWs: peer, desktopPanelPeer: peer, surface: "panel",
    sendToExtension: (frame: any) => sent.push(frame), requestConfirmation: async () => false,
    appsOwnerCurrent: () => state.ws, isCurrentSession: () => state.session,
  } as unknown as SessionCallbacks
  const controller = new AbortController()
  const create = (t: TestContext) => {
    const turn = new TaskWindowTurn(req.task_window, id, tm, session, controller, () => state.owner)
    t.after(() => turn.finish())
    return turn
  }
  return { id, peer, req, exec, tm, session, state, row, create, sent, controller }
}

test("only a one-use URL and an empty context are accepted over the socket", async () => {
  const { validateWsMessage } = await import("../src/ws/validate")
  const msg = request("a")
  const valid = (patch: object) => validateWsMessage({ ...msg, ...patch }).valid
  assert.equal(valid({}), true)
  for (const patch of [{ type: "chat.regenerate", message_id: "m" }, { type: "chat.abort" }, { task_window: null },
    { message: "" }, { thread_id: " " }, { clientMessageId: "" }, { chat_context: undefined },
    { hostname: "visible.test" }, { context_tab_id: 0 }, { enqueue: false }, { steer: false },
    { context_refs: [] }, { llm_override: {} }, { skill_ids: [] }, { attachments: [] }, { files: [] },
    { task_context: {} }, { task_window_nonce: msg.task_window.nonce }, { task_window: { ...msg.task_window, nonce: "abc" } },
    { task_window: { ...msg.task_window, tabId: 42 } }]) assert.equal(valid(patch), false, JSON.stringify(patch))
  for (const patch of [{ include_page: true }, { automatic_knowledge: true }, { knowledge_ids: [] },
    { skill_ids: ["browse"] }, { skill_ids: undefined }, { tabId: 10 }]) {
    assert.equal(valid({ chat_context: { ...msg.chat_context, ...patch } }), false)
  }
  for (const address of ["https://name@example.org/", "chrome-extension://abc/", "not a URL",
    "data:text/plain,hello", "file:///tmp", "https://example.org/" + "q".repeat(4096)]) {
    assert.equal(valid({ task_window: { ...msg.task_window, url: address } }), false)
  }
  const stop = { type: "chat.abort", thread_id: "a", task_window_nonce: msg.task_window.nonce }
  assert.ok(validateWsMessage(stop).valid)
  assert.equal(validateWsMessage({ ...stop, task_window_nonce: "" }).valid, false)
  assert.equal(validateWsMessage({ ...stop, type: "chat.steer", message: "go" }).valid, false)
  assert.equal(validateWsMessage({ type: "chat.create", thread_id: "ordinary", message: "hello" }).valid, true)
})

test("an ordinary thread needs both tab permissions and the authenticated paired panel", () => {
  const f = fixture()
  const allowed = (patch = {}) => taskWindowAvailable(f.id, f.tm, { ...f.session, ...patch })
  assert.equal(allowed(), true)
  for (const patch of [{ originWs: {} }, { desktopPanelPeer: undefined }, { requestConfirmation: undefined },
    { surface: "tray" }, { surface: "summoner" }, { nativeDialog: {} }, { appsOwnerCurrent: () => false },
    { isCurrentSession: undefined }]) assert.equal(allowed(patch), false)
  for (const name of ["get_page_text", "create_tab"]) {
    f.state.denied = name
    assert.equal(allowed(), false)
  }
  f.state.denied = ""
  for (const patch of [{ agent_role: "worker" }, { agent_role: "orchestrator" }, { loop_state: {} }, { paused: true },
    { parent_thread_id: "x" }, { execution_policy: "plan_readonly" }, { worker_released_at: "x" }, { trashed_at: 123 }, { archived_at: "x" }]) {
    Object.assign(f.row, patch)
    assert.equal(allowed(), false, JSON.stringify(patch))
    delete f.row[Object.keys(patch)[0]]
  }
  assert.equal(allowed(), true)
})

const created = () => ({ success: true, data: { id: 28, url, background: true } })

test("the tab comes from a validated preflight, never from the model", async t => {
  const f = fixture(), turn = f.create(t)
  assert.equal(taskWindowAvailable(f.id, f.tm, f.session), false)
  assert.equal(turn.target("click", { tabId: 28, selector: ".a" }), null)
  const permit = (name: string, args: object) => turn.permits(f.peer, f.id, f.exec, name, args)
  const prompt = await turn.open(f.exec, async (_call, name, args, signal, opts) => {
    assert.equal(opts?.taskWindow, turn)
    assert.equal(name, "create_tab")
    assert.deepEqual(args, { url, keep_open: true, active: false, __thread_id: f.id })
    assert.equal(signal, f.controller.signal)
    assert.ok(permit(name, args))
    for (const patch of [{ url: url + "y" }, { active: true }, { keep_open: false }, { tabId: 1 }])
      assert.equal(permit(name, { ...args, ...patch }), false)
    return created()
  })
  assert.doesNotMatch(prompt, /tabId=28/)
  const { getToolDefinitions } = await import("../src/bridge/tool-definitions")
  const catalog = getToolDefinitions(os.platform())
  const snapshot = JSON.stringify(catalog)
  const projected = turn.definitions(catalog)
  assert.deepEqual(projected.map(t => t.function.name).sort(), ["click", "get_element_info", "get_page_text",
    "run_progress_propose", "select_option", "type", "wait_for"])
  assert.equal(JSON.stringify(catalog), snapshot)
  assert.doesNotMatch(JSON.stringify(projected), /"tabId"|"snapshot_id"|"element_id"|"network_idle"/)
  assert.deepEqual(projected.find(t => t.function.name === "wait_for")?.function.parameters.required, ["selector"])
  assert.doesNotMatch(prompt + JSON.stringify(f.sent), /unshared|private/)
  assert.equal(permit("create_tab", { url, keep_open: true, active: false }), false)
  await assert.rejects(turn.open(f.exec, async () => created()), { message: TASK_WINDOW_ERROR })
  for (const name of ["get_element_info", "click", "type", "select_option", "wait_for"]) {
    assert.deepEqual(turn.target(name, { selector: ".a" }), { selector: ".a", tabId: 28 })
    for (const patch of [{ tabId: 29 }, { tabId: "28" }, { __thread_id: f.id }, { task_window: turn.nonce },
      { text: "two locators" }, { frameId: 0 }, { snapshot_id: "guess" }, { code: "1" }]) {
      assert.equal(turn.target(name, { selector: ".a", ...patch }), null)
    }
  }
  const progress = { items: [{ text: "读页面" }] }
  assert.deepEqual(turn.target("run_progress_propose", progress), progress)
  assert.equal(turn.target("run_progress_propose", { ...progress, tabId: 28 }), null)
  assert.deepEqual(turn.target("get_page_text", {}), { tabId: 28 })
  for (const name of ["list_tabs", "create_tab", "close_tab", "evaluate", "mcp_list_resources", "screenshot",
    "press_key", "host_computer", "navigate", "use_skill", "new_worker", "constructor"]) {
    assert.equal(turn.offered(name), false)
    assert.equal(turn.target(name, {}), null)
    assert.equal(permit(name, { tabId: 28 }), false)
  }
  assert.equal(turn.permits({}, f.id, f.exec, "click", { tabId: 28 }), false)
  assert.equal(turn.permits(f.peer, "other", f.exec, "click", { tabId: 28 }), false)
  assert.equal(turn.permits(f.peer, f.id, "other", "click", { tabId: 28 }), false)
  assert.equal(permit("click", { tabId: 11 }), false)
  assert.equal(permit("click", { tabId: 28 }), true)
  f.state.denied = "click"
  assert.equal(permit("click", { tabId: 28 }), false)
  turn.finish()
  assert.equal(permit("get_page_text", { tabId: 28 }), false)
  assert.equal(hasTaskWindow(f.id), false)
})

test("failed, redirected or ambiguous create receipts never become the target", async t => {
  for (const patch of [{ id: null }, { id: 0 }, { id: -1 }, { id: "28" }, { id: 1.01 },
    { background: undefined }, { background: false }, { url: url + "b" }, { url: undefined }]) {
    const f = fixture(), turn = f.create(t)
    await assert.rejects(turn.open(f.exec, async () => ({ success: true, data: { ...created().data, ...patch } })))
    assert.equal(f.sent[0].result.success, false)
    assert.equal(turn.target("get_page_text", {}), null)
  }
})

for (const change of ["execution", "owner", "created", "session", "ws", "deleted", "plan", "stopped"]) {
  test("loss during authorization latches after recovery — " + change, async t => {
    const f = fixture(), turn = f.create(t)
    const before = { ...f.row }
    await assert.rejects(turn.open(f.exec, async () => {
      if (change === "execution") f.row.last_run_execution_id = randomUUID()
      if (change === "owner") f.state.owner = false
      if (change === "created") f.row.created_at += "new"
      if (change === "session") f.state.session = false
      if (change === "ws") f.state.ws = false
      if (change === "deleted") f.state.exists = false
      if (change === "plan") f.row.execution_policy = "plan_readonly"
      if (change === "stopped") f.controller.abort()
      return created()
    }))
    Object.assign(f.state, { ws: true, session: true, owner: true, exists: true })
    Object.assign(f.row, before, { execution_policy: "default" })
    assert.equal(turn.current(), false)
    assert.throws(() => turn.assertCurrent(), { message: TASK_WINDOW_ERROR })
  })
}

test("only the exact owner may stop a turn, a late close cannot remove its successor", async t => {
  const f = fixture(), turn = f.create(t)
  const { handleMessage } = await import("../src/message-router")
  const services = { threadManager: f.tm } as any
  for (const type of ["chat.create", "chat.regenerate", "chat.steer", "file.upload"]) {
    const reply = await handleMessage({ type, thread_id: f.id }, services, f.session)
    assert.equal(reply.type, "error")
    assert.match(reply.error, /后台窗口/)
  }
  const stop = { type: "chat.abort", thread_id: f.id, task_window_nonce: turn.nonce }
  assert.equal(stopTaskWindow(f.id, randomUUID(), f.session), false)
  assert.equal(stopTaskWindow(f.id, turn.nonce), false)
  const other = {} as any
  assert.equal(stopTaskWindow(f.id, turn.nonce, { ...f.session, originWs: other, desktopPanelPeer: other }), false)
  assert.equal(f.controller.signal.aborted, false)
  assert.equal((await handleMessage(stop, services, f.session)).stopped, true)
  assert.equal(f.controller.signal.aborted, true)
  f.req.task_window.nonce = randomUUID()
  const successor = f.create(t)
  turn.finish()
  assert.equal(hasTaskWindow(f.id), true)
  assert.equal(stopTaskWindow(f.id, turn.nonce, f.session), false)
  successor.finish()
  f.state.denied = "create_tab"
  const result = await handleMessage(f.req, services, f.session)
  assert.equal(result.type, "chat.error")
  assert.deepEqual(f.sent.at(-1), { type: "task.window.finished", thread_id: f.id, nonce: successor.nonce, completed: false })
})

test("fork and reload preserve only the prohibition on replay, including the associated assistant row", async () => {
  const { initDataDir } = await import("../src/config")
  await initDataDir()
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { handleMessage } = await import("../src/message-router")
  const tm = new ThreadManager()
  const src = tm.create("source")
  const ordinary = tm.addMessage(src.id, { thread_id: src.id, role: "user", content: "ordinary" })
  const client = randomUUID()
  const user = tm.addMessage(src.id, { thread_id: src.id, role: "user", content: "scoped",
    client_message_id: client, background_window: true })
  const assistant = tm.addMessage(src.id, { thread_id: src.id, role: "assistant", content: "done" })
  for (const cutoff of [ordinary.id, user.id, assistant.id]) {
    const operation = randomUUID()
    const child = tm.fork(src.id, cutoff, "child", operation)
    const fresh = new ThreadManager()
    const replay = fresh.fork(src.id, cutoff, "child", operation)
    assert.equal(replay.replay, true)
    assert.equal(replay.thread.id, child.thread.id)
    assert.equal(replay.messages[0].background_window, undefined)
    if (cutoff === ordinary.id) continue
    assert.equal(replay.messages[1].background_window, true)
    assert.ok(!JSON.stringify(replay.messages).includes(client))
    const again = fresh.fork(child.thread.id, replay.messages.at(-1)!.id)
    assert.equal(again.messages[1].background_window, true)
    for (const message of again.messages.slice(1)) {
      const owner = fixture()
      const result = await handleMessage({ type: "chat.regenerate", thread_id: again.thread.id, message_id: message.id,
        ...(message.role === "user" ? { message: "edit" } : {}) }, { threadManager: fresh } as any, owner.session)
      assert.equal(result.type, "chat.error")
      assert.match(result.error, /重新选择目标网页/)
      assert.deepEqual(owner.sent, [])
    }
    assert.deepEqual(fresh.getMessages(again.thread.id), again.messages)
  }
})

for (const loss of ["plan", "tools", "execution", "paused", "trash", "archive", "removed", "abort", "site"]) {
  test("notify the original worker synchronously while an action is outstanding — " + loss, async t => {
    const { initDataDir, getConfig, configEvents, CONFIG_CHANGE_EVENT } = await import("../src/config")
    await initDataDir()
    const { ThreadManager } = await import("../src/threads/thread-manager")
    const tm = new ThreadManager(), id = tm.create("active").id, other = tm.create("other").id
    const f = fixture(), req = request(id)
    tm.update(id, { last_run_execution_id: f.exec })
    const listeners = configEvents.listenerCount(CONFIG_CHANGE_EVENT)
    const receipt = taskWindowReceipt(id, req.task_window.nonce, f.session)
    const turn = new TaskWindowTurn(req.task_window, id, tm, f.session, f.controller, () => true, receipt.close)
    t.after(() => turn.finish())
    await turn.open(f.exec, async () => created())
    const permitsClick = () => turn.permits(f.peer, id, f.exec, "click", { tabId: 28 })
    assert.equal(permitsClick(), true)
    const notices = () => f.sent.filter(m => m.type === "task.window.finished")
    tm.update(other, { execution_policy: "plan_readonly" })
    tm.update(id, { alias: "keep going" })
    configEvents.emit(CONFIG_CHANGE_EVENT, { ...getConfig(), history_retention_days: 1 })
    assert.equal(permitsClick(), true)
    assert.deepEqual(notices(), [])
    if (loss === "plan") tm.update(id, { execution_policy: "plan_readonly" })
    if (loss === "tools") tm.update(id, { tool_whitelist: ["create_tab", "get_page_text"] })
    if (loss === "execution") tm.update(id, { last_run_execution_id: randomUUID() })
    if (loss === "paused") tm.update(id, { paused: true })
    if (loss === "trash") tm.trash(id)
    if (loss === "archive") tm.setDesktopArchive(id, tm.desktopArchiveSnapshot().find(row => row.id === id)!, true)
    if (loss === "removed") tm.delete(id)
    if (loss === "abort") f.controller.abort()
    if (loss === "site") configEvents.emit(CONFIG_CHANGE_EVENT, { ...getConfig(), trusted_domains: ["new.example.test"] })
    // Before any second permits() call, model result, timeout or queue drain.
    const revoked = { type: "task.window.finished", thread_id: id, nonce: req.task_window.nonce, completed: false }
    assert.deepEqual(notices(), [revoked])
    if (loss === "plan" || loss === "tools") tm.update(id, { execution_policy: "default", tool_whitelist: null })
    assert.equal(permitsClick(), false)
    assert.equal(taskWindowAvailable(id, tm, f.session), false)
    turn.finish()
    receipt.close(true)
    assert.deepEqual(notices(), [revoked])
    assert.equal(configEvents.listenerCount(CONFIG_CHANGE_EVENT), listeners)
  })
}

for (const mode of ["plan", "tools", "site", "grant-other", "grant-parent", "remember", "remember-pattern"]) {
  test("only a live URL confirmation can remember its site — " + mode, async t => {
    const { initDataDir, getConfig, configEvents, CONFIG_CHANGE_EVENT } = await import("../src/config")
    await initDataDir()
    const { ThreadManager } = await import("../src/threads/thread-manager")
    const { SecurityConfirmationManager } = await import("../src/security-confirmation")
    const { handleSecurityConfirmationResponse } = await import("../src/security/confirm-response")
    const tm = new ThreadManager(), id = tm.create("site prompt").id, f = fixture()
    tm.update(id, { last_run_execution_id: f.exec })
    const turn = new TaskWindowTurn(request(id).task_window, id, tm, f.session, f.controller, () => true)
    t.after(() => turn.finish())
    const manager = new SecurityConfirmationManager(3000)
    const originWs = f.peer as import("ws").WebSocket, prompt = randomUUID(), other = randomUUID()
    const host = new URL(url).hostname
    const details = { toolName: "create_tab", code: "", dangerousApis: [], relevantDomains: [host] }
    const unrelated = manager.request(() => {}, details, { originWs }, other)
    const pending = turn.open(f.exec, async (_call, _name, _args, signal) => {
      const answer = await manager.request(m => f.sent.push(m), details, { signal, originWs }, prompt)
      return answer.approved ? created() : { success: false, error: "denied" }
    })
    assert.equal(manager.pendingCount(), 2)
    const initial = getConfig(), original = initial.auto_approved_domains ?? []
    const updateRules = (rules: string[]) => configEvents.emit(CONFIG_CHANGE_EVENT, { ...initial, auto_approved_domains: rules })
    if (mode === "plan") tm.update(id, { execution_policy: "plan_readonly" })
    if (mode === "tools") tm.update(id, { tool_whitelist: ["get_page_text"] })
    if (mode === "site") configEvents.emit(CONFIG_CHANGE_EVENT, { ...initial, trusted_domains: [host] })
    if (mode === "grant-other") updateRules([...original, "elsewhere.test"])
    if (mode === "grant-parent") updateRules([...original, "*.example.test"])
    const valid = mode.startsWith("remember")
    if (!valid) {
      assert.equal(manager.pendingCount(), 1)
      assert.equal(manager.respondFrom(prompt, true, originWs).outcome, "unknown")
      assert.deepEqual(f.sent.at(-1), { type: "security.confirmation.resolved", confirmation_id: prompt, approved: false })
    }
    const domain = mode === "remember-pattern" ? "*.site.example.test" : host
    const saved: string[][] = []
    await handleSecurityConfirmationResponse(originWs, {
      confirmation_id: prompt, approved: true, add_to_whitelist: [domain],
    }, undefined, {
      securityConfirmations: manager, getConfig, getThreadManager: () => tm,
      saveConfig: ({ auto_approved_domains }) => { saved.push(auto_approved_domains); updateRules(auto_approved_domains) },
      rejectPendingForThread: () => 0, hasPendingForTab: () => false, rejectPendingForTab: () => 0,
    })
    assert.equal(manager.pendingCount(), 1)
    assert.equal(manager.respondFrom(other, true, originWs).outcome, "resolved")
    assert.equal((await unrelated).approved, true)
    assert.deepEqual(saved, valid ? [[...original, domain]] : [])
    if (valid) {
      await assert.doesNotReject(pending)
      assert.equal(turn.current(), true)
      updateRules(original)
      assert.equal(turn.current(), false)
    } else {
      await assert.rejects(pending, /无法创建/)
    }
  })
}

test("policy revoked during streaming ends once without a transport retry or a configuration warning", async t => {
  const { initDataDir, getConfig, saveConfig } = await import("../src/config")
  await initDataDir()
  const llm = { ...getConfig().llm, protocol: "openai" as const, api_key: "local-fixture",
    base_url: "http://127.0.0.1:9/v1", model_name: "fixture", context_window: 128000 }
  saveConfig({ llm }, { llmKey: true })
  const { ThreadManager } = await import("../src/threads/thread-manager")
  const { handleMessage } = await import("../src/message-router")
  const { SkillEngine } = await import("../src/skills/skill-engine")
  const threadManager = new ThreadManager()
  const id = threadManager.create("ordinary").id
  const skillEngine = new SkillEngine()
  skillEngine.bindThreadManager(threadManager)
  const services = { threadManager, skillEngine, historyStore: { record: () => 0 } } as any
  const f = fixture()
  const tools: string[] = []
  const session = { ...f.session, panelId: "panel", executeTool: async (_id: string, name: string) => {
    tools.push(name)
    return created()
  } }
  let requests = 0
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    if (!JSON.parse(String(init.body)).stream) return Response.json({ choices: [{ message: { content: "title" } }] })
    requests++
    await handleMessage({ type: "thread.execution_policy.set", thread_id: id, user_gesture: true,
      policy: "plan_readonly" }, services, session)
    assert.deepEqual(f.sent.filter(m => m.type === "task.window.finished").map(m => m.completed), [false])
    const chunk = { choices: [{ index: 0, delta: { content: "late response" }, finish_reason: "stop" }] }
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "Content-Type": "text/event-stream" },
    })
  })
  await handleMessage(request(id), services, session)
  assert.equal(threadManager.get(id)?.execution_policy, "plan_readonly")
  assert.deepEqual(tools, ["create_tab"])
  assert.equal(requests, 1)
  assert.deepEqual(f.sent.filter(m => m.type === "chat.error").map(m => m.error), [TASK_WINDOW_ERROR])
  assert.deepEqual(f.sent.filter(m => m.type === "task.window.finished").map(m => m.completed), [false])
  assert.ok(!JSON.stringify(f.sent).includes("late response"))
})
