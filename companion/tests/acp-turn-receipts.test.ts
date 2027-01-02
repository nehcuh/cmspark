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

function setup(t: TestContext, behavior: object = {}, manager = new AcpManager()) {
  const workspace = fs.mkdtempSync(path.join(root, "repo-"))
  const file = path.join(workspace, "sample.md")
  fs.writeFileSync(file, "initial")
  const configure = (env = {}) => saveConfig({ acp: { enabled: true, servers: { peer: {
    enabled: true, display_name: "Local controlled peer", command: process.execPath, transport: "stdio",
    args: [path.resolve("tests/fixtures/acp-turns.cjs")], protocol: "auto", env,
    policy: { profile: "review_readonly", session_timeout_ms: 5000 },
  } } }, coding_handoff: { open_local_terminal: false } } as any)
  configure()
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
  assert.equal(f.manager.cancel(f.session.session_id).ok, false)
  assert.equal(f.session.terminal_kind, "closed")
  assert.equal(f.session.partial, false)
})

test("end_turn without a public answer is not a delivered result", async t => {
  const f = setup(t, { output: "  " })
  assert.equal((await f.run()).ok, true, "the peer completed the RPC")
  assert.equal(f.session.partial, true, "no complete public answer")
  assert.match(f.session.handback_text!, /partial=true/)
  assert.equal(f.session.pending_diffs, undefined)
  assert.equal((f.events.at(-1) as any).resume_available, false)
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
  assert.equal(prompts[0].fullPreview, prompts[0].code)
  assert.match(prompts[0].fullPreview, /sample\.md/)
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

test("a long previous handback cannot erase the current question or escape its frame", async t => {
  const f = setup(t, { output: "X".repeat(15000) })
  assert.ok((await f.run()).ok)
  const followup = f.manager.followup({ parentSessionId: f.session.session_id, goal: "精确的新问题" })
  assert.ok(followup.ok)
  assert.ok(followup.session.goal.length <= 8000)
  assert.match(followup.session.goal, /精确的新问题/)
  assert.equal(f.manager.inspectSession(followup.session.session_id, "owner")?.goal, "精确的新问题")
  assert.match(followup.session.goal, /<<<END_UNTRUSTED_ACP_HANDBACK>>>/)
  assert.match(followup.session.goal, /truncated/)
  f.manager.cancel(followup.session.session_id)
  const long = f.manager.followup({ parentSessionId: f.session.session_id, goal: "x".repeat(8001) })
  assert.equal(long.ok, false)
})

function next(f: ReturnType<typeof setup>, continuation: "resume" | "fresh" = "resume") {
  return f.manager.followup({
    parentSessionId: f.session.session_id, goal: "只讲第一个文件", continuation,
  })
}
const continued = { admitted: false, resumeConfirmed: true }
test("negotiated session/load restores the last turn only and keeps replay out of this answer", async t => {
  const f = setup(t, { output: "FIRST_ANSWER" })
  assert.ok((await f.run()).ok)
  assert.equal((f.events.at(-1) as any).resume_available, true)
  const branch = next(f)
  assert.ok(branch.ok)
  assert.equal(branch.session.parent_session_id, f.session.session_id)
  f.change({ output: "SECOND_ANSWER" })
  const result = await f.manager.start(branch.session.session_id, { ...continued })
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(fs.readFileSync(path.join(f.workspace, "drained"), "utf8"), "EOF\nEOF\n")
  const frames = f.trace()
  assert.deepEqual(frames.map(m => m.method).filter(Boolean), ["initialize", "session/new", "session/prompt",
    "initialize", "session/load", "session/prompt"])
  assert.equal(frames.find(m => m.method === "session/load").params.sessionId, "peer-session-internal-id")
  assert.equal(frames.find(m => m.id === "historical").result.outcome.outcome, "cancelled")
  const actual = frames.filter(m => m.method === "session/prompt").at(-1).params.prompt[0].text
  assert.match(actual, /只讲第一个文件/)
  assert.doesNotMatch(actual, /FIRST_ANSWER/)
  assert.equal(branch.session.agent_output_text, "SECOND_ANSWER")
  assert.doesNotMatch(JSON.stringify([f.events, branch.session.handback_text, branch.session.timeline]), /PRIVATE_|peer-session-internal-id/)
  assert.equal(next(f).ok, false, "an older turn cannot ambiguously load a session now pointing at a later answer")
})

for (const [reason, change] of [
  ["not advertised", { load: false }], ["different peer", { name: "other" }], ["load refused", { loadFailure: true }], ["missing last answer", { incomplete: true }],
] as const) test(`failed continuation never falls through to a new session or CLI: ${reason}`, async t => {
  const f = setup(t)
  assert.ok((await f.run()).ok)
  f.change(change)
  const follow = next(f)
  assert.ok(follow.ok)
  const result = await f.manager.start(follow.session.session_id, { ...continued })
  assert.equal(result.ok, false)
  assert.equal(follow.session.terminal_kind, "failed")
  assert.equal(follow.session.execution_phase, "released")
  const trace = f.trace()
  assert.equal(trace.filter(m => m.method === "session/new").length, 1)
  assert.equal(trace.filter(m => m.method === "session/prompt").length, 1)
  assert.equal(trace.filter(m => m.method === "session/load").length, "loadFailure" in change || "incomplete" in change ? 1 : 0)
  assert.doesNotMatch(JSON.stringify(f.events), /PRIVATE_|peer-session-internal-id/)
})

test("no load capability, no live target and no silent substitute", async t => {
  const f = setup(t, { load: false })
  await f.run()
  assert.ok(!(f.events.at(-1) as any).resume_available)
  assert.equal(next(f).ok, false)
  const unrelated = next(f, "fresh")
  assert.ok(unrelated.ok)
  assert.equal(unrelated.session.goal, "只讲第一个文件")
})

test("changing the effective connection after approval blocks load before spawn", async t => {
  const f = setup(t)
  await f.run()
  const pending = next(f)
  assert.ok(pending.ok)
  assert.equal((await f.manager.start(pending.session.session_id)).ok, false, "another start route must not bypass resume approval")
  f.configure({ CHANGED_PROFILE: "test" })
  assert.equal((await f.manager.start(pending.session.session_id, { ...continued })).ok, false)
  assert.equal(f.trace().filter(m => m.method === "initialize").length, 1)
})

for (const requireAuth of ["initialize", "session/new", "session/prompt"]) test(`authentication failure at ${requireAuth} surfaces without CLI replay`, async t => {
  const f = setup(t, { requireAuth })
  const result = await f.run()
  assert.equal(result.ok, false)
  assert.match(f.session.error || "", /登录/)
  assert.notEqual(f.session.transport, "cli")
  assert.doesNotMatch(JSON.stringify(f.events), /PRIVATE_ACCOUNT_INFORMATION/)
  assert.equal(f.trace().filter(m => m.method === "initialize").length, 1)
})

async function routed(t: TestContext) {
  const { getAcpManager, _resetAcpManagerForTests } = await import("../src/acp/manager")
  const { handleAcpWsMessage, bindAcpThread } = await import("../src/acp/handlers")
  _resetAcpManagerForTests()
  const f = setup(t, { noise: true }, getAcpManager())
  assert.ok((await f.run()).ok)
  const approvals: Array<import("../src/security-confirmation").SecurityConfirmationDetails> = []
  const state = { role: "main", root: f.workspace, exists: true, created_at: "t1", trashed_at: "", approve: true, during: () => {} }
  const ctx: import("../src/acp/handlers").AcpHandlerContext = {
    threadId: "owner", getAgentRole: () => state.role, getWorkspaceRoot: () => state.root,
    hasThread: bindAcpThread(() => state.exists ? state : null),
    async requestConfirmation(details) {
      approvals.push(details)
      state.during()
      return { confirmationId: "1", approved: state.approve, reason: state.approve ? "approved" : "denied" }
    },
  }
  const request = { thread_id: "owner", session_id: f.session.session_id, request_id: "acp:r1", user_gesture: true }
  const prompt = (extra: object = {}) => handleAcpWsMessage("acp.session.prompt",
    { ...request, continuation: "resume", text: "再看一次", ...extra }, ctx)
  const inspect = (extra: object = {}) => handleAcpWsMessage("acp.session.inspect", { ...request, ...extra }, ctx)
  const start = (extra: object = {}) => handleAcpWsMessage("acp.ui_start", { request_id: "send", user_gesture: true,
    cloud_disclosure_accepted: true, thread_id: "owner", agent_id: "peer", goal: "新问题", workspace_root: f.workspace, ...extra }, ctx)
  const apply = (extra: object = {}) => handleAcpWsMessage("acp.apply_diff", { ...request, ...extra }, ctx)
  return { ...f, prompt, inspect, start, apply, approvals, state }
}

test("the acknowledged successor is linked to this request, replay cannot prompt twice", { timeout: 10000 }, async t => {
  const f = await routed(t)
  const closed = new Promise<void>(resolve => f.manager.onEvent(ev => {
    if (ev.parent_session_id === f.session.session_id && ev.state === "closed" && ev.execution_phase === "released") resolve()
  }))
  const reply = await f.prompt()
  assert.equal(reply.type, "acp.session.prompt.accepted", JSON.stringify(reply))
  assert.equal(reply.request_id, "acp:r1")
  assert.equal(reply.parent_session_id, f.session.session_id)
  assert.equal(reply.thread_id, "owner")
  assert.equal(reply.continuation, "resume")
  assert.notEqual(reply.session_id, reply.parent_session_id)
  const duplicate = await f.prompt()
  assert.equal(duplicate.type, "error")
  assert.equal(duplicate.delivery_unknown, true)
  assert.equal(f.approvals.length, 1)
  assert.match(f.approvals[0].fullPreview!, /接续原 ACP 会话/)
  await closed
  assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 2)
  assert.equal((await f.inspect()).view.resume_available, false)
  assert.equal((await f.inspect({ session_id: reply.session_id })).view.resume_available, true)
})

test("explicit inspection returns a bounded view without launching or leaking the private terminal command", async t => {
  const f = await routed(t)
  f.session.terminal_command_line = "LOCAL_TERMINAL_MUST_NOT_LEAK"
  f.session.terminal_command_expires_at = Date.now() + 5000
  const count = f.events.length
  const receipt = await f.inspect()
  assert.equal(receipt.type, "acp.session.inspected")
  assert.equal(receipt.view.session_id, f.session.session_id)
  assert.equal(receipt.view.resume_available, true)
  assert.doesNotMatch(JSON.stringify(receipt), /terminal_command|LOCAL_TERMINAL|PRIVATE_|peer-session-internal-id/)
  for (const change of [{ thread_id: "foreign" }, { request_id: "%invalid" }, { user_gesture: false }, { session_id: "gone" }]) {
    assert.equal((await f.inspect(change)).view, undefined)
  }
  f.state.role = "worker"
  assert.equal((await f.inspect()).view, undefined)
  f.state.role = "main"; f.state.root = root
  assert.equal((await f.inspect()).view, undefined)
  assert.equal(f.events.length, count)
  assert.equal(f.approvals.length, 0)
  assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 1)
})

