import test from "node:test"
import assert from "node:assert/strict"
import { localSettingsIntent, parseSettingsIntent, searchSettings } from "../src/sidepanel/utils/settings-intent"
import { SETTINGS_DESTINATIONS } from "../src/sidepanel/utils/settings-navigation"

test("parse continuous / classic dictation", () => {
  assert.deepEqual(parseSettingsIntent("开启连续听写"), {
    type: "set_dictation_mode",
    mode: "continuous",
  })
  assert.deepEqual(parseSettingsIntent("经典短听"), {
    type: "set_dictation_mode",
    mode: "classic",
  })
})

test("parse realtime and engines", () => {
  assert.deepEqual(parseSettingsIntent("开启实时出字"), {
    type: "set_realtime_streaming",
    enabled: true,
  })
  assert.deepEqual(parseSettingsIntent("浏览器听写"), {
    type: "set_stt_engine",
    engine: "browser",
  })
  assert.deepEqual(parseSettingsIntent("本机识别"), {
    type: "set_stt_engine",
    engine: "local",
  })
})

test("parse open meeting / packs", () => {
  assert.deepEqual(parseSettingsIntent("打开会议"), { type: "open_meeting" })
  for (const phrase of ["打开场景", "查看场景面板", "open scenes"]) {
    assert.deepEqual(parseSettingsIntent(phrase), { type: "open_packs", packSegment: "scene" }, phrase)
  }
  for (const phrase of ["打开专家", "专家面板", "open experts"]) {
    assert.deepEqual(parseSettingsIntent(phrase), { type: "open_packs", packSegment: "expert" }, phrase)
  }
  for (const phrase of ["场景与专家", "打开场景与专家", "请打开场景和专家", "open packs"]) {
    assert.deepEqual(parseSettingsIntent(phrase), { type: "open_packs" }, phrase)
  }
  assert.equal(parseSettingsIntent("不要打开专家").type, "unknown")
  assert.equal(parseSettingsIntent("打开会议纪要模型").type, "unknown")
})

test("#1092 settings search ranks exact destinations and aliases, then partial and descriptive matches", () => {
  for (const [id, {title}] of Object.entries(SETTINGS_DESTINATIONS)) {
    assert.equal(searchSettings(title)[0]?.destination, id)
    assert.equal(localSettingsIntent(title)?.type, "search")
  }
  assert.deepEqual(searchSettings("  "), [])
  assert.deepEqual(searchSettings("请打开"), [])
  assert.deepEqual(searchSettings("不要帮我换模型"), [])
  assert.equal(searchSettings("请查找  API Key ")[0]?.destination, "model-profiles")
  assert.equal(searchSettings("出站mcp")[0]?.destination, "tools-mcp")
  assert.equal(searchSettings("截图翻译超")[0]?.destination, "model-translation")
  assert.equal(searchSettings("麦克风")[0]?.destination, "input-dictation")
  assert.equal(searchSettings("Whisper")[0]?.destination, "input-dictation-engine")
  const meetings = searchSettings("会议").map(row => row.destination)
  assert.deepEqual(meetings.slice(0, 3), ["model-meeting-transcribe", "model-meeting-visual", "model-meeting-minutes"])
  assert.equal(meetings.length, new Set(meetings).size)
  assert.equal(localSettingsIntent("会议转"), null, "partial matches should not become exact rules")
})

test("unknown empty", () => {
  assert.equal(parseSettingsIntent("").type, "unknown")
  assert.equal(parseSettingsIntent("随便说说").type, "unknown")
})
