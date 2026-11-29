import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import { QUICK_CHAT_COMPOSER_JS } from "../src/summoner/quick-chat-composer"

class Control {
  value = ""
  textContent = ""
  title = ""
  hidden = false
  disabled = false
  files: Array<{ name: string }> | null = null
  private listeners = new Map<string, () => void>()
  addEventListener(type: string, listener: () => void) { this.listeners.set(type, listener) }
  fire(type: string) { this.listeners.get(type)?.() }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

const settle = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }

function fixture(apiImpl?: (path: string, body: any) => Promise<any>) {
  const controls = {
    text: new Control(), files: new Control(), sendGo: new Control(), fileSummary: new Control(),
    fileNames: new Control(), clearFiles: new Control(), status: new Control(),
  }
  const requests: Array<{ path: string; body: any }> = []
  const statuses: string[] = []
  const timers = new Map<number, { fn: () => void; delay: number }>()
  let timerId = 0
  const context = vm.createContext({
    crypto: { randomUUID: () => "8cff4381-2161-4823-a860-122fd5ba3e2c" },
    threadId: "", busy: false,
    $: (id: string) => controls[id as keyof typeof controls],
    setStatus: (text: string) => { controls.status.textContent = text; statuses.push(text) },
    statusFromEvent: (event: any) => event?.error || "出错了",
    ensureThread: async () => "t1",
    filesToPayload: async () => [],
    api: async (path: string, options: any) => {
      const body = options?.body ? JSON.parse(options.body) : undefined
      requests.push({ path, body })
      if (apiImpl) return apiImpl(path, body)
      if (path === "/api/lease") return { type: "composer.lease" }
      if (path === "/api/chat") return { type: "accepted" }
      throw new Error(`unexpected path: ${path}`)
    },
    setTimeout: (fn: () => void, delay: number) => {
      const id = ++timerId
      timers.set(id, { fn, delay })
      return id
    },
    clearTimeout: (id: number) => { timers.delete(id) },
    Promise,
  })
  vm.runInContext(QUICK_CHAT_COMPOSER_JS, context)
  const composer = context.createQuickChatComposer()
  composer.select("t1")
  context.threadId = "t1"
  return {
    composer, controls, requests, statuses, timers,
    type(text: string) { controls.text.value = text; controls.text.fire("input") },
    fireTimer(delay: number) {
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay)
      if (!entry) return false
      timers.delete(entry[0])
      entry[1].fn()
      return true
    },
  }
}

test("a lease hang times out with the draft intact and its late reply cannot send", async () => {
  const lease = deferred<any>()
  const f = fixture(path => path === "/api/lease" ? lease.promise : Promise.resolve({ type: "accepted" }))
  f.type("不要丢掉的草稿")
  const submitting = f.composer.submit("create")
  await settle()
  assert.equal(f.controls.sendGo.disabled, true)
  assert.deepEqual(f.requests.map(r => r.path), ["/api/lease"])
  assert.equal(f.fireTimer(30000), true)
  assert.equal(f.controls.text.value, "不要丢掉的草稿")
  assert.equal(f.controls.sendGo.disabled, false, "timeout must unblock retry")
  assert.match(f.controls.status.textContent, /尚未收到回执/)

  lease.resolve({ type: "composer.lease" })
  await submitting
  assert.deepEqual(f.requests.map(r => r.path), ["/api/lease"], "timed-out submission must not continue to chat")
})

test("a matching chat.user receipt clears the draft and all receipt timers", async () => {
  const f = fixture()
  f.type("正常发送")
  await f.composer.submit("create")
  assert.equal(f.controls.status.textContent, "等待接收…")
  assert.equal(f.timers.size, 1)
  const submission = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  assert.equal(submission, "quick-8cff4381-2161-4823-a860-122fd5ba3e2c")
  assert.equal(f.composer.receive({ type: "chat.user", thread_id: "t1", client_message_id: submission }), true)
  assert.equal(f.controls.text.value, "")
  assert.equal(f.controls.status.textContent, "已发送")
  assert.equal(f.timers.size, 0)
  assert.equal(f.controls.sendGo.disabled, true)
})

test("a post-accept timeout keeps text for an explicit, non-automatic retry", async () => {
  const f = fixture()
  f.type("稍后重试")
  await f.composer.submit("create")
  assert.equal(f.fireTimer(30000), true)
  assert.equal(f.controls.text.value, "稍后重试")
  assert.equal(f.controls.sendGo.disabled, false)
  const submission = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  assert.equal(f.composer.receive({ type: "chat.user", thread_id: "t1", client_message_id: submission }), false)
  assert.equal(f.controls.text.value, "稍后重试", "late receipt must not erase a draft after timeout")
})
