import test from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as http from "node:http"
import * as os from "node:os"
import * as path from "node:path"
import { promisify } from "node:util"
import { SwiftTrayAdapter } from "../src/tray/swift-tray-bridge"
import {
  startSummonerWebServer,
  stopSummonerWebServer,
  noteSummonerWebNativeQuickChatOpen,
  summonerWebHasPage,
  summonerWebIsShowing,
  hideSummonerWebShell,
  __testSetOverlayLaunchGraceMs,
  __testSetOverlaySseReconnectGraceMs,
} from "../src/summoner-web"

const run = promisify(execFile)

function srcFile(...parts: string[]): string {
  const candidates = [
    path.resolve(__dirname, "../../src", ...parts),
    path.resolve(__dirname, "../src", ...parts),
  ]
  const found = candidates.find(file => fs.existsSync(file))
  assert.ok(found, `missing source: ${parts.join("/")}`)
  return found!
}

function bridgeWithWrites() {
  const writes: string[] = []
  const adapter = Object.create(SwiftTrayAdapter.prototype) as SwiftTrayAdapter
  ;(adapter as any).proc = {
    stdin: {
      writable: true,
      destroyed: false,
      write(line: string) { writes.push(line); return true },
    },
  }
  return { adapter, writes }
}

test("Swift quick-chat protocol emits only cmd, port and optional non-empty thread_id", () => {
  const { adapter, writes } = bridgeWithWrites()
  assert.equal(adapter.openQuickChat(23403), true)
  assert.equal(adapter.openQuickChat(23403, " thread-1 "), true)
  // An unexpected runtime argument must not become a query token or another wire field.
  assert.equal((adapter.openQuickChat as any)(23403, "thread-2", "must-not-leak"), true)
  assert.deepEqual(writes.map(line => JSON.parse(line)), [
    { cmd: "mini.quickchat.open", port: 23403 },
    { cmd: "mini.quickchat.open", port: 23403, thread_id: "thread-1" },
    { cmd: "mini.quickchat.open", port: 23403, thread_id: "thread-2" },
  ])
  for (const line of writes) assert.doesNotMatch(line, /token|must-not-leak/)
})

test("Swift quick-chat protocol rejects invalid ports and blank threads without writing", () => {
  const { adapter, writes } = bridgeWithWrites()
  for (const port of [0, -1, 1.5, 65536, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(adapter.openQuickChat(port), false)
  }
  assert.equal(adapter.openQuickChat(23403, ""), false)
  assert.equal(adapter.openQuickChat(23403, " \n\t"), false)
  assert.deepEqual(writes, [])
})

test("Swift quick-chat protocol reports an unavailable native pipe for browser fallback", () => {
  const { adapter } = bridgeWithWrites()
  ;(adapter as any).proc = null
  assert.equal(adapter.openQuickChat(23403), false)
  ;(adapter as any).proc = { stdin: { writable: true, destroyed: true } }
  assert.equal(adapter.openQuickChat(23403), false)
  ;(adapter as any).proc = { stdin: { writable: true, destroyed: false, write() { throw new Error("EPIPE") } } }
  assert.equal(adapter.openQuickChat(23403), false)
})

test("Swift quick-chat command has a closed field set and no token field", () => {
  const tray = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
  const start = tray.indexOf('case "mini.quickchat.open":')
  const end = tray.indexOf('case "summoner.open":', start + 1)
  assert.ok(start >= 0 && end > start)
  const command = tray.slice(start, end)
  assert.match(command, /let allowed: Set<String> = \["cmd", "port", "thread_id"\]/)
  assert.match(command, /keys\.isSubset\(of: allowed\)/)
  assert.match(command, /guard !trimmed\.isEmpty/)
  assert.match(command, /miniQuickChatWindow\.show\(port: port, threadId: threadId\)/)
  assert.doesNotMatch(command, /token|Cookie|openLoopbackPage/)
})

test("MiniQuickChatWindow is independent, loopback-scoped and closes through pagehide", () => {
  const tray = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
  const start = tray.indexOf("private final class MiniQuickChatWindow")
  const end = tray.indexOf("private let miniQuickChatWindow", start + 1)
  assert.ok(start >= 0 && end > start)
  const native = tray.slice(start, end)
  assert.match(native, /config\.websiteDataStore = \.nonPersistent\(\)/)
  assert.match(native, /components\.host = "127\.0\.0\.1"/)
  assert.match(native, /components\.path == "\/"/)
  assert.match(native, /items\[0\]\.name == "thread"/)
  assert.match(native, /panel\.title = "CMspark快速对话"/)
  assert.match(native, /panel\.initialFirstResponder = view/)
  assert.match(native, /window\.makeFirstResponder\(page\)/)
  assert.match(native, /func webView\(_ webView: WKWebView, didFinish navigation: WKNavigation!\)/)
  assert.match(native, /func windowDidBecomeKey\(_ notification: Notification\)/)
  assert.match(native, /window\.close = function\(\)/)
  assert.match(native, /miniQuickChatClose\.postMessage/)
  assert.match(native, /windowShouldClose[\s\S]*requestClose\(sender\)/)
  assert.match(native, /PageTransitionEvent\('pagehide'\)/)
  assert.match(native, /page\?\.stopLoading\(\)/)
  assert.doesNotMatch(native, /MiniMeetingFiles|meetingVideo|finishMiniMeeting/)

  const overlay = fs.readFileSync(srcFile("tray", "SummonerOverlay.swift"), "utf8")
  assert.doesNotMatch(overlay, /WKWebView|MiniQuickChatWindow/)
})

function httpGet(port: number, reqPath: string, cookie?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { method: "GET", host: "127.0.0.1", port, path: reqPath, headers: cookie ? { Cookie: cookie } : {} },
      (res) => {
        res.resume()
        res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

test("native quick-chat open reuses the SSE close lifecycle without a browser shell", async () => {
  let closed = 0
  const { port, token } = await startSummonerWebServer({
    preferredPort: 23519,
    dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
    onShellClosed: () => { closed += 1 },
  })
  __testSetOverlayLaunchGraceMs(60)
  try {
    // The native window loads only the loopback doc + thread query; the doc sets the cookie.
    const doc = await httpGet(port, "/?thread=abc123")
    assert.equal(doc.status, 200)
    assert.match(String(doc.headers["set-cookie"]), /cmspark_overlay=[0-9a-f]{64}/)

    noteSummonerWebNativeQuickChatOpen()
    assert.equal(summonerWebHasPage(), false, "no SSE yet: the window is still coming up")
    assert.equal(summonerWebIsShowing(), true, "launch grace covers the native window startup")

    // Native window connected, then closed (pagehide ran, WKWebView torn down).
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        { method: "GET", host: "127.0.0.1", port, path: "/api/events", headers: { Cookie: `cmspark_overlay=${token}` } },
        (res) => {
          assert.equal(res.statusCode, 200)
          assert.equal(summonerWebHasPage(), true)
          res.once("data", () => { req.destroy(); resolve() })
        },
      )
      req.on("error", () => {})
      req.end()
      setTimeout(() => reject(new Error("SSE never opened")), 2000).unref()
    })
    const deadline = Date.now() + 2000
    while (closed < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15))
    }
    assert.ok(closed >= 1, "last SSE drop after grace must invoke onShellClosed")
    assert.equal(summonerWebIsShowing(), false)

    // Reopen, then an explicit hide with no SSE page converges immediately.
    noteSummonerWebNativeQuickChatOpen()
    assert.equal(summonerWebIsShowing(), true)
    hideSummonerWebShell()
    assert.ok(closed >= 2, "hide without a connected page closes without a browser pid")
    assert.equal(summonerWebIsShowing(), false)
  } finally {
    __testSetOverlayLaunchGraceMs(2000)
    stopSummonerWebServer()
  }
})

