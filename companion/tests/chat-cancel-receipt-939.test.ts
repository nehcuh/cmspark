// #939 — 界面取消回执必须与适配器落盘的终态一致（正常路由），且单个工具自行取消
// 不得终结整轮。
//
// 缺口（独立评审 msg_ea0f9e097fbe 与协调者 handoff 各自复现）：`chat.create` /
// `chat.regenerate` 的异常出口只看 `e.name === "AbortError"` 或
// `controller.signal.aborted`。适配器已按统一取消身份（name 或 code `ABORT_ERR` /
// `ERR_CANCELED`，跨 cause 链）把只有取消码的错误判成取消并落 `aborted`，路由层不认，
// 于是**存储是 aborted、界面收到 chat.error**。
//
// 真实形状核对（Node 22.23.4 本机实测）：fetch+signal → name=AbortError code=20；
// fs.readFile / stream pipeline / execFile + signal → name=AbortError code=ABORT_ERR；
// 仓库、undici、OpenAI / Anthropic SDK 都没有「只带取消码、不带 AbortError 名」的生产者。
// 因此今天只能由 name 丢失的包装 / 序列化错误触达——本文件用这种形状钉住：
//   ① 正常路由 chat.create：只有取消码 + signal 仍有效 → 落 aborted 且界面收到 chat.aborted
//   ② 正常路由 chat.regenerate：同上
//
// 第二个缺口（#939 反例 7491124523）：整轮仍有效时，**单个工具自行取消**不得终结整轮。
// 工具抛只有取消码的错误、或工具用自己的 signal 取消真实 fs.readFile 时，run signal 仍然
// 有效——必须按可恢复工具结果交还同一轮：模型被再调用一次、界面收到最终回复与
// chat.done、重开后是正常完成；对照用户真正停止整轮时只有一次终态、没有第二次调用。
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { initDataDir, saveConfig, type CompanionConfig } from "../src/config"
import { ThreadManager } from "../src/threads/thread-manager"
import { SkillEngine } from "../src/skills/skill-engine"
import { HistoryStore } from "../src/history/store"
import { handleMessage, type Services, type SessionCallbacks } from "../src/message-router"
import * as providers from "../src/llm/provider"
import type { LlmProvider } from "../src/llm/provider"

type ExtensionFrame = { type?: string; thread_id?: string; error?: string; content?: string; finish_reason?: string }

const FINAL_REPLY = "最终回复：已按可恢复工具失败继续本轮"

