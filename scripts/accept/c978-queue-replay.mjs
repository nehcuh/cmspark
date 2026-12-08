// Synthetic tray replay for the fixed quick-chat head. Input is the virtual
// display's mouse and keyboard. The loopback model is local. The result file
// keeps counts and checkpoint text only.
import { spawn, execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(path.join(process.cwd(), "companion", "package.json"))
const WebSocket = require("ws")

const ROOT = "/tmp/c978-replay-run"
const DATA = path.join(ROOT, "data")
const HOME = path.join(ROOT, "home")
const SHOTS = "/tmp/c978-queue-shots"
const RESULT = "/tmp/c978-queue-result.json"
const PORT = 35541
const LLM_PORT = 35542
const here = path.dirname(fileURLToPath(import.meta.url))
const children = []
const result = {
  head: "c978390de008e784e640bb8634ff42f902aeb7c9",
  entry: null,
  checkpoints: [],
  first_failure: null,
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
function ensure(dir) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }) }
function writeResult() { fs.writeFileSync(RESULT, JSON.stringify(result, null, 2)) }
function shot(name, area) {
  ensure(SHOTS)
  const args = area ? ["-a", area.join(","), "-o", path.join(SHOTS, name + ".png")] : ["-o", path.join(SHOTS, name + ".png")]
  try { execFileSync("scrot", args) } catch { /* display may already be gone */ }
}
function fail(where, detail) {
  result.first_failure = { where, detail }
  writeResult()
  shot("failure")
  process.exitCode = 1
  throw new Error(where + ": " + detail)
}
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts })
}
function xdo(args) { return run("xdotool", args) }

function spawnLogged(cmd, args, env, logName) {
  ensure(path.join(ROOT, "logs"))
  const log = fs.openSync(path.join(ROOT, "logs", logName), "a")
  const child = spawn(cmd, args, { cwd: path.join(process.cwd(), "companion"), env, stdio: ["ignore", log, log] })
  children.push(child.pid)
  return child
}

function cleanup() {
  for (const pid of children) {
    try { process.kill(pid, "SIGTERM") } catch { /* already gone */ }
  }
}
process.on("exit", cleanup)

async function waitFor(label, pred, ms = 15000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < ms) {
    try {
      const value = await pred()
      if (value) return value
      last = value
    } catch (err) { last = String(err && err.message || err) }
    await sleep(200)
  }
  fail(label, "timed out, last=" + JSON.stringify(last))
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1")
    socket.once("connect", () => { socket.end(); resolve(true) })
    socket.once("error", () => resolve(false))
  })
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let raw = ""
      res.on("data", (c) => { raw += c })
      res.on("end", () => { try { resolve(JSON.parse(raw)) } catch (err) { reject(err) } })
    }).on("error", reject)
  })
}

function readRequests() {
  const file = path.join(ROOT, "llm-requests.jsonl")
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
}
function lastUserOf(entry) {
  const msgs = entry.messages || []
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === "user") return String(msgs[i].content || "")
  return ""
}
function kindOf(entry) {
  const blob = (entry.messages || []).map((m) => String(m.content || "")).join("\n")
  if (blob.includes("生成一个极其简短的标题")) return "title"
  if (blob.includes("skill matching")) return "skill"
  if (entry.stream === true && blob.includes("CMspark Quick Chat")) return "chat"
  return "other"
}
function countsSince(offset, text) {
  const rows = readRequests().slice(offset)
  let last = 0
  let history = 0
  let title = 0
  for (const row of rows) {
    const kind = kindOf(row)
    const users = (row.messages || []).filter((m) => m.role === "user").map((m) => String(m.content || ""))
    const hit = users.some((u) => u === text)
    if (!hit) continue
    if (kind === "title") title += 1
    else if (kind === "chat" && users[users.length - 1] === text) last += 1
    else if (kind === "chat") history += 1
  }
  return { last, history, title }
}

