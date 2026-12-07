import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { capsuleView, type CapsuleEngine } from "../src/sidepanel/voice/capsule-view"
import { VoiceStatusCapsule } from "../src/sidepanel/components/VoiceStatusCapsule"
import type { VoicePhase } from "../src/sidepanel/voice/types"

const view = (phase: VoicePhase, engine: CapsuleEngine, locked = false, level = 0.5) => capsuleView({ phase, engine, locked, level })

test("idle / unsupported → not visible", () => {
  assert.equal(view("idle", "local").visible, false)
  assert.equal(view("unsupported", "browser").visible, false)
})

test("listening local → red + uses level (breathing)", () => {
  const v = view("listening", "local", false, 0.4)
  assert.equal(v.visible, true)
  assert.equal(v.tone, "red")
  assert.equal(v.useLevel, true)
  assert.equal(v.hint, "")
  assert.ok(v.live.length > 0)
})

test("listening browser → pulse, not level (must not pretend)", () => {
  const v = view("listening", "browser", false, 0.9)
  assert.equal(v.tone, "red")
  assert.equal(v.useLevel, false)
  assert.equal(v.pulse, true)
  assert.ok(v.label.includes("电平") || v.hint.includes("电平") || v.live.includes("脉冲"))
})

test("listening external → names the external service, never the browser", () => {
  const v = view("listening", "external", false, 0.9)
  assert.equal(v.visible, true)
  assert.equal(v.tone, "red")
  assert.equal(v.useLevel, false)
  assert.equal(v.pulse, true)
  assert.equal(v.label, "录音中")
  assert.equal(v.hint, "外部转写无电平")
  assert.ok(!`${v.label}${v.hint}${v.live}`.includes("浏览器"))
  assert.ok(v.hint.includes("电平") || v.live.includes("脉冲"))
})

test("listening system → names system recognition, never the browser", () => {
  const v = view("listening", "system", true, 0.5)
  assert.equal(v.useLevel, false)
  assert.equal(v.pulse, true)
  assert.equal(v.label, "已锁定 · 再按结束")
  assert.equal(v.hint, "Windows 系统语音识别无电平")
  assert.ok(!`${v.label}${v.hint}${v.live}`.includes("浏览器"))
})

test("while listening every engine names itself; only the local meter follows the microphone", () => {
  const hints: Record<CapsuleEngine, string> = {
    browser: "浏览器听写无电平",
    local: "",
    system: "Windows 系统语音识别无电平",
    external: "外部转写无电平",
  }
  const engines = Object.keys(hints) as CapsuleEngine[]
  assert.deepEqual(engines.sort(), ["browser", "external", "local", "system"])
  for (const engine of engines) {
    const v = view("listening", engine)
    assert.equal(v.hint, hints[engine], engine)
    assert.equal(v.label, "录音中", engine)
    assert.equal(v.useLevel, engine === "local", engine)
    assert.equal(v.pulse, engine !== "local", engine)
    if (engine !== "browser") assert.ok(!`${v.hint}${v.live}`.includes("浏览器"), engine)
  }
})

test("starting copy is unchanged: local warms up, the others start dictation", () => {
  const local = view("starting", "local")
  assert.equal(local.tone, "warmup")
  assert.ok(local.label.includes("预热"))
  for (const engine of ["browser", "system", "external"] as const) {
    const v = view("starting", engine)
    assert.deepEqual([v.visible, v.tone, v.label, v.hint, v.live], [true, "warmup", "正在开始…", "", "正在开始听写"], engine)
  }
})

test("processing / stopping / refining → blue glow", () => {
  for (const phase of ["processing", "stopping", "refining"] as const) {
    const v = view(phase, "local")
    assert.equal(v.tone, "blue")
    assert.equal(v.visible, true)
  }
})

test("locked listening shows lock copy", () => {
  const v = view("listening", "local", true, 0.2)
  assert.ok(v.label.includes("已锁定"))
})

test("rendered capsule for the external engine does not mention the browser", () => {
  const html = renderToStaticMarkup(createElement(VoiceStatusCapsule, { view: view("listening", "external", false, 0.8), level: 0.8 }))
  assert.ok(html.includes("外部转写无电平"))
  assert.ok(html.includes("录音中"))
  assert.ok(!html.includes("浏览器"))
  const browser = renderToStaticMarkup(createElement(VoiceStatusCapsule, { view: view("listening", "browser"), level: 0.8 }))
  assert.ok(browser.includes("浏览器听写无电平"))
  const local = renderToStaticMarkup(createElement(VoiceStatusCapsule, { view: view("listening", "local"), level: 0.8 }))
  assert.ok(!local.includes("无电平"))
})

test("the panel passes the engine in use to the capsule", () => {
  const app = readFileSync(join(process.cwd(), "src/sidepanel/App.tsx"), "utf8")
  const call = app.slice(app.indexOf("<VoiceStatusCapsule"), app.indexOf("<ComposerDock"))
  assert.match(call, /engine:\s*sttEngine,/)
  assert.doesNotMatch(call, /"browser"/)
})
