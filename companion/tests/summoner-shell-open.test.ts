/**
 * C-thin P3: dedicated Chromium --app window for the HTML shell.
 * Not Electron. Not a new Swift overlay. Non-loopback URLs must not open.
 */
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import * as os from "node:os"
import * as vm from "node:vm"
import * as net from "node:net"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import * as ts from "typescript"
import { execFile } from "node:child_process"
import { createInterface } from "node:readline"
import { promisify } from "node:util"
import { DesktopMini } from "../src/mini/desktop-mini"
import { parseMiniInvocation } from "../src/mini/actions"
import { SwiftTrayAdapter } from "../src/tray/swift-tray-bridge"
import { handleComposerLeaseFamily } from "../src/ws/composer-lease"
import * as webShell from "../src/summoner-web"
import {
  isSummonerLoopbackUrl,
  OVERLAY_WINDOW_SIZE,
  parseOverlayChromePids,
  planSummonerShellOpen,
  resolveSummonerBrowserPath,
} from "../src/summoner/shell-open"
import { openLoopbackPage, type OpenLoopbackPageDeps } from "../src/summoner-web"
import { WindowsMini } from "../src/mini/windows-mini"

const ROOT = path.resolve(__dirname, "..", "..")
function srcFile(...parts: string[]): string {
  const candidates = [
    path.join(ROOT, "src", ...parts),
    path.join(__dirname, "..", "src", ...parts),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return candidates[0]
}

const LOOP = "http://127.0.0.1:23403/"
const TOKEN_Q = "http://127.0.0.1:23403/?token=" + "ab".repeat(32)

test("isSummonerLoopbackUrl accepts only http loopback without token query", () => {
  assert.equal(isSummonerLoopbackUrl(LOOP), true)
  assert.equal(isSummonerLoopbackUrl("http://localhost:23403/"), true)
  assert.equal(isSummonerLoopbackUrl("http://evil.example/"), false)
  assert.equal(isSummonerLoopbackUrl("https://127.0.0.1:23403/"), false)
  assert.equal(isSummonerLoopbackUrl(TOKEN_Q), false)
  assert.equal(isSummonerLoopbackUrl("file:///tmp/x.html"), false)
})

test("isSummonerLoopbackUrl allows optional non-empty thread query", () => {
  const id = "abc123"
  assert.equal(isSummonerLoopbackUrl(LOOP + "?thread=" + id), true)
  assert.equal(isSummonerLoopbackUrl(LOOP + "?thread=" + encodeURIComponent(id)), true)
  assert.equal(isSummonerLoopbackUrl(LOOP + "?x"), false)
  assert.equal(isSummonerLoopbackUrl(LOOP + "?thread="), false)
  assert.equal(isSummonerLoopbackUrl(LOOP + "?thread=%20%20"), false)
  assert.equal(isSummonerLoopbackUrl(LOOP + "?thread=" + id + "&x=1"), false)
  assert.equal(isSummonerLoopbackUrl(TOKEN_Q + "&thread=" + id), false)
})

test("planSummonerShellOpen accepts loopback URL with thread query", () => {
  const url = LOOP + "?thread=abc123"
  const r = planSummonerShellOpen(url, {
    platform: "linux",
    browserPath: "/usr/bin/google-chrome",
  })
  assert.equal("error" in r, false)
  if ("error" in r) return
  assert.equal(r.kind, "app-window")
  assert.ok(r.args.some((a) => a === `--app=${url}`))
  assert.doesNotMatch(r.args.join(" "), /[?&]token=/)
})

test("planSummonerShellOpen rejects non-loopback even if chrome exists", () => {
  const r = planSummonerShellOpen("http://evil.example/?token=" + "ab".repeat(32), {
    platform: "darwin",
    browserPath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  })
  assert.equal("error" in r, true)
  const https = planSummonerShellOpen("https://127.0.0.1:23403/?token=" + "ab".repeat(32), {
    platform: "linux",
    browserPath: "/usr/bin/google-chrome",
  })
  assert.equal("error" in https, true)
})

test("planSummonerShellOpen uses --app window when browser path is known", () => {
  const r = planSummonerShellOpen(LOOP, {
    platform: "linux",
    browserPath: "/usr/bin/google-chrome",
  })
  assert.equal("error" in r, false)
  if ("error" in r) return
  assert.equal(r.kind, "app-window")
  assert.equal(r.command, "/usr/bin/google-chrome")
  assert.ok(r.args.some((a) => a === `--app=${LOOP}`))
  assert.ok(r.args.some((a) => a === `--window-size=${OVERLAY_WINDOW_SIZE.w},${OVERLAY_WINDOW_SIZE.h}`))
})

test("planSummonerShellOpen pins own profile and lets the window manager choose the display", () => {
  const r = planSummonerShellOpen(LOOP, {
    platform: "linux",
    browserPath: "/usr/bin/google-chrome",
    userDataDir: "/tmp/cmspark-overlay-chrome",
  })
  assert.equal("error" in r, false)
  if ("error" in r) return
  assert.equal(r.kind, "app-window")
  assert.ok(r.args.includes(`--app=${LOOP}`))
  assert.ok(r.args.includes("--window-size=520,620"))
  assert.equal(r.args.some(a => a.startsWith("--window-position")), false)
  assert.ok(r.args.includes("--user-data-dir=/tmp/cmspark-overlay-chrome"))
  assert.ok(r.args.includes("--no-first-run"))
  assert.ok(r.args.includes("--no-default-browser-check"))
})

test("parseOverlayChromePids matches only the overlay profile", () => {
  const dir = "/tmp/cmspark-overlay-chrome"
  const ps = [
    `  123 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${dir} --app=http://127.0.0.1:23403/`,
    `  456 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper --user-data-dir=${dir}`,
    `  789 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
    `  101 node cmspark-agent.js tray`,
  ].join("\n")
  assert.deepEqual(parseOverlayChromePids(ps, dir), [123, 456])
  assert.deepEqual(parseOverlayChromePids(ps, "/tmp/other"), [])
})

test("planSummonerShellOpen falls back to system browser without chrome", () => {
  const mac = planSummonerShellOpen(LOOP, { platform: "darwin", browserPath: null })
  assert.equal("error" in mac, false)
  if ("error" in mac) return
  assert.equal(mac.kind, "browser-tab")
  assert.equal(mac.command, "open")
  assert.deepEqual(mac.args, [LOOP])

  const lin = planSummonerShellOpen(LOOP, { platform: "linux", browserPath: null })
  assert.equal("error" in lin, false)
  if ("error" in lin) return
  assert.equal(lin.kind, "browser-tab")
  assert.equal(lin.command, "xdg-open")

  const win = planSummonerShellOpen(LOOP, { platform: "win32", browserPath: null })
  assert.equal("error" in win, false)
  if ("error" in win) return
  assert.equal(win.kind, "browser-tab")
  assert.equal(win.command, "rundll32.exe")
  assert.deepEqual(win.args, ["url.dll,FileProtocolHandler", LOOP])
  assert.equal(win.shell, undefined)
})

test("resolveSummonerBrowserPath picks first existing candidate", () => {
  const binDir = path.resolve(os.tmpdir(), "cmspark-summoner-bin-vector")
  const browser = path.join(binDir, "google-chrome")
  const exists = (p: string) => p === browser
  assert.equal(
    resolveSummonerBrowserPath("linux", exists, binDir),
    browser,
  )
  assert.equal(resolveSummonerBrowserPath("linux", () => false, ""), null)
})

test("openLoopbackPage uses the planner (not raw open only)", () => {
  const src = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
  assert.match(src, /planSummonerShellOpen/)
  assert.match(src, /resolveSummonerBrowserPath/)
  assert.match(src, /var w=\$\{OVERLAY_WINDOW_SIZE\.w\},h=\$\{OVERLAY_WINDOW_SIZE\.h\}/)
})

for (const { platform, browserPath, command, windowsHide } of [
  { platform: "win32", browserPath: "chrome.exe", command: "chrome.exe", windowsHide: false },
  { platform: "win32", browserPath: null, command: "rundll32.exe", windowsHide: false },
  { platform: "linux", browserPath: "/usr/bin/google-chrome", command: "/usr/bin/google-chrome", windowsHide: true },
  { platform: "darwin", browserPath: null, command: "open", windowsHide: true },
] as const) {
  test(`openLoopbackPage launches ${command} on ${platform} with windowsHide=${windowsHide}`, async t => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-shell-open-"))
    t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }))
    const spawn = t.mock.fn<NonNullable<OpenLoopbackPageDeps["spawn"]>>(() => ({ pid: 1729, unref() {} }))
    const onQuickChatWindowSpawned = t.mock.fn((_pid: number, _exe: string, _startupTitle?: string) => {})
    const deps = { platform, browserPath, userDataDir, spawn, onQuickChatWindowSpawned }
    for (const rejected of ["http://evil.example/", TOKEN_Q]) {
      assert.equal(await openLoopbackPage(rejected, deps), false)
    }
    assert.equal(spawn.mock.callCount(), 0)
    assert.equal(onQuickChatWindowSpawned.mock.callCount(), 0)

    const url = browserPath ? LOOP : LOOP + "?thread=abc123"
    assert.equal(await openLoopbackPage(url, deps), true)
    assert.equal(spawn.mock.callCount(), 1)
    const [exe, args, opts] = spawn.mock.calls[0].arguments
    assert.equal(exe, command)
    assert.doesNotMatch(args.join(" "), /[?&]token=/)
    if (browserPath) {
      assert.ok(args.includes(`--app=${url}`))
      assert.ok(args.includes("--window-size=520,620"))
      assert.equal(args.some(a => a.startsWith("--window-position")), false)
      assert.ok(args.includes(`--user-data-dir=${userDataDir}`))
    } else {
      assert.deepEqual(args, platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url])
    }
    assert.equal(opts.shell, undefined)
    assert.equal(opts.detached, true)
    assert.equal(opts.stdio, "ignore")
    assert.equal(opts.windowsHide, windowsHide)
    assert.deepEqual(onQuickChatWindowSpawned.mock.calls.map(call => call.arguments),
      platform === "win32" && browserPath ? [[1729, command, "127.0.0.1_/"]] : [])
    if (platform === "win32" && browserPath) {
      assert.equal(await openLoopbackPage("http://localhost:23403/summoner?thread=abc123", deps), true)
      assert.deepEqual(onQuickChatWindowSpawned.mock.calls[1].arguments, [1729, command, "localhost_/summoner"])
    }
  })
}

type MenuOpenExercise = {
  native: Array<{ port: number; threadId?: string }>
  browser: string[]
  meetings: number[]
  nativeNotes: number
  serverStarts: number
  notifications: unknown[]
}

function loadMenuActions(context: Record<string, any>) {
  const menu = fs.readFileSync(srcFile("menu-bar-agent.ts"), "utf8")
  const start = menu.indexOf("async function openSummonerWebShell")
  const end = menu.indexOf("\nasync function toggleSummonerWebShell", start + 1)
  assert.ok(start >= 0 && end > start, "extract the actual menu open function")
  const miniStart = menu.indexOf("async function runMiniAction")
  const miniEnd = menu.indexOf("\nasync function handleQuickAction", miniStart)
  assert.ok(miniStart >= 0 && miniEnd > miniStart)
  const actionStart = menu.indexOf("async function handleAction(")
  const actionEnd = menu.indexOf("\nfunction cleanup(", actionStart)
  assert.ok(actionStart >= 0 && actionEnd > actionStart)
  const functions = [menu.slice(start, end), menu.slice(miniStart, miniEnd), menu.slice(actionStart, actionEnd)].join("\n")
  const js = ts.transpileModule(functions + "\nmodule.exports = { openSummonerWebShell, runMiniAction, handleAction }", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  context.module = { exports: {} }
  vm.runInNewContext(js, context)
  return context.module.exports
}

test("Rust Mini chat follows the tray through the authenticated compact route and honors abort", async () => {
  const calls: string[] = []
  const { runMiniAction } = loadMenuActions({
    console: { log() {} },
    __CMSPARK_RUST_DESKTOP__: true,
    companionClient: { async sendAppRequest(method: string, payload: {view: string}) {
      calls.push(method + "/" + payload.view)
      return { ok: true }
    } },
  })
  const controller = new AbortController()
  await runMiniAction("chat", controller.signal)
  controller.abort()
  await runMiniAction("chat", controller.signal)
  assert.deepEqual(calls, ["desktop.open/compact"])
})

async function exerciseMenuOpen(opts: {
  platform: NodeJS.Platform
  native?: boolean | "missing"
  threadId?: string
  view?: "meeting"
  mini?: "orb" | "hidden-shortcut"
  selectedWindow?: (pid: number, exe: string) => void
}): Promise<MenuOpenExercise> {
  const calls: MenuOpenExercise = {
    native: [], browser: [], meetings: [], nativeNotes: 0, serverStarts: 0, notifications: [],
  }
  const tray: Record<string, unknown> = {
    openMiniMeeting(port: number) { calls.meetings.push(port) },
  }
  if (opts.native !== "missing") {
    tray.openQuickChat = (port: number, threadId?: string) => {
      calls.native.push({ port, threadId })
      return opts.native !== false
    }
  }
  const web = {
    async startSummonerWebServer(_options: unknown) {
      calls.serverStarts += 1
      return { port: 23403, token: "ab".repeat(32) }
    },
    summonerWebPageUrl(port: number, _token?: string) { return `http://127.0.0.1:${port}/` },
    revealSummonerMeeting() { return false },
    async openLoopbackPage(url: string, deps?: OpenLoopbackPageDeps) {
      calls.browser.push(url)
      deps?.onQuickChatWindowSpawned?.(73, "owned-chrome.exe")
      return true
    },
    noteSummonerWebNativeQuickChatOpen() { calls.nativeNotes += 1 },
  }
  const context: Record<string, any> = {
    summonerClient: {},
    companionClient: null,
    trayInstance: tray,
    getPlatform: () => opts.platform,
    pollUnattendedCruiseChip: async () => {},
    dispatchSummonerWeb: async () => ({}),
    handleSummonerClosed: async () => {},
    safeNotify: (notice: unknown) => { calls.notifications.push(notice) },
    reportOverlayShellUnavailable: () => { calls.notifications.push("unavailable") },
    require: (id: string) => {
      assert.equal(id, "./summoner-web")
      return web
    },
  }
  const { openSummonerWebShell, runMiniAction, handleAction } = loadMenuActions(context)
  if (opts.selectedWindow) {
    await handleAction({ type: "summoner", onQuickChatWindowSpawned: opts.selectedWindow })
  } else if (opts.mini) {
    let opened: Promise<void> | undefined
    const mini = new WindowsMini(os.tmpdir(), (action, signal, timing) => {
      opened = runMiniAction(action, signal, timing) as Promise<void>
      return opened
    }, () => {}, notice => calls.notifications.push(notice))
    if (opts.mini === "orb") {
      mini["receive"]("ready")
      mini["receive"]("action:chat")
    } else {
      await mini["invokeHotkey"]("chat")
    }
    assert.ok(opened, "Windows Mini dispatched chat to the tray")
    await opened
  } else {
    await openSummonerWebShell(opts.threadId ?? "", opts.view)
  }
  return calls
}

test("menu open uses native WKWebView on macOS without calling browser fallback", async () => {
  const calls = await exerciseMenuOpen({ platform: "darwin", native: true, threadId: " abc123 " })
  assert.deepEqual(calls.native, [{ port: 23403, threadId: "abc123" }])
  assert.deepEqual(calls.browser, [])
  assert.equal(calls.nativeNotes, 1)
  assert.equal(calls.serverStarts, 1)
  assert.deepEqual(calls.notifications, [])
})

test("menu open falls back only when native is unavailable or refuses the command", async () => {
  for (const native of ["missing", false] as const) {
    const calls = await exerciseMenuOpen({ platform: "darwin", native, threadId: "abc123" })
    assert.deepEqual(calls.browser, [LOOP + "?thread=abc123"])
    assert.equal(calls.nativeNotes, 0)
    assert.equal(calls.serverStarts, 1)
    assert.doesNotMatch(calls.browser[0], /[?&]token=/)
  }
})

test("menu open keeps Windows and Linux on the existing browser plan", async () => {
  for (const platform of ["win32", "linux"] as const) {
    const calls = await exerciseMenuOpen({ platform, native: true })
    assert.deepEqual(calls.native, [])
    assert.deepEqual(calls.browser, [LOOP])
    assert.equal(calls.nativeNotes, 0)
  }
})

test("the selected Windows menu action passes its foreground handoff through server startup", async t => {
  const selectedWindow = t.mock.fn((_pid: number, _exe: string) => {})
  const calls = await exerciseMenuOpen({ platform: "win32", selectedWindow })
  assert.deepEqual(calls.browser, [LOOP])
  assert.deepEqual(selectedWindow.mock.calls.map(call => call.arguments), [[73, "owned-chrome.exe"]])
})

test("Windows Mini and its hidden-orb shortcut open the same quick-chat page as the tray", async () => {
  const tray = await exerciseMenuOpen({ platform: "win32" })
  for (const mini of ["orb", "hidden-shortcut"] as const) {
    const calls = await exerciseMenuOpen({ platform: "win32", mini })
    assert.deepEqual(calls.browser, [LOOP])
    assert.deepEqual(calls, tray)
  }
})

test("menu meeting open does not route through the quick-chat native window", async () => {
  const calls = await exerciseMenuOpen({ platform: "darwin", native: true, view: "meeting" })
  assert.deepEqual(calls.meetings, [23403])
  assert.deepEqual(calls.native, [])
  assert.deepEqual(calls.browser, [])
})

test("P3 does not grow Swift SummonerOverlay", () => {
  const overlay = fs.readFileSync(srcFile("tray", "SummonerOverlay.swift"), "utf8")
  assert.doesNotMatch(overlay, /WKWebView/)
  const menu = fs.readFileSync(srcFile("menu-bar-agent.ts"), "utf8")
  assert.match(menu, /openLoopbackPage/)
})

test("Mini long press keeps the conversation and native editing through reinvocation and detachment on macOS", {
  skip: process.platform !== "darwin" || process.env.CMSPARK_MINI_DETACH_DESKTOP !== "1",
  timeout: 150_000,
}, async () => {
  // The general pasteboard and foreground app are shared by a login session.
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
  assert.equal(process.env.RUNNER_OS, "macOS")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mini-detach-"))
  const run = promisify(execFile)
  const tray = new SwiftTrayAdapter()
  const messages = [{ id: "history", role: "user", content: "Fictional history" }]
  const sends: unknown[] = [], creates: unknown[] = []
  const thread = { id: "fictional-mini", title: "Fictional Mini" }
  let queued = "", running = true, miniOpens = 0
  const context: Record<string, any> = {
    console, parseMiniInvocation, trayInstance: tray, summonerClient: { getMeetingPcmObservation: () => null },
    getPlatform: () => "darwin", pollUnattendedCruiseChip: async () => {}, handleSummonerClosed: () => {},
    require: () => webShell,
    dispatchSummonerWeb: async (_client: unknown, msg: Record<string, any>) => {
      if (msg.type === "thread.list") return { threads: [thread] }
      if (msg.type === "thread.create") creates.push(msg)
      if (msg.type === "thread.select") return { thread, messages, run_status: running ? "llm" : "idle" }
      if (msg.type.startsWith("composer.lease.")) return handleComposerLeaseFamily(msg.type, msg, undefined, "summoner")
      if (msg.type === "chat.create" || msg.type === "chat.steer") {
        sends.push([msg.type, msg.thread_id, msg.message, msg.enqueue === true])
        if (msg.enqueue) queued = msg.id
        webShell.pushSummonerWebEvent({ type: msg.enqueue ? "chat.enqueued" : "chat.user", thread_id: thread.id, id: msg.id })
        return { type: "accepted" }
      }
      return {}
    },
  }
  const { handleAction, runMiniAction } = loadMenuActions(context)
  const mini = new DesktopMini(dir, { show: async () => tray.setMiniVisible(true), hide() {}, async stop() {} },
    runMiniAction, () => {}, message => { throw new Error(message) })
  context.desktopMini = mini
  try {
    const source = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
    const entry = path.join(dir, "Tray.swift"), binary = path.join(dir, "mini-driver")
    assert.equal(source.match(/^@main$/gm)?.length, 1)
    fs.writeFileSync(entry, source.replace(/^@main$/m, ""))
    await run("swiftc", [entry, ...["MiniActionFan", "MiniMeetingVideo", "SummonerOverlay"].map(n => srcFile("tray", n + ".swift")),
      "tests/fixtures/mini-detach-driver.swift", "-o", binary, "-framework", "AppKit", "-framework", "WebKit", "-framework", "Carbon",
      "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "tests/fixtures/mini-quick-chat-native-Info.plist"])
    const task = run(binary, { timeout: 80_000 })
    task.catch(() => {}) // The close result is checked after reading the streamed phases.
    tray["proc"] = task.child
    tray.onAction(action => {
      assert.deepEqual(action, { type: "mini-action", payload: { id: "chat" } })
      miniOpens++
      void handleAction(action)
    })
    const lines = createInterface({ input: task.child.stdout! })
    for await (const line of lines) {
      if (!line.startsWith("{")) continue
      const event = JSON.parse(line)
      if (event.type === "ready") await mini.start()
      if (event.type === "click") tray["handleClick"](event)
      if (event.detachedHold !== undefined) {
        // Only the actual synchronous tray callback increments miniOpens.
        // Publish its value atomically after consuming all preceding lines.
        const attempt = event.detachedHold
        assert.ok(Number.isInteger(attempt) && attempt >= 1 && attempt <= 4)
        const receipt = path.join(dir, "detached-hold-" + attempt)
        fs.writeFileSync(receipt + ".tmp", String(miniOpens), { flag: "wx" })
        fs.renameSync(receipt + ".tmp", receipt)
        console.log("Mini acceptance detached hold", attempt, "delivered actions", miniOpens)
      }
      if (event.phase) console.log("Mini acceptance", event.phase)
      if (event.phase === "temporary caret paste passed" || event.phase === "detached caret paste passed") {
        assert.deepEqual(sends, [["chat.create", thread.id, "queue", true]], event.phase + " must not send")
      }
      if (event.phase === "stream") webShell.pushSummonerWebEvent({ type: "chat.token", content: "Fictional stream", thread_id: thread.id })
      if (event.phase === "away") {
        webShell.pushSummonerWebEvent({ type: "chat.token", content: " continued", thread_id: thread.id })
      }
      if (event.phase === "deliver") {
        running = false
        messages.push({ id: "reply", role: "assistant", content: "Fictional stream continued" })
        webShell.pushSummonerWebEvent({ type: "chat.user", id: queued, thread_id: thread.id })
        webShell.pushSummonerWebEvent({ type: "chat.done", thread_id: thread.id })
      }
    }
    const { stdout } = await task
    assert.match(stdout, /"phase":"complete"/)
    assert.equal(miniOpens, 7)
    assert.deepEqual(creates, [])
    assert.deepEqual(sends, [["chat.create", thread.id, "queue", true], ["chat.create", thread.id, "继续", false]])
  } finally {
    webShell.stopSummonerWebServer()
    await mini.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("Mini long press keeps recovery after failed navigation and same-port service restart on macOS", {
  skip: process.platform !== "darwin" || process.env.CMSPARK_MINI_DETACH_DESKTOP !== "1",
  timeout: 120_000,
}, async () => {
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted")
  assert.equal(process.env.RUNNER_OS, "macOS")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mini-recovery-"))
  const run = promisify(execFile)
  const port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const selected = typeof address === "object" && address ? address.port : 0
      probe.close(() => resolve(selected))
    })
  })
  assert.ok(port > 0)
  const tray = new SwiftTrayAdapter()
  const thread = { id: "fictional-recovery", title: "Fictional Recovery" }
  const messages = [{ id: "history", role: "user", content: "Fictional history" }]
  const sends: Array<[string, string, string, boolean]> = [], creates: unknown[] = []
  // The credential of every service request and who asked. The product asks once per long
  // press and gets the running service back; the harness asks when it brings the service back.
  const credentials: Array<{ from: "press" | "harness", token: string }> = []
  let serverOptions: Parameters<typeof webShell.startSummonerWebServer>[0] | undefined, dropFirstService = true
  let miniOpens = 0, documentRequests = 0, refused = 0
  // The lease and chat posts are the submission path; their statuses show which session reached it.
  const submissions: Array<[string, number]> = []
  const onRequest = (message: unknown) => {
    const { request } = message as { request: any }
    if (request.socket.localPort === port && request.method === "GET" && request.url.split("?")[0] === "/") documentRequests++
  }
  const onResponse = (message: unknown) => {
    const { request, response } = message as { request: any, response: any }
    if (request.socket.localPort !== port) return
    if (request.url.startsWith("/api/") && response.statusCode === 403) refused++
    const route = request.url.split("?")[0]
    if (request.method === "POST" && (route === "/api/lease" || route === "/api/chat")) submissions.push([route, response.statusCode])
  }
  subscribe("http.server.request.start", onRequest)
  subscribe("http.server.response.finish", onResponse)
  const startService = async (opts: Parameters<typeof webShell.startSummonerWebServer>[0], from: "press" | "harness" = "press") => {
    const service = await webShell.startSummonerWebServer({ ...opts, preferredPort: port })
    credentials.push({ from, token: service.token })
    if (dropFirstService) {
      dropFirstService = false
      webShell.stopSummonerWebServer()
    }
    return service
  }
  const localWeb = {
    ...webShell,
    startSummonerWebServer: async (opts: Parameters<typeof webShell.startSummonerWebServer>[0]) => {
      serverOptions = opts
      return startService(opts)
    },
    openLoopbackPage: async () => { throw new Error("unexpected browser fallback") },
  }
  const context: Record<string, any> = {
    console, parseMiniInvocation, trayInstance: tray,
    summonerClient: { getMeetingPcmObservation: () => null },
    getPlatform: () => "darwin", pollUnattendedCruiseChip: async () => {}, handleSummonerClosed: () => {},
    require: () => localWeb,
    dispatchSummonerWeb: async (_client: unknown, msg: Record<string, any>) => {
      if (msg.type === "thread.list") return { threads: [thread] }
      if (msg.type === "thread.create") creates.push(msg)
      if (msg.type === "thread.select") return { thread, messages, run_status: "llm" }
      if (msg.type.startsWith("composer.lease.")) return handleComposerLeaseFamily(msg.type, msg, undefined, "summoner")
      if (msg.type === "chat.create" || msg.type === "chat.steer") {
        sends.push([msg.type, msg.thread_id, msg.message, msg.enqueue === true])
        webShell.pushSummonerWebEvent({ type: msg.enqueue ? "chat.enqueued" : "chat.user", thread_id: thread.id, id: msg.id })
        return { type: "accepted" }
      }
      return {}
    },
  }
  const { handleAction, runMiniAction } = loadMenuActions(context)
  const mini = new DesktopMini(dir, { show: async () => tray.setMiniVisible(true), hide() {}, async stop() {} },
    runMiniAction, () => {}, message => { throw new Error(message) })
  context.desktopMini = mini
  try {
    const source = fs.readFileSync(srcFile("tray", "Tray.swift"), "utf8")
    const entry = path.join(dir, "Tray.swift"), binary = path.join(dir, "mini-driver")
    assert.equal(source.match(/^@main$/gm)?.length, 1)
    fs.writeFileSync(entry, source.replace(/^@main$/m, ""))
    await run("swiftc", [entry, ...["MiniActionFan", "MiniMeetingVideo", "SummonerOverlay"].map(n => srcFile("tray", n + ".swift")),
      "tests/fixtures/mini-detach-driver.swift", "-o", binary, "-framework", "AppKit", "-framework", "WebKit", "-framework", "Carbon",
      "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "tests/fixtures/mini-quick-chat-native-Info.plist"])
    const task = run(binary, { timeout: 55_000, env: { ...process.env, CMSPARK_MINI_RECOVERY: "1", CMSPARK_MINI_RECOVERY_DIR: dir } })
    task.catch(() => {})
    tray["proc"] = task.child
    tray.onAction(action => {
      assert.deepEqual(action, { type: "mini-action", payload: { id: "chat" } })
      miniOpens++
      void handleAction(action)
    })
    const lines = createInterface({ input: task.child.stdout! })
    for await (const line of lines) {
      if (!line.startsWith("{")) continue
      const event = JSON.parse(line)
      if (event.type === "ready") await mini.start()
      if (event.type === "click") tray["handleClick"](event)
      if (event.phase) console.log("Mini recovery", event.phase)
      if (event.request === "recover-first-load") {
        assert.equal(documentRequests, 0)
        assert.ok(serverOptions)
        await startService(serverOptions!, "harness")
        fs.writeFileSync(path.join(dir, "first-load-recovered"), "ready")
      }
      if (event.phase === "first-load recovery restored the document on the same port") {
        assert.equal(documentRequests, 1)
        assert.deepEqual(sends, [], "a recovery press must not submit anything")
      }
      if (event.phase === "recovery stream") {
        webShell.pushSummonerWebEvent({ type: "chat.token", content: "Fictional stream", thread_id: thread.id })
      }
      if (event.phase === "healthy re-invoke preserved draft stream and queue") {
        assert.equal(documentRequests, 1)
        assert.deepEqual(sends, [["chat.create", thread.id, "before-restart", true]])
        assert.equal(refused, 0)
        assert.equal(new Set(credentials.map(entry => entry.token)).size, 2, "a healthy long press must not rotate the session")
      }
      if (event.request === "restart-service") {
        // The same port comes back with a rotated session credential, as after a service restart.
        webShell.stopSummonerWebServer()
        assert.ok(serverOptions)
        const previous = credentials[credentials.length - 1].token
        const rotated = await startService(serverOptions!, "harness")
        assert.equal(rotated.port, port)
        assert.notEqual(rotated.token, previous)
        fs.writeFileSync(path.join(dir, "service-restarted"), "rotated")
      }
      if (event.phase === "same-port restart recovered the original authentication flow") {
        assert.equal(documentRequests, 2)
        assert.deepEqual(sends, [["chat.create", thread.id, "before-restart", true]], "the restart must not submit the queued turn again")
      }
      if (event.request === "confirm-restart-queue") {
        assert.deepEqual(sends.filter(send => send[2] === "restart-once"), [["chat.create", thread.id, "restart-once", true]])
        assert.deepEqual(submissions.slice(-2), [["/api/lease", 200], ["/api/chat", 200]])
        fs.writeFileSync(path.join(dir, "queue-confirmed"), "once")
      }
    }
    const { stdout } = await task
    assert.match(stdout, /"phase":"complete"/)
    assert.equal(miniOpens, 5)
    assert.equal(documentRequests, 2)
    assert.deepEqual(submissions.filter(([route]) => route === "/api/chat"), [["/api/chat", 200], ["/api/chat", 200]])
    // Three services existed in turn: the dropped one the press started, the one the harness
    // brought back, and the rotated one. No later press started a service of its own.
    const services = credentials.filter((entry, index) => index === 0 || entry.token !== credentials[index - 1].token)
    assert.deepEqual(services.map(entry => entry.from), ["press", "harness", "harness"])
    assert.equal(new Set(services.map(entry => entry.token)).size, 3)
    assert.deepEqual(creates, [])
    assert.deepEqual(sends, [
      ["chat.create", thread.id, "before-restart", true],
      ["chat.create", thread.id, "restart-once", true],
    ])
  } finally {
    unsubscribe("http.server.request.start", onRequest)
    unsubscribe("http.server.response.finish", onResponse)
    webShell.stopSummonerWebServer()
    await mini.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