function threadRows() {
  const dir = path.join(DATA, "threads")
  if (!fs.existsSync(dir)) return []
  const rows = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json") || name === "index.json") continue
    const data = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"))
    for (const message of data.messages || []) {
      if (message.role !== "user") continue
      rows.push({ thread: data.id || name.replace(/\.json$/, ""), cmid: message.client_message_id || null, content: String(message.content || "") })
    }
  }
  return rows
}
function geometry(id) {
  const text = xdo(["getwindowgeometry", "--shell", String(id)])
  const out = {}
  for (const line of text.split("\n")) {
    const idx = line.indexOf("=")
    if (idx > 0) out[line.slice(0, idx)] = Number(line.slice(idx + 1))
  }
  return out
}
function search(args) {
  try { return xdo(["search", "--onlyvisible", ...args]).split("\n").map((s) => s.trim()).filter(Boolean) } catch { return [] }
}
function ocrBoxes(area) {
  shot("ocr", area)
  const tsv = run("tesseract", [path.join(SHOTS, "ocr.png"), "stdout", "-l", "chi_sim+eng", "tsv"], { stdio: ["ignore", "pipe", "ignore"] })
  const boxes = []
  for (const line of tsv.split("\n").slice(1)) {
    const col = line.split("\t")
    if (col.length < 12) continue
    const text = col[11]
    if (!text || text === "-1") continue
    boxes.push({ text, left: Number(col[6]), top: Number(col[7]), width: Number(col[8]), height: Number(col[9]), line: col[2] + ":" + col[3] + ":" + col[4] })
  }
  const joined = []
  const groups = new Map()
  for (const box of boxes) {
    const key = box.line
    const group = groups.get(key) || []
    group.push(box)
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.left - b.left)
    const text = group.map((box) => box.text).join("")
    const left = group[0].left
    const top = Math.min(...group.map((box) => box.top))
    const right = Math.max(...group.map((box) => box.left + box.width))
    const bottom = Math.max(...group.map((box) => box.top + box.height))
    const originX = area ? area[0] : 0
    const originY = area ? area[1] : 0
    joined.push({ text, x: originX + (left + right) / 2, y: originY + (top + bottom) / 2 })
  }
  return joined
}
function displaySize() {
  const parts = xdo(["getdisplaygeometry"]).trim().split(/\s+/).map(Number)
  return { w: parts[0] || 1280, h: parts[1] || 800 }
}
async function pointerClick(x, y, button) {
  xdo(["mousemove", String(Math.round(x)), String(Math.round(y))])
  await sleep(40)
  xdo(["mousedown", String(button)])
  await sleep(90)
  xdo(["mouseup", String(button)])
}
function menuHit(x, y, screen) {
  const left = Math.max(0, Math.round(x) - 280)
  const top = Math.max(0, Math.round(y) - 460)
  const width = Math.min(560, screen.w - left)
  const height = Math.min(500, screen.h - top)
  return ocrBoxes([left, top, width, height]).find((box) => box.text.replace(/\s/g, "").includes("快速对话")) || null
}
async function chooseQuickChat(x, y, screen, how) {
  const hit = menuHit(x, y, screen)
  if (!hit) return false
  await pointerClick(hit.x, hit.y, 1)
  result.entry = "tray-menu"
  result.menu_open = how
  return true
}
function notifierTargets() {
  let out = ""
  try {
    out = run("gdbus", ["call", "--session", "--dest", "org.kde.StatusNotifierWatcher", "--object-path", "/StatusNotifierWatcher", "--method", "org.freedesktop.DBus.Properties.Get", "org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems"])
  } catch (err) {
    result.notifier = String(err && err.message || err).slice(0, 160)
    return []
  }
  const targets = []
  const re = /((?::\d+\.\d+)|(?:[A-Za-z_][\w.-]*))(\/[A-Za-z0-9_/]+)/g
  let match
  while ((match = re.exec(out))) targets.push({ dest: match[1], path: match[2] })
  result.notifier_count = targets.length
  return targets
}

let cdp = null
let chromeId = null

