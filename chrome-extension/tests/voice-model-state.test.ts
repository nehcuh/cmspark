// Path B M0 Task 6 — extension voice.model store slice (mirror computer-model-state.test.ts).
// Pure node:test: state fold / progress clear / error bit / no optimistic updates.

import test from "node:test"
import assert from "node:assert/strict"

import { agentReducer, initialState } from "../src/sidepanel/store/agentStore"
import type { AgentAction } from "../src/sidepanel/store/agentStore"
import type { VoiceModelState } from "../src/sidepanel/types"
import { normalizeChatDictationLanguage } from "../src/sidepanel/voice/detect"

test("chat language uses Mandarin for legacy profiles and restores the saved English preference", () => {
  assert.equal(initialState.chatDictationLanguage, "zh-CN")
  assert.equal(normalizeChatDictationLanguage(undefined), "zh-CN")
  assert.equal(normalizeChatDictationLanguage("invalid"), "zh-CN")
  const previous = globalThis.chrome
  const saved: Record<string, unknown> = {}
  Object.assign(globalThis, { chrome: { storage: { local: { set: (values: object) => Object.assign(saved, values) } } } })
  try {
    const selected = agentReducer(initialState, { type: "SET_CHAT_DICTATION_LANGUAGE", language: "en-US" })
    assert.equal(selected.chatDictationLanguage, "en-US")
    assert.equal(saved.chatDictationLanguage, "en-US")
    const restored = agentReducer(initialState, { type: "SET_CHAT_DICTATION_LANGUAGE", language: normalizeChatDictationLanguage(saved.chatDictationLanguage), persist: false })
    assert.equal(restored.chatDictationLanguage, "en-US")
  } finally {
    Object.assign(globalThis, { chrome: previous })
  }
})

function voiceState(over: Partial<VoiceModelState> = {}): VoiceModelState {
  return {
    sttEngine: "browser",
    localModelId: "medium",
    recommendedModelId: "medium",
    models: {
      small: { status: "absent" },
      medium: { status: "absent" },
      "large-v3-turbo": { status: "absent" },
    },
    binary: { status: "not_found" },
    diskBudgetMB: 4096,
    diskUsedMB: 0,
    whisperRoot: "/tmp/whisper",
    ...over,
  }
}

const PROGRESS = {
  modelId: "medium",
  file: "ggml-medium.bin",
  receivedBytes: 50,
  totalBytes: 100,
}

test("initialState:voice model 切片全 null(未查询态;无乐观更新起点)", () => {
  assert.equal(initialState.voiceModel, null)
  assert.equal(initialState.voiceModelProgress, null)
  assert.equal(initialState.voiceModelError, null)
})

test("SET_VOICE_MODEL_STATE:全形落盘", () => {
  const s = voiceState({
    sttEngine: "local",
    localModelId: "small",
    models: {
      small: { status: "ready", bytesOnDisk: 466_000_000 },
      medium: { status: "absent" },
      "large-v3-turbo": { status: "absent" },
    },
    binary: { status: "ready", path: "/opt/whisper-cli" },
    diskUsedMB: 444.5,
  })
  const next = agentReducer(initialState, { type: "SET_VOICE_MODEL_STATE", modelState: s })
  assert.deepEqual(next.voiceModel, s)
})

test("progress 镜像:下载中 state 保留进度,非下载中 state 清陈旧进度", () => {
  let s = agentReducer(initialState, { type: "SET_VOICE_MODEL_PROGRESS", progress: PROGRESS })
  assert.deepEqual(s.voiceModelProgress, PROGRESS)
  // Any model downloading → keep progress
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_STATE",
    modelState: voiceState({
      models: {
        small: { status: "absent" },
        medium: { status: "downloading" },
        "large-v3-turbo": { status: "absent" },
      },
    }),
  })
  assert.deepEqual(s.voiceModelProgress, PROGRESS)
  // Terminal statuses → clear stale progress
  for (const terminal of ["ready", "absent", "incomplete"] as const) {
    const t = agentReducer(s, {
      type: "SET_VOICE_MODEL_STATE",
      modelState: voiceState({
        models: {
          small: { status: "absent" },
          medium: { status: terminal },
          "large-v3-turbo": { status: "absent" },
        },
      }),
    })
    assert.equal(t.voiceModelProgress, null, `${terminal} 到达须清进度`)
    s = agentReducer(t, { type: "SET_VOICE_MODEL_PROGRESS", progress: PROGRESS })
  }
})

test("voice model 错误位:set/clear 与写请求归属 owner(family:voice.model 路由落点)", () => {
  let s = agentReducer(initialState, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "voice.model.download requires source:\"settings\"",
    owner: "voice-engine-save:req-1",
  })
  assert.equal(s.voiceModelError, 'voice.model.download requires source:"settings"')
  assert.equal(s.voiceModelErrorOwner, "voice-engine-save:req-1")
  // Same text from an unrelated operation clears the abandoned request owner.
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "voice.model.download requires source:\"settings\"",
  })
  assert.equal(s.voiceModelError, 'voice.model.download requires source:"settings"')
  assert.equal(s.voiceModelErrorOwner, null)
  s = agentReducer(s, { type: "SET_VOICE_MODEL_ERROR", error: null })
  assert.equal(s.voiceModelError, null)
  assert.equal(s.voiceModelErrorOwner, null)
})