async function setupEnv(t: test.TestContext) {
  const prevHome = process.env.CMSPARK_DATA_DIR
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-cancel-receipt-939-"))
  process.env.CMSPARK_DATA_DIR = tmpDir
  await initDataDir()
  // 与 chat-entry-parity-078 同一夹具口径：测试只需要一个可用的 LLM 配置。
  saveConfig(
    {
      llm: {
        base_url: "http://127.0.0.1:1/v1",
        api_key: "global-key",
        model_name: "global-model",
        temperature: 0.2,
        context_window: 32000,
      },
    } as unknown as Partial<CompanionConfig>,
    { llmKey: true },
  )
  const tm = new ThreadManager()
  const skills = new SkillEngine()
  skills.bindThreadManager(tm)
  const history = new HistoryStore()
  t.after(() => {
    history.close()
    if (prevHome === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = prevHome
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  return { tm, skills, history, tmpDir }
}

/** 只有取消码、没有 AbortError 名的形状：signal 仍然有效。 */
function codeOnlyCancel(code: "ABORT_ERR" | "ERR_CANCELED" = "ABORT_ERR"): Error {
  return Object.assign(new Error("The operation was aborted"), { code })
}

function collectingSession(extra: Record<string, unknown> = {}) {
  const sent: ExtensionFrame[] = []
  const session = {
    surface: "panel" as const,
    sendToExtension: (msg: ExtensionFrame) => { sent.push(msg) },
    executeTool: async () => ({ success: false, error: "unused" }),
    ...extra,
  }
  // 路由层的 session 形参是完整会话对象；本夹具只提供本用例用到的字段。
  return { sent, session: session as unknown as SessionCallbacks }
}

function servicesOf(env: { tm: ThreadManager; skills: SkillEngine; history: HistoryStore }): Services {
  // 路由层的 services 形参在测试里只需要这三项（与 chat-entry-parity-078 同口径）。
  return { threadManager: env.tm, skillEngine: env.skills, historyStore: env.history } as unknown as Services
}

/** 可计数的本机模型替身：counter.calls 即真实模型调用次数。 */
function stubProvider(
  t: test.TestContext,
  streamChat: (call: number) => AsyncGenerator<unknown>,
  counter: { calls: number } = { calls: 0 },
): { calls: number } {
  const stub = {
    complete: async () => ({ content: "ok" }),
    async *streamChat() {
      counter.calls += 1
      yield* streamChat(counter.calls)
    },
  }
  // createProvider 的返回类型是联合的 provider 接口；夹具只实现本用例用到的两个方法。
  t.mock.method(providers, "createProvider", () => stub as unknown as LlmProvider)
  return counter
}

/** 第一次调用请求工具，之后每次都直接给最终回复。 */
async function* toolThenFinal(call: number): AsyncGenerator<unknown> {
  if (call === 1) {
    yield { type: "token", text: "calling" }
    // CanonicalStreamEvent 的工具调用形状是 tool_call_delta（index / id / name / arguments）。
    yield { type: "tool_call_delta", index: 0, id: "call-1", name: "list_tabs", arguments: "{}" }
    yield { type: "done", finish_reason: "tool_calls" }
    return
  }
  yield { type: "token", text: FINAL_REPLY }
  yield { type: "done", finish_reason: "stop" }
}

test("#939 正常路由 chat.create：只有取消码的错误落 aborted 且界面收到 chat.aborted", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("CancelReceiptCreate")
  const { sent, session } = collectingSession()
  stubProvider(t, async function* () { throw codeOnlyCancel() })

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "hello" },
    servicesOf(env),
    session,
  )

  const saved = env.tm.get(thread.id)!
  assert.equal(saved.last_run_terminal, "aborted", "适配器按取消身份落盘")
  const types = sent.map(m => m.type)
  assert.equal(types.includes("chat.aborted"), true, `界面必须收到 chat.aborted，实际：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.error"), false, "不得再发 chat.error")
})

test("#939 正常路由 chat.regenerate：只有取消码的错误界面收到 chat.aborted", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("CancelReceiptRegen")
  const user = env.tm.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "original" })
  const { sent, session } = collectingSession()
  stubProvider(t, async function* () { throw codeOnlyCancel() })

  await handleMessage(
    { type: "chat.regenerate", thread_id: thread.id, message_id: user.id, message: "edited" },
    servicesOf(env),
    session,
  )

  const types = sent.map(m => m.type)
  assert.equal(types.includes("chat.aborted"), true, `界面必须收到 chat.aborted，实际：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.error"), false, "不得再发 chat.error")
})

for (const code of ["ABORT_ERR", "ERR_CANCELED"] as const) {
  test(`#939 单工具只有取消码（${code}）：整轮继续，第二次模型调用、最终回复、重开正常完成`, async (t) => {
    const env = await setupEnv(t)
    const thread = env.tm.create(`ToolSelfCancel-${code}`)
    const toolCalls: string[] = []
    const { sent, session } = collectingSession({
      executeTool: async (_toolCallId: string, toolName: string) => {
        toolCalls.push(toolName)
        // 工具自己的取消：run signal 仍然有效。
        throw codeOnlyCancel(code)
      },
    })
    const counter = stubProvider(t, toolThenFinal)

    await handleMessage(
      { type: "chat.create", thread_id: thread.id, message: "hello" },
      servicesOf(env),
      session,
    )

    const types = sent.map(m => m.type)
    assert.equal(toolCalls.length, 1, `被取消的工具只执行一次，不得由我们重跑；实际：${JSON.stringify(toolCalls)}`)
    assert.equal(counter.calls, 2, `模型必须被调用两次；实际 ${counter.calls}`)
    assert.equal(types.includes("chat.done"), true, `界面必须收到 chat.done：${JSON.stringify(types)}`)
    assert.equal(types.includes("chat.error"), false, `不得发 chat.error：${JSON.stringify(types)}`)
    assert.equal(types.includes("chat.aborted"), false, `单次工具取消不得发 chat.aborted：${JSON.stringify(types)}`)
    const persisted = env.tm.getMessages(thread.id) as Array<{ role?: string; content?: unknown }>
    const lastAssistant = persisted.filter(m => m.role === "assistant").pop()
    assert.ok(
      lastAssistant && String(lastAssistant.content ?? "").includes(FINAL_REPLY),
      `落盘必须含最终回复：${JSON.stringify(lastAssistant)}`,
    )

    // 重开：同一数据目录上新建 ThreadManager 读回，状态必须是正常完成。
    const reopened = new ThreadManager()
    const after = reopened.get(thread.id)
    assert.ok(after, "重开后必须能读回该线程")
    assert.equal(after.last_run_terminal ?? null, null, `重开后必须是正常完成，实际 ${after.last_run_terminal}`)
    const reopenedMessages = reopened.getMessages(thread.id) as Array<{ role?: string; content?: unknown }>
    const reopenedAssistant = reopenedMessages.filter(m => m.role === "assistant").pop()
    assert.ok(
      reopenedAssistant && String(reopenedAssistant.content ?? "").includes(FINAL_REPLY),
      `重开后必须看到最终回复：${JSON.stringify(reopenedAssistant)}`,
    )
  })
}

test("#939 单工具用自己的 signal 取消真实 fs.readFile：整轮继续并正常完成", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("ToolOwnSignalCancel")
  const readTarget = path.join(env.tmpDir, "fictional-read-target.txt")
  fs.writeFileSync(readTarget, "fictional body")
  const toolCalls: string[] = []
  const { sent, session } = collectingSession({
    executeTool: async (_toolCallId: string, toolName: string) => {
      toolCalls.push(toolName)
      // 工具自己的 AbortController 取消一次真实读取；整轮 signal 仍然有效。
      const own = new AbortController()
      own.abort()
      await fs.promises.readFile(readTarget, { signal: own.signal })
      return { success: true }
    },
  })
  const counter = stubProvider(t, toolThenFinal)

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "hello" },
    servicesOf(env),
    session,
  )

  const types = sent.map(m => m.type)
  assert.equal(toolCalls.length, 1, "被取消的工具只执行一次")
  assert.equal(counter.calls, 2, `模型必须被调用两次；实际 ${counter.calls}`)
  assert.equal(types.includes("chat.done"), true, `界面必须收到 chat.done：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.aborted"), false, `整轮仍有效时不得发 chat.aborted：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.error"), false, `不得发 chat.error：${JSON.stringify(types)}`)
  const toolFrame = sent.find(m => m.type === "tool.result")
  assert.ok(toolFrame, "界面必须收到该工具的失败行")

  const reopened = new ThreadManager()
  const after = reopened.get(thread.id)
  assert.ok(after, "重开后必须能读回该线程")
  assert.equal(after.last_run_terminal ?? null, null, `重开后必须是正常完成，实际 ${after.last_run_terminal}`)
})

