import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import {
  activityVisionRecipientId,
  modelRecipient,
  modelRouteIdentity,
  sortedExtraHeaderEntries,
} from "../src/llm/recipient"
import {
  isMainModelVisionReuseAllowed,
  resolveVisionForPurpose,
} from "../src/llm/vision-config"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 083: recipient fingerprints use deterministic code-unit header ordering", () => {
  const base = {
    base_url: "https://api.example/v1",
    api_key: "sk-123",
    model_name: "gpt-4o",
    protocol: "openai" as const,
    temperature: 0.3,
    context_window: 128000,
  }
  const m1 = { ...base, extra_headers: { "X-B": "2", "x-a": "1", "X-A": "0" } }
  const m2 = { ...base, extra_headers: { "X-A": "0", "X-B": "2", "x-a": "1" } }
  assert.deepEqual(sortedExtraHeaderEntries(m1.extra_headers), sortedExtraHeaderEntries(m2.extra_headers))
  assert.equal(modelRecipient("ocr", m1), modelRecipient("ocr", m2))
  assert.equal(modelRouteIdentity(m1), modelRouteIdentity(m2))
  assert.equal(
    activityVisionRecipientId("vision", { enabled: true, base_url: base.base_url, api_key: base.api_key, model_name: base.model_name } as any, m1),
    activityVisionRecipientId("vision", { enabled: true, base_url: base.base_url, api_key: base.api_key, model_name: base.model_name } as any, m2),
  )
})

test("Batch 083: resolveVisionForPurpose covers analyze, document_images, and desktop_main_vision", () => {
  const llm = {
    base_url: "https://api.openai.com/v1",
    api_key: "sk-123",
    model_name: "gpt-4o",
    native_vision: "on" as const,
    temperature: 0.3,
    context_window: 128000,
  }
  const visionOn = { enabled: true, reuse_main_model: true, base_url: "", api_key: "", model_name: "" } as any
  const visionNoReuse = { enabled: true, reuse_main_model: false, base_url: "http://local:1234/v1", api_key: "", model_name: "vl" } as any
  const visionOff = { enabled: false, reuse_main_model: true, base_url: "", api_key: "", model_name: "" } as any

  assert.equal(isMainModelVisionReuseAllowed(visionOn), true)
  assert.equal(isMainModelVisionReuseAllowed(visionNoReuse), false)
  assert.equal(isMainModelVisionReuseAllowed(visionOff), false)

  assert.equal(resolveVisionForPurpose("analyze", { llm, vision: visionOn })?.model_name, "gpt-4o")
  assert.equal(resolveVisionForPurpose("analyze", { llm, vision: visionNoReuse })?.model_name, "vl")
  assert.equal(resolveVisionForPurpose("analyze", { llm, vision: visionOff }), null)

  assert.equal(resolveVisionForPurpose("document_images", { llm, vision: visionOff })?.model_name, "gpt-4o")
  assert.equal(resolveVisionForPurpose("desktop_main_vision", { llm, vision: visionOn })?.model_name, "gpt-4o")
  assert.equal(resolveVisionForPurpose("desktop_main_vision", { llm, vision: visionNoReuse }), null)
  assert.equal(resolveVisionForPurpose("desktop_main_vision", { llm, vision: visionOn, threadVisionEnabled: false }), null)
})

function validateRecipientAndVisionConvergence(
  recipientSrc: string,
  activitySrc: string,
  desktopMaxSrc: string,
  adapterSrc: string,
): string[] {
  const errs: string[] = []
  if (recipientSrc.includes("localeCompare")) {
    errs.push("llm/recipient.ts must use deterministic code-unit header ordering, not localeCompare")
  }
  if (!activitySrc.includes("activityVisionRecipientId(")) {
    errs.push("activity/model-config.ts must delegate vision consent hashing to activityVisionRecipientId")
  }
  if (desktopMaxSrc.includes("function routeIdentity(") || !desktopMaxSrc.includes("modelRouteIdentity(")) {
    errs.push("computer/desktop-maximum.ts must use modelRouteIdentity() from llm/recipient")
  }
  if (!desktopMaxSrc.includes("isMainModelVisionReuseAllowed(")) {
    errs.push("computer/desktop-maximum.ts must use isMainModelVisionReuseAllowed()")
  }
  if (!adapterSrc.includes("isMainModelVisionReuseAllowed(")) {
    errs.push("llm/adapter.ts must use isMainModelVisionReuseAllowed()")
  }
  return errs
}

test("Batch 083 Architecture Guard + Deletion Test negative checks", () => {
  const recipientSrc = fs.readFileSync(repoPath("companion/src/llm/recipient.ts"), "utf8")
  const activitySrc = fs.readFileSync(repoPath("companion/src/activity/model-config.ts"), "utf8")
  const desktopMaxSrc = fs.readFileSync(repoPath("companion/src/computer/desktop-maximum.ts"), "utf8")
  const adapterSrc = fs.readFileSync(repoPath("companion/src/llm/adapter.ts"), "utf8")

  assert.deepEqual(validateRecipientAndVisionConvergence(recipientSrc, activitySrc, desktopMaxSrc, adapterSrc), [])

  // Negative 1: restoring localeCompare in recipient.ts fails
  assert.ok(validateRecipientAndVisionConvergence(recipientSrc + "\n// localeCompare", activitySrc, desktopMaxSrc, adapterSrc).length > 0)
  // Negative 2: restoring duplicate routeIdentity in desktop-maximum.ts fails
  assert.ok(validateRecipientAndVisionConvergence(recipientSrc, activitySrc, desktopMaxSrc + "\nfunction routeIdentity() {}", adapterSrc).length > 0)
})
