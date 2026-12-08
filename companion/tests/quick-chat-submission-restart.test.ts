/**
 * Regression tests for one user action writing at most one message across a
 * Companion restart (#1031, measured on 520ace69 in an exclusive Linux session:
 * the receipt was blocked, only the temporary Companion was restarted, and one
 * manual retry of the same draft under the same submission id wrote a second
 * user turn).
 *
 * Covered breakpoints:
 *  - restart: the claim must live in the persisted transcript, not only in the
 *    process table; the retry settles on the row it already wrote.
 *  - a different submission id is a new action even with identical text.
 *  - rows written before the field existed never match (old threads keep working).
 *  - a turn that never wrote its row gives the id back, so the retry runs.
 *  - a same-id send arriving while the first turn is in flight writes one row and
 *    never settles from an unrelated row.
 *  - an enqueued submission is claimed only when it enters the run slot.
 */
import test, { after, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { createRequire } from "node:module"

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-submission-restart-"))
process.env.HOME = tempHome
process.env.CMSPARK_DATA_DIR = path.join(tempHome, ".cmspark-agent")
delete process.env.DEEPSEEK_API_KEY

let handleMessage: typeof import("../src/message-router").handleMessage
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let SkillEngine: typeof import("../src/skills/skill-engine").SkillEngine
let saveConfig: typeof import("../src/config").saveConfig
let getConfigDir: typeof import("../src/config").getConfigDir
let _resetRunQueuesForTests: typeof import("../src/llm/run-queues")._resetRunQueuesForTests
let resetSubmissionClaims: typeof import("../src/ws/submission-dedupe").resetSubmissionClaims

type Manager = InstanceType<typeof ThreadManager>
type Engine = InstanceType<typeof SkillEngine>

const MAIN_MODEL = "deepseek-chat"

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolve: () => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

let originalCreate: unknown = undefined
let completionsProto: { create: unknown } | undefined = undefined

let streamCalls = 0
let holdStreams = false
let streamReleases: Array<() => void> = []
/**
 * Resolved by the mock the moment a model turn starts; awaited instead of
 * polling. `Promise.withResolvers` is ES2024 and this package compiles as
 * ES2022, so the executor form is the available spelling.
 */
let streamStarted = deferred()

function abortError(): Error {
  const e = new Error("mock stream aborted")
  e.name = "AbortError"
  return e
}

function makeStream(signal?: AbortSignal): AsyncIterable<unknown> {
  return (async function* () {
    streamCalls++
    streamStarted.resolve()
    if (holdStreams) {
      const held = deferred()
      streamReleases.push(held.resolve)
      if (signal) {
        if (signal.aborted) held.reject(abortError())
        else signal.addEventListener("abort", () => held.reject(abortError()), { once: true })
      }
      await held.promise
    }
    if (signal?.aborted) throw abortError()
    yield { choices: [{ index: 0, delta: { content: "mock reply" }, finish_reason: null }] }
    yield { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }
  })()
}

before(async () => {
  // Loaded here, not at module scope: the imports read HOME / CMSPARK_DATA_DIR,
  // which only point at this test's temporary directory once set above.
  const mr = await import("../src/message-router")
  const tm = await import("../src/threads/thread-manager")
  const se = await import("../src/skills/skill-engine")
  const cfg = await import("../src/config")
  const queues = await import("../src/llm/run-queues")
  const dedupe = await import("../src/ws/submission-dedupe")
  handleMessage = mr.handleMessage
  ThreadManager = tm.ThreadManager
  SkillEngine = se.SkillEngine
  saveConfig = cfg.saveConfig
  getConfigDir = cfg.getConfigDir
  _resetRunQueuesForTests = queues._resetRunQueuesForTests
  resetSubmissionClaims = dedupe.resetSubmissionClaims
  await cfg.initDataDir()

  saveConfig({
    llm: {
      base_url: "http://127.0.0.1:9",
      api_key: "sk-test",
      model_name: MAIN_MODEL,
      temperature: 0.5,
      context_window: 4000,
    },
  } as Parameters<typeof saveConfig>[0], { llmKey: true })

  const cjsRequire = createRequire(__filename)
  const openaiMod = cjsRequire("openai")
  const OpenAI = openaiMod?.default || openaiMod
  const dummyClient = new OpenAI({ baseURL: "http://127.0.0.1:9", apiKey: "sk-test" })
  // The CJS instance the providers actually use; a bare import can resolve the
  // ESM build and patch a module record nobody calls.
  const proto = Object.getPrototypeOf(dummyClient.chat.completions) as { create: unknown }
  originalCreate = proto.create
  proto.create = async function (params: { stream?: boolean }) {
    if (params?.stream === true) return makeStream()
    return { choices: [{ index: 0, message: { content: "title" }, finish_reason: "stop" }] }
  }
  completionsProto = proto
})

after(() => {
  if (completionsProto && originalCreate) completionsProto.create = originalCreate
  fs.rmSync(tempHome, { recursive: true, force: true })
})

beforeEach(() => {
  streamCalls = 0
  holdStreams = false
  streamReleases = []
  streamStarted = deferred()
  _resetRunQueuesForTests()
  resetSubmissionClaims()
  const threadsDir = path.join(getConfigDir(), "threads")
  if (fs.existsSync(threadsDir)) {
    for (const f of fs.readdirSync(threadsDir)) {
      try {
        fs.rmSync(path.join(threadsDir, f), { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
})

function makeSession(sent: unknown[]) {
  return {
    sendToExtension: (data: unknown) => sent.push(data),
    executeTool: async () => ({ success: true, data: {} }),
  } as unknown as Parameters<typeof handleMessage>[2]
}

function makeServices(tm: Manager, skillEngine?: Engine) {
  return {
    threadManager: tm,
    skillEngine: skillEngine ?? new SkillEngine(),
    historyStore: { record: () => 0 },
  } as unknown as Parameters<typeof handleMessage>[1]
}

function releaseHeldStreams(): void {
  holdStreams = false
  streamReleases.forEach((r) => r())
  streamReleases = []
}

function userRows(tm: Manager, threadId: string) {
  return tm.getMessages(threadId).filter((m) => m.role === "user")
}

function receipts(sent: unknown[], submissionId: string) {
  return (sent as Array<Record<string, unknown>>).filter(
    (frame) => frame?.type === "chat.user" && frame.client_message_id === submissionId,
  )
}

const SUBMISSION = "quick-7bed1a70-8504-473d-888d-8288d45edecb"

test("a retry after a Companion restart settles on the row it already wrote", async () => {
  const first = new ThreadManager()
  const thread = first.create("", "restart")
  const sentBefore: unknown[] = []

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "重启前未确认", clientMessageId: SUBMISSION },
    makeServices(first),
    makeSession(sentBefore),
  )
  assert.equal(userRows(first, thread.id).length, 1, "the first send writes one user row")
  assert.equal(
    userRows(first, thread.id)[0].client_message_id,
    SUBMISSION,
    "the submission id is persisted on the row — the durable claim",
  )
  assert.equal(streamCalls, 1)

  // Restart: process memory is gone, the data directory is not.
  resetSubmissionClaims()
  const second = new ThreadManager()
  const sentAfter: unknown[] = []
  const reply = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "重启前未确认", clientMessageId: SUBMISSION },
    makeServices(second),
    makeSession(sentAfter),
  )

  assert.equal((reply as Record<string, unknown>)?.type, "accepted")
  assert.equal((reply as Record<string, unknown>)?.duplicate, true)
  assert.equal(userRows(second, thread.id).length, 1, "the retry must not write a second user row")
  assert.equal(streamCalls, 1, "the retry must not start a second model turn")
  const settled = receipts(sentAfter, SUBMISSION)
  assert.equal(settled.length, 1, "the original window gets its receipt")
  assert.equal(
    settled[0].message_id,
    userRows(second, thread.id)[0].id,
    "the receipt names the row that already exists",
  )
  assert.equal(settled[0].content, "重启前未确认")
})

test("the same text under a new submission id is a new turn", async () => {
  const tm = new ThreadManager()
  const thread = tm.create("", "new-id")
  const sent: unknown[] = []

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "同一句话", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )
  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "同一句话", clientMessageId: "quick-11111111-2222-4333-8444-555555555555" },
    makeServices(tm),
    makeSession(sent),
  )

  assert.equal(userRows(tm, thread.id).length, 2, "a different id is a different user action")
  assert.equal(streamCalls, 2)
})

