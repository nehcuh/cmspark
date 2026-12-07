import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"

import {
  companionUnitLoaded,
  stopThroughUserUnit,
  traySignalStopsCompanion,
  userUnitArgv,
} from "../src/tray/linux-service"

const agentPath = [
  path.resolve(__dirname, "../../src/menu-bar-agent.ts"),
  path.resolve(__dirname, "../src/menu-bar-agent.ts"),
].find(candidate => fs.existsSync(candidate))
if (!agentPath) throw new Error("menu-bar-agent.ts not found")
const agent = fs.readFileSync(agentPath, "utf8")

test("a systemd restart signal does not stop Companion", () => {
  assert.equal(traySignalStopsCompanion("linux", { INVOCATION_ID: "abc123" }), false)
  assert.equal(traySignalStopsCompanion("linux", {}), true)
  assert.equal(traySignalStopsCompanion("linux", { INVOCATION_ID: "" }), true)
  assert.equal(traySignalStopsCompanion("darwin", { INVOCATION_ID: "abc123" }), true)
  assert.equal(traySignalStopsCompanion("win32", {}), true)
})

test("only a loaded linux unit is started and stopped through systemctl", () => {
  assert.equal(companionUnitLoaded("linux", "loaded"), true)
  assert.equal(companionUnitLoaded("linux", "not-found"), false)
  assert.equal(companionUnitLoaded("linux", null), false)
  assert.equal(companionUnitLoaded("darwin", "loaded"), false)
  for (const state of ["active", "activating", "deactivating"]) {
    assert.equal(stopThroughUserUnit(state), true)
  }
  for (const state of ["inactive", "failed", "dead", null]) {
    assert.equal(stopThroughUserUnit(state), false)
  }
  assert.deepEqual(userUnitArgv("start"), ["systemctl", "--user", "start", "cmspark-companion.service"])
  assert.deepEqual(userUnitArgv("stop"), ["systemctl", "--user", "stop", "cmspark-companion.service"])
})

test("tray restart leaves the unit alone and quit still stops it", () => {
  assert.match(agent, /traySignalStopsCompanion\(process\.platform, process\.env\)/)
  assert.match(agent, /service manager signal — leaving Companion unit running/)
  assert.match(agent, /case "quit":[\s\S]*stopCompanion\(\{ force: true, quiet: true \}\)/)
  assert.match(agent, /companionUnitLoaded\(process\.platform, readSystemctlUserShow\("LoadState"\)\)/)
  assert.match(agent, /stopThroughUserUnit\(readSystemctlUserShow\("ActiveState"\)\)/)
  assert.doesNotMatch(agent, /systemctl --user disable --now/)
  assert.match(agent, /systemctl --user disable cmspark-companion/)
  assert.match(agent, /systemctl --user enable cmspark-companion/)
})
