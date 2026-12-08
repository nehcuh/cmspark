import { EventEmitter } from "node:events"
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"

import {
  companionUnitLoaded,
  ignoreBrokenPipe,
  stopThroughUserUnit,
  traySignalStopsCompanion,
  userUnitArgv,
} from "../src/tray/linux-service"
import { helperExitBeforeReady } from "../src/tray/systray2-bridge"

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

test("a service-manager exit does not write the closed systray pipe", () => {
  const bridgePath = [
    path.resolve(__dirname, "../../src/tray/systray2-bridge.ts"),
    path.resolve(__dirname, "../src/tray/systray2-bridge.ts"),
  ].find(candidate => fs.existsSync(candidate))
  if (!bridgePath) throw new Error("systray2-bridge.ts not found")
  const bridge = fs.readFileSync(bridgePath, "utf8")
  assert.match(agent, /stopMenuBarAgent\(stopService \? undefined : \{ skipTrayStop: true \}\)/)
  assert.match(bridge, /ignoreBrokenPipe\(instance\._process\?\.stdin\)/)
  assert.match(bridge, /abandon\(\): void/)

  const stream = new EventEmitter()
  ignoreBrokenPipe(stream)
  assert.doesNotThrow(() => {
    stream.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }))
  })
})

function fakeHelper(exitCode: number | null = null) {
  const child = new EventEmitter() as EventEmitter & {
    exitCode: number | null
    signalCode: NodeJS.Signals | null
  }
  child.exitCode = exitCode
  child.signalCode = null
  return child
}

test("a helper that exits before ready fails start and a later exit does not", async () => {
  const bridgePath = [
    path.resolve(__dirname, "../../src/tray/systray2-bridge.ts"),
    path.resolve(__dirname, "../src/tray/systray2-bridge.ts"),
  ].find(candidate => fs.existsSync(candidate))
  if (!bridgePath) throw new Error("systray2-bridge.ts not found")
  const bridge = fs.readFileSync(bridgePath, "utf8")
  const readyAt = bridge.indexOf("Promise.race([instance.ready(), early.promise])")
  const pipeAt = bridge.indexOf("ignoreBrokenPipe(instance._process?.stdin)")
  assert.ok(readyAt >= 0 && pipeAt > readyAt, "ready must settle before the pipe watcher")
  assert.match(bridge, /early\.stop\(\)/)

  const alreadyGone = fakeHelper(255)
  await assert.rejects(
    helperExitBeforeReady(() => alreadyGone).promise,
    /systray2 helper exited before ready \(code 255, signal null\)/,
  )

  const live = fakeHelper(null)
  const liveWatch = helperExitBeforeReady(() => live)
  const liveResult = liveWatch.promise.then(() => "resolved", (error: Error) => error.message)
  live.exitCode = 255
  live.emit("exit", 255, null)
  assert.match(await liveResult, /code 255, signal null/)

  let visible: ReturnType<typeof fakeHelper> | null = null
  const appeared = helperExitBeforeReady(() => visible)
  const appearedResult = appeared.promise.then(() => "resolved", (error: Error) => error.message)
  visible = fakeHelper(255)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.match(await appearedResult, /code 255/)

  const running = fakeHelper(null)
  const later = helperExitBeforeReady(() => running)
  let laterRejected = false
  later.promise.catch(() => { laterRejected = true })
  later.stop()
  running.exitCode = 0
  running.emit("exit", 0, null)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(laterRejected, false)
})
