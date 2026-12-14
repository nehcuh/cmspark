/** #723, PR #1082 review items 6.2 and 6.5: who a self-UI registration
 * belongs to.
 *
 * Before: any WebSocket close emptied every registration. A second panel, the
 * tray client, or the old socket of a reconnect thus removed the cockpit rect
 * the extension had just registered, and the click guard and the dialog
 * frame-pair mask ran without it until the next page heartbeat. And any
 * authenticated connection could place a cockpit rect, although only the
 * extension's service worker ever has one to report.
 *
 * The real Companion server runs in a child process (repo convention: no test
 * calls startServer() in-process). Its registry is read through the same
 * compiled module in that process, one reply line per request on the child's
 * stdin. The peers are real `ws` sockets with a real HMAC handshake: the
 * fixture extension origin, and the tray origin with its surface claim.
 * Fictional rects only; isolated data directory.
 *
 * Since the coordinator's decision of 2026-12-13 the cockpit registration is
 * the exception to "a registration leaves with its sender": it is NOT released
 * when the connection that sent it closes, because Chrome suspends and restarts
 * the worker by design and the click guard must not lapse at every restart. It
 * ends on the extension's hidden report, on its 90 second heartbeat expiry, or
 * on a companion restart. Every other surface still follows its sender, which
 * is what the first test's closing block checks with the tray's registration.
 */
import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import * as fs from "node:fs"
import * as path from "node:path"
import * as os from "node:os"
import { createHmac } from "node:crypto"
import { spawn, type ChildProcess } from "node:child_process"
import { WebSocket, type RawData } from "ws"

/** surface, x, y, width, height — physical pixels, as the registry stores them. */
type Row = [string, number, number, number, number]

/** The cockpit in device-independent pixels at 150 percent. */
const COCKPIT = { type: "companion.ui.rect", surface: "cockpit", x: 240, y: 120, width: 720, height: 560, scale: 1.5 }
const COCKPIT_PX: Row = ["cockpit", 360, 180, 1080, 840]
/** A tray surface's registration at 100 percent. */
const PAIRING = { type: "companion.ui.rect", surface: "pairing", x: 10, y: 10, width: 200, height: 150 }
const PAIRING_PX: Row = ["pairing", 10, 10, 200, 150]
/**
 * How long after the tray's `close` event the server may take to drop the
 * tray's registration. The server sets no timer or grace period for this: it
 * drops the row while handling the close, once its own socket has closed. The
 * bound stands for that socket closing after the peer's, which on a loaded
 * host can be later than the first registry read.
 */
const REMOVAL_BOUND_MS = 2000

