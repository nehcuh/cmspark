import assert from "node:assert/strict"
import test from "node:test"
import { resolveLocalFallbackActive } from "../src/sidepanel/hooks/useVoiceInput"
import {
  externalCancelCopy,
  externalEngineErrorAction,
  externalLanguageTag,
  externalLimitCopy,
  externalPrivacyCopy,
  externalShouldRefine,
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
