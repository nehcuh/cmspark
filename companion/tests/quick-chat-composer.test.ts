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

function fixture(apiImpl?: (path: string, body: any) => Promise<any>, uuids?: string[]) {
  const controls = {
    text: new Control(), files: new Control(), sendGo: new Control(), fileSummary: new Control(),
    fileNames: new Control(), clearFiles: new Control(), status: new Control(),
  }
  const requests: Array<{ path: string; body: any }> = []
  const statuses: string[] = []
  const timers = new Map<number, { fn: () => void; delay: number }>()
  let timerId = 0
  const context = vm.createContext({
    crypto: {
      randomUUID: () => uuids?.length
        ? (uuids.shift() as string)
        : "8cff4381-2161-4823-a860-122fd5ba3e2c",
    },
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

test("a post-accept timeout keeps the draft but a late receipt still settles it", async () => {
  const f = fixture()
  f.type("稍后重试")
  await f.composer.submit("create")
  assert.equal(f.fireTimer(30000), true)
  assert.equal(f.controls.text.value, "稍后重试")
  assert.equal(f.controls.sendGo.disabled, false)
  const submission = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  // The message did land; a late receipt must not leave a resend on offer.
  assert.equal(f.composer.receive({ type: "chat.user", thread_id: "t1", client_message_id: submission }), true)
  assert.equal(f.controls.text.value, "")
  assert.equal(f.controls.status.textContent, "已发送")
  assert.equal(f.controls.sendGo.disabled, true)
})

test("a late receipt for an edited draft keeps the new text", async () => {
  const f = fixture()
  f.type("第一条")
  await f.composer.submit("create")
  assert.equal(f.fireTimer(30000), true)
  f.type("第一条（改过）")
  const submission = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  assert.equal(f.composer.receive({ type: "chat.user", thread_id: "t1", client_message_id: submission }), true)
  assert.equal(f.controls.text.value, "第一条（改过）")
})

test("resending an unconfirmed draft reuses its submission id", async () => {
  const f = fixture()
  f.type("只应有一条")
  await f.composer.submit("create")
  const first = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  assert.equal(f.fireTimer(30000), true)
  await f.composer.submit("create")
  const posts = f.requests.filter(r => r.path === "/api/chat")
  assert.equal(posts.length, 2)
  assert.equal(posts[1].body.submission_id, first, "an unchanged retry must stay the same submission")
})

test("editing an unconfirmed draft mints a new submission id", async () => {
  const f = fixture(undefined, ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"])
  f.type("第一条")
  await f.composer.submit("create")
  const first = f.requests.find(r => r.path === "/api/chat")?.body.submission_id
  assert.equal(f.fireTimer(30000), true)
  f.type("第二条")
  await f.composer.submit("create")
  const posts = f.requests.filter(r => r.path === "/api/chat")
  assert.notEqual(posts[1].body.submission_id, first, "edited text is a new user action")
})

test("frames without a submission id never reach a draft and never throw", async () => {
  const f = fixture()
  f.type("不要被动到的草稿")
  // Meeting / system events share the page handler: an id-less frame, an unknown
  // thread and a null frame must all be inert (an earlier revision threw here and
  // broke every later event in the page).
  assert.equal(f.composer.receive({ type: "meeting.live.delta", thread_id: "t1" }), false)
  assert.equal(f.composer.receive({ type: "run_status", thread_id: "t-other", status: "llm" }), false)
  assert.equal(f.composer.receive({ type: "thread.updated", thread: { id: "t1" } }), false)
  assert.equal(f.composer.receive(null as any), false)
  assert.equal(f.controls.text.value, "不要被动到的草稿")
  assert.equal(f.controls.sendGo.disabled, false)
})

test("a duplicate answer settles the retry without a second send", async () => {
  const f = fixture(path => path === "/api/chat"
    ? Promise.resolve({ type: "accepted", duplicate: true })
    : Promise.resolve({ type: "composer.lease" }))
  f.type("已经送达")
  await f.composer.submit("create")
  assert.equal(f.controls.text.value, "")
  assert.equal(f.controls.status.textContent, "已发送")
  assert.equal(f.controls.sendGo.disabled, true)
  assert.equal(f.timers.size, 0, "a duplicate answer must not arm a receipt timeout")
})

test("an interrupted post stays retryable under the same submission id", async () => {
  const f = fixture(path => path === "/api/chat" ? Promise.reject(new Error("网络中断")) : Promise.resolve({ type: "composer.lease" }))
  f.type("中断的发送")
  await f.composer.submit("create")
  assert.equal(f.controls.text.value, "中断的发送")
  assert.match(f.controls.status.textContent, /网络中断/)
  assert.equal(f.controls.sendGo.disabled, false)
  f.requests.length = 0
  f.composer.receive({ type: "chat.user", thread_id: "t1", client_message_id: "quick-8cff4381-2161-4823-a860-122fd5ba3e2c" })
  assert.equal(f.controls.text.value, "", "the interrupted submission did land, so nothing is left to resend")
})

test("a queued turn that drains settles the composer as 已发送", async () => {
  const f = fixture(undefined, ["quick-11111111-2222-4333-8444-555555555555"])
  f.type("排队这条")
  await f.composer.submit("enqueue")
  await settle()
  const queued = f.requests.find(r => r.path === "/api/chat")
  assert.equal(queued?.body?.mode, "enqueue")
  const submissionId = queued?.body?.submission_id
  assert.ok(submissionId, "the queued send carries its submission id")

  // The server accepted it as a queued turn, not as a delivered message. Online
  // shape: the enqueue frame carries the submission id in `id`.
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: submissionId })
  assert.equal(f.controls.status.textContent, "已排队")
  assert.equal(f.controls.text.value, "", "the queued draft is cleared")

  // The user keeps typing the next question while the queue drains.
  f.type("下一篇草稿")

  // The drain delivers that same submission: one chat.user receipt, same id.
  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m1",
    client_message_id: submissionId, content: "排队这条",
  })
  assert.equal(f.controls.status.textContent, "已发送", "a delivered queued turn must stop saying 已排队")
  assert.equal(f.controls.text.value, "下一篇草稿", "the next draft must survive the late receipt")
  assert.equal(f.requests.filter(r => r.path === "/api/chat").length, 1, "the receipt must not trigger a resend")
})