test("#939 重新生成入口同样继续：单工具只有取消码时第二次调用并正常完成", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("ToolSelfCancelRegen")
  const user = env.tm.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "original" })
  const toolCalls: string[] = []
  const { sent, session } = collectingSession({
    executeTool: async (_toolCallId: string, toolName: string) => {
      toolCalls.push(toolName)
      throw codeOnlyCancel("ERR_CANCELED")
    },
  })
  const counter = stubProvider(t, toolThenFinal)

  await handleMessage(
    { type: "chat.regenerate", thread_id: thread.id, message_id: user.id, message: "edited" },
    servicesOf(env),
    session,
  )

  const types = sent.map(m => m.type)
  assert.equal(toolCalls.length, 1)
  assert.equal(counter.calls, 2, `重新生成同样必须第二次调用；实际 ${counter.calls}`)
  assert.equal(types.includes("chat.done"), true, `界面必须收到 chat.done：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.error"), false)
  assert.equal(types.includes("chat.aborted"), false)
  const saved = env.tm.get(thread.id)!
  assert.equal(saved.last_run_terminal ?? null, null, "重新生成的整轮必须正常完成")
})

test("#939 同一工具反复自行取消仍按既有同工具阈值熔断（不得无界重试）", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("ToolSelfCancelBreaker")
  const toolCalls: string[] = []
  const { sent, session } = collectingSession({
    executeTool: async (_toolCallId: string, toolName: string) => {
      toolCalls.push(toolName)
      throw codeOnlyCancel("ABORT_ERR")
    },
  })
  // 每一轮模型都再次请求同一工具；工具每次都自行取消。
  const counter = stubProvider(t, async function* (call) {
    yield { type: "tool_call_delta", index: 0, id: `call-${call}`, name: "list_tabs", arguments: "{}" }
    yield { type: "done", finish_reason: "tool_calls" }
  })

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "hello" },
    servicesOf(env),
    session,
  )

  const types = sent.map(m => m.type)
  const saved = env.tm.get(thread.id)!
  assert.equal(toolCalls.length, 3, `同工具阈值是 3；实际执行 ${toolCalls.length} 次`)
  assert.equal(counter.calls, 3, `模型调用次数应等于工具轮数；实际 ${counter.calls}`)
  assert.equal(types.includes("chat.error"), true, `熔断必须给用户可见回执：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.done"), false, "熔断不得当正常完成")
  assert.equal(saved.last_run_terminal, "circuit_breaker", `熔断终态；实际 ${saved.last_run_terminal}`)
})