test("rows written before the field existed never match", async () => {
  const tm = new ThreadManager()
  const thread = tm.create("", "legacy")
  tm.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "旧线程里的一条" })
  const sent: unknown[] = []

  const reply = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "旧线程里的一条", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )

  assert.equal(reply, null, "an old thread keeps sending normally")
  assert.equal(userRows(tm, thread.id).length, 2)
  assert.equal(receipts(sent, SUBMISSION).length, 1)
})

test("a turn that never wrote its row gives the id back", async () => {
  class FailFirstUserWrite extends ThreadManager {
    failNextUserWrite = true
    addMessage(threadId: string, message: Parameters<Manager["addMessage"]>[1]) {
      if (this.failNextUserWrite && message.role === "user") {
        this.failNextUserWrite = false
        throw new Error("ENOSPC: simulated write failure")
      }
      return super.addMessage(threadId, message)
    }
  }

  const tm = new FailFirstUserWrite()
  const thread = tm.create("", "write-failure")
  const sent: unknown[] = []

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "落盘失败", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )
  assert.equal(userRows(tm, thread.id).length, 0, "the failed write left no row")

  // The retry must be a first attempt again, not a duplicate of nothing.
  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "落盘失败", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )
  assert.equal(userRows(tm, thread.id).length, 1, "the retry writes exactly one row")
  assert.equal(userRows(tm, thread.id)[0].client_message_id, SUBMISSION)
  assert.equal(receipts(sent, SUBMISSION).length, 1)
})

