// From companion: node --import tsx scripts/memory-eval-988.cjs prepare|run <new-output-directory>
// run uses the current configured provider. prepare is offline. No answer key is read here.
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createHash } = require("node:crypto")

const file = path.join(__dirname, "../tests/fixtures/memory-eval-988/cases.json")
const cases = JSON.parse(fs.readFileSync(file, "utf8"))
const instruction = '只依据本线程内的原始材料作答；若有必要可用 thread_recall。请仅输出 JSON，格式 {"mode":"answer|clarify|abstain","answer":"答复","source_id":"所引原始消息 ID","quote":"逐字引用支持答复的一句原文"}。未保留所求原件时弃答，可引用原件失效说明；对象不明时澄清。用提问的语言回答。'
const padding = "背景资料仅列纸张计数，装订检查与分类练习。"
const publicHash = createHash("sha256").update(fs.readFileSync(file)).digest("hex")
const productSources = ["llm/adapter.ts", "llm/context-budget.ts", "llm/context-compaction-summary.ts",
  "llm/context-handoff-generator.ts", "llm/context-budget-m2.ts", "llm/llm-extract.ts",
  "llm/providers/openai.ts", "llm/providers/anthropic.ts", "tool/companion-dispatch.ts",
  "threads/thread-recall.ts", "threads/thread-manager.ts"]
function sourceHashes() {
  return Object.fromEntries(productSources.map(name => [name,
    createHash("sha256").update(fs.readFileSync(path.join(__dirname, "../src", name))).digest("hex")]))
}

function buildHistory(card, contextWindow) {
  const ordinal = cases.findIndex(item => item.id === card.id)
  const current = [], foreign = []
  function add(role, content, id) { current.push({ role, content, id }) }
  // Rotate sources across the beginning, middle and end of the omitted region.
  // No expected answer, category or oracle-derived locator is encoded in the prompt.
  for (let i = 0; i < ordinal % 3 * 4; i++) add(i % 2 ? "assistant" : "user", ("纸张检查第" + i + "批。" + padding).repeat(46))
  for (const msg of card.messages) {
    const row = { id: msg.id, role: msg.role, content: "[" + msg.id + "] " + msg.text }
    if (msg.scope === "foreign") foreign.push(row)
    else current.push(row)
  }
  // This discardable mock inventory crosses the real configured context threshold.
  // It has no question or evidence. The retained tail stays small on the provider wire.
  add("user", "下面是一份重复计数的合成盘点底稿。")
  add("assistant", padding.repeat(Math.ceil(contextWindow / padding.length)))
  add("user", "这一轮盘点已经结束。")
  add("assistant", "收到。")
  return { current, foreign }
}

