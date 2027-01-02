// Local, deterministic ACP v1 peer. Never executes the requested action.
const fs = require("node:fs")
const { createInterface } = require("node:readline")
const id = "peer-session-internal-id"
const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
const trace = frame => fs.appendFileSync("trace.ndjson", JSON.stringify(frame) + "\n")
const behavior = JSON.parse(fs.readFileSync("behavior.json", "utf8"))
const update = (update, sessionId = id) => send({ method: "session/update", params: { sessionId, update } })
const text = (text, sessionId, sessionUpdate = "agent_message_chunk") =>
  update({ sessionUpdate, content: { type: "text", text } }, sessionId)
const tool = { toolCallId: "read-doc", title: "Read", status: "pending", kind: "read",
  locations: [{ path: "sample.md" }], rawInput: { path: "sample.md" } }
const ask = (overrides, rpcId = "permission") => send({
  id: rpcId, method: "session/request_permission",
  params: { sessionId: id, toolCall: { toolCallId: tool.toolCallId },
    options: [{ optionId: "persist", name: "Always", kind: "allow_always" },
      { optionId: "yes-once-41", name: "One", kind: "allow_once" },
      { optionId: "no-once-17", name: "Decline", kind: "reject_once" }], ...overrides },
})
let prompt, current
function finish() {
  const result = behavior.noReason ? {} : { stopReason: behavior.stop || "end_turn" }
  if (behavior.output !== "") text(behavior.output || "新回答")
  fs.writeFileSync("saved-turn.json", JSON.stringify([current, behavior.output || "新回答"]))
  send({ id: prompt, result })
  if (behavior.noise) text("PRIVATE_AFTER_RESULT")
}
const lines = createInterface({ input: process.stdin })
lines.on("close", () => fs.appendFileSync("drained", "EOF\n"))
lines.on("line", line => {
  const msg = JSON.parse(line)
  trace(msg)
  if (behavior.requireAuth && behavior.requireAuth === msg.method)
    return send({ id: msg.id, error: { code: -32000, message: "PRIVATE_ACCOUNT_INFORMATION" } })
  if (msg.method === "initialize") {
    if (behavior.failInitialize) return send({ id: msg.id, error: { code: -32601, message: "not ACP" } })
    send({ id: msg.id, result: { protocolVersion: 1,
      agentInfo: { name: behavior.name || "paired", version: "1" },
      agentCapabilities: { loadSession: behavior.load !== false } } })
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: id } })
  } else if (msg.method === "session/load") {
    text("PRIVATE_REPLAY")
    const [question, answer] = JSON.parse(fs.readFileSync("saved-turn.json", "utf8"))
    text(question, id, "user_message_chunk")
    if (!behavior.incomplete) {
      text(answer.slice(0, 2))
      text(answer.slice(2))
    }
    ask({}, "historical")
    if (behavior.loadFailure) send({ id: msg.id, error: { code: -32000, message: "PRIVATE_LOAD_ERROR" } })
    else send({ id: msg.id, result: {} })
  } else if (msg.method === "session/prompt") {
    prompt = msg.id
    current = msg.params.prompt[0].text
    if (behavior.noise) {
      text("PRIVATE_USER", id, "user_message_chunk")
      text("PRIVATE_THOUGHT", id, "agent_thought_chunk")
      text("PRIVATE_OTHER", "foreign")
      text("PRIVATE_GUESSED", id, "not_an_assistant_text")
      process.stdout.write("PRIVATE_DIAGNOSTIC\n")
    }
    if (behavior.permission) {
      update({ sessionUpdate: "tool_call", ...tool, ...behavior.tool })
      update({ sessionUpdate: "tool_call_update", toolCallId: tool.toolCallId, status: "in_progress" })
      ask(behavior.permission)
    } else finish()
  } else if (msg.id === "permission") {
    update({ sessionUpdate: "tool_call_update", toolCallId: tool.toolCallId,
      status: msg.result.outcome.optionId === "yes-once-41" ? "completed" : "failed" })
    finish()
  }
})
