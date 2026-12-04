import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { SecurityConfirmationManager } from "../src/security-confirmation"
import {
  canonicalConfirmationJson,
  requestDesktopConfirmation,
  resolveDesktopConfirmationTicket,
  sha256Hex,
} from "../src/desktop/confirmation-coordinator"
import { createDesktopResources } from "../src/desktop/resources"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 080: canonicalConfirmationJson produces key-order-independent SHA-256 digests and valid JSON for undefined array slots", () => {
  const a = canonicalConfirmationJson({ z: 1, a: { d: 2, c: [3, { y: 4, x: 5 }] }, u: undefined })
  const b = canonicalConfirmationJson({ a: { c: [3, { x: 5, y: 4 }], d: 2 }, z: 1 })
  assert.equal(a, b)
  assert.equal(sha256Hex(a), sha256Hex(b))
  assert.equal(canonicalConfirmationJson([1, undefined, 2]), "[1,null,2]")
  assert.deepEqual(JSON.parse(canonicalConfirmationJson([1, undefined, 2])), [1, null, 2])
  assert.equal(canonicalConfirmationJson(undefined), "null")
})

test("Batch 080 (G-033): desktop resources aborts immediately on send() === false instead of hanging 45s", async () => {
  const manager = new SecurityConfirmationManager()
  const fakeWs = {} as any
  const fakeStore: any = {
    prepareImport: () => ({ id: "skill-1", raw: "# Demo\nbody" }),
    commitImport: () => { throw new Error("must not commit on delivery failure") },
    snapshot: () => { throw new Error("unused") },
    validate: () => {},
    update: () => {},
    remove: () => {},
  }
  const actor = createDesktopResources({
    store: fakeStore,
    ws: fakeWs,
    current: () => true,
    manager,
    send: () => false,
  })
  const started = Date.now()
  const result = await actor.handle({
    type: "desktop.resource.import",
    id: "req-fail-fast-1",
    kind: "skill",
    payload_json: JSON.stringify({ text: "# Demo\nhello" }),
  })
  const elapsed = Date.now() - started
  assert.equal(result.ok, false)
  assert.equal(result.error_code, "DESKTOP_RESOURCE_UNAVAILABLE")
  assert.ok(elapsed < 1000, `expected immediate abort on delivery failure, took ${elapsed}ms`)
})

test("Batch 080: requestDesktopConfirmation + resolveDesktopConfirmationTicket round-trip", async () => {
  const manager = new SecurityConfirmationManager()
  const fakeWs = {} as any
  const controller = new AbortController()
  let activeTicket: any
  const sentFrames: any[] = []

  const pending = requestDesktopConfirmation({
    manager,
    ws: fakeWs,
    controller,
    action: { b: 2, a: 1 },
    purpose: "resource",
    requestMethod: "desktop.resource.import",
    requestId: "req-1",
    threadId: null,
    securityRequest: {
      toolName: "desktop.resource.import",
      dangerousApis: ["resource.write"],
      criticalApis: ["resource.write"],
      code: "test",
      autoConfirmEligible: false,
      riskLevel: "high",
    },
    send: (frame) => {
      sentFrames.push(frame)
      return true
    },
    onTicket: (ticket) => {
      activeTicket = ticket
    },
  })

  await new Promise((r) => setTimeout(r, 10))
  assert.ok(activeTicket)
  assert.equal(sentFrames[0].type, "desktop.confirmation.request")
  assert.equal(sentFrames[0].action_json, '{"a":1,"b":2}')
  assert.equal(sentFrames[0].action_digest, sha256Hex('{"a":1,"b":2}'))

  const accepted = resolveDesktopConfirmationTicket({
    manager,
    ws: fakeWs,
    ticket: activeTicket,
    approved: true,
  })
  assert.equal(accepted, true)

  const res = await pending
  assert.equal(res.delivered, true)
  assert.equal(res.approved, true)
  assert.equal(res.expired, false)
  assert.equal(sentFrames[1].type, "desktop.confirmation.resolved")
  assert.equal(sentFrames[1].approved, true)
})

