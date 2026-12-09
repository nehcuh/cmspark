// WP2 (§E.6) emergency-stop preflight unit tests. Pure in-memory fs — no
// PowerShell, no real %TEMP% writes. The production contract these lock:
//   ready.json must parse + hotkeyOk=true + heartbeat < 3s, else the server
//   refuses to start a computer task (EMERGENCY_STOP_UNAVAILABLE);
//   estop.flag existence is the hotkey-pressed signal, cleared at task start
//   so a STALE press never aborts a fresh run.

import test from "node:test"
import assert from "node:assert/strict"

import {
  checkEstopReady,
  clearEstopFlag,
  clearEstopReady,
  consumeEstopFlag,
  ensureEstopHelper,
  estopAbsencePhrase,
  estopFlagPath,
  estopHeartbeatLost,
  estopReadyPath,
  warmEstopHelper,
  estopStderrClass,
  estopTempAgreementOf,
  estopWaitStdout,
  observeEstopStdout,
  reduceEstopChild,
  type EstopFsLike,
} from "../src/computer/estop"

class FakeEstopFs implements EstopFsLike {
  files = new Map<string, string>()
  readFileSync(p: string, _enc: "utf8"): string {
    const v = this.files.get(p)
    if (v === undefined) throw new Error(`ENOENT: ${p}`)
    return v
  }
  existsSync(p: string): boolean {
    return this.files.has(p)
  }
  rmSync(p: string) {
    this.files.delete(p)
  }
}

const DIR = "/tmp/estop-test"
const NOW = 1_000_000

function readyFile(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ pid: 1234, hotkeyOk: true, heartbeat: NOW - 100, ...overrides })
}

test("estop preflight: missing ready file -> not ready (helper not running)", () => {
  const fs = new FakeEstopFs()
  const s = checkEstopReady({ fs, now: () => NOW, dir: DIR })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /missing/)
})

test("estop preflight: corrupt ready file -> not ready", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), "{not json")
  const s = checkEstopReady({ fs, now: () => NOW, dir: DIR })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /corrupt/)
})

test("estop preflight: hotkeyOk=false -> not ready (hotkey registration failed)", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile({ hotkeyOk: false }))
  const s = checkEstopReady({ fs, now: () => NOW, dir: DIR })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /hotkey/)
})

// Fake pid 1234 is not a live OS process — inject isProcessAlive: () => true
// for heartbeat-age tests so we don't trip the dead-PID tombstone path.

test("estop preflight: heartbeat older than 3s -> not ready (stale)", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 3100 }))
  const s = checkEstopReady({ fs, now: () => NOW, dir: DIR, isProcessAlive: () => true })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /stale/)
})

test("estop preflight: fresh heartbeat + hotkeyOk -> ready", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile())
  const s = checkEstopReady({ fs, now: () => NOW, dir: DIR, isProcessAlive: () => true })
  assert.equal(s.ok, true)
})

test("estop preflight: custom maxAgeMs honored", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 500 }))
  assert.equal(checkEstopReady({ fs, now: () => NOW, dir: DIR, maxAgeMs: 1000, isProcessAlive: () => true }).ok, true)
  assert.equal(checkEstopReady({ fs, now: () => NOW, dir: DIR, maxAgeMs: 400, isProcessAlive: () => true }).ok, false)
})

test("estop flag: consume reflects existence; clear removes a stale press", () => {
  const fs = new FakeEstopFs()
  assert.equal(consumeEstopFlag({ fs, dir: DIR }), false)
  fs.files.set(estopFlagPath(DIR), String(NOW))
  assert.equal(consumeEstopFlag({ fs, dir: DIR }), true)
  clearEstopFlag({ fs, dir: DIR })
  assert.equal(consumeEstopFlag({ fs, dir: DIR }), false)
})

test("estop ensure: helper not ready -> spawn -> becomes ready -> ok", async () => {
  const fs = new FakeEstopFs()
  let spawns = 0
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {
      spawns++
      // The spawned helper writes its first heartbeat on the next tick.
      fs.files.set(estopReadyPath(DIR), readyFile())
    },
    sleep: async () => {},
    intervalMs: 1,
  })
  assert.ok(spawns >= 1)
  assert.equal(s.ok, true)
})

test("estop ensure: a marker that appears during the wait passes, and the child stream is not a reason", async () => {
  const fs = new FakeEstopFs()
  const secret = "Add-Type : failed at D:\\a\\_temp\\owned\\computer-estop.ps1:30"
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => { fs.files.set(estopReadyPath(DIR), readyFile()) },
    childObservation: () => ({ life: "running", stderr: secret }),
    sleep: async () => {},
    attempts: 2,
    intervalMs: 1,
  })
  assert.equal(s.ok, true)
  assert.equal(s.reason, undefined)
  assert.equal(JSON.stringify(s).includes("owned"), false)
})

