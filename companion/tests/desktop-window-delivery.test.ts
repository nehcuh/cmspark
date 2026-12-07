/** 桌面开窗投递回执：只有原生宿主连接真正接受 desktop.window 时才报告成功。 */
import test from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { once } from "node:events"
import { createHmac } from "node:crypto"
import { WebSocket, WebSocketServer } from "ws"
import { DesktopIdentityRegistry } from "../src/desktop/identity"
import { createDesktopChannel, attachDesktopUpgrade } from "../src/desktop/channel"
import { DESKTOP_NATIVE_ORIGIN } from "../src/desktop/capabilities"
import { DesktopHostLauncher } from "../src/desktop/host-launcher"

type Frame = { type?: string; connection_id?: string; nonce?: string; view?: string }
interface Fixture {
  registry: DesktopIdentityRegistry
  channel: { wss: WebSocketServer; window(host: string, view: "compact" | "workspace"): boolean }
  endpoint: string
  shutdown: () => Promise<void>
}

async function fixture(): Promise<Fixture> {
  const registry = new DesktopIdentityRegistry()
  const services = {
    threads: { desktopMetadataSnapshot: () => [], get: () => undefined, getMessages: () => [], purgeExpiredTrash: () => {} },
    skills: { list: () => [], listKnowledge: () => [] },
    mcp: { listServers: () => [] },
  }
  const server = http.createServer((_q, r) => r.end("ok"))
  const legacy = new WebSocketServer({ noServer: true })
  const channel = createDesktopChannel({ registry, services, maxPayload: 10 * 1024 * 1024 })
  attachDesktopUpgrade(server, legacy, channel.wss, () => false)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  assert.ok(addr && typeof addr === "object")
  const endpoint = `ws://127.0.0.1:${addr.port}`
  const shutdown = async () => {
    for (const w of [...legacy.clients, ...channel.wss.clients]) w.terminate()
    await Promise.all([new Promise<void>(r => legacy.close(() => r())), new Promise<void>(r => channel.wss.close(() => r()))])
    await new Promise<void>(r => server.close(() => r()))
  }
  return { registry, channel, endpoint, shutdown }
}

function queue(ws: WebSocket): () => Promise<Frame> {
  const waiting: ((v: Frame) => void)[] = []
  const items: Frame[] = []
  ws.on("message", b => {
    const v: Frame = JSON.parse(String(b))
    const r = waiting.shift()
    if (r) r(v); else items.push(v)
  })
  return () => {
    const head = items.shift()
    if (head) return Promise.resolve(head)
    // 项目 tsconfig lib 早于 ES2024，没有 Promise.withResolvers。
    return new Promise<Frame>(r => waiting.push(r))
  }
}

async function auth(f: Fixture, host = "owned-host") {
  const boot = f.registry.issue(host)
  const ws = new WebSocket(f.endpoint + "/desktop", { origin: DESKTOP_NATIVE_ORIGIN })
  const next = queue(ws)
  await once(ws, "open")
  assert.equal((await next()).type, "desktop.challenge.request")
  ws.send(JSON.stringify({ type: "desktop.hello", capability_id: boot.capabilityId, protocol_version: 1 }))
  const ch = await next()
  const proof = createHmac("sha256", Buffer.from(boot.secret, "hex"))
    .update(JSON.stringify(["cmspark.desktop.auth.v1", boot.capabilityId, ch.connection_id, 1, ch.nonce])).digest("hex")
  ws.send(JSON.stringify({ type: "desktop.authenticate", capability_id: boot.capabilityId, protocol_version: 1, proof }))
  assert.equal((await next()).type, "desktop.ready")
  const native = [...f.channel.wss.clients][0]
  assert.ok(native, "authenticated native socket")
  return { ws, next, boot, native }
}

test("开窗投递成功：已认证宿主收到 desktop.window 且回执为 true", { timeout: 10000 }, async () => {
  const f = await fixture()
  try {
    const c = await auth(f)
    assert.equal(f.channel.window("owned-host", "workspace"), true)
    assert.deepEqual(await c.next(), { type: "desktop.window", view: "workspace" })
    assert.equal(f.channel.window("wrong-host", "workspace"), false)
  } finally { await f.shutdown() }
})

test("连接已关闭：投递给原生宿主失败必须报告 false，不得谎报成功", { timeout: 10000 }, async () => {
  const f = await fixture()
  try {
    const c = await auth(f)
    // 本地测试替身：宿主连接仍在已认证表内，但传输已不再处于 OPEN。
    Object.defineProperty(c.native, "readyState", { get: () => WebSocket.CLOSING, configurable: true })
    assert.equal(f.channel.window("owned-host", "compact"), false)
  } finally { await f.shutdown() }
})

test("发送报错：send 抛错时投递给原生宿主失败必须报告 false", { timeout: 10000 }, async () => {
  const f = await fixture()
  try {
    const c = await auth(f)
    // 本地测试替身：传输仍为 OPEN，但写入即抛错。
    Object.defineProperty(c.native, "send", { value: () => { throw new Error("simulated transport write failure") }, configurable: true })
    assert.equal(f.channel.window("owned-host", "compact"), false)
  } finally { await f.shutdown() }
})

test("上游回执：投递失败返回 DESKTOP_DISCONNECTED，且不重复拉起宿主", { timeout: 10000 }, async () => {
  const registry = new DesktopIdentityRegistry()
  let host = ""
  const issue = registry.issue.bind(registry)
  registry.issue = (h: string) => { host = h; return issue(h) }
  let launches = 0
  const native = () => ({
    binary: "owned-binary",
    binding: {
      launch: (_binary: string, _capabilityId: string, _secret: string, _endpoint: string, _onExit: (code: number) => void) => {
        launches++
        return { terminate: () => {} }
      },
    },
  })
  const windowCalls: string[] = []
  let deliver = false
  const launcher = new DesktopHostLauncher(registry, "ws://127.0.0.1:1/desktop", (_host, view) => { windowCalls.push(view); return deliver }, native)

  const first = launcher.open("compact")
  launcher.authenticated(host)
  assert.deepEqual(await first, { type: "desktop.open.result", ok: false, error_code: "DESKTOP_DISCONNECTED" })
  assert.equal(launches, 1)
  assert.deepEqual(windowCalls, ["compact"])

  // 投递失败不得退役已就绪宿主：重试复用同一宿主，不再拉起。
  assert.equal((await launcher.open("workspace")).error_code, "DESKTOP_DISCONNECTED")
  assert.equal(launches, 1)
  assert.deepEqual(windowCalls, ["compact", "workspace"])

  deliver = true
  assert.deepEqual(await launcher.open("workspace"), { type: "desktop.open.result", ok: true, state: "ready", view: "workspace" })
  assert.equal(launches, 1)
  launcher.close()
})
