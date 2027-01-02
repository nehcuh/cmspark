import test, { after, before, type TestContext } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-agent-test-usage-"))

let chatCreate: typeof import("../src/llm/adapter").chatCreate
let generateThreadTitle: typeof import("../src/llm/adapter").generateThreadTitle
let ThreadManager: typeof import("../src/threads/thread-manager").ThreadManager
let SkillEngine: typeof import("../src/skills/skill-engine").SkillEngine
let saveConfig: typeof import("../src/config").saveConfig

// Track logger calls for verification
const logEvents: Array<{ level: string; event: string; data: Record<string, unknown> }> = []

let originalCreate: any = undefined
let completionsProto: any = undefined

before(async () => {
  process.env.HOME = tempHome
  // Windows: os.homedir() ignores HOME — pin DATA_DIR explicitly or config.ts
  // captures the real ~/.cmspark-agent at module load.
  process.env.CMSPARK_DATA_DIR = path.join(tempHome, ".cmspark-agent")
  delete process.env.DEEPSEEK_API_KEY

  const adapter = await import("../src/llm/adapter")
  const threadManager = await import("../src/threads/thread-manager")
  const config = await import("../src/config")
  const skillEngine = await import("../src/skills/skill-engine")

  chatCreate = adapter.chatCreate
  generateThreadTitle = adapter.generateThreadTitle
  ThreadManager = threadManager.ThreadManager
  saveConfig = config.saveConfig
  SkillEngine = skillEngine.SkillEngine

  await config.initDataDir()

  // Patch logger to capture events (adapter uses logger.info/warn/error, not logger.log).
  const loggerMod = await import("../src/logger")
  const originalLogger = {
    log: loggerMod.logger.log,
    debug: loggerMod.logger.debug,
    info: loggerMod.logger.info,
    warn: loggerMod.logger.warn,
    error: loggerMod.logger.error,
  }
  loggerMod.logger.log = (level: string, event: string, data: Record<string, unknown> = {}, source?: string) => {
    logEvents.push({ level, event, data })
    originalLogger.log(level as any, event, data, source || "test")
  }
  loggerMod.logger.debug = (event: string, data?: Record<string, unknown>, source?: string) => {
    logEvents.push({ level: "debug", event, data: data || {} })
    originalLogger.debug(event, data, source || "test")
  }
  loggerMod.logger.info = (event: string, data?: Record<string, unknown>, source?: string) => {
    logEvents.push({ level: "info", event, data: data || {} })
    originalLogger.info(event, data, source || "test")
  }
  loggerMod.logger.warn = (event: string, data?: Record<string, unknown>, source?: string) => {
    logEvents.push({ level: "warn", event, data: data || {} })
    originalLogger.warn(event, data, source || "test")
  }
  loggerMod.logger.error = (event: string, data?: Record<string, unknown>, source?: string) => {
    logEvents.push({ level: "error", event, data: data || {} })
    originalLogger.error(event, data, source || "test")
  }

  // Patch OpenAI completions.create to avoid real network calls.
  const openaiMod = await import("openai")
  const OpenAI = (openaiMod as any).default || openaiMod
  const dummyClient = new OpenAI({ baseURL: "http://localhost:9999", apiKey: "sk-test" })
  completionsProto = Object.getPrototypeOf(dummyClient.chat.completions)
  originalCreate = completionsProto.create
  completionsProto.create = async function (params: any, _options?: any) {
    const requestLog = logEvents.find(e => e.event === "openai.mock.create")
    if (!requestLog) {
      // Mark that create was called so tests can inspect call count if needed.
      logEvents.push({ level: "debug", event: "openai.mock.create", data: { stream: params.stream } })
    }

    if (params.stream) {
      return mockStream()
    }
    return mockNonStream()
  }
})

after(() => {
  if (completionsProto && originalCreate) {
    completionsProto.create = originalCreate
  }
  fs.rmSync(tempHome, { recursive: true, force: true })
})

// Mutable mock state so each test can configure the desired response.
let mockStreamChunks: any[] = []
let mockNonStreamResponse: any = {}

async function* mockStream() {
  for (const chunk of mockStreamChunks) {
    yield chunk
  }
}

function mockAttempts(t: TestContext, ...attempts: unknown[][]) {
  t.mock.method(completionsProto, "create", async function* () {
    const chunks = attempts.shift()
    assert.ok(chunks, "unexpected provider request")
    for (const chunk of chunks) {
      if (chunk instanceof Error) throw chunk
      yield chunk
    }
  })
}

function snapshot(total: number) {
  return { choices: [], usage: { prompt_tokens: 10, completion_tokens: total - 10, total_tokens: total } }
}

