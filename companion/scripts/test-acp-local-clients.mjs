// Optional macOS gate. Use compiled production code, two installed ACP clients
// and a loopback-only deterministic Chat Completions fixture. No real accounts.
// After tsc -p tsconfig.test.json: node scripts/test-acp-local-clients.mjs
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"

const require = createRequire(import.meta.url)
assert.equal(process.platform, "darwin", "Requires the macOS sandbox and locally installed CLI clients")
const clients = process.argv.slice(2)
if (!clients.length) clients.push("kimi", "opencode")
for (const id of clients) {
  assert.ok(["kimi", "opencode"].includes(id))
  fs.accessSync(`/opt/homebrew/bin/${id}`, fs.constants.X_OK)
}
const home = fs.realpathSync(os.homedir())
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "acp-local-")))
assert.ok(!root.startsWith(home + "/"))
const folder = part => {
  const dir = path.join(root, part)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
for (const name of Object.keys(process.env)) delete process.env[name]
Object.assign(process.env, {
  LANG: "en_US.UTF-8", PATH: "/opt/homebrew/bin:/usr/bin:/bin",
  HOME: root, TMPDIR: root, CMSPARK_DATA_DIR: folder("test-data"), CMSPARK_SKIP_LOGIN_ENV: "1",
  NO_COLOR: "1", DO_NOT_TRACK: "1", XDG_DATA_HOME: folder("data"), XDG_STATE_HOME: folder("state"),
  XDG_CONFIG_HOME: folder("config"), XDG_CACHE_HOME: folder("cache"), KIMI_CODE_HOME: folder("kimi"),
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
  FIXTURE_API_KEY: "local-only",
})
const workspace = folder("repo")
const profile = `(version 1)(allow default)
(deny file-read* (subpath ${JSON.stringify(home)}))
(deny file-write*)(allow file-write* (subpath ${JSON.stringify(root)})(literal "/dev/null"))
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))`

let calls = [], first, second, answer
const server = http.createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end()
    return
  }
  const parts = []
  for await (const chunk of req) parts.push(chunk)
  const body = JSON.parse(Buffer.concat(parts).toString())
  const messages = body.messages || []
  const has = (role, text) => messages.some(m => m.role === role && JSON.stringify(m.content).includes(text))
  const later = has("user", second)
  calls.push({ first: has("user", first), prior: has("assistant", answer), later })
  const output = later ? "FOLLOWUP_OK" : answer
  const header = { id: "chatcmpl-local", model: "fixture", created: Math.floor(Date.now() / 1000) }
  const usage = { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 }
  if (body.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    for (const [delta, finish_reason] of [[{ role: "assistant", content: output }, null], [{}, "stop"]]) {
      const chunk = { ...header, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], usage }
      res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    res.end("data: [DONE]\n\n")
  } else {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ ...header, object: "chat.completion", usage,
      choices: [{ index: 0, message: { role: "assistant", content: output }, finish_reason: "stop" }] }))
  }
})

try {
  const { initDataDir, saveConfig } = require("../.test-dist/src/config")
  await initDataDir()
  const { AcpManager } = require("../.test-dist/src/acp/manager")
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const endpoint = `http://127.0.0.1:${server.address().port}/v1`
  fs.writeFileSync(path.join(process.env.KIMI_CODE_HOME, "config.toml"), `default_model = "local/fixture"
telemetry = false
[providers.local]
type = "openai"
base_url = "${endpoint}"
api_key = "local-only"
[models."local/fixture"]
provider = "local"
model = "fixture"
max_context_size = 128000
capabilities = ["tool_use"]
`)
  fs.writeFileSync(path.join(folder("config/opencode"), "opencode.json"), JSON.stringify({
    model: "local/fixture", small_model: "local/fixture",
    providers: { local: { name: "Loopback", env: ["FIXTURE_API_KEY"],
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: endpoint }, models: { fixture: { name: "Local test" } } } },
  }))
  for (const id of clients) {
    saveConfig({ acp: { enabled: true, servers: { [id]: { enabled: true, display_name: id,
      transport: "stdio", protocol: "acp", command: "/usr/bin/sandbox-exec",
      args: ["-p", profile, `/opt/homebrew/bin/${id}`, "acp"],
      policy: { profile: "review_readonly", session_timeout_ms: 25000 } } } },
      coding_handoff: { open_local_terminal: false } })
    const manager = new AcpManager()
    calls = []
    first = randomUUID()
    second = randomUUID()
    answer = randomUUID()
    try {
      const owner = manager.propose({ threadId: "demo", agentId: id, goal: first, workspaceRoot: workspace })
      assert.ok(owner.ok, owner.error)
      const a = await manager.start(owner.session.session_id)
      assert.ok(a.ok, a.error)
      assert.equal(a.session.agent_output_text?.trim(), answer)
      const child = manager.followup({ parentSessionId: a.session.session_id, goal: second, continuation: "resume" })
      assert.ok(child.ok, child.error)
      const b = await manager.start(child.session.session_id, { admitted: false, resumeConfirmed: true })
      assert.ok(b.ok, b.error)
      assert.equal(b.session.agent_output_text?.trim(), "FOLLOWUP_OK")
      assert.ok(calls.some(c => c.first && c.prior && c.later), "no original question and answer in the real resumed request")
      assert.equal(b.session.execution_phase, "released")
      console.log(`PASS ${id}: two ACP processes, historical pair in second request, only fresh answer handed back (${calls.length} loopback calls)`)
    } finally { await manager.shutdown() }
  }
} finally {
  server.closeAllConnections()
  server.close()
  fs.rmSync(root, { recursive: true, force: true })
}
