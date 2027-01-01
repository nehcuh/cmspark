import test, { after, before, type TestContext } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "acp-receipts-")))
process.env.CMSPARK_DATA_DIR = root
process.env.CMSPARK_SKIP_LOGIN_ENV = "1"
let AcpManager: typeof import("../src/acp/manager").AcpManager
let saveConfig: typeof import("../src/config").saveConfig
before(async () => {
  const config = await import("../src/config")
  await config.initDataDir()
  saveConfig = config.saveConfig
  AcpManager = (await import("../src/acp/manager")).AcpManager
})
after(() => fs.rmSync(root, { recursive: true, force: true }))

function setup(t: TestContext, behavior: object = {}) {
  const workspace = fs.mkdtempSync(path.join(root, "repo-"))
  const file = path.join(workspace, "sample.md")
  fs.writeFileSync(file, "initial")
  const configure = (env = {}) => saveConfig({ acp: { enabled: true, servers: { peer: {
    enabled: true, display_name: "Local controlled peer", command: process.execPath, transport: "stdio",
    args: [path.resolve("tests/fixtures/acp-turns.cjs")], protocol: "auto", env,
    policy: { profile: "review_readonly", session_timeout_ms: 5000 },
  } } }, coding_handoff: { open_local_terminal: false } } as any)
  configure()
  const manager = new AcpManager()
  t.after(async () => { await manager.shutdown() })
  const change = (value: object) => fs.writeFileSync(path.join(workspace, "behavior.json"), JSON.stringify(value))
  change(behavior)
  const events: unknown[] = []
  manager.onEvent(event => events.push(JSON.parse(JSON.stringify(event))))
  const offer = manager.propose({ threadId: "owner", agentId: "peer", workspaceRoot: workspace, goal: "第一问", mode: "propose_diff" })
  assert.ok(offer.ok)
  const session = offer.session
  const run = () => manager.start(session.session_id)
  const trace = () => fs.readFileSync(path.join(workspace, "trace.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line))
  return { manager, session, file, workspace, change, configure, events, run, trace }
}

test("only the live session's public answer reaches handback and timeline", async t => {
  const f = setup(t, { noise: true })
  assert.ok((await f.run()).ok)
  assert.equal(f.session.agent_output_text, "新回答")
  assert.doesNotMatch(JSON.stringify([f.events, f.session.timeline, f.session.handback_text]), /PRIVATE_/)
  assert.equal((f.events.at(-1) as any).stop_reason, "end_turn")
  assert.equal((f.events.at(-1) as any).terminal_kind, "closed")
})

for (const stop of ["refusal", "cancelled", "max_tokens", "max_turn_requests", "surprise", "missing"]) {
  test(`ACP *${stop}* cannot deliver an actionable diff or report success`, async t => {
    const f = setup(t, { stop, noReason: stop === "missing",
      output: "```diff\n--- /dev/null\n+++ b/test.md\n@@ -0,0 +1 @@\n+new\n```" })
    const result = await f.run()
    assert.equal(result.ok, false)
    assert.equal(f.session.partial, true)
    const kind = stop === "cancelled" ? "cancelled" : "failed"
    assert.equal(f.session.terminal_kind, kind)
    assert.equal((f.events.at(-1) as any).terminal_kind, kind)
    assert.equal((f.events.at(-1) as any).stop_reason, ["surprise", "missing"].includes(stop) ? "invalid" : stop)
    assert.ok(!f.session.pending_diffs?.some(diff => diff.applyable))
    assert.equal(f.session.execution_phase, "released")
    assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 1)
  })
}

for (const allowed of [true, false]) test(`use the offered one-shot option with the matching tool id, allowed=${allowed}`, async t => {
  const f = setup(t, { permission: {} })
  const decisions: unknown[] = []
  f.manager.permissionGate = async info => { decisions.push(info); return allowed }
  assert.ok((await f.run()).ok)
  assert.equal(decisions.length, 1)
  assert.match(JSON.stringify(decisions), /sample\.md/)
  const reply = f.trace().find(m => m.id === "permission")
  assert.deepEqual(reply.result, { outcome: { outcome: "selected", optionId: allowed ? "yes-once-41" : "no-once-17" } })
  const tools = f.session.timeline?.filter(row => row.kind === "tool") || []
  assert.equal(tools.length, 1)
  assert.equal(tools[0].status, allowed ? "done" : "error")
  assert.equal(tools[0].path, "sample.md")
  assert.equal(tools[0].label, "Read")
})

for (const [why, permission, tool] of [
  ["wrong session", { sessionId: "other" }, {}],
  ["missing target", { toolCall: { toolCallId: "unrelated" } }, {}],
  ["changed path", { toolCall: { toolCallId: "read-doc", locations: [{ path: "other.md" }] } }, {}],
  ["persistent only", { options: [{ kind: "allow_always", optionId: "yes" }] }, {}],
  ["ambiguous", { options: [{ kind: "allow_once", optionId: "x" }, { kind: "allow_always", optionId: "x" }] }, {}],
  ["execute", {}, { kind: "execute" }],
  ["unreviewed input", {}, { rawInput: { path: "sample.md", command: "test" } }],
  ["outside", {}, { rawInput: {}, locations: [{ path: "../sample.md" }] }],
] as const) test(`unsafe permission refused without asking: ${why}`, async t => {
  const f = setup(t, { permission, tool })
  let asks = 0
  f.manager.permissionGate = async () => { asks++; return true }
  await f.run()
  assert.equal(asks, 0)
  const reply = f.trace().find(m => m.id === "permission")
  assert.equal(reply.result.outcome.outcome, "cancelled")
})

test("changed file during confirmation revokes approval", async t => {
  const f = setup(t, { permission: {} })
  let asks = 0
  f.manager.permissionGate = async () => { asks++; fs.writeFileSync(f.file, "different file"); return true }
  await f.run()
  assert.equal(asks, 1)
  assert.equal(f.trace().find(m => m.id === "permission").result.outcome.outcome, "cancelled")
})

test("a routed read only reaches the confirmation bound to the current start", async t => {
  const f = setup(t, { permission: {} })
  let global = 0
  f.manager.permissionGate = async () => { global++; return true }
  const prompts: any[] = []
  await f.manager.start(f.session.session_id, { admitted: false, requestConfirmation: async details => {
    prompts.push(details)
    return { approved: false, reason: "denied", confirmationId: "here" }
  } })
  assert.equal(global, 0)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].toolName, "acp_permission")
  assert.equal(prompts[0].autoConfirmEligible, false)
  assert.equal(f.trace().find(m => m.id === "permission").result.outcome.optionId, "no-once-17")
})

test("file replacement by a symbolic link cannot inherit the requested read", async t => {
  if (process.platform === "win32") return t.skip("symlinks require Windows developer mode")
  const f = setup(t, { permission: {} })
  let asks = 0
  fs.unlinkSync(f.file)
  fs.symlinkSync(path.join(f.workspace, "behavior.json"), f.file)
  f.manager.permissionGate = async () => { asks++; return true }
  await f.run()
  assert.equal(asks, 0)
  assert.equal(f.trace().find(m => m.id === "permission").result.outcome.outcome, "cancelled")
})
