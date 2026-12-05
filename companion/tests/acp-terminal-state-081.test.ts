import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { initDataDir, saveConfig } from "../src/config"
import { AcpManager } from "../src/acp/manager"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 081 (G-034): non-native startup cancel transitions to closed, emits terminal, and records inactive history", async (t) => {
  const prevDir = process.env.CMSPARK_DATA_DIR
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-081-"))
  const workspace = path.join(tmpDir, "ws")
  fs.mkdirSync(workspace, { recursive: true })
  process.env.CMSPARK_DATA_DIR = tmpDir
  await initDataDir()
  saveConfig({
    acp: {
      enabled: true,
      servers: {
        demo: {
          enabled: true,
          command: process.execPath,
          args: ["-e", "process.exit(0)"],
          protocol: "cli",
          policy: {
            allowed_workspace_roots: [workspace],
            session_timeout_ms: 5000,
            max_handback_chars: 4000,
          },
        },
      },
    },
  } as any)
  t.after(() => {
    if (prevDir === undefined) delete process.env.CMSPARK_DATA_DIR
    else process.env.CMSPARK_DATA_DIR = prevDir
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const noted: Array<{ id: string; state: string; active: boolean; kind?: string }> = []
  const terminals: Array<{ id: string; kind: string }> = []
  const manager = new AcpManager({
    note(session: any, active: boolean) {
      noted.push({ id: session.session_id, state: session.state, active, kind: session.terminal_kind })
    },
  } as any)
  t.after(() => manager.shutdown())

  manager.setTerminalSink(({ session, kind }) => {
    terminals.push({ id: session.session_id, kind })
  })

  const proposed = manager.propose({
    threadId: "thr-081",
    agentId: "demo",
    goal: "test startup cancel",
    workspaceRoot: workspace,
  })
  assert.equal(proposed.ok, true)
  const sid = (proposed as any).session.session_id

  // Synchronously cancel via timeline observer right when start() emits "starting…"
  const unsub = manager.onEvent((ev) => {
    if (ev.type === "acp.session.event" && ev.session_id === sid && !manager.getSession(sid)?.mode_c_open_cancelled) {
      const s = manager.getSession(sid)
      if (s) s.mode_c_open_cancelled = true
    }
  })
  t.after(unsub)

  const res = await manager.start(sid)
  assert.equal(res.ok, false)
  assert.equal((res as any).error, "acp: cancelled during startup")

  const session = manager.getSession(sid)!
  assert.equal(session.state, "closed", "cancelled startup must NOT remain ghost running")
  assert.equal(session.terminal_kind, "cancelled")
  assert.ok(terminals.some((x) => x.id === sid && x.kind === "cancelled"), "must emit terminal cancelled")
  const lastNote = noted[noted.length - 1]
  assert.ok(lastNote, "must record history note")
  assert.equal(lastNote.state, "closed")
  assert.equal(lastNote.active, false, "history must mark cancelled startup inactive")
})

function validateSingleAcpTerminalTransition(managerSrc: string): string[] {
  const errs: string[] = []
  const matches = managerSrc.match(/session\.state\s*=\s*"closed"/g) || []
  if (matches.length !== 1) {
    errs.push(`Expected exactly 1 'session.state = "closed"' (inside transitionToClosed), found ${matches.length}`)
  }
  if (!managerSrc.includes("private transitionToClosed(")) {
    errs.push("AcpManager must define private transitionToClosed()")
  }
  const idx = managerSrc.indexOf('session.state = "closed"')
  const fnIdx = managerSrc.indexOf("private transitionToClosed(")
  if (idx < 0 || fnIdx < 0 || idx < fnIdx || idx - fnIdx > 450) {
    errs.push('The sole session.state = "closed" assignment must live inside private transitionToClosed()')
  }
  return errs
}

test("Batch 081 Architecture Guard + Deletion Test negative checks", () => {
  const src = fs.readFileSync(repoPath("companion/src/acp/manager.ts"), "utf8")
  assert.deepEqual(validateSingleAcpTerminalTransition(src), [])

  // Negative check: adding a raw session.state = "closed" anywhere outside transitionToClosed must fail
  const bad = src + '\nfunction rogue(session: any) { session.state = "closed" }\n'
  assert.ok(validateSingleAcpTerminalTransition(bad).length > 0)
})
