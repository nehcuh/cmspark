import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { initDataDir, saveConfig } from "../src/config"
import { ThreadManager } from "../src/threads/thread-manager"
import { SkillEngine } from "../src/skills/skill-engine"
import { HistoryStore } from "../src/history/store"
import { handleMessage } from "../src/message-router"
import * as providers from "../src/llm/provider"
import {
  gateChatThread,
  resolveEffectiveLlmConfig,
} from "../src/message-router/chat-entry"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

async function setupEnv(t: test.TestContext) {
  const prevHome = process.env.CMSPARK_DATA_DIR
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-078-"))
  process.env.CMSPARK_DATA_DIR = tmpDir
  await initDataDir()
  saveConfig(
    {
      llm: {
        base_url: "http://127.0.0.1:1/v1",
        api_key: "global-key",
        model_name: "global-model",
        temperature: 0.2,
        context_window: 32000,
      },
    } as any,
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

test("Batch 078: resolveEffectiveLlmConfig prioritizes msgOverride > threadOverride > global and skips masked key", () => {
  const globalCfg = {
    base_url: "https://global.example/v1",
    api_key: "sk-global",
    model_name: "global-m",
    temperature: 0.7,
    context_window: 32000,
  } as any
  const merged = resolveEffectiveLlmConfig(
    globalCfg,
    { model_name: "thread-m", temperature: 0.3 },
    { api_key: "sk-override-1234567890", model_name: "client-m" },
  )
  assert.equal(merged.api_key, "sk-override-1234567890")
  assert.equal(merged.model_name, "client-m")
  assert.equal(merged.temperature, 0.3)

  const masked = resolveEffectiveLlmConfig(
    globalCfg,
    { model_name: "thread-m" },
    { api_key: "sk-****7890", model_name: "ignored-m" },
  )
  assert.equal(masked.api_key, "sk-global")
  assert.equal(masked.model_name, "thread-m")
})

test("Batch 078 (G-028): file.upload rejects paused/trashed/released threads BEFORE parse and persists zero error messages", async (t) => {
  const { tm, skills, history } = await setupEnv(t)
  const sent: any[] = []
  const session = {
    surface: "panel" as const,
    sendToExtension: (m: any) => sent.push(m),
    executeTool: async () => ({ success: false, error: "unused" }),
  }

  for (const [label, mutate, expectedErr] of [
    ["paused", (id: string) => tm.update(id, { paused: true }), "thread_paused"],
    ["trashed", (id: string) => tm.update(id, { trashed_at: new Date().toISOString() }), "thread_trashed"],
    ["released", (id: string) => tm.update(id, { worker_released_at: new Date().toISOString() }), "WORKER_RELEASED"],
  ] as const) {
    const thr = tm.create(label)
    mutate(thr.id)
    const resp = await handleMessage(
      {
        type: "file.upload",
        thread_id: thr.id,
        files: [
          {
            name: "note.txt",
            type: "text/plain",
            content: Buffer.from("hello world").toString("base64"),
          },
        ],
      },
      { threadManager: tm, skillEngine: skills, historyStore: history },
      session as any,
    )
    assert.equal(resp.type, "file.upload_error", `${label}: expected file.upload_error`)
    assert.equal(resp.error, expectedErr, `${label}: expected ${expectedErr}`)
    assert.equal(tm.getMessages(thr.id).length, 0, `${label}: must NOT persist ❌ assistant message`)
    assert.equal(gateChatThread(tm, thr.id, "upload").ok, false)
  }
})

test("Batch 078 (G-029): file.upload and chat.regenerate honor llm_override and context_refs", async (t) => {
  const { tm, skills, history } = await setupEnv(t)
  const refThread = tm.create("Reference Plan")
  tm.addMessage(refThread.id, { thread_id: refThread.id, role: "user", content: "Alpha budget is 42M" })

  const seenModels: string[] = []
  const seenSystemPrompts: string[] = []
  t.mock.method(providers, "createProvider", (cfg: any) => {
    return {
      complete: async () => ({ content: "ok" }),
      async *streamChat(params: any) {
        seenModels.push(cfg.model_name)
        const sys = (params.messages || [])
          .filter((m: any) => m.role === "system")
          .map((m: any) => String(m.content || ""))
          .join("\n")
        seenSystemPrompts.push(sys)
        yield { type: "token", text: "done" }
        yield { type: "done", finish_reason: "stop" }
      },
    } as any
  })

  const thr = tm.create("Upload+Regen")
  const session = {
    surface: "panel" as const,
    sendToExtension: () => {},
    executeTool: async () => ({ success: false, error: "unused" }),
  }

  const uploadResp = await handleMessage(
    {
      type: "file.upload",
      thread_id: thr.id,
      message: "summarize",
      files: [{ name: "a.txt", type: "text/plain", content: Buffer.from("body").toString("base64") }],
      llm_override: { api_key: "sk-override-upload-9999", model_name: "upload-override-model" },
      context_refs: [{ type: "thread", id: refThread.id, title: "Reference Plan" }],
    },
    { threadManager: tm, skillEngine: skills, historyStore: history },
    session as any,
  )
  assert.equal(uploadResp.type, "file.uploaded")
  assert.equal(seenModels[0], "upload-override-model")
  assert.match(seenSystemPrompts[0], /Reference Plan|Alpha budget is 42M/)

  const msgs = tm.getMessages(thr.id)
  const userMsg = msgs.find((m) => m.role === "user")!
  assert.ok(userMsg)

  await handleMessage(
    {
      type: "chat.regenerate",
      thread_id: thr.id,
      message_id: userMsg.id,
      llm_override: { api_key: "sk-override-regen-9999", model_name: "regen-override-model" },
      context_refs: [{ type: "thread", id: refThread.id, title: "Reference Plan" }],
    },
    { threadManager: tm, skillEngine: skills, historyStore: history },
    session as any,
  )
  assert.equal(seenModels[1], "regen-override-model")
  assert.match(seenSystemPrompts[1], /Reference Plan|Alpha budget is 42M/)
})

test("Batch 078 (G-029): chat.regenerate edit aborts active run BEFORE mutating message on disk", async (t) => {
  const { tm, skills, history } = await setupEnv(t)
  const thr = tm.create("RegenOrder")
  const u1 = tm.addMessage(thr.id, { thread_id: thr.id, role: "user", content: "original question" })
  const events: string[] = []

  const origUpdate = tm.updateMessage.bind(tm)
  tm.updateMessage = ((tid: string, mid: string, patch: any) => {
    events.push("updateMessage")
    return origUpdate(tid, mid, patch)
  }) as any

  let firstStarted!: () => void
  const firstStartedP = new Promise<void>((r) => { firstStarted = r })
  let callIdx = 0
  t.mock.method(providers, "createProvider", () => ({
    complete: async () => ({ content: "ok" }),
    async *streamChat(params: any) {
      const idx = ++callIdx
      if (idx === 1) {
        firstStarted()
        await new Promise<void>((r) => {
          if (params.signal.aborted) r()
          else params.signal.addEventListener("abort", () => { events.push("aborted"); r() }, { once: true })
        })
        throw Object.assign(new Error("aborted"), { name: "AbortError" })
      }
      yield { type: "token", text: "regenerated" }
      yield { type: "done", finish_reason: "stop" }
    },
  }) as any)

  const session = {
    surface: "panel" as const,
    sendToExtension: () => {},
    executeTool: async () => ({ success: false, error: "unused" }),
  }

  const firstRun = handleMessage(
    { type: "chat.create", thread_id: thr.id, message: "follow up" },
    { threadManager: tm, skillEngine: skills, historyStore: history },
    session as any,
  )
  await firstStartedP

  await handleMessage(
    {
      type: "chat.regenerate",
      thread_id: thr.id,
      message_id: u1.id,
      message: "edited question",
    },
    { threadManager: tm, skillEngine: skills, historyStore: history },
    session as any,
  )
  await firstRun

  assert.equal(events.indexOf("aborted") >= 0, true, "previous run must be aborted")
  assert.equal(events.indexOf("updateMessage") >= 0, true, "edited message must be persisted")
  assert.ok(
    events.indexOf("aborted") < events.indexOf("updateMessage"),
    `abort must precede updateMessage, got: ${JSON.stringify(events)}`,
  )
})

function validateChatEntryParity(routerSrc: string): string[] {
  const errs: string[] = []
  const chatCreateStart = routerSrc.indexOf('case "chat.create":')
  const fileUploadStart = routerSrc.indexOf('case "file.upload":')
  const chatRegenStart = routerSrc.indexOf('case "chat.regenerate":')
  const threadCreateStart = routerSrc.indexOf('case "thread.create":')

  const chatCreateBlock = routerSrc.slice(chatCreateStart, fileUploadStart)
  const fileUploadBlock = routerSrc.slice(fileUploadStart, chatRegenStart)
  const chatRegenBlock = routerSrc.slice(chatRegenStart, threadCreateStart)

  for (const [name, block] of [
    ["chat.create", chatCreateBlock],
    ["file.upload", fileUploadBlock],
    ["chat.regenerate", chatRegenBlock],
  ] as const) {
    if (!block.includes("gateChatThread(")) errs.push(`${name} must call gateChatThread()`)
    if (!block.includes("resolveEffectiveLlmConfig(")) errs.push(`${name} must call resolveEffectiveLlmConfig()`)
    if (!block.includes("resolveContextRefsSegment(")) errs.push(`${name} must call resolveContextRefsSegment()`)
    if (block.includes("thread_trashed")) errs.push(`${name} must not inline thread_trashed gate`)
  }

  // file.upload must call gateChatThread BEFORE claimThreadRun
  if (fileUploadBlock.indexOf("gateChatThread(") > fileUploadBlock.indexOf("claimThreadRun(")) {
    errs.push("file.upload must gateChatThread() before claimThreadRun()")
  }
  // chat.regenerate must drainThreadOnSupersede BEFORE threadManager.updateMessage
  if (chatRegenBlock.indexOf("drainThreadOnSupersede(") > chatRegenBlock.indexOf("threadManager.updateMessage(")) {
    errs.push("chat.regenerate must abort+drain before threadManager.updateMessage()")
  }
  return errs
}

test("Batch 078 Architecture Guard + Deletion Test negative checks", () => {
  const src = fs.readFileSync(repoPath("companion/src/message-router.ts"), "utf8")
  assert.deepEqual(validateChatEntryParity(src), [])

  // Negative check 1: inline gate in file.upload is caught
  const badInline = src.replace("gateChatThread(services.threadManager, thread_id, \"upload\")", "/* thread_trashed */")
  assert.ok(validateChatEntryParity(badInline).length > 0)

  // Negative check 2: dropping resolveEffectiveLlmConfig in chat.regenerate is caught
  const badLlm = src.replace(/resolveEffectiveLlmConfig\(/g, "inlineMerge(")
  assert.ok(validateChatEntryParity(badLlm).some((e) => e.includes("resolveEffectiveLlmConfig")))
})
