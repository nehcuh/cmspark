// #865 — what the settings footer says when the Companion's configuration revision is missing.

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { settingsRevisionNotice } from "../src/sidepanel/utils/context-window-copy"

const LEGACY = "当前 Companion 未提供配置版本，请升级后保存草稿。"
const STUCK = "配置版本无法确认，请重新连接 Companion；草稿已保留。"
const STATES = ["connected", "connecting", "disconnected"] as const

test("a revision that cannot be confirmed stays an alert, whatever the connection", () => {
  for (const connectionState of STATES) {
    assert.deepEqual(settingsRevisionNotice({ configEpochInvalid: true, configRevision: null, connectionState }), { tone: "alert", text: STUCK }, connectionState)
  }
})

test("connected with a revision → no notice", () => {
  assert.equal(settingsRevisionNotice({ configEpochInvalid: false, configRevision: "abc:3", connectionState: "connected" }), null)
})

test("connected to a Companion that sends no revision → the upgrade line, unchanged", () => {
  assert.deepEqual(settingsRevisionNotice({ configEpochInvalid: false, configRevision: null, connectionState: "connected" }), { tone: "status", text: LEGACY })
})

test("not connected and no revision → says so and keeps the draft; never asks to upgrade", () => {
  for (const connectionState of ["connecting", "disconnected"] as const) {
    const notice = settingsRevisionNotice({ configEpochInvalid: false, configRevision: null, connectionState })
    if (!notice) assert.fail(`${connectionState}: no notice`)
    assert.equal(notice.tone, "status", connectionState)
    assert.match(notice.text, /尚未连接到 Companion/, connectionState)
    assert.match(notice.text, /草稿已保留/, connectionState)
    assert.ok(!notice.text.includes("升级"), connectionState)
  }
})

test("the settings footer takes its revision notice from the helper; the upgrade line lives only there", () => {
  const source = readFileSync(join(process.cwd(), "src/sidepanel/components/SettingsSlideout.tsx"), "utf8")
  const footer = source.slice(source.indexOf('className="cm-settings-footer"'))
  const call = footer.slice(0, footer.indexOf("测试模型连接"))
  assert.match(call, /settingsRevisionNotice\(state\)/)
  assert.ok(!source.includes(LEGACY), "the upgrade line must not be chosen by the footer on its own")
})