test("a successor requires the explicit method, current project, owner, gesture and request identity", async t => {
  const f = await routed(t)
  for (const [i, change] of [{ user_gesture: false }, { request_id: undefined }, { continuation: "guess" },
    { thread_id: "foreign" }, { request_id: "invalid!" }, { thread_id: undefined }].entries())
    assert.equal((await f.prompt({ request_id: "reject" + i, ...change })).type, "error")
  f.state.root = root
  assert.equal((await f.prompt({ request_id: "mismatch" })).type, "error")
  assert.equal((await f.start()).type, "error")
  f.state.root = f.workspace; f.state.role = "orchestrator"
  assert.equal((await f.prompt({ request_id: "role" })).type, "error")
  assert.equal(f.approvals.length, 0)
  assert.equal(f.manager.listSessionsForThread("owner").length, 1)
})

for (const change of ["role", "workspace", "connection", "removed", "refused", "replaced", "trashed"]) {
  test(`${change} while awaiting confirmation cannot start or strand the successor`, async t => {
    const f = await routed(t)
    f.state.during = () => {
      if (change === "role") f.state.role = "worker"
      if (change === "workspace") f.state.root = root
      if (change === "connection") f.configure({ NEW_ROUTE: "local" })
      if (change === "removed") f.state.exists = false
      if (change === "replaced") f.state.created_at = "t2"
      if (change === "trashed") f.state.trashed_at = "t2"
      if (change === "refused") f.state.approve = false
    }
    const reply = await f.prompt()
    assert.equal(reply.type, change === "refused" ? "acp.session.prompt.denied" : "error")
    assert.equal(reply.session_id, f.session.session_id)
    assert.equal(reply.request_id, "acp:r1")
    assert.equal(f.approvals.length, 1)
    assert.equal(f.manager.listSessionsForThread("owner").some(s => s.state !== "closed"), false)
    assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 1)
  })
}