async function startCompanion(t: TestContext): Promise<{
  port: number
  output: () => string
  rects: () => Promise<Row[]>
  connect: (peer?: { origin: string; surface: "tray" }) => Promise<WebSocket>
  register: (peer: WebSocket, rect: Record<string, unknown>) => Promise<{ ok: boolean }>
  guard: (x: number, y: number) => Promise<{ denied: boolean; code: string | null }>
}> {
  const probe = http.createServer()
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve))
  const port = (probe.address() as { port: number }).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-ui-rect-owner-"))
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ port,
    llm: { api_key: "", base_url: "http://127.0.0.1:1/v1", model_name: "fixture" }, mcp: { servers: [] } }))
  const serverPath = path.resolve(__dirname, "../src/server.js")
  const rectsPath = path.resolve(__dirname, "../src/computer/companion-ui-rects.js")
  // The registry lives in the server's process; each "rects" line on stdin
  // makes the child print one reply line.
  const script = `
    const rects = require(${JSON.stringify(rectsPath)})
    let buffered = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", chunk => {
      buffered += chunk
      let end
      while ((end = buffered.indexOf("\\n")) >= 0) {
        const line = buffered.slice(0, end)
        if (line === "rects") {
          console.log("RECTS " + JSON.stringify(rects.getCompanionUiRects().map(r => [r.surface, r.x, r.y, r.width, r.height])))
        } else if (line.startsWith("guard ")) {
          // What the click guard answers in the server's own process.
          const [x, y] = line.slice(6).split(" ").map(Number)
          let code = null
          try { rects.assertClickClearsCompanionUi(x, y) } catch (e) { code = e && e.code ? e.code : String(e) }
          console.log("GUARD " + JSON.stringify({ denied: code !== null, code }))
        }
        buffered = buffered.slice(end + 1)
      }
    })
    require(${JSON.stringify(serverPath)}).startServer().catch(e => { console.error(e); process.exit(1) })
  `
  const child: ChildProcess = spawn(process.execPath, ["-e", script], {
    env: { ...process.env, CMSPARK_DATA_DIR: dir, DEEPSEEK_API_KEY: "", OPENAI_API_KEY: "" },
    stdio: ["pipe", "pipe", "pipe"],
  })
  const peers: WebSocket[] = []
  t.after(async () => {
    for (const peer of peers) peer.terminate()
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve))
      child.kill("SIGKILL"); await exited
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })
  let log = ""
  const replies: string[] = []
  const guardReplies: string[] = []
  const take = (bytes: Buffer, reply: boolean) => {
    log = (log + bytes.toString()).slice(-20_000)
    if (!reply) return
    for (const line of bytes.toString().split("\n")) {
      if (line.startsWith("RECTS ")) replies.push(line.slice(6))
      else if (line.startsWith("GUARD ")) guardReplies.push(line.slice(6))
    }
  }
  child.stdout!.on("data", (bytes: Buffer) => take(bytes, true))
  child.stderr!.on("data", (bytes: Buffer) => take(bytes, false))
  const health = () => new Promise<number>((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/healthz`, res => { res.resume(); resolve(res.statusCode || 0) })
    req.on("error", reject); req.setTimeout(1000, () => req.destroy())
  })
  let ready = false
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) break
    try { if (await health() === 200) { ready = true; break } } catch { /* not yet */ }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(ready, log)
  return {
    port,
    output: () => log,
    rects: async () => {
      replies.length = 0
      child.stdin!.write("rects\n")
      for (let i = 0; i < 100 && replies.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 50))
      assert.equal(replies.length, 1, `the server must answer one registry line: ${log}`)
      return JSON.parse(replies[0]) as Row[]
    },
    guard: async (x, y) => {
      guardReplies.length = 0
      child.stdin!.write(`guard ${x} ${y}\n`)
      for (let i = 0; i < 100 && guardReplies.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 50))
      assert.equal(guardReplies.length, 1, `the server must answer one guard line: ${log}`)
      return JSON.parse(guardReplies[0]) as { denied: boolean; code: string | null }
    },
    connect: async (kind) => {
      const origin = kind?.origin ?? "chrome-extension://fixture"
      const peer = new WebSocket(`ws://127.0.0.1:${port}`, { origin })
      peers.push(peer)
      peer.on("error", () => {})
      const authenticated = new Promise<void>((resolve, reject) => {
        peer.on("message", raw => {
          const message = JSON.parse(raw.toString())
          if (message.type === "auth.challenge") {
            const secret = fs.readFileSync(path.join(dir, "ws_secret"), "utf8").trim()
            peer.send(JSON.stringify({ type: "auth.handshake", protocol_version: 1,
              proof: createHmac("sha256", secret).update(message.nonce).digest("hex"), ...(kind?.surface ? { surface: kind.surface } : {}) }))
          } else if (message.type === "auth.ok") resolve()
          else if (message.type === "auth.failed") reject(new Error("fixture auth failed"))
        })
        peer.once("error", reject)
      })
      await new Promise<void>((resolve, reject) => { peer.once("open", resolve); peer.once("error", reject) })
      await authenticated
      return peer
    },
    register: async (peer, rect) => {
      const answer = new Promise<{ ok: boolean }>((resolve, reject) => {
        const onMessage = (raw: RawData) => {
          const message = JSON.parse(raw.toString())
          if (message.type === "companion.ui.rect.ok") { peer.off("message", onMessage); resolve({ ok: message.ok !== false }) }
          else if (message.type === "error") { peer.off("message", onMessage); reject(new Error(`registration refused: ${JSON.stringify(message)}`)) }
        }
        peer.on("message", onMessage)
      })
      peer.send(JSON.stringify(rect))
      return answer
    },
  }
}

