import test from "node:test"
import assert from "node:assert/strict"
import vm from "node:vm"
import { QUICK_CHAT_RUN_JS } from "../src/summoner/quick-chat-run"

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

class FakeTimers {
  private nextId = 1
  private jobs = new Map<number, () => void>()

  schedule = (fn: () => void): number => {
    const id = this.nextId++
    this.jobs.set(id, fn)
    return id
  }

  unschedule = (id: number): void => { this.jobs.delete(id) }

  fireAll(): void {
    const jobs = [...this.jobs.values()]
    this.jobs.clear()
    for (const fn of jobs) fn()
  }
}

const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

function fixture(options: {
  busy?: boolean
  post?: (route: string, body: Record<string, unknown>) => Promise<any>
  read?: (owner: string) => Promise<any>
  refresh?: () => Promise<void>
  select?: (id: string) => Promise<void>
} = {}) {
  const context = vm.createContext({ Promise, Error })
  vm.runInContext(QUICK_CHAT_RUN_JS, context)
  const timers = new FakeTimers()
  const state = { owner: "t1", revision: 1, busy: !!options.busy }
  const statuses: string[] = []
  const renders: any[][] = []
  const posts: Array<{ route: string; body: Record<string, unknown>; deferred: Deferred<any> }> = []
  const reads: Array<{ owner: string; deferred: Deferred<any> }> = []
  const busyTransitions: boolean[] = []
  let refreshCalls = 0
  let selectCalls = 0
  let stopDisabled = false
  let run: any
  const status = (text: string) => { statuses.push(text) }
  run = context.createQuickChatRunCoordinator({
    owner: () => state.owner,
    revision: () => state.revision,
    busy: () => state.busy,
    setBusy: (next: boolean) => { state.busy = next; busyTransitions.push(next) },
    status,
    statusFromEvent: (value: any) => value?.error || value?.message || "出错了",
    stopDisabled: (disabled: boolean) => { stopDisabled = disabled },
    clearStream: () => {},
    streaming: () => false,
    render: (messages: any[]) => { renders.push(messages) },
    post: options.post || ((route: string, body: Record<string, unknown>) => {
      const request = { route, body, deferred: deferred<any>() }
      posts.push(request)
      return request.deferred.promise
    }),
    read: options.read || ((owner: string) => {
      const request = { owner, deferred: deferred<any>() }
      reads.push(request)
      return request.deferred.promise
    }),
    refresh: options.refresh || (async () => { refreshCalls++ }),
    select: options.select || (async (id: string) => {
      selectCalls++
      state.owner = id
      state.revision++
      run.resetSelection()
      state.busy = false
    }),
    timeoutMs: 50,
    schedule: timers.schedule,
    unschedule: timers.unschedule,
  })
  return {
    run, state, statuses, renders, posts, reads, timers, busyTransitions,
    get refreshCalls() { return refreshCalls },
    get selectCalls() { return selectCalls },
    get stopDisabled() { return stopDisabled },
  }
}

test("stop accepted waits for termination; stale idle reads and aborts cannot clear a regenerated run", async () => {
  const f = fixture()
  f.run.setBusy(true) // run 1
  const stopping = f.run.stop()
  assert.equal(f.posts.length, 1)
  f.posts[0].deferred.resolve({ type: "accepted" })
  assert.equal(await stopping, true)
  assert.equal(f.state.busy, true)
  assert.equal(f.stopDisabled, true)
  assert.equal(f.reads.length, 0, "accepted must not trigger a speculative idle reconcile")
  assert.match(f.statuses[f.statuses.length - 1]!, /等待任务结束/)

  f.run.terminal({ type: "chat.aborted", thread_id: "t1" })
  assert.equal(f.state.busy, false)
  assert.equal(f.reads.length, 1, "the actual terminal starts a guarded reconcile")

  const regenerating = f.run.regenerate("u1", "修改")
  f.posts[1].deferred.resolve({ type: "accepted" })
  assert.equal(await regenerating, true)
  assert.equal(f.state.busy, true, "regeneration starts run 2")

  f.reads[0].deferred.resolve({ run_status: "idle", messages: [{ id: "old" }] })
  await settle()
  assert.equal(f.state.busy, true, "run 1 idle response must not unlock run 2")
  assert.equal(f.renders.flat().some(message => message.id === "old"), false)

  const statusBeforeLateAbort = f.statuses[f.statuses.length - 1]!
  f.run.terminal({ type: "chat.aborted", thread_id: "t1" })
  assert.equal(f.state.busy, true, "late run 1 abort must not clear run 2")
  assert.equal(f.statuses[f.statuses.length - 1]!, statusBeforeLateAbort)
  assert.equal(f.reads.length, 2, "a fenced legacy abort reconciles against server SoT")
  f.reads[1].deferred.resolve({ run_status: "llm", messages: [{ id: "new" }] })
  await settle()
  assert.equal(f.state.busy, true)
  assert.equal(f.renders.at(-1)?.[0]?.id, "new")
})