test("the confirmation contains the full question and explicitly supplied page material", async t => {
  const f = await routed(t)
  f.state.approve = false
  const reply = await f.start({ goal: "x".repeat(2000) + "_TAIL", page_context: "PAGE_DETAILS" })
  assert.equal(reply.type, "acp.ui_start.denied")
  assert.equal(reply.request_id, "send")
  assert.match(f.approvals[0].fullPreview!, /_TAIL[\s\S]+PAGE_DETAILS/)
  assert.ok(f.approvals[0].code.includes("附带页面信息（12 字）"))
  assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 1)
})

for (const scenario of ["stopped", "failed", "timeout", "split", "stderr", "html"]) {
  test(`owned CLI ${scenario} never turns late output into a successful patch`, { timeout: 10000 }, async t => {
    const f = setup(t)
    const agent = path.join(f.workspace, "agent.cjs")
    const output = "--- /dev/null\n+++ b/new.md\n@@ -0,0 +1 @@\n+" +
      (scenario === "html" ? "<body>```</body></html>  " : "你好\n")
    fs.writeFileSync(agent, [
      'const data = Buffer.from(' + JSON.stringify(output) + ')',
      'process.stdin.resume()',
      'process.stdin.once("end", () => {',
      scenario === "split"
        ? 'const n = data.indexOf("你")+1; process.stdout.write(data.subarray(0,n)); setTimeout(() => process.stdout.write(data.subarray(n)),50)'
        : scenario === "stderr" ? 'process.stderr.write(data)' : 'process.stdout.write(data)',
      scenario === "stopped" || scenario === "timeout" ? 'setInterval(() => {}, 2000)' : "",
      scenario === "failed" ? "process.exitCode = 3" : "",
      "})",
    ].join("\n"))
    saveConfig({ acp: { enabled: true, servers: { peer: {
      enabled: true, display_name: "Owned local CLI", command: process.execPath, transport: "stdio",
      args: [agent], protocol: "cli", policy: { profile: "review_readonly", session_timeout_ms: scenario === "timeout" ? 500 : 5000 },
    } } } } as any)
    const saved: string[] = []
    f.manager.setHandbackSink(({ handback }) => saved.push(handback))
    let cancelled = false
    f.manager.onEvent(event => {
      if (scenario === "stopped" && event.progress_tail?.includes("你好") && !cancelled) {
        cancelled = true
        f.manager.cancel(f.session.session_id)
      }
    })
    const result = await f.run()
    if (scenario === "html") {
      assert.ok(result.ok)
      assert.equal(f.session.pending_diffs?.[0].newContent, "<body>```</body></html>  \n")
      return
    }
    if (scenario === "split") {
      assert.ok(result.ok)
      assert.match(f.session.agent_text!, /你好/)
      assert.equal(f.session.terminal_kind, "closed")
      assert.equal(saved.length, 1)
      assert.equal(f.session.pending_diffs?.[0].applyable, true)
      return
    }
    if (scenario === "stopped") {
      assert.equal(cancelled, true)
      assert.equal(f.session.terminal_kind, "cancelled")
      assert.equal(saved.length, 0)
    } else {
      assert.equal(f.session.terminal_kind, "failed")
    }
    assert.ok(f.session.partial)
    assert.equal(result.ok, false)
    assert.ok(!f.session.pending_diffs?.some(d => d.applyable))
    assert.equal(f.manager.applyPendingDiffs(f.session.session_id).ok, false)
    assert.equal(fs.existsSync(path.join(f.workspace, "new.md")), false)
  })
}