/**
 * Waits for the peer's `close` event. That is the peer's half of the closing
 * handshake only: the server answers the close frame, and its own close
 * handler runs once its socket has closed too, so a read sent right after
 * this resolves can be answered before that handler has run.
 */
function closePeer(peer: WebSocket): Promise<void> {
  return new Promise(resolve => {
    if (peer.readyState === WebSocket.CLOSED) return resolve()
    peer.once("close", () => resolve())
    peer.close()
  })
}

/** Every distinct registry state seen during `ms`, in order of first sight. */
async function observedFor(companion: Awaited<ReturnType<typeof startCompanion>>, ms: number): Promise<string[]> {
  const seen: string[] = []
  const until = Date.now() + ms
  do {
    const state = JSON.stringify(await companion.rects())
    if (!seen.includes(state)) seen.push(state)
  } while (Date.now() < until)
  return seen
}

/**
 * Reads the registry until it holds exactly `kept`, for at most `boundMs`.
 * Every read must hold all of `kept`, unchanged and in order: dropping one
 * registration must not touch the others, not even while the drop is still
 * on its way. Answers the distinct states read, in order of first sight, and
 * the milliseconds until `kept` alone was read (null when the bound passed
 * first).
 */
async function keptWithin(companion: Awaited<ReturnType<typeof startCompanion>>, kept: Row[], boundMs: number): Promise<{ seen: string[]; afterMs: number | null }> {
  const seen: string[] = []
  const started = Date.now()
  let afterMs: number | null = null
  do {
    const rows = await companion.rects()
    const state = JSON.stringify(rows)
    if (!seen.includes(state)) seen.push(state)
    assert.deepEqual(rows.filter(row => kept.some(item => item[0] === row[0])), kept,
      `a registration that outlives the close must not change while another one is dropped\n${companion.output()}`)
    if (state === JSON.stringify(kept)) afterMs = Date.now() - started
  } while (afterMs === null && Date.now() - started < boundMs)
  return { seen, afterMs }
}

test("#723 a registration outlives other connections and leaves with the one that sent it", { timeout: 90_000 }, async t => {
  const companion = await startCompanion(t)
  const panel = await companion.connect()
  await companion.register(panel, COCKPIT)
  assert.deepEqual(await companion.rects(), [COCKPIT_PX], "the registration is stored in physical pixels")

  // A second connection of the same extension comes and goes.
  const other = await companion.connect()
  await closePeer(other)
  assert.deepEqual(await observedFor(companion, 1500), [JSON.stringify([COCKPIT_PX])],
    `a connection that registered nothing must not remove the cockpit rect\n${companion.output()}`)

  // The extension reconnects and re-registers on its new connection. The old
  // socket closing afterwards must not take the new registration with it.
  const again = await companion.connect()
  await companion.register(again, COCKPIT)
  await closePeer(panel)
  assert.deepEqual(await observedFor(companion, 1500), [JSON.stringify([COCKPIT_PX])],
    `the superseded socket must not remove the registration sent on the new one\n${companion.output()}`)

  // The tray client's own registration leaves with the tray's connection, as
  // every sender-following surface does. The cockpit's registration is the
  // exception and is covered by the next test.
  const tray = await companion.connect({ origin: "cmspark-tray://local", surface: "tray" })
  await companion.register(tray, PAIRING)
  assert.deepEqual(await companion.rects(), [COCKPIT_PX, PAIRING_PX], "the tray's registration is stored beside the cockpit's before the close")
  await closePeer(tray)
  // The server drops the tray's registration in its close handler. That
  // handler runs when the server's own socket has closed, which follows the
  // tray's `close` event instead of accompanying it: the first read after
  // that event can be answered before the drop. So the row must be gone
  // within a stated bound, and must not come back after that.
  const removal = await keptWithin(companion, [COCKPIT_PX], REMOVAL_BOUND_MS)
  assert.notEqual(removal.afterMs, null,
    `the tray's registration must leave with its own connection within ${REMOVAL_BOUND_MS} ms of its close, the cockpit's stays; states read: ${removal.seen.join(" then ")}\n${companion.output()}`)
  assert.deepEqual(await observedFor(companion, 1500), [JSON.stringify([COCKPIT_PX])],
    `the tray's registration must not come back once it has left, the cockpit's stays\n${companion.output()}`)
})