test("estop ensure: no marker and a live child stays refused, without the stream text", async () => {
  const fs = new FakeEstopFs()
  const secret = "Add-Type : failed at D:\\a\\_temp\\owned\\computer-estop.ps1:30"
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {},
    childObservation: () => ({ life: "running", stderr: secret, stdout: "silent", temp: "same", startupDir: "absent" }),
    sleep: async () => {},
    attempts: 2,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  assert.equal(s.reason, "estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout silent, temp same, startup dir absent")
  assert.equal(/owned|_temp|D:|Add-Type|failed at/.test(s.reason ?? ""), false)
})

test("estop ensure: a silent live child that already created its startup directory stays refused", async () => {
  const fs = new FakeEstopFs()
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {},
    childObservation: () => ({ life: "running", stdout: "silent", temp: "same", startupDir: "present" }),
    sleep: async () => {},
    attempts: 1,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  assert.equal(s.reason, "estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout silent, temp same, startup dir present")
})

test("estop ensure: a live child that already spoke and a temp mismatch stays refused without the directories", async () => {
  const fs = new FakeEstopFs()
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {},
    childObservation: () => ({ life: "running", stdout: "seen", temp: "differ" }),
    sleep: async () => {},
    attempts: 1,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  assert.equal(s.reason, "estop helper ready file missing (helper not running); estop marker absent after wait and child still running, stdout seen, temp differ")
  assert.equal(/[A-Za-z]:\\|\//.test(s.reason ?? ""), false)
})

test("estop ensure: a child that exits nonzero names only the fixed statement, not the path", async () => {
  const fs = new FakeEstopFs()
  const secret = "At D:\\a\\_temp\\owned\\computer-estop.ps1:30 char:1\n+ Add-Type -TypeDefinition 'owned'\n"
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {},
    childObservation: () => ({ life: "exit-nonzero", stderr: secret }),
    sleep: async () => {},
    attempts: 2,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /estop marker absent after wait and child exited nonzero naming Add-Type$/)
  assert.equal(/owned|_temp|D:/.test(s.reason ?? ""), false)
})

test("estop ensure: a marker read during the wait and gone at the end stays refused", async () => {
  const fs = new FakeEstopFs()
  let spawned = 0
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {
      spawned++
      if (spawned === 1) fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 99_000 }))
    },
    childObservation: () => ({ life: "exit0", stderr: "" }),
    sleep: async () => {},
    attempts: 2,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /estop marker seen then absent after wait and child exited 0$/)
  assert.equal(fs.existsSync(estopReadyPath(DIR)), false)
})

test("estop child stream reduces to a class and a capped buffer, and the phrase drops the text", () => {
  const secret = "Join-Path : Cannot find path D:\\a\\_temp\\owned"
  assert.equal(estopStderrClass(secret), "join-path")
  assert.equal(estopStderrClass("   "), "empty")
  assert.equal(estopStderrClass("New-Item : access denied"), "new-item")
  assert.equal(estopStderrClass("something else"), "other")
  const capped = reduceEstopChild({ life: "running", stderr: "" }, { type: "stderr", text: secret.repeat(200) })
  assert.equal(capped.stderr.length, 2048)
  assert.equal(capped.life, "running")
  const exited = reduceEstopChild(capped, { type: "exit", code: 1 })
  assert.equal(exited.life, "exit-nonzero")
  assert.equal(reduceEstopChild(exited, { type: "exit", code: 0 }).life, "exit0")
  assert.equal(reduceEstopChild(exited, { type: "exit", code: null }).life, "exit-nonzero")
  const phrase = estopAbsencePhrase(false, { life: "exit-nonzero", stderr: secret })
  assert.equal(phrase, "estop marker absent after wait and child exited nonzero naming Join-Path")
  assert.equal(phrase.includes("owned"), false)
  assert.equal(estopAbsencePhrase(true, { life: "running", stdout: "silent", temp: "same" }), "estop marker seen then absent after wait and child still running, stdout silent, temp same")
  assert.equal(estopTempAgreementOf("D:\\Owned\\tmp", "D:\\owned\\tmp\\", "d:\\owned\\tmp", true), "same")
  assert.equal(estopTempAgreementOf("D:\\Owned\\tmp", "D:\\Other", "D:\\Owned\\tmp", true), "differ")
  assert.equal(estopTempAgreementOf("/owned/tmp", "", "/owned/tmp", false), "differ")
  observeEstopStdout("readyFile=D:\\a\\_temp\\owned\\estop-ready.json")
  assert.equal(estopWaitStdout(), "seen")
  assert.equal(estopAbsencePhrase(false, { life: "running", temp: "same" }).includes("owned"), false)
})

