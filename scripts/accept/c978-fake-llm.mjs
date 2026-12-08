// Synthetic loopback. Stream turns freeze only when mode is hold, or when the
// last user text is listed exactly in hold-match.txt. A last user text equal
// to the fail sentence returns HTTP 500. Non-stream calls always finish.
import http from "node:http"
import fs from "node:fs"
import path from "node:path"

const ROOT = process.env.FAKE_LLM_ROOT
const PORT = Number(process.env.FAKE_LLM_PORT || 35542)
const REPLY = process.env.FAKE_LLM_REPLY || "受控回复"
const FAIL_TEXT = process.env.FAKE_FAIL_TEXT || "排队丙错"
const LOG = path.join(ROOT, "llm-requests.jsonl")
const MODE = path.join(ROOT, "mode.txt")
const HOLD = path.join(ROOT, "hold-match.txt")

const readTrim = (file) => {
  try { return fs.readFileSync(file, "utf8").trim() } catch { return "" }
}
const mode = () => readTrim(MODE) || "ok"
const holdSet = () => new Set(readTrim(HOLD).split("\n").map((s) => s.trim()).filter(Boolean))
const lastUser = (body) => {
  const msgs = body?.messages || []
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]?.role === "user") return String(msgs[i].content || "")
  }
  return ""
}

const server = http.createServer((req, res) => {
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", async () => {
    const raw = Buffer.concat(chunks).toString("utf8")
    let body = null
    try { body = JSON.parse(raw) } catch { /* probe */ }
    const last = lastUser(body)
    fs.appendFileSync(LOG, JSON.stringify({
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      mode: mode(),
      stream: body?.stream ?? null,
      messages: body?.messages ?? null,
    }) + "\n")
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ data: [{ id: "controlled-c978", object: "model" }] }))
      return
    }
    const isStream = body?.stream === true
    const held = () => isStream && (mode() === "hold" || holdSet().has(last))
    while (held()) await new Promise((r) => setTimeout(r, 40))
    if (isStream && last === FAIL_TEXT) {
      res.writeHead(500, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: { message: "controlled-fail", type: "server_error" } }))
      return
    }
    if (!isStream) {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "标题" }, finish_reason: "stop" }] }))
      return
    }
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" })
    for (const frame of [
      { choices: [{ index: 0, delta: { content: REPLY }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]) {
      res.write(`data: ${JSON.stringify(frame)}\n\n`)
      await new Promise((r) => setTimeout(r, 15))
    }
    res.write("data: [DONE]\n\n")
    res.end()
  })
})
server.listen(PORT, "127.0.0.1")
