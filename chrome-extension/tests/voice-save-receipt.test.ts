import assert from "node:assert/strict"
import test from "node:test"
import {
  engineSaveReceiptMatches,
  externalSaveReceiptMatches,
  voicePrefsSaveReceiptMatches,
} from "../src/sidepanel/voice/voice-save-receipt"

const prefs = {
  autoFallbackToBrowser: false,
  modelPrewarm: true,
  postprocessFillers: true,
  postprocessLowercase: false,
  postprocessStripPunct: true,
}
const prefsState = {
  ...prefs,
  modelDownloadEndpoint: "https://hf-mirror.com",
}
const external = {
  style: "openai" as const,
  baseUrl: "https://example.com/v1",
  model: "whisper-1",
  keyConfigured: true,
}

test("engine receipt requires the submitted engine, not merely a matching id", () => {
  assert.equal(engineSaveReceiptMatches({ id: "same", sttEngine: "local" }, "local"), true)
  assert.equal(engineSaveReceiptMatches({ id: "same", sttEngine: "browser" }, "local"), false)
  assert.equal(engineSaveReceiptMatches({ id: "same" }, "local"), false)
  assert.equal(engineSaveReceiptMatches(null, "local"), false)
})

test("voice preference receipt checks every submitted field and endpoint", () => {
  const target = { prefs, modelDownloadEndpoint: "https://hf-mirror.com" }
  assert.equal(voicePrefsSaveReceiptMatches(prefsState, target), true)
  for (const key of Object.keys(prefs) as Array<keyof typeof prefs>) {
    assert.equal(voicePrefsSaveReceiptMatches({ ...prefsState, [key]: !prefs[key] }, target), false, key)
  }
  assert.equal(voicePrefsSaveReceiptMatches({ ...prefsState, modelDownloadEndpoint: "" }, target), false)
  assert.equal(voicePrefsSaveReceiptMatches({ ...prefsState, modelDownloadEndpoint: undefined }, target), false)
  assert.equal(voicePrefsSaveReceiptMatches(prefsState, { prefs: { autoFallbackToBrowser: false }, modelDownloadEndpoint: null }), true)
})

test("voice preference receipt accepts Companion's origin-normalized download endpoint", () => {
  assert.equal(voicePrefsSaveReceiptMatches(prefsState, { prefs, modelDownloadEndpoint: "https://hf-mirror.com/" }), true)
  assert.equal(voicePrefsSaveReceiptMatches(prefsState, { prefs, modelDownloadEndpoint: "https://hf-mirror.com/some/path" }), true)
  assert.equal(voicePrefsSaveReceiptMatches({ ...prefsState, modelDownloadEndpoint: "" }, { prefs, modelDownloadEndpoint: "" }), true)
  assert.equal(voicePrefsSaveReceiptMatches({ ...prefsState, modelDownloadEndpoint: "https://other.example.com" }, { prefs, modelDownloadEndpoint: "https://hf-mirror.com/" }), false)
})

test("external receipt checks style, base URL, model and key configuration", () => {
  const state = { external }
  assert.equal(externalSaveReceiptMatches(state, external), true)
  assert.equal(externalSaveReceiptMatches({ external: { ...external, style: "deepseek" } }, external), false)
  assert.equal(externalSaveReceiptMatches({ external: { ...external, baseUrl: "https://stale.example.com" } }, external), false)
  assert.equal(externalSaveReceiptMatches({ external: { ...external, model: "old-model" } }, external), false)
  assert.equal(externalSaveReceiptMatches({ external: { ...external, keyConfigured: false } }, external), false)
  assert.equal(externalSaveReceiptMatches({}, external), false)
  assert.equal(externalSaveReceiptMatches({ external: null }, external), false)
})