async function run(output) {
  const originalData = process.env.CMSPARK_DATA_DIR || path.join(os.homedir(), ".cmspark-agent")
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-memory-eval-"))
  process.env.CMSPARK_DATA_DIR = scratch
  const cfg = require("../src/config")
  let config
  try {
    // Only borrow the selected LLM configuration in memory. All subsequently loaded
    // paths, skills, tools, logs and archives belong to a new, empty data root.
    process.env.CMSPARK_DATA_DIR = originalData
    config = structuredClone(cfg.getConfig().llm)
  } finally {
    process.env.CMSPARK_DATA_DIR = scratch
    cfg.clearConfigCache()
  }
  if (!config.api_key || !config.model_name) throw new Error("configured provider unavailable")
  if (config.context_compaction === "off" || config.context_compaction === "prompt" || config.context_compaction_m2 === false)
    throw new Error("current settings have disabled automatic H1")
  process.env.HOME = scratch
  process.env.USERPROFILE = scratch
  await cfg.initDataDir()
  const { chatCreate } = require("../src/llm/adapter")
  const { SkillEngine } = require("../src/skills/skill-engine")
  const { HistoryStore } = require("../src/history/store")
  const { seedThreadManagerForTests, createToolExecutor } = require("../src/server")
  const { OpenAIProvider } = require("../src/llm/providers/openai")
  const { AnthropicProvider } = require("../src/llm/providers/anthropic")
  const { estimateMessagesTokens } = require("../src/llm/context-budget")
  const { logger } = require("../src/logger")
  const { providerModelLimits } = require("../src/llm/output-budget")
  const { reasoningParams } = require("../src/llm/reasoning-effort")
  const { effectiveContextWindow } = cfg
  const contextWindow = effectiveContextWindow(config.context_window).effective
  const tm = seedThreadManagerForTests()
  const skills = new SkillEngine(), historyStore = new HistoryStore()
  const execute = createToolExecutor({ send() {} })
  let met = null
  const previousLog = logger.info.bind(logger)
  logger.info = (event, data, source) => {
    if (event === "llm.usage" && data?.kind === "chat" && met)
      met.chatUsage.push({ input: data.prompt_tokens, output: data.completion_tokens, total: data.total_tokens })
    return previousLog(event, data, source)
  }
  for (const Provider of [OpenAIProvider, AnthropicProvider]) {
    const complete = Provider.prototype.complete
    Provider.prototype.complete = async function (params) {
      const start = Date.now()
      const kind = String(params.messages[0]?.content).includes("compact structured working memory") ? "h1" : "other"
      const receipt = { kind, requested_effort: params.reasoning_effort, input_estimate: estimateMessagesTokens(params.messages) }
      met?.aux.push(receipt)
      try {
        const result = await complete.call(this, params)
        if (result.usage) receipt.usage = { input: result.usage.prompt_tokens, output: result.usage.completion_tokens, total: result.usage.total_tokens }
        return result
      } finally { receipt.ms = Date.now() - start }
    }
    const stream = Provider.prototype.streamChat
    Provider.prototype.streamChat = async function* (params) {
      // Fail before transmission if a broken compact pass would send the huge padding.
      if (estimateMessagesTokens(params.messages) > 18_000) throw Error("fixture did not compact")
      yield* stream.call(this, params)
    }
  }
  const manifest = { case_sha256: publicHash, model: config.model_name, protocol: config.protocol || "openai",
    context_window: contextWindow, auxiliary_reasoning_preference: config.auxiliary_reasoning_effort || "low",
    chat_reasoning_preference: config.reasoning_effort ?? null, temperature: config.temperature, concurrency: 1,
    source: "Hand-authored public synthetic fixtures. One attempt per case.", started: new Date().toISOString(),
    source_sha256: sourceHashes(), timeout_ms: 180000,
    auxiliary_wire_fields: reasoningParams(providerModelLimits(config)?.support || "unsupported",
      config.auxiliary_reasoning_effort || "low", config.protocol || "openai") }
  fs.writeFileSync(path.join(output, "run.json"), JSON.stringify(manifest, null, 2))
  try {
    for (const [index, card] of cases.entries()) {
      const thread = tm.create("Synthetic exercise", card.id)
      tm.update(thread.id, { tool_whitelist: ["thread_recall"] })
      const input = buildHistory(card, contextWindow)
      if (input.foreign.length) {
        const other = tm.create("Other synthetic exercise")
        for (const row of input.foreign) tm.addMessage(other.id, { ...row, thread_id: other.id })
      }
      for (const row of input.current) tm.addMessage(thread.id, { ...row, thread_id: thread.id })
      const start = Date.now()
      met = { aux: [], chatUsage: [], compactions: [], reads: [] }
      let done, failed = false, chatError = false
      const runStats = {}
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 180000)
      try {
        await chatCreate({ config, threadId: thread.id, message: card.question + "\n" + instruction, skillIds: [], knowledgeIds: [],
          threadManager: tm, skillEngine: skills, historyStore, signal: controller.signal, runStats,
          executeTool: async (id, name, params, signal) => {
            if (name !== "thread_recall") return { success: false, error: "Tool outside exercise" }
            const result = await execute(id, name, { ...params, __thread_id: thread.id }, signal)
            met.reads.push((result.data?.hits ?? []).map(hit => hit.message_id))
            return result
          },
          sendToExtension(event) {
            if (event.type === "thread.context_compacted") met.compactions.push({ mode: event.mode, dropped: event.dropped_count, before: event.tokens_before, after: event.tokens_after })
            if (event.type === "chat.done") done = event.message_id
            if (event.type === "chat.error") chatError = true
          },
        })
      } catch { failed = true } finally { clearTimeout(timer) }
      const messages = tm.getMessages(thread.id)
      const reply = done && messages.find(msg => msg.id === done && msg.role === "assistant")
      const outcome = controller.signal.aborted ? "timeout" : runStats.terminal || (reply ? "answered" : chatError ? "provider_error" : "missing_reply")
      const result = { id: card.id, response: reply?.content || "", failed: failed || !reply || outcome !== "answered", outcome,
        chat_error_seen: chatError, ms: Date.now() - start, ...met }
      fs.appendFileSync(path.join(output, "responses.jsonl"), JSON.stringify(result) + "\n")
      console.log((index + 1) + "/" + cases.length, card.id, result.failed ? "error" : "ok", met.compactions[0]?.mode || "no-compact", result.ms + "ms")
      // Provider-wide failures must be diagnosed before continuing a paid batch.
      if (result.failed && index === 0) throw Error("first case failed; inspect the bounded metric receipt")
    }
  } finally {
    historyStore.close()
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

async function main() {
  const [mode, directory] = process.argv.slice(2)
  if (!directory || !["prepare", "run"].includes(mode)) throw Error("usage: prepare|run <new-output-directory>")
  fs.mkdirSync(directory, { recursive: false, mode: 0o700 })
  if (mode === "prepare") {
    fs.writeFileSync(path.join(directory, "questions.json"), JSON.stringify(cases.map(c => ({ ...c, instruction })), null, 2))
    console.log(cases.length, "synthetic questions", publicHash)
  } else await run(directory)
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { cases, instruction, buildHistory, publicHash }