const reply = { choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] }
const reasoningOnly = { choices: [{ delta: { reasoning_content: "thinking" }, finish_reason: "stop" }] }

async function mockNonStream() {
  return mockNonStreamResponse
}

function buildMockParams(overrides: {
  executeTool?: (id: string, name: string, params: any) => Promise<any>
} = {}) {
  const manager = new ThreadManager()
  const thread = manager.create("usage test", "test-usage-01")
  const skillEngine = new SkillEngine()

  const sentMessages: any[] = []

  return {
    threadId: thread.id,
    runStats: { toolCalls: 0, closingTurnToolCalls: 0, totalTokens: 0, terminal: null },
    message: "hello",
    skillIds: [],
    config: {
      base_url: "http://localhost:9999",
      api_key: "sk-test",
      model_name: "test-model",
      temperature: 0.5,
      context_window: 4000,
    },
    threadManager: manager,
    skillEngine,
    historyStore: { record: () => 0 } as any,
    sendToExtension: (data: any) => {
      sentMessages.push(data)
    },
    executeTool: overrides.executeTool || (async () => ({ success: true, data: {} })),
    getSentMessages: () => sentMessages,
  }
}

function clearLogEvents() {
  logEvents.length = 0
}

// --- chatCreate streaming usage tests ---

test("chatCreate logs llm.usage when terminal chunk carries usage", async () => {
  clearLogEvents()
  mockStreamChunks = [
    { choices: [{ delta: { content: "Hi" } }] },
    { choices: [{ delta: { content: " there" } }] },
    {
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 8 } },
    },
  ]

  const params = buildMockParams()
  await chatCreate({ ...params, surface: "desktop" })

  const usageEvents = logEvents.filter(e => e.event === "llm.usage")
  assert.equal(usageEvents.length, 1, "Should log exactly one llm.usage event")

  const event = usageEvents[0]
  assert.equal(event.level, "info")
  assert.equal(event.data.thread_id, params.threadId)
  assert.equal(event.data.model, "test-model")
  assert.equal(event.data.cached_input_tokens, 8)
  assert.equal(event.data.protocol, "openai")
  assert.equal(event.data.base_host, "localhost")
  assert.equal(event.data.kind, "chat")
  assert.equal(event.data.surface, "desktop")
  assert.equal(event.data.setup_change, "first")
  assert.equal(event.data.repeat_round, false)
  assert.equal(event.data.companion_version, (await import("../src/cli-version")).resolveCliVersion())
  assert.ok(!JSON.stringify(event.data).includes("You are CMspark"))
  assert.equal(event.data.round, 1)
  assert.equal(event.data.prompt_tokens, 10)
  assert.equal(event.data.completion_tokens, 2)
  assert.equal(event.data.total_tokens, 12)
})

test("same-thread turns compare setup without logging keys or retaining prompts on disk", async () => {
  clearLogEvents()
  const params = buildMockParams()
  mockStreamChunks = [reply, snapshot(15)]
  await chatCreate(params)
  await chatCreate({ ...params, message: "second turn" })
  const changed = { ...params, config: { ...params.config, model_name: "different" } }
  await chatCreate(changed)
  const stored = params.threadManager.getLiveMirror(params.threadId)?.lastSetup
  assert.ok(stored)
  params.threadManager.clearLiveMirror(params.threadId)
  await chatCreate(changed)
  const rows = logEvents.filter(e => e.event === "llm.usage" && e.data.kind === "chat").map(e => e.data)
  assert.deepEqual(rows.map(d => [d.setup_scope, d.setup_change, d.repeat_round]), [
    ["initial", "first", false], ["turn", "unchanged", false], ["turn", "route", false], ["initial", "first", false],
  ])
  for (const digest of Object.values(stored)) {
    assert.match(digest, /^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify([rows, params.threadManager.get(params.threadId)]).includes(digest))
  }
})

test("uses the final cumulative usage snapshot once for both the log and loop budget", async t => {
  clearLogEvents()
  mockAttempts(t, [snapshot(11), reply, snapshot(15), snapshot(15)])
  const params = buildMockParams()
  await chatCreate(params)
  assert.deepEqual(logEvents.filter(e => e.event === "llm.usage").map(e => e.data.total_tokens), [15])
  assert.equal(params.runStats.totalTokens, 15)
})

test("a partial or invalid trailing total cannot wipe out earlier metering", async t => {
  clearLogEvents()
  mockAttempts(t, [snapshot(13), reply, { choices: [], usage: { total_tokens: -1 } }, { choices: [], usage: {} }])
  const params = buildMockParams()
  await chatCreate(params)
  assert.deepEqual(logEvents.filter(e => e.event === "llm.usage").map(e => e.data.total_tokens), [13])
  assert.equal(params.runStats.totalTokens, 13)
})

