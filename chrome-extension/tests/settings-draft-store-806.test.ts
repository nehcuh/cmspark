import assert from "node:assert/strict"
import test from "node:test"
import { agentReducer, initialState } from "../src/sidepanel/store/agentStore"
import { normalizeConfig } from "../src/sidepanel/utils/normalize-config"

const frame = (model: string) => normalizeConfig({
  llm: { base_url: "https://example.test/v1", model_name: model, api_key: "***" },
  trusted_domains: ["example.test"],
})

test("actual store keeps drafts while authoritative snapshots update", () => {
  let state = agentReducer(initialState, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("remote"), revision: "epoch:2" })
  assert.equal(state.config.model_name, "remote")
  assert.equal(state.settingsDraft?.value.model_name, "mine")
  assert.equal(state.settingsDraft?.conflicts.model_name, true)
})

test("legacy snapshots cannot discard or authorize a draft", () => {
  let state = agentReducer(initialState, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("remote"), revision: null })
  assert.equal(state.configRevision, null)
  assert.equal(state.settingsDraft?.value.model_name, "mine")
  assert.equal(state.settingsDraft?.revision, "epoch:1")
})

test("only the matching save receipt can settle a draft and later edits survive", async () => {
  const { prepareSettingsSubmission } = await import("../src/sidepanel/utils/settings-draft")
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "first" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "own:1")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "second" } })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch:2", id: "other" })
  assert.equal(state.settingsSave.status, "pending")
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch:2", id: "own:1" })
  assert.equal(state.settingsSave.status, "review")
  assert.equal(state.settingsDraft?.value.model_name, "second")
  assert.ok(state.settingsDraft?.dirty.model_name)
})

test("own write proof clears only its broadcast conflict and retains a newer edit", async () => {
  const { prepareSettingsSubmission } = await import("../src/sidepanel/utils/settings-draft")
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "first" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "own:proof")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "second" } })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch:2" })
  assert.equal(state.settingsDraft?.conflicts.model_name, true)
  const withoutProof = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch:2", id: "own:proof" })
  assert.equal(withoutProof.settingsDraft?.conflicts.model_name, true)
  const proved = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch:2", id: "own:proof", appliedRevision: "epoch:2" })
  assert.equal(proved.settingsDraft?.conflicts.model_name, undefined)
  assert.equal(proved.settingsDraft?.value.model_name, "second")
  assert.ok(proved.settingsDraft?.dirty.model_name)
  assert.equal(proved.settingsSave.status, "review")
})

test("disconnect and a correlated conflict preserve drafts without claiming success", async () => {
  const { prepareSettingsSubmission } = await import("../src/sidepanel/utils/settings-draft")
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "own:2")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  const disconnected = agentReducer(state, { type: "SET_CONNECTION", state: "disconnected" })
  assert.equal(disconnected.settingsSave.status, "unknown")
  assert.equal(disconnected.settingsDraft?.value.model_name, "mine")
  const conflicted = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("remote"), revision: "epoch:2", id: "own:2", conflict: true })
  assert.equal(conflicted.settingsSave.status, "conflict")
  assert.equal(conflicted.settingsDraft?.value.model_name, "mine")
  assert.equal(conflicted.settingsDraft?.conflicts.model_name, true)
})


test("correlated error preserves the draft and late errors cannot change another save", async () => {
  const { prepareSettingsSubmission, isSettingsSaveError } = await import("../src/sidepanel/utils/settings-draft")
  assert.equal(isSettingsSaveError({ type: "error", id: "settings-save:abc" }), true)
  assert.equal(isSettingsSaveError({ type: "error", id: "other:abc" }), false)
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "settings-save:abc")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  state = agentReducer(state, { type: "SETTINGS_SAVE_UNKNOWN", id: "settings-save:other" })
  assert.equal(state.settingsSave.status, "pending")
  state = agentReducer(state, { type: "SETTINGS_SAVE_UNKNOWN", id: "settings-save:abc" })
  assert.equal(state.settingsSave.status, "unknown")
  assert.equal(state.settingsDraft?.value.model_name, "mine")
})

test("older replies cannot roll back a newer snapshot or falsely complete a save", async () => {
  const { prepareSettingsSubmission } = await import("../src/sidepanel/utils/settings-draft")
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("initial"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "own:old")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("newest"), revision: "epoch:3" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("mine"), revision: "epoch:2", id: "own:old" })
  assert.equal(state.config.model_name, "newest")
  assert.equal(state.configRevision, "epoch:3")
  assert.equal(state.settingsSave.status, "unknown")
  assert.equal(state.settingsDraft?.value.model_name, "mine")
})

test("an unordered epoch cannot regain write authority until reconnect", () => {
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("first"), revision: "epoch-a:2" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("foreign"), revision: "epoch-b:1" })
  assert.equal(state.configEpochInvalid, true)
  assert.equal(state.configRevision, null)
  assert.equal(state.config.model_name, "first")
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch-a:3" })
  assert.equal(state.config.model_name, "first")
  state = agentReducer(state, { type: "SET_CONNECTION", state: "disconnected" })
  state = agentReducer(state, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("fresh"), revision: "epoch-b:1" })
  assert.equal(state.config.model_name, "fresh")
  assert.equal(state.configRevision, "epoch-b:1")
})