test("revocation while resuming retires session/load before a new prompt", async t => {
  const f = setup(t)
  assert.ok((await f.run()).ok)
  const next = f.manager.followup({ parentSessionId: f.session.session_id, goal: "follow-up", continuation: "resume" })
  assert.ok(next.ok)
  const reply = await f.manager.start(next.session.session_id, {
    admitted: false, resumeConfirmed: true, ownsWorkspace: () => !f.trace().some(m => m.method === "session/load"),
  })
  assert.ok(!reply.ok)
  assert.equal(f.trace().filter(m => m.method === "session/load").length, 1)
  assert.equal(f.trace().filter(m => m.method === "session/prompt").length, 1)
  assert.equal(next.session.execution_phase, "released")
})

test("a replacement at the identical project path cannot inherit a pending UI start", async t => {
  const f = await routed(t)
  const previous = f.workspace + "-old"
  f.state.during = () => { fs.renameSync(f.workspace, previous); fs.mkdirSync(f.workspace) }
  assert.equal((await f.start()).type, "error")
  assert.equal(f.approvals.length, 1)
  assert.equal(fs.existsSync(path.join(f.workspace, "trace.ndjson")), false)
  assert.equal(fs.readFileSync(path.join(previous, "trace.ndjson"), "utf8").split('"method":"session/prompt"').length, 2)
})