test("#939 对照：用户真正停止整轮时只有一次终态、没有第二次模型调用", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("UserStopWholeRound")
  const toolCalls: string[] = []
  // 项目 tsconfig lib 早于 ES2024，没有 Promise.withResolvers；用 executor 形式的手动闸门。
  let releaseTool: () => void = () => {}
  const toolGate = new Promise<void>(resolve => { releaseTool = resolve })
  let signalToolStarted: () => void = () => {}
  const toolStarted = new Promise<void>(resolve => { signalToolStarted = resolve })
  const { sent, session } = collectingSession({
    executeTool: async (_toolCallId: string, toolName: string) => {
      toolCalls.push(toolName)
      signalToolStarted()
      await toolGate
      // 停止后工具看到的是整轮取消：run signal 已中止。
      return { success: false, error: "cancelled by user stop" }
    },
  })
  const counter = stubProvider(t, toolThenFinal)

  const running = handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "hello" },
    servicesOf(env),
    session,
  )
  // 等工具真正开始执行（真实信号，不轮询、不 sleep），再走正常入口的停止。
  await toolStarted
  // 正常入口的停止回执是 chat.abort 自己的返回值（不是广播帧）：一次终态。
  const abortAck = await handleMessage({ type: "chat.abort", thread_id: thread.id }, servicesOf(env), session) as
    { type?: string; stopped?: boolean }
  releaseTool()
  await running

  const types = sent.map(m => m.type)
  const saved = env.tm.get(thread.id)!
  assert.equal(abortAck.type, "chat.aborted", `停止必须有回执：${JSON.stringify(abortAck)}`)
  assert.equal(abortAck.stopped, true, "停止必须命中正在跑的控制器")
  assert.equal(counter.calls, 1, `用户停止整轮后不得有第二次模型调用；实际 ${counter.calls}`)
  assert.equal(toolCalls.length, 1, "被停止的工具不得被重跑")
  assert.equal(types.includes("chat.done"), false, `用户停止不得正常完成：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.error"), false, `用户停止不得发 chat.error：${JSON.stringify(types)}`)
  assert.equal(saved.last_run_terminal, "aborted", "用户停止整轮仍按原语义落 aborted")
})
