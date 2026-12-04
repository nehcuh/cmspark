import { describe, test, before, after } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as http from "node:http"
import * as path from "node:path"
import {
  startSummonerWebServer,
  stopSummonerWebServer,
  summonerWebIsShowing,
  hideSummonerWebShell,
  revealSummonerMeeting,
  __testSetOverlaySseReconnectGraceMs,
} from "../src/summoner-web"

function srcFile(rel: string): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, "src", rel)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "companion", "src", rel)
}

function request(opts: {
  method: string
  port: number
  path: string
  headers?: Record<string, string>
  body?: string
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: opts.port,
        path: opts.path,
        method: opts.method,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (c) => chunks.push(c))
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
        )
      },
    )
    req.on("error", reject)
    if (opts.body) req.write(opts.body)
    req.end()
  })
}

function openSse(port: number, urlPath: string, token: string): Promise<{
  req: http.ClientRequest
  res: http.IncomingMessage
  chunks: string[]
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method: "GET",
        headers: { Cookie: `cmspark_overlay=${token}` },
      },
      (res) => {
        const chunks: string[] = []
        res.setEncoding("utf8")
        res.on("data", (d) => chunks.push(String(d)))
        res.once("data", () => resolve({ req, res, chunks }))
      },
    )
    req.on("error", reject)
    req.end()
  })
}

