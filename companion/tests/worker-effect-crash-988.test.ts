import test from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { ChildProcess, fork } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocketServer } from "ws"

type Stage = "crash" | "finish" | "recover"
type Mode = "ordinary" | "plan"
type Saved = { parent: string; worker: string; execution: string; approval: Record<string, unknown> }
type Effect = { thread_id: string; execution_id: string }
type Snapshot = {
  state: string; execution: string; settled: string | null; workers: number; workerToolRows: number; historyRows: number; recoveryKicks: number;
  collect: boolean; code?: string; automatic?: boolean; facts: string[]; frames: string[]; messages: string[];
  attempts?: unknown[]; planState?: string; planAction?: string; ready?: boolean; automaticDispatch?: boolean; toolStatus?: string; review?: string; effectTools?: string[]; manual?: { accepted: boolean; code: string }; cruise?: { accepted: boolean; code: string }
  afterReview?: string; afterReviewPlanAction?: string; afterReviewPlanReady?: boolean; duplicatedReviewRefused?: boolean; oldCollectAfterReview?: boolean
}

function startFixture(data: string, port: number, stage: Stage, mode: Mode) {
  const modulePath = require.resolve("./fixtures/worker-effect-crash-988")
  const child = fork(modulePath, [stage, mode, String(port)], {
    env: { ...process.env, CMSPARK_DATA_DIR: data }, silent: true,
    // The normal suite preloads a new profile for each process. Both of these children must open the same owned profile.
    execArgv: modulePath.endsWith(".ts") ? ["--import", "tsx"] : [],
  })
  const events: string[] = []
  const messages = new Map<string, unknown>()
  const waiters = new Map<string, (value: unknown) => void>()
  let stderr = "", failure: Error | undefined
  child.stderr!.on("data", chunk => { stderr = (stderr + chunk).slice(-2500) })
  child.stdout!.resume()
  const failed = new Promise<never>((_, reject) => {
    child.on("message", (value: { type: string; data: any }) => {
      if (value.type === "failure") { reject(new Error(value.data)); return }
      events.push(value.type)
      messages.set(value.type, value.data)
      waiters.get(value.type)?.(value.data)
    })
    child.once("error", reject)
    child.once("exit", (code, signal) => {
      failure = new Error(`Fixture exited (${code ?? signal}) ${stderr}`)
      reject(failure)
    })
  })
  void failed.catch(() => {})
  return { child, events, async wait<T>(type: string): Promise<T> {
    if (messages.has(type)) return messages.get(type) as T
    if (failure) throw failure
    return Promise.race([new Promise(resolve => waiters.set(type, resolve)), failed]) as Promise<T>
  } }
}