async function attach() {
  const list = await getJson("http://127.0.0.1:9222/json/list")
  const page = list.find((target) => target.type === "page" && String(target.url || "").startsWith("http://127.0.0.1"))
  if (!page) return null
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject) })
  const pending = new Map()
  const frames = []
  let next = 0
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString())
    if (msg.method === "Network.eventSourceMessageReceived") {
      try {
        const data = JSON.parse(msg.params.data)
        frames.push({
          at: new Date().toISOString(),
          type: data.type || null,
          id: data.id ?? null,
          client_message_id: data.client_message_id ?? null,
          thread_id: data.thread_id ?? null,
          depth: data.depth ?? null,
        })
      } catch { /* non-json event */ }
    }
    const waiter = msg.id && pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id)
    if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error)))
    else waiter.resolve(msg.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send("Runtime.enable")
  await send("Network.enable")
  cdp = {
    frames,
    eval(expression) {
      return send("Runtime.evaluate", { expression, returnByValue: true }).then((res) => {
        if (res.exceptionDetails) throw new Error("eval failed")
        return res.result.value
      })
    },
  }
  return cdp
}

async function ui() {
  const status = await cdp.eval(`document.getElementById("status").textContent`)
  const input = await cdp.eval(`document.getElementById("text").value`)
  const busy = await cdp.eval(`(() => { const b = document.getElementById("stopGo"); return !!b && !b.hidden })()`)
  return { status, input, busy }
}
function frameCursor() { return cdp.frames.length }
function enqueuedSince(cursor) { return cdp.frames.slice(cursor).filter((frame) => frame.type === "chat.enqueued") }
function userSince(cursor, cmid) {
  return cdp.frames.slice(cursor).filter((frame) => frame.type === "chat.user" && frame.client_message_id === cmid)
}