test("RETIRE_VOICE_MODEL_ERROR_OWNER:淘汰超时/放弃的请求 ID,拦截迟到 family:voice.model 错误且保留新请求与无关同文错误", () => {
  // Order 1: request A times out (retire A, show unknown), user retries B (clear error),
  // A's late NO_READY_MODEL arrives while B is pending -> must be ignored.
  let s = agentReducer(initialState, { type: "RETIRE_VOICE_MODEL_ERROR_OWNER", owner: "voice-engine-save:A" })
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "听写引擎切换结果未知，请核对当前配置。",
    owner: "voice-engine-unknown:voice-engine-save:A",
  })
  assert.equal(s.voiceModelError, "听写引擎切换结果未知，请核对当前配置。")
  s = agentReducer(s, {
    type: "RETIRE_VOICE_MODEL_ERROR_OWNER",
    owner: "voice-engine-unknown:voice-engine-save:A",
  })
  assert.ok(s.retiredVoiceModelErrorOwners.includes("voice-engine-unknown:voice-engine-save:A"))
  // Retry B starts and clears active error.
  s = agentReducer(s, { type: "SET_VOICE_MODEL_ERROR", error: null })
  assert.equal(s.voiceModelError, null)
  assert.equal(s.voiceModelErrorOwner, null)
  // Late A refusal arrives while B is pending: blocked by retired owner set.
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "请先下载本机模型后再切换到本机转写。",
    owner: "voice-engine-save:A",
  })
  assert.equal(s.voiceModelError, null)
  assert.equal(s.voiceModelErrorOwner, null)

  // Order 2: B fails first with SELECTED_MODEL_NOT_READY, then A's late NO_READY_MODEL arrives -> B stays intact.
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "当前所选本机模型 medium 未就绪，请先下载或切换到已就绪模型。",
    owner: "voice-engine-save:B",
  })
  assert.equal(s.voiceModelError, "当前所选本机模型 medium 未就绪，请先下载或切换到已就绪模型。")
  assert.equal(s.voiceModelErrorOwner, "voice-engine-save:B")
  s = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "请先下载本机模型后再切换到本机转写。",
    owner: "voice-engine-save:A",
  })
  assert.equal(s.voiceModelError, "当前所选本机模型 medium 未就绪，请先下载或切换到已就绪模型。")
  assert.equal(s.voiceModelErrorOwner, "voice-engine-save:B")

  // Unrelated voice op with the exact SAME text as A (different id or no id) remains visible.
  const sameTextOther = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "请先下载本机模型后再切换到本机转写。",
    owner: "voice-other-op:1",
  })
  assert.equal(sameTextOther.voiceModelError, "请先下载本机模型后再切换到本机转写。")
  assert.equal(sameTextOther.voiceModelErrorOwner, "voice-other-op:1")

  const sameTextNoOwner = agentReducer(s, {
    type: "SET_VOICE_MODEL_ERROR",
    error: "请先下载本机模型后再切换到本机转写。",
  })
  assert.equal(sameTextNoOwner.voiceModelError, "请先下载本机模型后再切换到本机转写。")
  assert.equal(sameTextNoOwner.voiceModelErrorOwner, null)

  // Retiring an older owner does not clear a newer active owner's error.
  const stillB = agentReducer(s, { type: "RETIRE_VOICE_MODEL_ERROR_OWNER", owner: "voice-engine-save:C-old" })
  assert.equal(stillB.voiceModelError, "当前所选本机模型 medium 未就绪，请先下载或切换到已就绪模型。")
  assert.equal(stillB.voiceModelErrorOwner, "voice-engine-save:B")

  // Bounded FIFO cap (64 entries).
  let capped = initialState
  for (let i = 0; i < 70; i++) {
    capped = agentReducer(capped, { type: "RETIRE_VOICE_MODEL_ERROR_OWNER", owner: `voice-engine-save:${i}` })
  }
  assert.equal(capped.retiredVoiceModelErrorOwners.length, 64)
  assert.equal(capped.retiredVoiceModelErrorOwners[0], "voice-engine-save:6")
  assert.equal(capped.retiredVoiceModelErrorOwners[63], "voice-engine-save:69")
})

test("无乐观更新:除 state 广播外,voiceModel 切片不被其它 action 改写", () => {
  const untouched: AgentAction[] = [
    { type: "SET_VOICE_MODEL_PROGRESS", progress: PROGRESS },
    { type: "SET_VOICE_MODEL_ERROR", error: "x" },
    { type: "SET_COMPUTER_MODEL_ERROR", error: "y" },
  ]
  for (const action of untouched) {
    const next = agentReducer(initialState, action)
    assert.equal(next.voiceModel, null, `${action.type} 不得写 voiceModel 切片(无乐观更新)`)
  }
  const on = agentReducer(initialState, {
    type: "SET_VOICE_MODEL_STATE",
    modelState: voiceState({ sttEngine: "local" }),
  })
  assert.equal(on.voiceModel?.sttEngine, "local")
})