test("a reconnect that only reaches the store as a broadcast re-baselines the revision and keeps the draft", () => {
  // A Companion restart that fits between two status polls never yields a
  // SET_CONNECTION from pollStatus. The panel only observes the background's
  // connection broadcasts, and the next snapshot carries a new revision epoch.
  for (const dropped of ["disconnected", "connecting"] as const) {
    let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
    state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch-a:2" })
    state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
    state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
    state = agentReducer(state, { type: "OBSERVE_CODING_HISTORY_CONNECTION", state: dropped })
    const during = { revision: state.configRevision, invalid: state.configEpochInvalid }
    state = agentReducer(state, { type: "OBSERVE_CODING_HISTORY_CONNECTION", state: "connected" })
    state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch-b:1" })
    assert.equal(state.configEpochInvalid, false, dropped)
    assert.equal(state.configRevision, "epoch-b:1", dropped)
    assert.equal(state.config.model_name, "old")
    assert.deepEqual(during, { revision: null, invalid: false }, dropped)
    assert.equal(state.settingsDraft?.value.model_name, "mine")
    assert.ok(state.settingsDraft?.dirty.model_name)
  }
})

test("a broadcast-only disconnect settles an in-flight save and leaves chat cleanup to the status action", async () => {
  const { prepareSettingsSubmission } = await import("../src/sidepanel/utils/settings-draft")
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch-a:2" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  const submission = prepareSettingsSubmission(state.settingsDraft!, "own:broadcast")
  state = agentReducer(state, { type: "BEGIN_SETTINGS_SAVE", submission })
  state = { ...state, isProcessing: true, streamingContent: "partial" }
  const observed = agentReducer(state, { type: "OBSERVE_CODING_HISTORY_CONNECTION", state: "disconnected" })
  assert.equal(observed.connectionState, "disconnected")
  assert.equal(observed.isProcessing, true)
  assert.equal(observed.streamingContent, "partial")
  assert.equal(observed.settingsSave.status, "unknown")
  assert.equal(observed.settingsDraft?.value.model_name, "mine")
})


test("a reconnect-in-progress invalidates write authority and preserves drafts", () => {
  let state = agentReducer(initialState, { type: "SET_CONNECTION", state: "connected" })
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { model_name: "mine" } })
  state = agentReducer(state, { type: "SET_CONNECTION", state: "connecting" })
  assert.equal(state.configRevision, null)
  assert.equal(state.settingsDraft?.value.model_name, "mine")
})

test("typed keys belong to one endpoint across edits, conflicts and owned updates", () => {
  let state = agentReducer(initialState, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "BEGIN_SETTINGS_DRAFT" })
  const edit = (config: Partial<typeof state.config>) => {
    state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config })
    return state.settingsDraft!.value
  }
  edit({ api_key: "typed-chat", vision_api_key: "typed-image" })
  assert.equal(edit({ base_url: "https://example.test/v1/" }).api_key, "typed-chat")
  const changed = edit({ base_url: "https://new.example/v1" })
  assert.equal(changed.api_key, "")
  assert.equal(state.settingsDraft?.dirty.api_key, undefined, "no receipt expected for a discarded credential")
  assert.equal(changed.vision_api_key, "typed-image")
  assert.equal(edit({ vision_base_url: "https://vision.example/v1" }).vision_api_key, "")
  const combined = edit({ base_url: "https://next.example/v1", api_key: "intentionally-set" })
  assert.equal(combined.api_key, "intentionally-set")
  const remote = { ...frame("other"), base_url: "https://another.example/v1" }
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: remote, revision: "epoch:2" })
  assert.equal(state.settingsDraft?.conflicts.base_url, true)
  state = agentReducer(state, { type: "RESOLVE_SETTINGS_CONFLICT", key: "base_url", choice: "remote" })
  assert.equal(state.settingsDraft?.value.api_key, "")
  assert.equal(state.settingsDraft?.conflicts.api_key, undefined)
  assert.equal(state.settingsDraft?.dirty.api_key, undefined)
})

test("a remote URL edit never rebases an in-flight key onto another host", () => {
  let state = agentReducer(initialState, { type: "SET_CONFIG_SNAPSHOT", config: frame("old"), revision: "epoch:1" })
  state = agentReducer(state, { type: "SET_CONFIG_HYDRATED", hydrated: true })
  state = agentReducer(state, { type: "EDIT_SETTINGS_DRAFT", config: { api_key: "owned-fixture" } })
  const remote = { ...frame("new"), base_url: "https://other.example/v1" }
  state = agentReducer(state, { type: "SET_CONFIG_SNAPSHOT", config: remote, revision: "epoch:2" })
  assert.equal(state.settingsDraft?.value.base_url, "https://example.test/v1")
  assert.equal(state.settingsDraft?.value.api_key, "owned-fixture")
  assert.equal(state.settingsDraft?.conflicts.base_url, true)
  state = agentReducer(state, { type: "RESOLVE_SETTINGS_CONFLICT", key: "api_key", choice: "mine" })
  state = agentReducer(state, { type: "RESOLVE_SETTINGS_CONFLICT", key: "base_url", choice: "remote" })
  assert.equal(state.settingsDraft?.value.base_url, remote.base_url)
  assert.equal(state.settingsDraft?.value.api_key, "")
})