test("a queued delivery never overwrites a newer pending send", async () => {
  const f = fixture(undefined, [
    "quick-11111111-2222-4333-8444-555555555555",
    "quick-66666666-7777-4888-8999-aaaaaaaaaaaa",
  ])
  f.type("排队这条")
  await f.composer.submit("enqueue")
  await settle()
  const submissionId = f.requests.find(r => r.path === "/api/chat")?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: submissionId })

  // A newer send is already waiting for its own receipt when the queue drains.
  f.type("新的一条")
  await f.composer.submit("create")
  await settle()
  assert.equal(f.controls.status.textContent, "等待接收…")

  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m1",
    client_message_id: submissionId, content: "排队这条",
  })
  assert.equal(f.controls.status.textContent, "等待接收…", "the newer send keeps its own status")
  assert.equal(f.controls.text.value, "新的一条", "the newer draft is untouched")
})

test("a first queued delivery must not hide the turn still queued behind it", async () => {
  const f = fixture(undefined, [
    "quick-11111111-2222-4333-8444-555555555555",
    "quick-66666666-7777-4888-8999-aaaaaaaaaaaa",
  ])

  // Two real Shift+Enter presses while the thread is busy.
  f.type("排队丙一")
  await f.composer.submit("enqueue")
  await settle()
  const first = f.requests.find(r => r.path === "/api/chat")?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: first })
  assert.equal(f.controls.status.textContent, "已排队")

  f.type("排队丙二")
  await f.composer.submit("enqueue")
  await settle()
  const second = f.requests.filter(r => r.path === "/api/chat")[1]?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: second })
  assert.equal(f.controls.status.textContent, "已排队（2 条）", "the second queued turn must be recognisable")

  // The user keeps typing while both are queued.
  f.type("草稿丙九千四十")

  // Only the first queued turn drains: its chat.user names its own id.
  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m1",
    client_message_id: first, content: "排队丙一",
  })
  assert.notEqual(f.controls.status.textContent, "已发送", "a turn is still queued — the status must not claim everything was sent")
  assert.match(f.controls.status.textContent, /仍有 1 条排队中/)
  assert.equal(f.controls.text.value, "草稿丙九千四十", "the new draft survives the first delivery")
  assert.equal(f.requests.filter(r => r.path === "/api/chat").length, 2, "no resend")

  // The second one drains on its own and settles the queue.
  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m2",
    client_message_id: second, content: "排队丙二",
  })
  assert.equal(f.controls.status.textContent, "已发送")
  assert.equal(f.controls.text.value, "草稿丙九千四十", "the new draft survives the last delivery")
})

test("an error for a queued turn stays visible and the rest of the queue still settles", async () => {
  const f = fixture(undefined, [
    "quick-11111111-2222-4333-8444-555555555555",
    "quick-66666666-7777-4888-8999-aaaaaaaaaaaa",
  ])
  f.type("排队戊一")
  await f.composer.submit("enqueue")
  await settle()
  const first = f.requests.find(r => r.path === "/api/chat")?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: first })
  f.type("排队戊二")
  await f.composer.submit("enqueue")
  await settle()
  const second = f.requests.filter(r => r.path === "/api/chat")[1]?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: second })
  f.type("草稿戊九千四十")

  f.composer.receive({
    type: "chat.error", thread_id: "t1", id: first,
    client_message_id: first, error: "500 controlled-fail",
  })
  assert.equal(f.controls.status.textContent, "500 controlled-fail", "a real error must stay visible")
  assert.equal(f.controls.text.value, "草稿戊九千四十")

  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m2",
    client_message_id: second, content: "排队戊二",
  })
  assert.equal(f.controls.status.textContent, "已发送", "the queued turn behind the failure still settles")
})

test("a fresh batch after a completed one starts clean", async () => {
  const f = fixture(undefined, [
    "quick-11111111-2222-4333-8444-555555555555",
    "quick-66666666-7777-4888-8999-aaaaaaaaaaaa",
  ])
  f.type("排队己一")
  await f.composer.submit("enqueue")
  await settle()
  const first = f.requests.find(r => r.path === "/api/chat")?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: first })
  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m1",
    client_message_id: first, content: "排队己一",
  })
  assert.equal(f.controls.status.textContent, "已发送")

  // The next queued turn is a new batch: no stale delivery count.
  f.type("排队己二")
  await f.composer.submit("enqueue")
  await settle()
  const second = f.requests.filter(r => r.path === "/api/chat")[1]?.body?.submission_id
  f.composer.receive({ type: "chat.enqueued", thread_id: "t1", id: second })
  assert.equal(f.controls.status.textContent, "已排队")
  f.composer.receive({
    type: "chat.user", thread_id: "t1", message_id: "m2",
    client_message_id: second, content: "排队己二",
  })
  assert.equal(f.controls.status.textContent, "已发送")
})
