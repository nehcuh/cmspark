import "./meeting-test-data-dir"
import assert from "node:assert/strict"
import test from "node:test"
import { getConfig, getConfigSnapshot, saveConfig } from "../src/config"
import { readModelCenter, resolveMeetingVisualModel, saveModelCenter } from "../src/model-center"

test("the meeting image role can explicitly reuse legacy vision or a named profile and never inherits chat", () => {
  const snapshot = () => getConfigSnapshot()
  const change = (action: Parameters<typeof saveModelCenter>[0]) => saveModelCenter(action, snapshot().revision)
  const bind = (profile_id: string | null) => change({ kind: "bind", scope: "meeting_visual", profile_id })
  const secret = "fixture-vision-secret"
  // Dedicated vision: the user opted out of main-model reuse, so the stored
  // service must be used verbatim even while the main model can see images.
  saveConfig({ vision: { ...getConfig().vision!, enabled: true, reuse_main_model: false, api_key: secret, model_name: "fixture-image", base_url: "http://localhost:1234/v1" } }, { visionKey: true })
  assert.equal(resolveMeetingVisualModel(snapshot()), null)
  bind("configured_vision")
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.api_key, secret)
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.fallback, "error")
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.cache_ttl_seconds, 0)
  assert.ok(!JSON.stringify(readModelCenter()).includes(secret))
  const state = change({ kind: "create", name: "Saved image model", provider: { protocol: "anthropic", base_url: "https://example.invalid", model_name: "image-test", api_key: "profile-fixture" } })
  const id = state.model_center.profiles.find(p => p.name === "Saved image model")!.id
  bind(id)
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.protocol, "anthropic")
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.api_key, "profile-fixture")
  assert.throws(() => change({ kind: "remove", profile_id: id }), /MODEL_PROFILE_IN_USE/)
  assert.throws(() => change({ kind: "bind", scope: "chat", profile_id: "configured_vision" }), /INVALID_MODEL_CENTER_ACTION/)
  bind(null)
  assert.equal(resolveMeetingVisualModel(snapshot()), null)
  change({ kind: "remove", profile_id: id })
})

test("configured_vision follows the screenshot rail's reuse-main selection", () => {
  const snapshot = () => getConfigSnapshot()
  const change = (action: Parameters<typeof saveModelCenter>[0]) => saveModelCenter(action, snapshot().revision)
  const bind = (profile_id: string | null) => change({ kind: "bind", scope: "meeting_visual", profile_id })
  saveConfig({ llm: { ...getConfig().llm, protocol: "openai", base_url: "https://main.invalid/v1", model_name: "gpt-4o", api_key: "main-fixture-key" } }, { llmKey: true })
  saveConfig({ vision: { ...getConfig().vision!, enabled: true, reuse_main_model: true, api_key: "ollama", base_url: "http://localhost:11434/v1", model_name: "llava:7b" } }, { visionKey: true })
  bind("configured_vision")
  // Reuse on + natively multimodal main: meeting frames go to the main model,
  // never to the preserved llava placeholder from the independent fields.
  const reused = resolveMeetingVisualModel(snapshot())
  assert.equal(reused?.vision.model_name, "gpt-4o")
  assert.equal(reused?.vision.base_url, "https://main.invalid/v1")
  assert.equal(reused?.vision.api_key, "main-fixture-key")
  assert.equal(reused?.vision.fallback, "error")
  // The settings projection offers exactly what would run.
  assert.deepEqual(readModelCenter().model_center.configured_vision, { model_name: "gpt-4o", base_url: "https://main.invalid/v1" })
  // A missing flag keeps the legacy main-model preference.
  saveConfig({ vision: { ...getConfig().vision!, reuse_main_model: undefined } })
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.model_name, "gpt-4o")
  // Opting out returns to the preserved dedicated local model.
  saveConfig({ vision: { ...getConfig().vision!, reuse_main_model: false } })
  const dedicated = resolveMeetingVisualModel(snapshot())
  assert.equal(dedicated?.vision.model_name, "llava:7b")
  assert.equal(dedicated?.vision.base_url, "http://localhost:11434/v1")
  assert.deepEqual(readModelCenter().model_center.configured_vision, { model_name: "llava:7b", base_url: "http://localhost:11434/v1" })
  // A text-only main cannot take frames even while reuse stays on.
  saveConfig({ vision: { ...getConfig().vision!, reuse_main_model: true } })
  saveConfig({ llm: { ...getConfig().llm, model_name: "deepseek-v4-pro" } })
  assert.equal(resolveMeetingVisualModel(snapshot())?.vision.model_name, "llava:7b")
  // Disabled vision analysis leaves nothing to reuse.
  saveConfig({ vision: { ...getConfig().vision!, enabled: false } })
  assert.equal(resolveMeetingVisualModel(snapshot()), null)
  assert.equal(readModelCenter().model_center.configured_vision, null)
  bind(null)
})