test("a new folder at the same path cannot inherit an in-progress ACP handshake", { skip: process.platform === "win32" }, async t => {
  // Windows may prohibit renaming a child process's current directory.
  const f = setup(t)
  const previous = f.workspace + "-old"
  let changed = false
  f.manager.onEvent(() => {
    if (!changed && f.session.timeline?.some(row => row.label === "ACP Client connected")) {
      changed = true
      fs.renameSync(f.workspace, previous)
      fs.mkdirSync(f.workspace)
    }
  })
  assert.equal((await f.run()).ok, false)
  assert.ok(changed)
  assert.doesNotMatch(fs.readFileSync(path.join(previous, "trace.ndjson"), "utf8"), /session\/prompt/)
  assert.equal(fs.existsSync(path.join(f.workspace, "trace.ndjson")), false)
  assert.equal(f.session.execution_phase, "released")
})

for (const phase of ["initialize", "session/new", "connected", "fallback"]) {
  test("a retired workspace during ACP " + phase + " cannot start a prompt or fallback", async t => {
    const f = setup(t, { failInitialize: phase === "fallback" })
    const revoked = () => phase === "fallback"
      ? f.session.timeline?.some(row => row.label.includes("CLI bridge"))
      : phase === "connected"
      ? f.session.timeline?.some(row => row.label === "ACP Client connected")
      : fs.existsSync(path.join(f.workspace, "trace.ndjson")) && f.trace().some(row => row.method === phase)
    const result = await f.manager.start(f.session.session_id, { admitted: false, ownsWorkspace: () => !revoked() })
    assert.equal(result.ok, false)
    const calls = f.trace().map(row => row.method)
    assert.ok(calls.includes("initialize"))
    if (phase === "fallback") assert.ok(revoked())
    if (phase === "initialize") assert.ok(!calls.includes("session/new"))
    assert.ok(!calls.includes("session/prompt"))
    assert.notEqual(f.session.transport, "cli")
    assert.equal(f.session.state, "closed")
    assert.equal(f.session.execution_phase, "released")
  })
}

test("a read cannot inherit approval after the requesting workspace is retired", async t => {
  const f = setup(t, { permission: {} })
  let owns = true
  await f.manager.start(f.session.session_id, { admitted: false, ownsWorkspace: () => owns,
    requestConfirmation: async () => {
      owns = false
      return { approved: true, reason: "approved", confirmationId: "here" }
    } })
  assert.equal(owns, false)
  assert.equal(f.trace().find(m => m.id === "permission").result.outcome.optionId, "no-once-17")
})