test("counts a reasoning retry with unreported usage as unknown, without inventing tokens", async t => {
  clearLogEvents()
  mockAttempts(t, [reasoningOnly], [reply, snapshot(14)])
  const params = buildMockParams()
  await chatCreate(params)
  const usage = logEvents.filter(e => e.event === "llm.usage").map(e => e.data)
  assert.deepEqual(usage.map(u => [u.round, u.retry_cause, u.total_tokens]), [[1, "empty", undefined], [1, undefined, 14]])
  assert.equal(usage[0].cached_input_tokens, undefined)
  assert.deepEqual(usage.map(u => [u.setup_change, u.repeat_round]), [["first", false], ["system", true]])
  assert.equal(params.runStats.totalTokens, 14)
})

test("settles a metered reasoning retry and its failed follow-up independently", async t => {
  clearLogEvents()
  mockAttempts(t, [reasoningOnly, snapshot(12), snapshot(13)], [snapshot(11), snapshot(14), new Error("stream failed")])
  const params = buildMockParams()
  await chatCreate(params)
  const usage = logEvents.filter(e => e.event === "llm.usage").map(e => e.data)
  assert.deepEqual(usage.map(u => [u.retry_cause, u.total_tokens]), [["empty", 13], [undefined, 14]])
  assert.equal(params.runStats.totalTokens, 27)
  assert.equal(params.runStats.terminal, "error")
})

test("counts each interrupted transport attempt in the same round, even without usage", async t => {
  clearLogEvents()
  mockAttempts(t, [new Error("Premature close")], [snapshot(12), new Error("Premature close")], [reply, snapshot(14)])
  const params = buildMockParams()
  await chatCreate(params)
  const usage = logEvents.filter(e => e.event === "llm.usage").map(e => e.data)
  assert.deepEqual(usage.map(u => [u.round, u.total_tokens]), [[1, undefined], [1, 12], [1, 14]])
  assert.deepEqual(usage.map(u => [u.setup_change, u.repeat_round]),
    [["first", false], ["unchanged", true], ["unchanged", true]])
  assert.equal(params.runStats.totalTokens, 26)
})

test("aborting during recovery does not count a retry that never reached the provider", async t => {
  clearLogEvents()
  mockAttempts(t, [reasoningOnly, snapshot(12), snapshot(13)])
  const params = buildMockParams()
  const controller = new AbortController()
  await assert.rejects(chatCreate({ ...params, signal: controller.signal, sendToExtension: event => {
    if (event.type === "chat.reasoning" && event.retrying) controller.abort()
  } }), { name: "AbortError" })
  assert.deepEqual(logEvents.filter(e => e.event === "llm.usage").map(e => e.data.total_tokens), [13])
  assert.equal(params.runStats.totalTokens, 13)
})

test("chatCreate counts completed chat with unknown cache usage", async () => {
  clearLogEvents()
  mockStreamChunks = [
    { choices: [{ delta: { content: "Hi" } }] },
    { choices: [{ delta: { content: " there" } }] },
    { choices: [] },
  ]

  const params = buildMockParams()
  await assert.doesNotReject(async () => chatCreate(params))

  const usageEvents = logEvents.filter(e => e.event === "llm.usage")
  assert.equal(usageEvents.length, 1)
  assert.equal(usageEvents[0].data.cached_input_tokens, undefined)
  assert.equal(usageEvents[0].data.prompt_tokens, undefined)
})

test("chatCreate includes reasoning_tokens when present in usage details", async () => {
  clearLogEvents()
  mockStreamChunks = [
    { choices: [{ delta: { content: "Answer" } }] },
    {
      choices: [],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 5,
        total_tokens: 25,
        completion_tokens_details: { reasoning_tokens: 3 },
      },
    },
  ]

  const params = buildMockParams()
  await chatCreate(params)

  const event = logEvents.find(e => e.event === "llm.usage")
  assert.ok(event)
  assert.equal(event!.data.reasoning_tokens, 3)
})

// --- chatCreate chat.user echo (F1 client_message_id) ---

test("chatCreate echoes client_message_id in chat.user when client provided it", async () => {
  clearLogEvents()
  mockStreamChunks = [
    { choices: [{ delta: { content: "Hi" } }] },
    { choices: [] },
  ]

  const params = buildMockParams()
  await chatCreate({ ...params, clientMessageId: "thread-1_user_1724000000000" })

  const echo = params.getSentMessages().find((m) => m.type === "chat.user")
  assert.ok(echo, "chat.user echo must be sent")
  assert.equal(echo.client_message_id, "thread-1_user_1724000000000")
  assert.ok(echo.message_id, "persisted companion id still present")
  assert.notEqual(echo.message_id, echo.client_message_id)
})