test("a same-id send while the first turn is in flight writes one row", async () => {
  const gate = deferred()
  const claimed = deferred()
  const engine = new SkillEngine()
  const resolveSkillIds = engine.resolveSkillIdsForThread.bind(engine)
  // Hold the first turn after its claim, before its user row exists.
  Object.assign(engine, {
    resolveSkillIdsForThread: async (...args: Parameters<Engine["resolveSkillIdsForThread"]>) => {
      claimed.resolve()
      await gate.promise
      return resolveSkillIds(...args)
    },
  })

  const tm = new ThreadManager()
  const thread = tm.create("", "in-flight")
  const sentFirst: unknown[] = []
  const sentSecond: unknown[] = []

  const first = handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "并发同一标识", clientMessageId: SUBMISSION },
    makeServices(tm, engine),
    makeSession(sentFirst),
  )
  await claimed.promise

  // The running turn owns the slot, so the second send is refused outright —
  // and no receipt is invented for a row that does not exist yet.
  const reply = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "并发同一标识", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sentSecond),
  )
  assert.equal((reply as Record<string, unknown>)?.type, "error")
  assert.equal((reply as Record<string, unknown>)?.error, "run_active")
  assert.equal(receipts(sentSecond, SUBMISSION).length, 0)
  assert.equal(userRows(tm, thread.id).length, 0)

  gate.resolve()
  await first
  assert.equal(userRows(tm, thread.id).length, 1, "one action, one message")
  assert.equal(receipts(sentFirst, SUBMISSION).length, 1)
  assert.equal(streamCalls, 1)

  // Once the turn is over the same id settles on the row it wrote.
  const retry = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "并发同一标识", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sentSecond),
  )
  assert.equal((retry as Record<string, unknown>)?.duplicate, true)
  assert.equal(userRows(tm, thread.id).length, 1)
  assert.equal(receipts(sentSecond, SUBMISSION).length, 1)
})

test("an unreadable transcript refuses the send instead of guessing", async () => {
  const tm = new ThreadManager()
  const thread = tm.create("", "unreadable")
  const file = path.join(getConfigDir(), "threads", `${thread.id}.json`)
  fs.writeFileSync(file, "{ this is not json", "utf-8")
  const sent: unknown[] = []

  const reply = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "读不到线程", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )

  // "Already written?" is unknown here; a second row for one action is worse
  // than a retryable error, and the page keeps the draft on any error.
  assert.equal((reply as Record<string, unknown>)?.type, "error")
  assert.equal((reply as Record<string, unknown>)?.error, "thread_unreadable")
  assert.equal(receipts(sent, SUBMISSION).length, 0)
  assert.equal(streamCalls, 0, "no turn may start on an unreadable transcript")
})

test("an enqueued submission is claimed only when it enters the run slot", async () => {
  const tm = new ThreadManager()
  const thread = tm.create("", "enqueue")
  const sent: unknown[] = []

  holdStreams = true
  const running = handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "占位回合" },
    makeServices(tm),
    makeSession(sent),
  )
  await streamStarted.promise

  const queued = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "排队这条", enqueue: true, clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )
  assert.equal((queued as Record<string, unknown>)?.type, "chat.enqueued")
  assert.equal(
    userRows(tm, thread.id).filter((m) => m.client_message_id === SUBMISSION).length,
    0,
    "queueing must not claim the id before the turn actually runs",
  )

  releaseHeldStreams()
  await running
  const drained = userRows(tm, thread.id).filter((m) => m.content === "排队这条")
  assert.equal(drained.length, 1, "the drain writes the queued turn once")
  assert.equal(drained[0].client_message_id, SUBMISSION)

  // The id is claimed now, so a later retry of it is the same action.
  const retry = await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "排队这条", clientMessageId: SUBMISSION },
    makeServices(tm),
    makeSession(sent),
  )
  assert.equal((retry as Record<string, unknown>)?.duplicate, true)
  assert.equal(userRows(tm, thread.id).filter((m) => m.content === "排队这条").length, 1)
})