test("a late run 1 SSE abort is consumed once so run 2's own abort and idle SoT finish Stop", async () => {
  const f = fixture()
  f.run.setBusy(true) // run 1
  const firstStop = f.run.stop()
  f.posts[0].deferred.resolve({ type: "chat.aborted", stopped: true })
  assert.equal(await firstStop, true)
  assert.equal(f.state.busy, false, "run 1's authoritative HTTP abort unlocks it")
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [] })
  await settle()

  const regenerating = f.run.regenerate("u1", "run 2")
  f.posts[1].deferred.resolve({ type: "accepted" })
  assert.equal(await regenerating, true)
  assert.equal(f.state.busy, true)
  const secondStop = f.run.stop()
  f.posts[2].deferred.resolve({ type: "accepted" })
  assert.equal(await secondStop, true)
  assert.equal(f.stopDisabled, true, "run 2 is waiting for its terminal result")

  const statusBeforeLateAbort = f.statuses[f.statuses.length - 1]!
  f.run.terminal({ type: "chat.aborted", thread_id: "t1" }) // late run 1 SSE
  assert.equal(f.state.busy, true, "late run 1 SSE must keep run 2 busy")
  assert.equal(f.stopDisabled, true, "late run 1 SSE must not finish run 2 Stop")
  assert.equal(f.statuses[f.statuses.length - 1]!, statusBeforeLateAbort)
  assert.equal(f.reads.length, 2, "the ambiguous legacy abort only triggers reconciliation")

  f.run.terminal({ type: "chat.aborted", thread_id: "t1" }) // run 2's own SSE
  assert.equal(f.state.busy, false, "run 2's own SSE must finish its accepted Stop")
  assert.equal(f.stopDisabled, false)
  assert.equal(f.statuses[f.statuses.length - 1]!, "已停止")
  assert.equal(f.reads.length, 3, "run 2's terminal must reconcile against the server SoT")
  f.reads[2].deferred.resolve({ run_status: "idle", messages: [{ id: "run-2-final" }] })
  await settle()
  assert.equal(f.state.busy, false)
  assert.equal(f.renders.at(-1)?.[0]?.id, "run-2-final")
})

test("current HTTP aborted completes Stop without old SSE even when current SSE arrives first", async () => {
  const f = fixture()
  f.run.setBusy(true) // run 1
  const firstStop = f.run.stop()
  f.posts[0].deferred.resolve({ type: "chat.aborted", stopped: true })
  assert.equal(await firstStop, true)
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [] })
  await settle()

  const regenerating = f.run.regenerate("u1", "run 2")
  f.posts[1].deferred.resolve({ type: "accepted" })
  assert.equal(await regenerating, true)
  const secondStop = f.run.stop()
  assert.equal(f.stopDisabled, true)

  // No late run 1 SSE arrives to consume the fence. Run 2's uncorrelated SSE
  // cannot prove which run ended, so only the real HTTP terminal may finish Stop.
  f.run.terminal({ type: "chat.aborted", thread_id: "t1" })
  assert.equal(f.state.busy, true)
  assert.equal(f.stopDisabled, true)
  assert.notEqual(f.statuses[f.statuses.length - 1]!, "已停止")

  f.posts[2].deferred.resolve({ type: "chat.aborted", stopped: true })
  assert.equal(await secondStop, true)
  assert.equal(f.state.busy, false)
  assert.equal(f.stopDisabled, false)
  assert.equal(f.statuses[f.statuses.length - 1]!, "已停止")
  f.reads[2].deferred.resolve({ run_status: "idle", messages: [] })
  await settle()
  assert.equal(f.state.busy, false)
})