// M1/L1/L2 review follow-up: watchdog-bounded close, queued reopen, userinfo gate.
function fixtureFile(name: string): string {
  const candidates = [
    path.resolve(__dirname, "../../tests/fixtures", name),
    path.resolve(__dirname, "../fixtures", name),
  ]
  const found = candidates.find(file => fs.existsSync(file))
  assert.ok(found, `missing fixture: ${name}`)
  return found!
}

function quickChatClassSource(): string {
  const tray = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
  const start = tray.indexOf("private final class MiniQuickChatWindow")
  const end = tray.indexOf("private let miniQuickChatWindow", start + 1)
  assert.ok(start >= 0 && end > start)
  return tray.slice(start, end)
}

test("MiniQuickChatWindow source pins the close watchdog, queued reopen and userinfo gate", () => {
  const native = quickChatClassSource()
  // M1: a 1.5–2s watchdog bounds the pagehide evaluation; finishClose stays idempotent.
  const watchdog = native.match(/DispatchQueue\.main\.asyncAfter\(deadline: \.now\(\) \+ ([0-9.]+), execute: watchdog\)/)
  assert.ok(watchdog, "requestClose must arm a close watchdog")
  const seconds = Number(watchdog![1])
  assert.ok(seconds >= 1.5 && seconds <= 2, `watchdog must be 1.5–2s, got ${seconds}`)
  assert.match(native, /let watchdog = DispatchWorkItem \{ \[weak self\] in self\?\.finishClose\(target\) \}/)
  assert.match(native, /private func finishClose\(_ target: NSWindow\) \{\s*guard window === target else \{ return \}\s*closeWatchdog\?\.cancel\(\)\s*closeWatchdog = nil/)
  assert.match(native, /webViewWebContentProcessDidTerminate\(_ webView: WKWebView\) \{\s*if let window \{ finishClose\(window\) \}/)
  // L1: an open during close queues the newest request and finishClose replays it.
  assert.doesNotMatch(native, /guard !closing, let url = Self\.makeURL/)
  assert.match(native, /if closing \{[\s\S]*?pendingOpen = \(port, threadId\)\s*return\s*\}/)
  assert.match(native, /target\.close\(\)\s*if let pending = pendingOpen \{\s*pendingOpen = nil\s*show\(port: pending\.port, threadId: pending\.threadId\)\s*\}/)
  // L2: userinfo in any form must fail the navigation gate.
  assert.match(native, /components\.user == nil && components\.password == nil/)
})

test("MiniQuickChatWindow source pins the guarded restore request and the released window", () => {
  const native = quickChatClassSource()
  // Only a conversation that sits in the Dock asks the window manager to restore it. The
  // reply orders the window in again later, which took the focus back from a window shown
  // in between, and it names the window even after the window was closed.
  assert.match(native, /if window\.isMiniaturized \{ window\.deminiaturize\(nil\) \}\s*NSApp\.activate\(ignoringOtherApps: true\)/)
  assert.doesNotMatch(native, /^\s*window\??\.deminiaturize\(nil\)$/m)
  // The owner releases the window right before it closes, and a released window ignores
  // every call that would order it in or make it key or main again.
  assert.match(native, /\(target as\? ChatWindow\)\?\.released = true\s*target\.close\(\)/)
  for (const call of ["makeKeyAndOrderFront", "orderFront", "orderFrontRegardless", "makeKey", "makeMain"]) {
    assert.match(native, new RegExp(`override func ${call}\\([^)]*\\) \\{\\s*guard !released else \\{ return \\}\\s*super\\.${call}\\(`), call)
  }
})

test("native reopen during the deferred close cancels it and keeps the launch grace", async () => {
  let closed = 0
  const { port, token } = await startSummonerWebServer({
    preferredPort: 23523,
    dispatch: async (msg) => ({ type: "ok", echo: msg.type }),
    onShellClosed: () => { closed += 1 },
  })
  __testSetOverlayLaunchGraceMs(60)
  __testSetOverlaySseReconnectGraceMs(120)
  try {
    noteSummonerWebNativeQuickChatOpen()
    await new Promise<void>((resolve, reject) => {
      const req = http.request(
        { method: "GET", host: "127.0.0.1", port, path: "/api/events", headers: { Cookie: `cmspark_overlay=${token}` } },
        (res) => {
          assert.equal(res.statusCode, 200)
          res.once("data", () => { req.destroy(); resolve() })
        },
      )
      req.on("error", () => {})
      req.end()
      setTimeout(() => reject(new Error("SSE never opened")), 2000).unref()
    })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(summonerWebHasPage(), false)
    // Swift queues this open while its close is in flight; Node must hold the lease.
    noteSummonerWebNativeQuickChatOpen()
    assert.equal(summonerWebIsShowing(), true, "the queued reopen refreshes the launch grace")
    await new Promise((r) => setTimeout(r, 250))
    assert.equal(closed, 0, "the queued reopen must cancel the deferred shell close")
    hideSummonerWebShell()
    assert.equal(closed, 1, "an explicit hide still converges without a connected page")
    assert.equal(summonerWebIsShowing(), false)
  } finally {
    __testSetOverlayLaunchGraceMs(2000)
    __testSetOverlaySseReconnectGraceMs(8000)
    stopSummonerWebServer()
  }
})

test("macOS MiniQuickChatWindow behavior: hang watchdog, queued reopen, crash interplay, userinfo", {
  skip: process.platform !== "darwin", timeout: 180_000,
}, async () => {
  // Compile the real checked-in class verbatim together with a same-file driver
  // extension, then drive it against a loopback page whose pagehide never returns.
  const klass = quickChatClassSource()
  const driver = fs.readFileSync(fixtureFile("mini-quick-chat-native-driver.swift"), "utf8")
  const html =
    "<!doctype html><meta charset=\"utf-8\">" +
    "<textarea id=\"text\"></textarea><button id=\"more\" type=\"button\">更多</button>" +
    "<script>" +
    "window.__cmsparkFocusInitialInput = function () { " +
    "  var a = document.activeElement; " +
    "  if (a && a !== document.body && a !== document.documentElement && a !== document.getElementById('text')) return; " +
    "  document.getElementById('text').focus(); " +
    "}; " +
    "addEventListener('pagehide', function () { for (;;) {} });" +
    "</script>"
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as { port: number }).port
  const owned = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-mini-quick-chat-native-")))
  try {
    const mainSwift = path.join(owned, "main.swift")
    fs.writeFileSync(mainSwift, `import AppKit\nimport WebKit\n\n${klass}\n${driver}`)
    const binary = path.join(owned, "mini-quick-chat-native-driver")
    await run("swiftc", [
      "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
      "-Xlinker", fixtureFile("mini-quick-chat-native-Info.plist"),
      "-o", binary, mainSwift, "-framework", "AppKit", "-framework", "WebKit",
    ], { timeout: 120_000 })
    const { stdout } = await run(binary, [String(port)], { timeout: 60_000 })
    for (const marker of [
      "PASS userinfo-rejected",
      "PASS initial-focus-handoff",
      "PASS resize",
      "PASS hang-watchdog",
      "PASS reopen-while-closing",
      "PASS crash-fallback-replays-pending",
      "PASS mini-quick-chat-native behavior",
    ]) {
      assert.ok(stdout.includes(marker), `missing ${marker}\n${stdout}`)
    }
  } finally {
    server.close()
    fs.rmSync(owned, { recursive: true, force: true })
  }
})
