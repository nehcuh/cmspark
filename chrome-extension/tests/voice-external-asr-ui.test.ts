import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { resolveLocalFallbackActive } from "../src/sidepanel/hooks/useVoiceInput"
import { mapSpeechError } from "../src/sidepanel/voice/error-map"
import {
  externalCancelCopy,
  externalEngineErrorAction,
  externalLanguageTag,
  externalLimitCopy,
  externalPrivacyCopy,
  externalShouldRefine,
  externalWaitingCopy,
  readStoredExternalPrivacyAck,
} from "../src/sidepanel/voice/external-asr-ui"

test("language tag and refine gate", () => {
  assert.equal(externalLanguageTag("zh-CN"), "zh")
  assert.equal(externalShouldRefine(false, "你好"), false)
  assert.equal(externalShouldRefine(true, ""), false)
  assert.equal(externalShouldRefine(true, "你好"), true)
})

test("external does not use resolveLocalFallbackActive", () => {
  assert.equal(resolveLocalFallbackActive({
    configuredEngine: "external",
    autoFallbackToBrowser: true,
    companionConnected: true,
    localStateHydrated: true,
    localModelReady: false,
  }), false)
})

test("copy does not claim a probed connection or a keychain", () => {
  assert.match(externalLimitCopy("unprobed-local-default"), /不是探测/)
  assert.match(externalLimitCopy("deepseek-docs"), /8 MiB/)
  assert.match(externalCancelCopy(false), /没有发送音频/)
  assert.match(externalCancelCopy(true), /可能已经到达/)
})

test("privacy copy names the file permission and not a keychain", () => {
  assert.match(externalPrivacyCopy(), /不是系统钥匙串/)
})

test("external cancel and a missing grant do not become a generic speech error", () => {
  assert.deepEqual(externalEngineErrorAction("aborted"), {
    type: "EXTERNAL_CANCEL",
    message: externalCancelCopy(false),
  })
  assert.deepEqual(externalEngineErrorAction("external_cancel_sent"), {
    type: "EXTERNAL_CANCEL",
    message: externalCancelCopy(true),
  })
  const missing = externalEngineErrorAction("need_privacy_ack")
  assert.equal(missing?.type, "ENGINE_ERROR")
  if (missing?.type === "ENGINE_ERROR") assert.match(missing.message, /外部转写尚未授权/)
  assert.equal(externalEngineErrorAction("external_timeout"), null)
})

test("a missing storage grant reads as false", async () => {
  assert.equal(await readStoredExternalPrivacyAck(), false)
})

test("the wait after ending an external recording says where the audio goes", () => {
  const waiting = externalWaitingCopy()
  assert.match(waiting, /已停止录音/)
  assert.match(waiting, /发到你填写的转写地址/)
  assert.doesNotMatch(waiting, /本机识别|可能已经到达/)
})

test("every Companion external failure reads as a reason and never claims a send that did not happen", () => {
  const reachedTheService = [
    "external_unauthorized", "external_endpoint", "external_too_large", "external_rate_limited",
    "external_unavailable", "external_empty", "external_bad_response", "external_rejected",
  ]
  for (const code of [...reachedTheService, "external_timeout", "external_unreachable", "external_redirect", "external_idle"]) {
    const facing = mapSpeechError(code)
    assert.equal(facing.severity, "error", code)
    assert.doesNotMatch(facing.message, /语音识别错误|本机转写|改用浏览器/, code)
    assert.equal(facing.message.includes(code), false, code)
  }
  for (const code of reachedTheService) {
    // An HTTP status or body means the request arrived at the saved address.
    assert.match(mapSpeechError(code).message, /音频已发到你填写的地址/, code)
  }
  assert.match(mapSpeechError("external_unavailable").message, /转写服务暂时不可用/)
  assert.match(mapSpeechError("external_unauthorized").message, /密钥/)
  assert.match(mapSpeechError("external_endpoint").message, /接口风格和地址/)
  assert.match(mapSpeechError("external_timeout").message, /可能已经到达/)
  const unreachable = mapSpeechError("external_unreachable").message
  assert.match(unreachable, /无法确定/)
  assert.doesNotMatch(unreachable, /没有发送|未发送|没有 POST/)
})

test("the composer shows a discard control only for an external recording and names the wait on the mic", () => {
  const app = fs.readFileSync(path.resolve("src/sidepanel/App.tsx"), "utf8")
  const gate = app.indexOf("{showVoiceMic && externalRecording && (")
  assert.ok(gate > 0, "discard control is gated on an external recording")
  const control = app.slice(gate, gate + 700)
  assert.match(control, /data-testid="voice-cancel-btn"/)
  assert.match(control, /aria-label="取消录音，不发送音频"/)
  assert.match(control, /onClick=\{cancelVoiceRecording\}/)
  assert.match(control, />\s*取消\s*</)
  assert.match(app, /<VoiceMicButton[\s\S]{0,240}ariaLabel=\{voiceMicAriaLabel\}/)
})