function proposeFiles(f: Awaited<ReturnType<typeof routed>>, count: number) {
  f.session.pending_diffs = Array.from({ length: count }, (_, i) => ({
    relPath: `patch-${i}.md`, isNew: true, isDelete: false, newContent: `line-${i}\n`, applyable: true,
    hunk: `diff --git a/patch-${i}.md b/patch-${i}.md\n--- /dev/null\n+++ b/patch-${i}.md\n@@ -0,0 +1 @@\n+line-${i}\n`,
  }))
}

for (const action of ["create", "delete", "modify", "new-sibling"] as const) {
  test("changed workspace contents revoke the entire pending patch: " + action, async t => {
    const f = await routed(t)
    const { parseUnifiedDiff } = await import("../src/acp/diff-apply")
    const head = "--- /dev/null\n+++ b/first.md\n@@ -0,0 +1 @@\n+first\n"
    const target = path.join(f.workspace, "last.md")
    const diff = action === "delete" ? "--- a/last.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n"
      : action === "modify" ? "--- a/last.md\n+++ b/last.md\n@@ -1 +1 @@\n-old\n+edited\n"
      : "--- /dev/null\n+++ b/last.md\n@@ -0,0 +1 @@\n+new\n"
    if (action === "delete") fs.writeFileSync(target, "old\n")
    if (action === "modify") fs.writeFileSync(target, "old\nuntouched\n")
    f.session.pending_diffs = [...parseUnifiedDiff(head), ...parseUnifiedDiff(diff)]
    assert.equal(f.session.pending_diffs.length, 2)
    const userEdit = action === "modify" ? "old\nmy own change\n" : "my own change\n"
    f.state.during = () => fs.writeFileSync(action === "new-sibling" ? path.join(f.workspace, "unrelated.md") : target, userEdit)
    const result = await f.apply({ allow_delete: true })
    assert.equal(f.approvals.length, 1)
    if (action === "new-sibling") {
      assert.equal(result.type, "acp.apply_diff.result")
      assert.equal(fs.readFileSync(target, "utf8"), "new\n")
      return
    }
    assert.equal(result.type, "error")
    assert.equal(fs.readFileSync(target, "utf8"), userEdit)
    assert.equal(fs.existsSync(path.join(f.workspace, "first.md")), false)
  })
}

test("a completed turn with truncated diff lines cannot offer or write a partial file", async t => {
  const f = setup(t, { output: "--- /dev/null\n+++ b/truncated.md\n@@ -0,0 +1,3 @@\n+agent\n" })
  await f.run()
  assert.equal(f.session.terminal_kind, "closed")
  assert.ok(!f.session.pending_diffs?.length)
  assert.equal(f.manager.applyPendingDiffs(f.session.session_id).ok, false)
  assert.equal(fs.existsSync(path.join(f.workspace, "truncated.md")), false)
})

test("selecting an offered session without a request id still binds the live project", async t => {
  const f = await routed(t)
  const next = f.manager.followup({ parentSessionId: f.session.session_id, goal: "再核对", continuation: "fresh" })
  assert.ok(next.ok)
  f.state.during = () => { f.state.root = root }
  const res = await f.start({ request_id: undefined, session_id: next.session.session_id })
  assert.equal(f.approvals.length, 1)
  assert.equal(res.type, "error")
  assert.equal(next.session.state, "offered")
})