test("Batch 080 (Review #3): post-approval deadline expiry preserves DESKTOP_RESOURCE_STALE instead of DESKTOP_RESOURCE_DENIED", async () => {
  const manager = new SecurityConfirmationManager()
  const fakeWs = {} as any
  const realNow = Date.now
  let now = 1_000_000
  Date.now = () => now
  try {
    const fakeStore: any = {
      prepareImport: () => ({ id: "skill-1", raw: "# Demo\nbody" }),
      commitImport: () => { throw new Error("must not commit after deadline") },
      snapshot: () => { throw new Error("unused") },
      validate: () => {},
      update: () => {},
      remove: () => {},
    }
    let reqFrame: any
    const actor = createDesktopResources({
      store: fakeStore,
      ws: fakeWs,
      current: () => true,
      manager,
      send: (frame: any) => {
        if (frame.type === "desktop.confirmation.request") reqFrame = frame
        return true
      },
    })
    const pending = actor.handle({
      type: "desktop.resource.import",
      id: "req-stale-1",
      kind: "skill",
      payload_json: JSON.stringify({ text: "# Demo\nhello" }),
    })
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(reqFrame)
    // Approve just before deadline, then advance clock past deadline before continuation resumes
    now = reqFrame.deadline_ms - 1
    const ok = actor.decide({
      type: "desktop.confirmation.decide",
      purpose: "resource",
      confirmation_id: reqFrame.confirmation_id,
      thread_id: null,
      action_digest: reqFrame.action_digest,
      approved: true,
    })
    assert.equal(ok, true)
    now = reqFrame.deadline_ms + 5
    const result = await pending
    assert.equal(result.ok, false)
    assert.equal(result.error_code, "DESKTOP_RESOURCE_STALE")
    assert.equal(result.outcome, "unavailable")
  } finally {
    Date.now = realNow
  }
})

function validateDesktopConfirmationConvergence(files: Record<string, string>): string[] {
  const errs: string[] = []
  for (const name of ["mcp-save.ts", "resources.ts", "workspace.ts", "local-work.ts", "terminal-work.ts"]) {
    const src = files[name]
    if (!src.includes("requestDesktopConfirmation(")) errs.push(`${name} must call requestDesktopConfirmation()`)
    if (src.includes("opts.manager.request(")) errs.push(`${name} must not bypass coordinator via raw opts.manager.request()`)
    if (src.includes("createHash(")) errs.push(`${name} must not duplicate sha256 digest calculation`)
  }
  for (const name of ["local-work.ts", "terminal-work.ts"]) {
    const src = files[name]
    if (!src.includes("decideLocalWorkConfirmation(")) errs.push(`${name} must delegate decide() to decideLocalWorkConfirmation`)
    if (!src.includes("abortPendingLocalOps(")) errs.push(`${name} must delegate abortPending() to abortPendingLocalOps`)
    if (!src.includes("localWorkErrorCode(")) errs.push(`${name} must delegate error mapping to localWorkErrorCode`)
  }
  return errs
}

test("Batch 080 Architecture Guard + Deletion Test negative checks", () => {
  const names = ["mcp-save.ts", "resources.ts", "workspace.ts", "local-work.ts", "terminal-work.ts"]
  const files = Object.fromEntries(
    names.map((n) => [n, fs.readFileSync(repoPath("companion/src/desktop", n), "utf8")]),
  )
  assert.deepEqual(validateDesktopConfirmationConvergence(files), [])

  // Negative 1: bypassing coordinator in resources.ts is caught
  const badRes = { ...files, "resources.ts": files["resources.ts"].replace("requestDesktopConfirmation(", "opts.manager.request(") }
  assert.ok(validateDesktopConfirmationConvergence(badRes).length > 0)

  // Negative 2: duplicating decide in terminal-work.ts is caught
  const badTerm = { ...files, "terminal-work.ts": files["terminal-work.ts"].replace("decideLocalWorkConfirmation(", "inlineDecide(") }
  assert.ok(validateDesktopConfirmationConvergence(badTerm).length > 0)
})