test("#723 the cockpit registration outlives the extension's own connection, still denies clicks, and ends on the extension's hidden report", { timeout: 90_000 }, async t => {
  const companion = await startCompanion(t)
  const panel = await companion.connect()
  await companion.register(panel, COCKPIT)
  assert.deepEqual(await companion.rects(), [COCKPIT_PX])
  // The middle of the registered rect, in the physical pixels the guard works in.
  const centre = { x: COCKPIT_PX[1] + COCKPIT_PX[3] / 2, y: COCKPIT_PX[2] + COCKPIT_PX[4] / 2 }
  const DENIED = { denied: true, code: "COMPANION_UI_CLICK_DENIED" }
  assert.deepEqual(await companion.guard(centre.x, centre.y), DENIED)

  // The extension's worker is suspended: its socket closes. The registration
  // stays, and so does the guard that keeps automation off our own cockpit.
  await closePeer(panel)
  assert.deepEqual(await observedFor(companion, 2000), [JSON.stringify([COCKPIT_PX])],
    `the cockpit registration must outlive the worker's own socket\n${companion.output()}`)
  assert.deepEqual(await companion.guard(centre.x, centre.y), DENIED,
    "the click guard still refuses a point on the cockpit after its connection closed")

  // Another origin still may not hide it, and its own close changes nothing.
  const tray = await companion.connect({ origin: "cmspark-tray://local", surface: "tray" })
  assert.deepEqual(await companion.register(tray, { type: "companion.ui.rect", surface: "cockpit", hidden: true }), { ok: false })
  assert.deepEqual(await companion.rects(), [COCKPIT_PX])
  await closePeer(tray)
  assert.deepEqual(await companion.rects(), [COCKPIT_PX])

  // The extension's next worker lifetime reports the cockpit hidden (the window
  // is gone): that ends the kept registration at once, not at its expiry.
  const next = await companion.connect()
  assert.deepEqual(await companion.register(next, { type: "companion.ui.rect", surface: "cockpit", hidden: true }), { ok: true })
  assert.deepEqual(await companion.rects(), [])
  assert.deepEqual(await companion.guard(centre.x, centre.y), { denied: false, code: null })
})

test("#723 only the extension's own connection may register or hide the cockpit rect", { timeout: 90_000 }, async t => {
  const companion = await startCompanion(t)
  // The tray client is an authenticated peer with the shared secret. It keeps
  // reporting its own windows as before ...
  const tray = await companion.connect({ origin: "cmspark-tray://local", surface: "tray" })
  const pairing = { type: "companion.ui.rect", surface: "pairing", x: 10, y: 10, width: 200, height: 150 }
  assert.deepEqual(await companion.register(tray, pairing), { ok: true })
  assert.deepEqual(await companion.rects(), [["pairing", 10, 10, 200, 150]])
  // ... but the cockpit rect is the extension service worker's own report.
  assert.deepEqual(await companion.register(tray, COCKPIT), { ok: false })
  assert.deepEqual(await companion.rects(), [["pairing", 10, 10, 200, 150]],
    `a connection of another origin must not place the cockpit rect\n${companion.output()}`)
  // Nor hide the extension's registration.
  const panel = await companion.connect()
  await companion.register(panel, COCKPIT)
  assert.deepEqual(await companion.register(tray, { type: "companion.ui.rect", surface: "cockpit", hidden: true }), { ok: false })
  assert.deepEqual(await companion.rects(), [["pairing", 10, 10, 200, 150], COCKPIT_PX])
})