test("the model start route also retires a pending ACP permission on project change", async t => {
  const { getAcpManager, _resetAcpManagerForTests } = await import("../src/acp/manager")
  const { securityPolicy } = await import("../src/security-policy")
  const { bindCompanionDispatchRuntime, executeCompanionTool } = await import("../src/tool/companion-dispatch")
  _resetAcpManagerForTests()
  const f = setup(t, { permission: {} }, getAcpManager())
  const owner = { id: "owner", agent_role: "main", workspace_root: f.workspace }
  bindCompanionDispatchRuntime({ getThreadManager: () => ({ get: () => owner }), getSkillEngine: () => null,
    getComputerEstopEnsureOverride: () => null } as any)
  const args = { session_id: f.session.session_id, __thread_id: "owner" }
  const security_token = securityPolicy.issueTokenFor("acp_start_session", args).token
  const result = await executeCompanionTool("acp_start_session", { ...args, security_token }, undefined, {
    sendConfirmation: async () => {
      owner.workspace_root = root
      return { approved: true, reason: "approved", confirmationId: "confirmed" }
    },
  })
  assert.equal(result.success, true, result.error)
  assert.equal(owner.workspace_root, root)
  assert.equal(f.trace().find(m => m.id === "permission").result.outcome.optionId, "no-once-17")
})

test("patch review includes even the last file and binds to the exact approved set", async t => {
  const f = await routed(t)
  proposeFiles(f, 24)
  f.state.approve = false
  assert.equal((await f.apply()).type, "acp.apply_diff.denied")
  assert.match(f.approvals[0].fullPreview!, /patch-23\.md/)
  assert.match(f.approvals[0].fullPreview!, /\+line-23/)
  f.state.approve = true
  const reply = await f.apply({ paths: ["patch-23.md"], request_id: "apply-subset" })
  assert.equal(reply.type, "acp.apply_diff.result")
  assert.equal(fs.readFileSync(path.join(f.workspace, "patch-23.md"), "utf8"), "line-23\n")
  assert.equal(fs.existsSync(path.join(f.workspace, "patch-0.md")), false)
  assert.doesNotMatch(f.approvals[1].fullPreview!, /patch-22/)
})

for (const change of ["workspace", "patch", "owner", "replaced", "trashed"] as const) test(`stale approval never writes after changed ${change}`, async t => {
  const f = await routed(t)
  proposeFiles(f, 1)
  f.state.during = () => {
    if (change === "workspace") f.state.root = root
    if (change === "owner") f.state.role = "worker"
    if (change === "replaced") f.state.created_at = "t2"
    if (change === "trashed") f.state.trashed_at = "t2"
    if (change === "patch") f.session.pending_diffs![0].newContent = "different"
  }
  assert.equal((await f.apply()).type, "error")
  assert.equal(f.approvals.length, 1)
  assert.equal(fs.existsSync(path.join(f.workspace, "patch-0.md")), false)
})

test("a replacement at the same path cannot prompt for an old patch", async t => {
  const f = await routed(t)
  proposeFiles(f, 1)
  fs.renameSync(f.workspace, f.workspace + "-old")
  fs.mkdirSync(f.workspace)
  assert.equal((await f.apply()).type, "error")
  assert.equal(f.approvals.length, 0)
  assert.equal(fs.existsSync(path.join(f.workspace, "patch-0.md")), false)
})

test("empty selection cannot expand to an approval for every file", async t => {
  const f = await routed(t)
  proposeFiles(f, 1)
  assert.equal((await f.apply({ paths: [] })).type, "error")
  assert.equal(f.manager.applyPendingDiffs(f.session.session_id, { paths: [] }).ok, false)
  assert.equal(f.approvals.length, 0)
  assert.equal(fs.existsSync(path.join(f.workspace, "patch-0.md")), false)
})

