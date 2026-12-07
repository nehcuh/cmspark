// #939 — 界面取消回执必须与适配器落盘的终态一致（正常路由）。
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
//   ③ 单次工具取消不得升级成全轮取消：工具抛只有取消码的错误且 signal 有效时，
//      该次工具调用按工具失败继续，界面不得收到 chat.aborted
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

type ExtensionFrame = { type?: string; thread_id?: string; error?: string }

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
  return { tm, skills, history }
}

/** 只有取消码、没有 AbortError 名的形状：signal 仍然有效。 */
function codeOnlyCancel(): Error {
  return Object.assign(new Error("The operation was aborted"), { code: "ABORT_ERR" })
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

function stubProvider(t: test.TestContext, streamChat: (round: number) => AsyncGenerator<unknown>): void {
  const stub = {
    complete: async () => ({ content: "ok" }),
    async *streamChat() {
      let round = 0
      while (true) {
        round += 1
        yield* streamChat(round)
        return
      }
    },
  }
  // createProvider 的返回类型是联合的 provider 接口；夹具只实现本用例用到的两个方法。
  t.mock.method(providers, "createProvider", () => stub as unknown as LlmProvider)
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

test("#939 单次工具取消不得升级成全轮取消", async (t) => {
  const env = await setupEnv(t)
  const thread = env.tm.create("ToolCancelStaysToolFailure")
  const toolCalls: string[] = []
  const { sent, session } = collectingSession({
    executeTool: async (_toolCallId: string, toolName: string) => {
      toolCalls.push(toolName)
      // 工具自己的取消：run signal 仍然有效。
      throw codeOnlyCancel()
    },
  })
  stubProvider(t, async function* (round) {
    if (round === 1) {
      yield { type: "token", text: "calling" }
      // CanonicalStreamEvent 的工具调用形状是 tool_call_delta（index / id / name / arguments）。
      yield { type: "tool_call_delta", index: 0, id: "call-1", name: "list_tabs", arguments: "{}" }
      yield { type: "done", finish_reason: "tool_calls" }
      return
    }
    yield { type: "token", text: "done" }
    yield { type: "done", finish_reason: "stop" }
  })

  await handleMessage(
    { type: "chat.create", thread_id: thread.id, message: "hello" },
    servicesOf(env),
    session,
  )

  const types = sent.map(m => m.type)
  assert.equal(toolCalls.length >= 1, true, `工具必须真的被调用过；实际帧：${JSON.stringify(types)}`)
  assert.equal(types.includes("chat.aborted"), false, `单次工具取消不得发 chat.aborted：${JSON.stringify(types)}`)
  const saved = env.tm.get(thread.id)!
  assert.notEqual(saved.last_run_terminal, "aborted", "单次工具取消不得把整轮落成 aborted")
})
