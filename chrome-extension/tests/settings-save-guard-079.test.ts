import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import {
  immediatePatchApplied,
  isImmediateSaveInFlight,
  scheduleSaveWatchdog,
  SETTINGS_SAVE_TIMEOUT_MS,
  submitImmediateConfigSave,
} from "../src/sidepanel/utils/settings-save-guard"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 079: immediatePatchApplied & isImmediateSaveInFlight cover nested patches and states", () => {
  assert.equal(immediatePatchApplied({ a: 1, nested: { open: true } }, { nested: { open: true } }), true)
  assert.equal(immediatePatchApplied({ a: 1, nested: { open: false } }, { nested: { open: true } }), false)
  assert.equal(immediatePatchApplied({}, null), false)

  assert.equal(isImmediateSaveInFlight({ status: "sending" } as any), true)
  assert.equal(isImmediateSaveInFlight({ status: "accepted" } as any), true)
  assert.equal(isImmediateSaveInFlight({ status: "confirmed" } as any), false)
  assert.equal(isImmediateSaveInFlight({ status: "unknown" } as any), false)
  assert.equal(isImmediateSaveInFlight(null), false)
})

test("Batch 079 (G-030): submitImmediateConfigSave handles pre-flight, accept, and transport error", () => {
  const actions: any[] = []
  const notices: Array<string | null> = []
  const sent: any[] = []

  // Disconnected -> rejected with notice
  const blocked = submitImmediateConfigSave({
    connectionState: "disconnected",
    configRevision: "r1",
    immediateSave: null,
    patch: { auto_approve_dangerous: false } as any,
    dispatch: (a) => actions.push(a),
    onNotice: (n) => notices.push(n),
  })
  assert.equal(blocked, null)
  assert.equal(actions.length, 0)
  assert.match(notices[0] || "", /尚未连接/)

  // Already in-flight -> blocked
  const busy = submitImmediateConfigSave({
    connectionState: "connected",
    configRevision: "r1",
    immediateSave: { status: "accepted" } as any,
    patch: { auto_approve_dangerous: false } as any,
    dispatch: (a) => actions.push(a),
    onNotice: (n) => notices.push(n),
  })
  assert.equal(busy, null)
  assert.match(notices[1] || "", /等待确认/)

  // Connected + transport ok -> BEGIN_IMMEDIATE_SAVE then IMMEDIATE_SAVE_ACCEPTED
  const idOk = submitImmediateConfigSave({
    connectionState: "connected",
    configRevision: "r1",
    immediateSave: null,
    patch: { auto_approve_dangerous: true } as any,
    confirmationPhrase: "ALLOW",
    dispatch: (a) => actions.push(a),
    onNotice: (n) => notices.push(n),
    makeId: () => "settings-save:ok",
    getLastError: () => undefined,
    sendMessage: (msg, cb) => {
      sent.push(msg)
      cb({ ok: true })
    },
  })
  assert.equal(idOk, "settings-save:ok")
  assert.equal(sent[0].confirmation_phrase, "ALLOW")
  assert.equal(actions[0].type, "BEGIN_IMMEDIATE_SAVE")
  assert.equal(actions[1].type, "IMMEDIATE_SAVE_ACCEPTED")

  // Connected + transport error -> SETTINGS_SAVE_UNKNOWN
  const idErr = submitImmediateConfigSave({
    connectionState: "connected",
    configRevision: "r1",
    immediateSave: null,
    patch: { auto_approve_dangerous: false } as any,
    dispatch: (a) => actions.push(a),
    onNotice: (n) => notices.push(n),
    makeId: () => "settings-save:err",
    getLastError: () => undefined,
    sendMessage: (_msg, cb) => cb({ ok: false, error: "ws down" }),
  })
  assert.equal(idErr, "settings-save:err")
  assert.equal(actions[actions.length - 1].type, "SETTINGS_SAVE_UNKNOWN")
  assert.equal(actions[actions.length - 1].error, "ws down")
})

test("Batch 079 (G-030/G-031): scheduleSaveWatchdog fires timeout and supports cleanup", () => {
  let scheduledFn: (() => void) | null = null
  let scheduledMs = 0
  let cleared = false
  let fired = 0
  const cancel = scheduleSaveWatchdog(
    () => { fired++ },
    SETTINGS_SAVE_TIMEOUT_MS,
    {
      setTimeout: (fn, ms) => {
        scheduledFn = fn
        scheduledMs = ms
        return 42
      },
      clearTimeout: (handle) => {
        if (handle === 42) cleared = true
      },
    },
  )
  assert.equal(scheduledMs, 15000)
  assert.ok(scheduledFn)
  scheduledFn!()
  assert.equal(fired, 1)
  cancel()
  assert.equal(cleared, true)
})