test("chatCreate omits client_message_id in chat.user when not provided", async () => {
  clearLogEvents()
  mockStreamChunks = [
    { choices: [{ delta: { content: "Hi" } }] },
    { choices: [] },
  ]

  const params = buildMockParams()
  await chatCreate(params)

  const echo = params.getSentMessages().find((m) => m.type === "chat.user")
  assert.ok(echo, "chat.user echo must be sent")
  assert.equal("client_message_id" in echo, false)
})

// --- generateThreadTitle usage tests ---

test("generateThreadTitle logs llm.usage when response carries usage", async () => {
  clearLogEvents()
  mockNonStreamResponse = {
    choices: [{ message: { content: "示例标题" } }],
    usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 },
  }

  const manager = new ThreadManager()
  const thread = manager.create("", "test-title-01")
  manager.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "hello world this is a long message" })
  manager.addMessage(thread.id, { thread_id: thread.id, role: "assistant", content: "this is a long assistant response for title generation" })

  const sentMessages: any[] = []
  await generateThreadTitle({
    threadId: thread.id,
    threadManager: manager,
    config: {
      base_url: "http://localhost:9999",
      api_key: "sk-test",
      model_name: "title-model",
      temperature: 0.3,
      context_window: 4000,
    },
    sendToExtension: (data: any) => sentMessages.push(data),
  })

  const usageEvents = logEvents.filter(e => e.event === "llm.usage")
  assert.equal(usageEvents.length, 1, "Should log exactly one llm.usage event for title")

  const event = usageEvents[0]
  assert.equal(event.level, "info")
  assert.equal(event.data.thread_id, thread.id)
  assert.equal(event.data.model, "title-model")
  assert.equal(event.data.kind, "title")
  assert.equal(event.data.prompt_tokens, 50)
  assert.equal(event.data.completion_tokens, 5)
  assert.equal(event.data.total_tokens, 55)
})

test("generateThreadTitle counts completed requests with unknown cache usage", async () => {
  clearLogEvents()
  mockNonStreamResponse = {
    choices: [{ message: { content: "无 usage" } }],
  }

  const manager = new ThreadManager()
  const thread = manager.create("", "test-title-02")
  manager.addMessage(thread.id, { thread_id: thread.id, role: "user", content: "hello world this is a long message" })
  manager.addMessage(thread.id, { thread_id: thread.id, role: "assistant", content: "this is a long assistant response for title generation" })

  await assert.doesNotReject(async () =>
    generateThreadTitle({
      threadId: thread.id,
      threadManager: manager,
      config: {
        base_url: "http://localhost:9999",
        api_key: "sk-test",
        model_name: "title-model",
        temperature: 0.3,
        context_window: 4000,
      },
      sendToExtension: () => {},
    })
  )

  const usageEvents = logEvents.filter(e => e.event === "llm.usage")
  assert.equal(usageEvents.length, 1)
  assert.equal(usageEvents[0].data.cached_input_tokens, undefined)
  assert.equal(usageEvents[0].data.prompt_tokens, undefined)
})

test("the visible cache receipt counts real attempts and only pairs with a reported denominator", async t => {
  const hit = { choices: [], usage: { prompt_tokens: 16, prompt_tokens_details: { cached_tokens: 12 } } }
  mockAttempts(t, [reasoningOnly], [reply, hit, hit, { choices: [], usage: { total_tokens: 19 } }])
  const params = buildMockParams()
  await chatCreate(params)
  const receipt = { requests: 2, reported: 1, input_tokens: 16, cached_input_tokens: 12 }
  assert.deepEqual(params.getSentMessages().find(row => row.type === "chat.done").prompt_cache, receipt)
  const archived: any = params.threadManager.getMessages(params.threadId).at(-1)
  assert.deepEqual(archived.prompt_cache, receipt)
})

test("a zero read differs from an unknown, missing or impossible count", async t => {
  const usage = (n?: number) => ({ choices: [], usage: { prompt_tokens: 6, prompt_tokens_details: { cached_tokens: n } } })
  const values = [undefined, -1, 7, 2.5, 0]
  mockAttempts(t, ...values.map(n => [reply, usage(n)]))
  for (const value of values) {
    const params = buildMockParams()
    await chatCreate(params)
    assert.deepEqual(params.getSentMessages().find(row => row.type === "chat.done").prompt_cache, value === 0
      ? { requests: 1, reported: 1, input_tokens: 6, cached_input_tokens: 0 }
      : { requests: 1, reported: 0 })
  }
})