for (const [stage, mode] of [["crash", "ordinary"], ["crash", "plan"], ["finish", "ordinary"]] as const) {
  test(`#988 ${mode} worker effect survives ${stage === "crash" ? "process death before its first receipt" : "verified collection"}`, { timeout: 45000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), "cmspark-effect-crash-")), data = join(root, "profile"), external = join(root, "opened-pages")
    mkdirSync(data); mkdirSync(external)
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 })
    const children: ChildProcess[] = []
    t.after(async () => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "close"); child.kill("SIGKILL"); await closed
      }
      for (const client of wss.clients) client.terminate()
      await new Promise<void>((resolve, reject) => wss.close(error => error ? reject(error) : resolve()))
      rmSync(root, { recursive: true, force: true })
    })
    await once(wss, "listening")
    const port = (wss.address() as { port: number }).port
    const approvals: string[] = []
    const calls: Effect[] = []
    wss.on("connection", socket => socket.on("message", raw => {
      const frame = JSON.parse(raw.toString())
      if (frame.type === "security.confirmation.request") {
        approvals.push(frame.tool_name)
        socket.send(JSON.stringify({ type: "security.confirmation.response", confirmation_id: frame.confirmation_id, approved: true }))
      }
      if (frame.type !== "tool.execute") return
      assert.equal(frame.tool_name, "create_tab")
      assert.equal(frame.params.url, "https://example.invalid/owned-worker-effect")
      calls.push(frame.task_context)
      // Deliberately non-idempotent actuator outside the Companion process and profile.
      writeFileSync(join(external, String(calls.length)), JSON.stringify(frame.task_context), { flag: "wx", flush: true })
      socket.send(JSON.stringify({ type: "tool.result", tool_call_id: frame.tool_call_id, result: { success: true, data: { id: calls.length, url: frame.params.url } } }))
    }))
    const initial = startFixture(data, port, stage, mode)
    children.push(initial.child)
    const saved = await initial.wait<Saved>("saved")
    const execution = await initial.wait<{ worker: string; execution: string }>("execution")
    assert.deepEqual(execution, { worker: saved.worker, execution: saved.execution })
    if (stage === "crash") {
      assert.deepEqual(await initial.wait("before-first-receipt"), { worker: saved.worker, tool: "create_tab" })
    } else await initial.wait("settled")
    const stopped = once(initial.child, "exit")
    assert(initial.child.kill("SIGKILL"))
    const [exitCode, exitSignal] = await stopped
    assert(exitSignal === "SIGKILL" || (process.platform === "win32" && exitCode !== 0), "only an abrupt child exit exercises recovery")
    const externalReceipts = () => readdirSync(external).map(file => JSON.parse(readFileSync(join(external, file), "utf8")))
    const expected = [{ thread_id: saved.worker, execution_id: saved.execution }]
    assert.deepEqual(externalReceipts(), expected)

    assert.deepEqual(approvals, ["spawn_worker", "create_tab"], "one parent approval and one external tool approval before shutdown")
    const recovered = startFixture(data, port, "recover", mode)
    children.push(recovered.child)
    await recovered.wait("ready")
    recovered.child.send(saved)
    const result = await recovered.wait<Snapshot>("result")
    assert.deepEqual(calls, expected, "neither recovery nor duplicate dispatch may invoke the external tool")
    assert.deepEqual(externalReceipts(), expected)
    assert.equal(approvals.filter(name => name === "create_tab").length, 1)
    assert(approvals.slice(2).every(name => name === "spawn_worker"))
    assert.equal(initial.events.filter(type => type === "execution").length, 1)
    assert.equal(result.recoveryKicks, 0, "replaying or newly approving a blind retry must not reach the kick")
    assert.equal(result.workers, 1)
    assert.equal(result.execution, saved.execution)
    assert.equal(result.messages.length, 1, "two reconciliation ticks produce one durable parent update")
    assert.deepEqual(result.frames, ["chat.assistant", "chat.done"])
    if (stage === "crash") {
      assert.equal(result.state, "external_effect_unconfirmed")
      assert.equal(result.toolStatus, "external_effect_unconfirmed")
      assert.deepEqual(result.effectTools, ["create_tab"])
      assert.match(result.review!, /^[a-f0-9]{64}$/)
      assert.deepEqual(result.manual, { accepted: false, code: "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED" })
      assert.deepEqual(result.cruise, { accepted: false, code: "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED" })
      assert.equal(result.afterReview, "external_effect_reviewed")
      assert.equal(result.duplicatedReviewRefused, true)
      assert.equal(result.oldCollectAfterReview, false)
      assert.deepEqual(approvals.slice(2), ["spawn_worker"], "only the new request after verification reaches the confirmation panel")
      assert.equal(result.settled, null)
      assert.equal(result.workerToolRows, 0)
      assert.equal(result.historyRows, 0)
      assert.equal(result.collect, false)
      assert.equal(result.code, "COOPERATION_EXTERNAL_EFFECT_UNCONFIRMED")
      assert.equal(result.automatic, false)
      assert.deepEqual(result.facts, [])
      assert.match(result.messages[0], /create_tab/)
      assert.match(result.messages[0], /核[对实]/)
      assert.doesNotMatch(result.messages[0], /Owned local page was opened|已收到各子任务的结果/)
      if (mode === "plan") {
        assert.deepEqual(result.attempts, [[1, saved.worker, saved.execution]])
        assert.equal(result.planState, "external_effect_unconfirmed")
        assert.equal(result.planAction, "verify_external_effect")
        assert.equal(result.ready, false)
        assert.equal(result.afterReviewPlanAction, "spawn_worker_after_confirmation")
        assert.equal(result.afterReviewPlanReady, true)
        assert.equal(result.automaticDispatch, false)
      }
    } else {
      assert.equal(result.effectTools, undefined)
      assert.doesNotMatch(result.messages[0], /待核[对实]/)
      assert.equal(result.settled, saved.execution)
      assert.equal(result.workerToolRows, 1)
      assert.equal(result.historyRows, 1)
      assert.equal(result.collect, true)
      assert.deepEqual(result.facts, ["Owned local page was opened."])
      assert.match(result.messages[0], /Owned local page was opened/)
    }
  })
}