async function clickPage(selector) {
  const ids = search(["--name", "CMspark 快速对话"])
  if (!ids.length) fail("window", "quick chat window is gone")
  chromeId = ids[0]
  const geo = geometry(chromeId)
  const point = await cdp.eval(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    if (!node) return null
    const rect = node.getBoundingClientRect()
    return {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      top: window.outerHeight - window.innerHeight,
      left: (window.outerWidth - window.innerWidth) / 2,
    }
  })()`)
  if (!point) fail("click", "missing " + selector)
  const x = Math.round(geo.X + point.left + point.x)
  const y = Math.round(geo.Y + point.top + point.y)
  xdo(["mousemove", String(x), String(y)])
  xdo(["click", "1"])
  await sleep(150)
}

function setClipboard(text) {
  const child = spawn("xclip", ["-selection", "clipboard"], { stdio: ["pipe", "ignore", "ignore"] })
  child.stdin.end(text)
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 400)
    child.once("exit", () => { clearTimeout(timer); resolve() })
  })
}

async function paste(text) {
  await clickPage("#text")
  await setClipboard(text)
  xdo(["key", "--clearmodifiers", "ctrl+a"])
  xdo(["key", "--clearmodifiers", "ctrl+v"])
  await waitFor("paste " + text.length, async () => (await ui()).input === text, 5000)
}

async function press(shifted) {
  await clickPage("#text")
  if (chromeId) xdo(["windowfocus", String(chromeId)])
  xdo(["key", "--clearmodifiers", shifted ? "shift+Return" : "Return"])
  await sleep(300)
}

function setMode(mode) { fs.writeFileSync(path.join(ROOT, "mode.txt"), mode) }
function setHold(text) { fs.writeFileSync(path.join(ROOT, "hold-match.txt"), text ? text + "\n" : "") }

async function openFromTray() {
  const screen = displaySize()
  const panels = search(["--class", "xfce4-panel"]).map((id) => ({ id, ...geometry(id) }))
  result.panels = panels.map((geo) => ({ y: geo.Y, h: geo.HEIGHT, w: geo.WIDTH }))
  const spots = []
  for (const geo of panels.filter((item) => item.Y < screen.h / 2)) {
    const y = Math.round(geo.Y + geo.HEIGHT / 2)
    for (const dx of [90, 120, 150, 180, 210, 240, 270]) spots.push([geo.X + geo.WIDTH - dx, y])
  }
  for (const geo of panels.filter((item) => item.Y > screen.h / 2)) {
    const y = Math.round(geo.Y + geo.HEIGHT / 2)
    const mid = geo.X + geo.WIDTH / 2
    spots.push([mid, y])
    for (let delta = 28; delta < 90; delta += 28) spots.push([mid - delta, y], [mid + delta, y])
  }
  const seen = new Set()
  for (const [x, spotY] of spots) {
    const key = Math.round(x / 8) + ":" + Math.round(spotY)
    if (seen.has(key)) continue
    seen.add(key)
    xdo(["key", "Escape"])
    await sleep(60)
    await pointerClick(x, spotY, 1)
    await sleep(450)
    if (await chooseQuickChat(x, spotY, screen, "pointer")) return
  }
  const menuX = Math.round(screen.w / 2)
  const menuY = screen.h - 24
  for (const target of notifierTargets()) {
    for (const method of ["org.kde.StatusNotifierItem.ContextMenu", "org.kde.StatusNotifierItem.Activate"]) {
      try {
        run("gdbus", ["call", "--session", "--dest", target.dest, "--object-path", target.path, "--method", method, String(menuX), String(menuY)])
      } catch { continue }
      await sleep(500)
      if (await chooseQuickChat(menuX, menuY, screen, "tray-item")) return
    }
  }
  shot("menu-miss")
  fail("tray", "menu item 快速对话 was not found")
}

async function checkpoint(name, detail) {
  const view = await ui()
  result.checkpoints.push({ name, ...detail, status: view.status, input_len: view.input.length, busy: view.busy })
  writeResult()
  shot(name)
  return view
}

async function main() {
  if (!process.env.DISPLAY) fail("display", "DISPLAY is unset")
  ensure(DATA + "/threads")
  ensure(HOME)
  ensure(path.join(HOME, ".config/xfce4/xfconf/xfce-perchannel-xml"))
  ensure(path.join(ROOT, "run"))
  fs.chmodSync(path.join(ROOT, "run"), 0o700)
  fs.writeFileSync(path.join(HOME, ".config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0">
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="32"/>
      <property name="plugin-ids" type="array">
        <value type="int" value="2"/>
        <value type="int" value="3"/>
        <value type="int" value="1"/>
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
    <property name="plugin-1" type="string" value="sntray"/>
    <property name="plugin-2" type="string" value="tasklist"/>
    <property name="plugin-3" type="string" value="systray"/>
  </property>
</channel>
`)
  const dbus = run("dbus-launch", ["--sh-syntax"])
  const address = (dbus.match(/DBUS_SESSION_BUS_ADDRESS='([^']+)'/) || [])[1]
  if (!address) fail("dbus", "no session bus")
  const env = {
    ...process.env,
    HOME,
    CMSPARK_DATA_DIR: DATA,
    DISPLAY: process.env.DISPLAY,
    DBUS_SESSION_BUS_ADDRESS: address,
    XDG_RUNTIME_DIR: path.join(ROOT, "run"),
    XDG_CONFIG_HOME: path.join(HOME, ".config"),
    PATH: "/usr/local/bin:/usr/bin:/bin",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    FAKE_LLM_ROOT: ROOT,
    FAKE_LLM_PORT: String(LLM_PORT),
  }
  delete env.DEEPSEEK_API_KEY
  delete env.INVOCATION_ID
  delete env.JOURNAL_STREAM
  fs.writeFileSync(path.join(ROOT, "mode.txt"), "hold")
  fs.writeFileSync(path.join(ROOT, "hold-match.txt"), "")
  fs.writeFileSync(path.join(DATA, "config.json"), JSON.stringify({
    port: PORT,
    llm: {
      base_url: "http://127.0.0.1:" + LLM_PORT + "/v1",
      api_key: "local-c978-not-real",
      model_name: "controlled-c978",
      protocol: "openai",
    },
  }, null, 2), { mode: 0o600 })
  spawnLogged(process.execPath, [path.join(here, "c978-fake-llm.mjs")], env, "fake-llm.log")
  await waitFor("llm", () => portOpen(LLM_PORT), 8000)
  const openbox = spawn("openbox", [], { env, detached: true, stdio: "ignore" })
  children.push(openbox.pid)
  await sleep(400)
  const panel = spawn("xfce4-panel", [], { env, detached: true, stdio: "ignore" })
  children.push(panel.pid)
  spawnLogged(process.execPath, ["dist/index.js", "start"], env, "companion.log")
  await waitFor("companion", () => portOpen(PORT), 20000)
  spawnLogged(process.execPath, ["dist/index.js", "tray"], env, "tray.log")
  await waitFor("panel", async () => search(["--class", "xfce4-panel"]).length > 0, 10000)
  await waitFor("tray-up", async () => {
    try {
      const text = fs.readFileSync(path.join(ROOT, "logs", "tray.log"), "utf8")
      if (text.includes("menu bar stopped")) return null
      return text.includes("Started with systray2 backend") ? text : null
    } catch { return null }
  }, 20000)
  await sleep(2500)
  await openFromTray()
  await waitFor("chrome", async () => search(["--name", "CMspark 快速对话"]).length > 0, 20000)
  await waitFor("cdp", async () => attach(), 15000)
  const mark = readRequests().length

  await paste("占位甲")
  await press(false)
  await waitFor("hold-a", async () => {
    const view = await ui()
    const held = countsSince(mark, "占位甲").last >= 1 && view.busy
    return held ? view : null
  }, 20000)

  const c1 = frameCursor()
  await paste("排队甲一")
  await press(true)
  const q1 = await waitFor("enqueue-1", async () => {
    const view = await ui()
    const queued = enqueuedSince(c1)
    if (view.status === "已排队" && queued.length === 1 && queued[0].depth === 1 && queued[0].id) return queued[0]
    return null
  }, 10000)
  await checkpoint("two-enqueued-first", { depth: q1.depth, id_len: String(q1.id).length })

  const c2 = frameCursor()
  await paste("排队甲二")
  await press(true)
  const q2 = await waitFor("enqueue-2", async () => {
    const view = await ui()
    const queued = enqueuedSince(c2)
    if (view.status === "已排队（2 条）" && queued.length === 1 && queued[0].depth === 2 && queued[0].id) return queued[0]
    return null
  }, 10000)
  await paste("草稿甲")
  const drafted = await ui()
  if (drafted.input !== "草稿甲" || drafted.status !== "已排队（2 条）") {
    fail("draft", "status=" + drafted.status + " input_len=" + drafted.input.length)
  }
  await checkpoint("two-enqueued", { depths: [q1.depth, q2.depth], same_id: q1.id === q2.id, draft_len: drafted.input.length })

  setHold("排队甲一")
  setMode("ok")
  const mid = await waitFor("first-user", async () => {
    if (userSince(c1, q1.id).length !== 1) return null
    const rows = threadRows()
    const a = countsSince(mark, "排队甲一")
    if (rows.filter((row) => row.cmid === q1.id).length !== 1 || a.last < 1) return null
    return {
      view: await ui(),
      q1n: 1,
      q2n: rows.filter((row) => row.cmid === q2.id).length,
      a,
      b: countsSince(mark, "排队甲二"),
    }
  }, 20000)
  const midQ1 = { length: mid.q1n }
  const midQ2 = { length: mid.q2n }
  const midCounts = { a: mid.a, b: mid.b }
  const midView = mid.view
  if (midView.status !== "已送达 1 条，仍有 1 条排队中" || midView.input !== "草稿甲" || midQ1.length !== 1 || midQ2.length !== 0 || midCounts.a.last !== 1 || midCounts.b.last !== 0) {
    fail("first-delivery", JSON.stringify({ status: midView.status, input_len: midView.input.length, rows: [midQ1.length, midQ2.length], last: [midCounts.a.last, midCounts.b.last], history: [midCounts.a.history, midCounts.b.history], title: [midCounts.a.title, midCounts.b.title] }))
  }
  await checkpoint("first-delivery", { rows: [1, 0], last: [1, 0], history: [midCounts.a.history, midCounts.b.history], title: [midCounts.a.title, midCounts.b.title] })

  setHold("排队甲二")
  const end = await waitFor("second-user", async () => {
    if (userSince(c2, q2.id).length !== 1) return null
    const rows = threadRows()
    const b = countsSince(mark, "排队甲二")
    const q2n = rows.filter((row) => row.cmid === q2.id).length
    if (q2n !== 1 || b.last < 1) return null
    return { view: await ui(), q1n: rows.filter((row) => row.cmid === q1.id).length, q2n, a: countsSince(mark, "排队甲一"), b }
  }, 20000)
  const endView = end.view
  const endCounts = { a: end.a, b: end.b }
  const endQ1 = end.q1n
  const endQ2 = end.q2n
  if (endView.status !== "已发送" || endView.input !== "草稿甲" || endQ1 !== 1 || endQ2 !== 1 || endCounts.a.last !== 1 || endCounts.b.last !== 1 || q1.id === q2.id) {
    fail("last-delivery", JSON.stringify({ status: endView.status, input_len: endView.input.length, rows: [endQ1, endQ2], last: [endCounts.a.last, endCounts.b.last] }))
  }
  await checkpoint("last-delivery", { rows: [1, 1], last: [1, 1], history: [endCounts.a.history, endCounts.b.history] })

  const c3 = frameCursor()
  await paste("新批一")
  await press(true)
  const n1 = await waitFor("batch-1", async () => {
    const view = await ui()
    const queued = enqueuedSince(c3)
    if (view.status === "已排队" && queued.length === 1 && queued[0].depth === 1 && queued[0].id) return queued[0]
    return null
  }, 10000)
  const c4 = frameCursor()
  await paste("新批二")
  await press(true)
  const n2 = await waitFor("batch-2", async () => {
    const view = await ui()
    const queued = enqueuedSince(c4)
    if (view.status === "已排队（2 条）" && queued.length === 1 && queued[0].depth === 2 && queued[0].id) return queued[0]
    return null
  }, 10000)
  const batchRows = threadRows().filter((row) => row.cmid === n1.id || row.cmid === n2.id).length
  if (batchRows !== 0 || n1.id === q1.id || n2.id === q2.id) fail("next-batch", "queued rows landed early or ids collided")
  await checkpoint("next-batch-zero", { depths: [n1.depth, n2.depth], landed: 0 })

  setHold("")
  setMode("ok")
  await waitFor("drain", async () => (await ui()).busy === false, 40000)
  const clickedNew = await cdp.eval(`(() => {
    const ids = ["newChat", "newThreadBar", "newThread"]
    for (const id of ids) {
      const node = document.getElementById(id)
      if (!node) continue
      const rect = node.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) continue
      return id
    }
    return ""
  })()`)
  if (!clickedNew) fail("single", "新对话 control was not visible")
  await clickPage("#" + clickedNew)
  await sleep(800)
  setMode("hold")
  const markS = readRequests().length
  const cS = frameCursor()
  await paste("占位乙")
  await press(false)
  await waitFor("hold-b", async () => {
    const view = await ui()
    return view.busy && countsSince(markS, "占位乙").last >= 1 ? view : null
  }, 20000)
  await paste("排队乙")
  await press(true)
  const qS = await waitFor("single-enqueue", async () => {
    const view = await ui()
    const queued = enqueuedSince(cS)
    if (view.status === "已排队" && queued.length === 1 && queued[0].depth === 1 && queued[0].id) return queued[0]
    return null
  }, 10000)
  await paste("草稿乙")
  const singleDraft = await ui()
  if (singleDraft.input !== "草稿乙") fail("single-draft", "input_len=" + singleDraft.input.length)
  setHold("")
  setMode("ok")
  await waitFor("single-user", async () => userSince(cS, qS.id).length === 1, 15000)
  const singleView = await ui()
  const singleRows = threadRows().filter((row) => row.cmid === qS.id)
  const singleLast = countsSince(markS, "排队乙")
  const leaked = threadRows().filter((row) => row.content === "草稿乙")
  if (singleView.status !== "已发送" || singleView.input !== "草稿乙" || singleRows.length !== 1 || singleLast.last !== 1 || leaked.length !== 0) {
    fail("single", JSON.stringify({ status: singleView.status, input_len: singleView.input.length, rows: singleRows.length, last: singleLast.last, history: singleLast.history, title: singleLast.title }))
  }
  await checkpoint("single", { depth: 1, rows: 1, last: 1, history: singleLast.history, title: singleLast.title, draft_len: singleView.input.length })
  writeResult()
}

main().catch((err) => {
  if (!result.first_failure) {
    result.first_failure = { where: "run", detail: String(err && err.message || err) }
    writeResult()
    shot("crash")
  }
  process.exit(1)
})
