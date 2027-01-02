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
    if (!block.includes("resolveTurnSkills(") || block.includes(".matchSkills(")) {
      errs.push(`${name} must share resolveTurnSkills() between prompt and notification`)
    }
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

  // An inline or repeated matcher in any of the three paths must fail.
  const badSkills = src.replace("resolveTurnSkills(", "engine.matchSkills(")
  assert.ok(validateChatEntryParity(badSkills).some(e => e.includes("resolveTurnSkills")))
  // Dropping resolveEffectiveLlmConfig in chat.regenerate must fail.
  const badLlm = src.replace(/resolveEffectiveLlmConfig\(/g, "inlineMerge(")
  assert.ok(validateChatEntryParity(badLlm).some((e) => e.includes("resolveEffectiveLlmConfig")))
})

test("a turn reranks skills only once on its actual recipient, even after changing protocols", async t => {
  const { tm, history } = await setupEnv(t)
  const { getConfig, getConfigDir } = await import("../src/config")
  const startup = getConfig().llm
  fs.writeFileSync(path.join(getConfigDir(), "skills", "fixture.md"),
    "---\nname: fixture\ntype: skill\ndescription: inspect river finance availability materials\n---\n\nRANKED_BODY")
  let live = startup
  const skills = new SkillEngine(() => live)
  skills.bindThreadManager(tm)
  const thread = tm.create("matcher owner")
  const frames: any[] = []
  const session = { surface: "panel", sendToExtension: (m: any) => frames.push(m), executeTool: async () => ({ success: false }) }
  const rankers: any[] = [], streams: any[] = []
  t.mock.method(providers, "createProvider", (cfg: any) => ({
    async complete(params: any) {
      if (params.messages[0].content.includes("skill matching")) {
        rankers.push([cfg.protocol, cfg.base_url, cfg.model_name, cfg.api_key])
        return { content: JSON.stringify([{ name: "not-in-candidate-set", confidence: 100 },
          { name: "fixture", confidence: 82 }, { name: "fixture", confidence: 67 }]) }
      }
      return { content: "ok" }
    },
    async *streamChat() {
      streams.push([cfg.protocol, cfg.base_url, cfg.model_name, cfg.api_key])
      yield { type: "token", text: "finished" }
      yield { type: "done", finish_reason: "stop" }
    },
  }))
  const query = "inspect river task"
  const dispatch = (protocol: string, payload: Record<string, unknown>) => handleMessage({
    thread_id: thread.id, llm_override: { protocol, base_url: "http://127.0.0.1:2/v1",
      model_name: protocol + "-model", api_key: protocol + "-owned-key" }, ...payload,
  }, { threadManager: tm, skillEngine: skills, historyStore: history }, session as any)
  await dispatch("gemini", { type: "chat.create", message: query })
  const user = tm.getMessages(thread.id).find(m => m.role === "user")!
  assert.ok(user)
  await dispatch("anthropic", { type: "chat.regenerate", message_id: user.id })
  await dispatch("openai-responses", {
    type: "file.upload", message: query,
    files: [{ name: "name.txt", type: "text/plain", content: Buffer.from("data").toString("base64") }],
  })
  assert.equal(streams.length, 3)
  assert.deepEqual(rankers, streams)
  const notices = frames.filter(m => m.type === "skill.auto_matched")
  assert.equal(notices.length, 2)
  for (const notice of notices) assert.deepEqual(notice.skills, [{ name: "fixture", confidence: 82 }])
  await dispatch("gemini", { type: "chat.create", message: query, chat_context: { skill_ids: [] } })
  assert.equal(streams.length, 4)
  assert.equal(rankers.length, 3)

  // A shared engine cannot inherit the previous thread's override or retain
  // startup credentials for a match outside a chat turn.
  live = { ...startup, protocol: "anthropic", base_url: "http://127.0.0.1:3", model_name: "live", api_key: "live-key" }
  await Promise.all([
    skills.matchSkills(query, undefined, { ...startup, protocol: "gemini", model_name: "concurrent" }),
    skills.matchSkills(query),
  ])
  assert.deepEqual(rankers.slice(3), [
    ["gemini", startup.base_url, "concurrent", startup.api_key],
    ["anthropic", live.base_url, "live", live.api_key],
  ])
  assert.deepEqual(await skills.matchSkills(query, AbortSignal.abort()), [])
  assert.equal(rankers.length, 5)
})