test("same-thread reselection preserves an accepted Stop fence across idle reconciliation", async () => {
  const f = fixture()
  f.run.setBusy(true)
  const stopping = f.run.stop()
  f.posts[0].deferred.resolve({ type: "accepted" })
  assert.equal(await stopping, true)

  // selectThread increments its revision even when id === threadId.
  f.state.revision++
  f.run.resetSelection("t1")
  const reconciling = f.run.reconcile("t1", 2)
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [] })
  await reconciling
  assert.equal(f.state.busy, true, "reselecting the current thread must not clear Stop")
  assert.equal(f.stopDisabled, true)
  f.run.setBusy(false) // selectThread's final run_status application is fenced too
  assert.equal(f.state.busy, true)
})

test("stop request timeout is retryable without claiming success or unlocking on idle", async () => {
  const f = fixture()
  f.run.setBusy(true)
  const first = f.run.stop()
  f.timers.fireAll()
  assert.equal(await first, false)
  assert.equal(f.state.busy, true)
  assert.equal(f.stopDisabled, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /超时.*结果未确认/)
  assert.notEqual(f.statuses[f.statuses.length - 1]!, "已停止")

  const reconciling = f.run.reconcile("t1", 1)
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [] })
  await reconciling
  assert.equal(f.state.busy, true, "an ambiguous stop remains an idle-read fence")

  const second = f.run.stop()
  assert.equal(f.posts.length, 2, "timeout leaves Stop available for an explicit retry")
  f.posts[1].deferred.resolve({ type: "chat.aborted", stopped: true, cancelled: 2 })
  assert.equal(await second, true)
  assert.equal(f.state.busy, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /已停止，并取消 2 条排队消息/)
})

test("stop HTTP errors stay ambiguous and cannot reconcile into an unlocked run", async () => {
  const f = fixture()
  f.run.setBusy(true)
  const stopping = f.run.stop()
  f.posts[0].deferred.resolve({ type: "error", error: "Request timeout: chat.abort" })
  assert.equal(await stopping, false)
  assert.equal(f.stopDisabled, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /停止结果未确认/)
  assert.equal(f.reads.length, 0)

  const polling = f.run.reconcile("t1", 1)
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [] })
  await polling
  assert.equal(f.state.busy, true)

  const retry = f.run.stop()
  f.posts[1].deferred.resolve({ type: "chat.aborted", stopped: false })
  assert.equal(await retry, true)
  assert.equal(f.state.busy, false)
})

test("accepted stop terminal timeout re-enables retry but does not invent a terminal result", async () => {
  const f = fixture()
  f.run.setBusy(true)
  const stopping = f.run.stop()
  f.posts[0].deferred.resolve({ type: "accepted" })
  assert.equal(await stopping, true)
  assert.equal(f.stopDisabled, true)
  f.timers.fireAll()
  assert.equal(f.state.busy, true)
  assert.equal(f.stopDisabled, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /停止结果未确认/)
  assert.notEqual(f.statuses[f.statuses.length - 1]!, "已停止")

  const retry = f.run.stop()
  f.posts[1].deferred.resolve({ type: "chat.aborted", stopped: false })
  assert.equal(await retry, true)
  assert.equal(f.state.busy, false)
  assert.equal(f.statuses[f.statuses.length - 1]!, "当前没有运行中的任务")
})