test("estop ensure: helper never comes up -> not ok after bounded attempts", async () => {
  const fs = new FakeEstopFs()
  let polls = 0
  const fsw: EstopFsLike = {
    readFileSync: (p, e) => { polls++; return fs.readFileSync(p, e) },
    existsSync: (p) => fs.existsSync(p),
    rmSync: (p) => fs.rmSync(p),
  }
  const s = await ensureEstopHelper({
    fs: fsw,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => {},
    sleep: async () => {},
    attempts: 4,
    intervalMs: 1,
  })
  assert.equal(s.ok, false)
  // initial check + attempts + optional second-round spawn polls
  assert.ok(polls <= 20, `polling is bounded, got ${polls}`)
})

test("estop ensure: already ready -> no spawn at all", async () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile())
  let spawns = 0
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => true,
    spawnHelper: () => { spawns++ },
    sleep: async () => {},
  })
  assert.equal(s.ok, true)
  assert.equal(spawns, 0)
})

test("estop preflight: dead pid with leftover ready.json -> not ready (tombstone)", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile({ pid: 99999, heartbeat: NOW - 100 }))
  const s = checkEstopReady({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: () => false,
  })
  assert.equal(s.ok, false)
  assert.match(s.reason ?? "", /tombstone|not running|dead/i)
})

test("estop ensure: stale ready tombstone is cleared then spawn recovers", async () => {
  const fs = new FakeEstopFs()
  // Multi-day stale heartbeat (user crash.log pattern)
  fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 430_000_000, pid: 1 }))
  let spawns = 0
  const live = new Set<number>() // only new helper pid is "alive"
  const s = await ensureEstopHelper({
    fs,
    now: () => NOW,
    dir: DIR,
    isProcessAlive: (pid) => live.has(pid),
    spawnHelper: () => {
      spawns++
      live.add(42)
      // After clearEstopReady the map is empty; write fresh ready
      fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 50, pid: 42 }))
    },
    sleep: async () => {},
    attempts: 4,
    intervalMs: 1,
  })
  assert.equal(spawns >= 1, true)
  assert.equal(s.ok, true)
  assert.equal(fs.existsSync(estopReadyPath(DIR)), true)
})

test("clearEstopReady removes ready path", () => {
  const fs = new FakeEstopFs()
  fs.files.set(estopReadyPath(DIR), readyFile())
  clearEstopReady({ fs, dir: DIR })
  assert.equal(fs.existsSync(estopReadyPath(DIR)), false)
})

// --- adversary WP2 X1: in-flight heartbeat watchdog ---------------------------
// estopHeartbeatLost polls the SAME ready.json the takeoff preflight reads,
// but DURING the task (server abortCheck). Any unhealthy state = the hotkey
// silently died -> the task must abort fail-closed (EMERGENCY_STOP_LOST).

test("X1 watchdog: missing/corrupt/stale ready file -> heartbeat lost", () => {
  const fs = new FakeEstopFs()
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR }), true, "missing ready file")
  fs.files.set(estopReadyPath(DIR), "{not json")
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR }), true, "corrupt ready file")
  fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 3100 }))
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR }), true, "stale heartbeat")
  fs.files.set(estopReadyPath(DIR), readyFile({ hotkeyOk: false }))
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR }), true, "hotkey lost")
})

test("X1 watchdog: fresh heartbeat -> not lost (no spurious abort)", () => {
  const fs = new FakeEstopFs()
  const alive = { isProcessAlive: () => true }
  fs.files.set(estopReadyPath(DIR), readyFile())
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR, ...alive }), false)
  // Boundary: exactly at the max age the heartbeat still counts as fresh.
  fs.files.set(estopReadyPath(DIR), readyFile({ heartbeat: NOW - 3000 }))
  assert.equal(estopHeartbeatLost({ fs, now: () => NOW, dir: DIR, ...alive }), false)
})

test("estop warm: only a Windows companion that is not ready spawns, and a throw stays inside", () => {
  let spawned = 0
  const spawn = () => { spawned += 1 }
  warmEstopHelper({ platform: "darwin", ready: () => false, spawn })
  warmEstopHelper({ platform: "win32", ready: () => true, spawn })
  assert.equal(spawned, 0)
  warmEstopHelper({ platform: "win32", ready: () => false, spawn })
  assert.equal(spawned, 1)
  assert.doesNotThrow(() => warmEstopHelper({ platform: "win32", ready: () => false, spawn: () => { throw new Error("owned") } }))
  const previous = process.env.CMSPARK_ESTOP_WARM
  process.env.CMSPARK_ESTOP_WARM = "0"
  try {
    warmEstopHelper({ platform: "win32", ready: () => false, spawn })
    assert.equal(spawned, 1)
  } finally {
    if (previous === undefined) delete process.env.CMSPARK_ESTOP_WARM
    else process.env.CMSPARK_ESTOP_WARM = previous
  }
})