function validateSummonerLeaseArchitecture(src: string): string[] {
  const errors: string[] = []
  if (/dispatchAllowed\(\s*"composer\.lease\.(?:claim|release)"/.test(src)) {
    errors.push("summoner-web must delegate /api/lease* to composer-lease CAS helpers, not inline dispatchAllowed")
  }
  if (!src.includes("claimOverlayLeaseCas") || !src.includes("releaseOverlayLeaseCas")) {
    errors.push("summoner-web must import and call claimOverlayLeaseCas & releaseOverlayLeaseCas")
  }
  const showMeetingStart = src.indexOf("function showMeetingDesk(on){")
  if (showMeetingStart < 0 || !src.slice(showMeetingStart, showMeetingStart + 260).includes("releaseLeaseAsync()")) {
    errors.push("showMeetingDesk(true) must release any active chat composer lease")
  }
  const operateStart = src.indexOf('if (pathOnly === "/api/operate"')
  if (operateStart < 0 || !src.slice(operateStart, operateStart + 900).includes("composer.lease.release_overlay")) {
    errors.push("/api/operate must release overlay composer leases after opening Side Panel")
  }
  if (!src.includes('"/api/events?role=meeting"') || !src.includes('"/api/events?role=chat"')) {
    errors.push("EventSource must separate meeting and chat SSE roles")
  }
  return errors
}

describe("Batch 071: composer.lease CAS unification & SSE role isolation", () => {
  let port = 0
  let token = ""
  const dispatched: Array<Record<string, unknown>> = []
  let mismatchOnceFor = ""
  let shellClosedCount = 0

  before(async () => {
    __testSetOverlaySseReconnectGraceMs(60)
    const started = await startSummonerWebServer({
      dispatch: async (msg) => {
        dispatched.push(msg)
        if (msg.type === "composer.lease.get") {
          return { type: "composer.lease", thread_id: msg.thread_id, holder: "overlay", rev: 1 }
        }
        if (msg.type === "composer.lease.claim") {
          if (mismatchOnceFor === "claim") {
            mismatchOnceFor = ""
            return { type: "composer.lease.error", error_code: "LEASE_REV_MISMATCH", thread_id: msg.thread_id, holder: "panel", rev: 2 }
          }
          return { type: "composer.lease", thread_id: msg.thread_id, holder: msg.holder, rev: Number(msg.rev) + 1 }
        }
        if (msg.type === "composer.lease.release") {
          if (mismatchOnceFor === "release") {
            mismatchOnceFor = ""
            return { type: "composer.lease.error", error_code: "LEASE_REV_MISMATCH", thread_id: msg.thread_id, holder: "overlay", rev: 4 }
          }
          return { type: "composer.lease", thread_id: msg.thread_id, holder: "panel", rev: Number(msg.rev) + 1 }
        }
        if (msg.type === "composer.lease.release_overlay") {
          return { type: "composer.lease.released", released: [{ thread_id: "t1", holder: "panel", rev: 5 }] }
        }
        return { type: "ok" }
      },
      attachChrome: () => "attached",
      hasExtensionPeer: () => true,
      requestOpenSidePanel: async () => ({}),
      onShellClosed: () => {
        shellClosedCount += 1
      },
    })
    port = started.port
    token = started.token
  })

  after(async () => {
    __testSetOverlaySseReconnectGraceMs(8000)
    await stopSummonerWebServer()
  })

  test("G-010: POST /api/lease retries on LEASE_REV_MISMATCH via claimOverlayLeaseCas", async () => {
    dispatched.length = 0
    mismatchOnceFor = "claim"
    const r = await request({
      method: "POST",
      port,
      path: "/api/lease",
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
        "X-CMspark-Overlay-Token": token,
      },
      body: JSON.stringify({ thread_id: "t-race" }),
    })
    assert.equal(r.status, 200)
    const body = JSON.parse(r.body)
    assert.equal(body.type, "composer.lease")
    assert.equal(body.holder, "overlay")
    assert.equal(body.rev, 3)
    assert.deepEqual(
      dispatched.map((d) => `${d.type}:${d.rev ?? ""}`),
      ["composer.lease.get:", "composer.lease.claim:1", "composer.lease.claim:2"],
    )
  })

  test("G-010: POST /api/lease/release retries on LEASE_REV_MISMATCH via releaseOverlayLeaseCas", async () => {
    dispatched.length = 0
    mismatchOnceFor = "release"
    const r = await request({
      method: "POST",
      port,
      path: "/api/lease/release",
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
        "X-CMspark-Overlay-Token": token,
      },
      body: JSON.stringify({ thread_id: "t-race" }),
    })
    assert.equal(r.status, 200)
    const body = JSON.parse(r.body)
    assert.equal(body.type, "composer.lease")
    assert.equal(body.holder, "panel")
    assert.equal(body.rev, 5)
    assert.deepEqual(
      dispatched.map((d) => `${d.type}:${d.rev ?? ""}`),
      ["composer.lease.get:", "composer.lease.release:1", "composer.lease.release:4"],
    )
  })

  test("G-008: POST /api/operate releases overlay composer leases with keep_running:true", async () => {
    dispatched.length = 0
    const r = await request({
      method: "POST",
      port,
      path: "/api/operate",
      headers: {
        "Content-Type": "application/json",
        Origin: `http://127.0.0.1:${port}`,
        "X-CMspark-Overlay-Token": token,
      },
    })
    assert.equal(r.status, 200)
    const release = dispatched.find((d) => d.type === "composer.lease.release_overlay")
    assert.ok(release, "expected composer.lease.release_overlay")
    assert.equal(release.keep_running, true)
  })

  test("G-009: meeting SSE does not block chat lease release or get killed by hideSummonerWebShell", async () => {
    dispatched.length = 0
    shellClosedCount = 0
    const meeting = await openSse(port, "/api/events?role=meeting", token)
    try {
      // Meeting-only window is NOT a showing quick-chat shell.
      assert.equal(summonerWebIsShowing(), false)

      const chat = await openSse(port, "/api/events?role=chat", token)
      assert.equal(summonerWebIsShowing(), true)

      // Hiding quick chat sends shell.close ONLY to chat SSE, never meeting SSE.
      hideSummonerWebShell()
      await new Promise((r) => setTimeout(r, 30))
      assert.ok(chat.chunks.join("").includes('"shell.close"'), "chat SSE should receive shell.close")
      assert.ok(!meeting.chunks.join("").includes('"shell.close"'), "meeting SSE must NOT receive shell.close")

      // Closing chat SSE while meeting SSE stays alive releases overlay leases without closing meeting shell.
      chat.req.destroy()
      await new Promise((r) => setTimeout(r, 1200))
      assert.ok(
        dispatched.some((d) => d.type === "composer.lease.release_overlay"),
        "last chat SSE drop must release overlay composer leases even while meeting SSE is open",
      )
      assert.equal(shellClosedCount, 0, "meeting SSE still open must not trigger full onShellClosed")
      // Review fix #4: overlayCloseRequested must reset so revealSummonerMeeting() still works.
      assert.equal(revealSummonerMeeting(), true)
      await new Promise((r) => setTimeout(r, 30))
      assert.ok(meeting.chunks.join("").includes('"shell.meeting"'))
    } finally {
      meeting.req.destroy()
      await new Promise((r) => setTimeout(r, 100))
    }
  })

  test("Architecture guard + Deletion Test negative checks for summoner-web lease contract", () => {
    const realSrc = fs.readFileSync(srcFile("summoner-web.ts"), "utf8")
    assert.deepEqual(validateSummonerLeaseArchitecture(realSrc), [])

    // Negative 1: re-introducing inline composer.lease.claim dispatch must fail
    const badInline = realSrc + '\nvoid dispatchAllowed("composer.lease.claim", { thread_id: "x" })\n'
    assert.ok(validateSummonerLeaseArchitecture(badInline).length > 0)

    // Negative 2: deleting releaseLeaseAsync() from showMeetingDesk must fail
    const badMeeting = realSrc.replace("releaseLeaseAsync();", "")
    assert.ok(validateSummonerLeaseArchitecture(badMeeting).length > 0)

    // Negative 3: deleting lease release from /api/operate must fail
    const badOperate = realSrc.replace('await dispatchAllowed("composer.lease.release_overlay", { keep_running: true }).catch(() => {})', "")
    assert.ok(validateSummonerLeaseArchitecture(badOperate).length > 0)

    // Negative 4: collapsing SSE roles back into unparameterized /api/events must fail
    const badSse = realSrc.replace('"/api/events?role=meeting"', '"/api/events"')
    assert.ok(validateSummonerLeaseArchitecture(badSse).length > 0)
  })
})