test("an old stop callback cannot change status or state after the owner changed", async () => {
  const f = fixture()
  f.run.setBusy(true)
  const oldStop = f.run.stop()
  f.state.owner = "t2"
  f.state.revision++
  f.run.resetSelection()
  f.run.setBusy(false)
  f.run.setBusy(true)
  const newStop = f.run.stop()
  f.statuses.push("新对话状态")
  f.posts[0].deferred.reject(new Error("late failure"))
  assert.equal(await oldStop, false)
  assert.equal(f.state.owner, "t2")
  assert.equal(f.state.busy, true)
  assert.equal(f.stopDisabled, true, "old finally/catch must not re-enable the new Stop operation")
  assert.equal(f.statuses[f.statuses.length - 1]!, "新对话状态")
  f.posts[1].deferred.resolve({ type: "chat.aborted", stopped: true })
  assert.equal(await newStop, true)
})

test("regenerate timeout permits retry and its late accepted callback stays fenced", async () => {
  const f = fixture()
  const first = f.run.regenerate("u1", "first")
  f.timers.fireAll()
  assert.equal(await first, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /结果未确认/)

  const second = f.run.regenerate("u1", "second")
  assert.equal(f.posts.length, 2)
  f.posts[0].deferred.resolve({ type: "accepted" })
  await settle()
  assert.equal(f.state.busy, false, "the timed-out request's late callback is ignored")
  f.posts[1].deferred.resolve({ type: "accepted" })
  assert.equal(await second, true)
  assert.equal(f.state.busy, true)
})

test("regenerate errors and polling responses cannot mutate a newly selected owner", async () => {
  const f = fixture()
  const pending = f.run.regenerate("u1", "draft")
  const polling = f.run.reconcile("t1", 1)
  f.state.owner = "t2"
  f.state.revision++
  f.run.resetSelection()
  f.statuses.push("新对话状态")
  f.posts[0].deferred.resolve({ type: "error", error: "old regenerate failed" })
  f.reads[0].deferred.resolve({ run_status: "idle", messages: [{ id: "old" }] })
  assert.equal(await pending, false)
  await polling
  assert.equal(f.statuses[f.statuses.length - 1]!, "新对话状态")
  assert.equal(f.renders.length, 0)
})

test("fork creation followed by refresh failure reports a created branch, not creation failure", async () => {
  const f = fixture({ refresh: async () => { throw new Error("refresh failed") } })
  const forking = f.run.fork("a1")
  f.posts[0].deferred.resolve({ type: "thread.forked", thread: { id: "branch-1" } })
  assert.equal(await forking, true)
  assert.match(f.statuses[f.statuses.length - 1]!, /分支已创建，但打开失败/)
  assert.doesNotMatch(f.statuses[f.statuses.length - 1]!, /新建分支失败/)
  assert.equal(f.selectCalls, 0)
})

test("fork creation followed by selection failure remains truthful and retryable", async () => {
  const f = fixture({ select: async (id: string) => {
    f.state.owner = id
    f.state.revision++
    throw new Error("select failed")
  } })
  const forking = f.run.fork("a1")
  f.posts[0].deferred.resolve({ type: "thread.forked", thread: { id: "branch-1" } })
  assert.equal(await forking, true)
  assert.match(f.statuses[f.statuses.length - 1]!, /分支已创建，但打开失败/)
  assert.doesNotMatch(f.statuses[f.statuses.length - 1]!, /新建分支失败/)
})

test("fork request timeout permits retry and a late response cannot refresh or select another owner", async () => {
  const f = fixture()
  const first = f.run.fork("a1")
  f.timers.fireAll()
  assert.equal(await first, false)
  assert.match(f.statuses[f.statuses.length - 1]!, /结果未确认.*刷新列表/)

  f.state.owner = "t2"
  f.state.revision++
  f.statuses.push("新对话状态")
  f.posts[0].deferred.resolve({ type: "thread.forked", thread: { id: "late-branch" } })
  await settle()
  assert.equal(f.refreshCalls, 0)
  assert.equal(f.selectCalls, 0)
  assert.equal(f.statuses[f.statuses.length - 1]!, "新对话状态")

  const second = f.run.fork("a2")
  f.posts[1].deferred.resolve({ type: "thread.forked", thread: { id: "branch-2" } })
  assert.equal(await second, true)
  assert.equal(f.refreshCalls, 1)
  assert.equal(f.selectCalls, 1)
  assert.equal(f.state.owner, "branch-2")
})