function validateSettingsSaveGuards(slideoutSrc: string, codingSrc: string, configHandlerSrc: string): string[] {
  const errs: string[] = []
  if (!slideoutSrc.includes("submitImmediateConfigSave(")) {
    errs.push("SettingsSlideout.tsx must delegate immediate saves to submitImmediateConfigSave")
  }
  if (!codingSrc.includes("submitImmediateConfigSave(")) {
    errs.push("CodingAgentPanel.tsx must delegate immediate saves to submitImmediateConfigSave")
  }
  if (slideoutSrc.includes('type: "BEGIN_IMMEDIATE_SAVE"')) {
    errs.push("SettingsSlideout.tsx must not inline BEGIN_IMMEDIATE_SAVE dispatch")
  }
  if (codingSrc.includes('type: "BEGIN_IMMEDIATE_SAVE"')) {
    errs.push("CodingAgentPanel.tsx must not inline BEGIN_IMMEDIATE_SAVE dispatch")
  }
  const pendingIdx = slideoutSrc.indexOf("const pendingSettingsSaveId =")
  const pendingSlice = pendingIdx >= 0 ? slideoutSrc.slice(pendingIdx, pendingIdx + 600) : ""
  if (!pendingSlice.includes("scheduleSaveWatchdog(") || !pendingSlice.includes('type: "SETTINGS_SAVE_UNKNOWN"')) {
    errs.push("SettingsSlideout.tsx must wire pendingSettingsSaveId to scheduleSaveWatchdog + SETTINGS_SAVE_UNKNOWN")
  }
  const immediateIdx = slideoutSrc.indexOf("const inFlightImmediateSaveId =")
  const immediateSlice = immediateIdx >= 0 ? slideoutSrc.slice(immediateIdx, immediateIdx + 450) : ""
  if (!immediateSlice.includes("scheduleSaveWatchdog(") || !immediateSlice.includes('type: "SETTINGS_SAVE_UNKNOWN"')) {
    errs.push("SettingsSlideout.tsx must wire inFlightImmediateSaveId to scheduleSaveWatchdog + SETTINGS_SAVE_UNKNOWN")
  }
  // Check voice receipt mismatch paths clear pending refs + state
  const mismatchMatches = slideoutSrc.match(/VOICE_SAVE_RECEIPT_MISMATCH/g) || []
  if (mismatchMatches.length < 3) {
    errs.push("Expected 3 VOICE_SAVE_RECEIPT_MISMATCH branches in SettingsSlideout.tsx")
  }
  const engineBlock = slideoutSrc.slice(slideoutSrc.indexOf("const pendingEngine = engineSaveRef.current"), slideoutSrc.indexOf("const prefs = voicePrefsRef.current"))
  const engineMismatchIdx = engineBlock.indexOf("VOICE_SAVE_RECEIPT_MISMATCH")
  if (engineMismatchIdx < 0 || !engineBlock.slice(Math.max(0, engineMismatchIdx - 140), engineMismatchIdx).includes("setEnginePending(false)")) {
    errs.push("engineSaveRef mismatch branch must clear setEnginePending(false)")
  }
  const prefsBlock = slideoutSrc.slice(slideoutSrc.indexOf("const prefs = voicePrefsRef.current"), slideoutSrc.indexOf("const pending = externalSaveRef.current"))
  const prefsMismatchIdx = prefsBlock.indexOf("VOICE_SAVE_RECEIPT_MISMATCH")
  if (prefsMismatchIdx < 0 || !prefsBlock.slice(Math.max(0, prefsMismatchIdx - 140), prefsMismatchIdx).includes("setVoicePrefsPending(false)")) {
    errs.push("voicePrefsRef mismatch branch must clear setVoicePrefsPending(false)")
  }
  const extBlock = slideoutSrc.slice(slideoutSrc.indexOf("const pending = externalSaveRef.current"), slideoutSrc.indexOf("chrome.runtime.onMessage.addListener"))
  const extMismatchIdx = extBlock.indexOf("VOICE_SAVE_RECEIPT_MISMATCH")
  if (extMismatchIdx < 0 || !extBlock.slice(Math.max(0, extMismatchIdx - 140), extMismatchIdx).includes("setExternalPending(false)")) {
    errs.push("externalSaveRef mismatch branch must clear setExternalPending(false)")
  }
  const auxAssigns = configHandlerSrc.match(/normalized\.llm\.auxiliary_reasoning_effort\s*=/g) || []
  if (auxAssigns.length !== 1) {
    errs.push(`config.ts must assign normalized.llm.auxiliary_reasoning_effort exactly once (found ${auxAssigns.length})`)
  }
  return errs
}

test("Batch 079 Architecture Guard + Deletion Test negative checks", () => {
  const slideoutSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/components/SettingsSlideout.tsx"), "utf8")
  const codingSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/components/CodingAgentPanel.tsx"), "utf8")
  const configSrc = fs.readFileSync(repoPath("companion/src/message-router/handlers/config.ts"), "utf8")

  assert.deepEqual(validateSettingsSaveGuards(slideoutSrc, codingSrc, configSrc), [])

  // Negative 1: dropping inFlightImmediateSaveId watchdog is caught
  const noImmediateWatchdog = slideoutSrc.replace(/inFlightImmediateSaveId/g, "removedVar")
  assert.ok(validateSettingsSaveGuards(noImmediateWatchdog, codingSrc, configSrc).length > 0)

  // Negative 2: inlining BEGIN_IMMEDIATE_SAVE in CodingAgentPanel is caught
  const inlineCoding = codingSrc + '\ndispatch({ type: "BEGIN_IMMEDIATE_SAVE" })'
  assert.ok(validateSettingsSaveGuards(slideoutSrc, inlineCoding, configSrc).length > 0)

  // Negative 3: duplicating auxiliary_reasoning_effort in config.ts is caught
  const dupConfig = configSrc.replace(
    "normalized.llm.auxiliary_reasoning_effort = cfg.auxiliary_reasoning_effort",
    "normalized.llm.auxiliary_reasoning_effort = cfg.auxiliary_reasoning_effort\nnormalized.llm.auxiliary_reasoning_effort = cfg.auxiliary_reasoning_effort",
  )
  assert.ok(validateSettingsSaveGuards(slideoutSrc, codingSrc, dupConfig).length > 0)
})