test("the model tool uses the same complete patch disclosure, and changed content revokes the decision", { timeout: 10000 }, async t => {
  const f = await routed(t)
  const { runL2ToolAdmission } = await import("../src/tool/l2-admission")
  const { SecurityConfirmationManager } = await import("../src/security-confirmation")
  const { WebSocket } = await import("ws")
  const confirmations = new SecurityConfirmationManager()
  const previews: string[] = []
  const ws = { readyState: WebSocket.OPEN, send(raw: string) {
    const frame = JSON.parse(raw)
    if (frame.type !== "security.confirmation.request") return
    previews.push(frame.full_preview)
    f.state.during()
    queueMicrotask(() => confirmations.respondFrom(frame.confirmation_id, true, ws))
  } } as unknown as import("ws").WebSocket
  const admit = (id: string, tool = "acp_apply_diff") => runL2ToolAdmission({
    toolName: tool, finalParams: { session_id: id, __thread_id: "owner" }, toolCallId: "acp-review", startedAt: Date.now(),
    ws, sessionId: "acp-review", actingThreadId: "owner", isOutboundMcpCall: false,
    logToolFinish() {}, securityConfirmations: confirmations,
    getThreadManager: () => ({ get: (tid: string) => tid === "owner" ?
      { id: "owner", agent_role: f.state.role, workspace_root: f.state.root } : null }) as any,
    getCachedTabUrl: () => undefined, getDomainFromUrl: () => "",
    computerRateLimiter: async () => { throw Error("unexpected computer rate limit") },
    activeTrayConfirmsByWs: new WeakMap(), clients: new Set([ws]),
    wsAuthGet: () => ({ authenticated: true, surface: "panel", origin: "chrome-extension://acp-review" }),
  })
  proposeFiles(f, 24)
  f.state.approve = false
  await f.apply()
  f.state.during = () => { f.session.pending_diffs![0].newContent = "replaced" }
  const result = await admit(f.session.session_id)
  assert.deepEqual(previews, [f.approvals[0].fullPreview])
  assert.ok(!result.ok)
  assert.match(result.result.error, /发生变化/)
  const followup = f.manager.followup({ parentSessionId: f.session.session_id, goal: "复核交付", continuation: "fresh" })
  assert.ok(followup.ok)
  f.state.during = () => { followup.session.goal = "different" }
  const start = await admit(followup.session.session_id, "acp_start_session")
  assert.ok(!start.ok)
  assert.match(previews[1], /复核交付/)
  assert.doesNotMatch(previews[1], /different/)
  assert.match(start.result.error, /发生变化/)
  proposeFiles(f, 1)
  f.state.during = () => { f.state.root = "" }
  assert.equal((await admit(f.session.session_id)).ok, false, "cleared bindings invalidate model patch approval")
  f.state.root = f.workspace
  f.state.during = () => { fs.writeFileSync(path.join(f.workspace, "patch-0.md"), "user\n") }
  assert.equal((await admit(f.session.session_id)).ok, false, "on-disk changes invalidate model patch approval")
  const { bindCompanionDispatchRuntime, executeCompanionTool } = await import("../src/tool/companion-dispatch")
  bindCompanionDispatchRuntime({ getThreadManager: () => ({ get: () => ({ id: "owner", workspace_root: f.state.root }) }),
    getSkillEngine: () => null, getComputerEstopEnsureOverride: () => null } as any)
  const target = path.join(f.workspace, "patch-0.md")
  fs.unlinkSync(target)
  f.state.during = () => {}
  const apply = async (after: () => void) => {
    const admission = await admit(f.session.session_id)
    assert.ok(admission.ok && admission.acpApproval)
    after()
    return executeCompanionTool("acp_apply_diff", admission.finalParams, undefined, { acpApproval: admission.acpApproval })
  }
  assert.equal((await apply(() => { f.state.root = "" })).success, false)
  assert.ok(!fs.existsSync(target))
  f.state.root = f.workspace
  assert.equal((await apply(() => fs.writeFileSync(target, "user"))).success, false)
  assert.equal(fs.readFileSync(target, "utf8"), "user")
  fs.unlinkSync(target)
  assert.equal((await apply(() => saveConfig({ acp: { enabled: false } } as any))).success, false)
  assert.ok(!fs.existsSync(target))
  f.configure()
  const done = await apply(() => {})
  assert.equal(done.success, true, done.error)
  assert.equal(fs.readFileSync(target, "utf8"), "line-0\n")
  followup.session.goal = "核对目录"
  f.state.during = () => { fs.renameSync(f.workspace, f.workspace + "-retired"); fs.mkdirSync(f.workspace) }
  const replacement = await admit(followup.session.session_id, "acp_start_session")
  assert.ok(!replacement.ok)
  assert.match(previews.at(-1)!, /核对目录/)
  assert.match(replacement.result.error, /发生变化/)
})
