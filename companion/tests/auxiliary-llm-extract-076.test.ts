import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { classifyLlmExtractError } from "../src/llm/llm-extract"
import { assessFleetTask } from "../src/orchestrator/fleet-assessment"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("G-026: classifyLlmExtractError distinguishes aborted, 502/503/504 unavailable, 408/AbortError/ETIMEDOUT timeout, 401/403 auth, and generic error", () => {
  assert.deepEqual(classifyLlmExtractError(new Error("aborted"), { parentAborted: true }), { kind: "aborted", status: undefined })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("timed out"), { status: 504 })), { kind: "unavailable", status: 504 })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("bad gateway"), { status: 502 })), { kind: "unavailable", status: 502 })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("req timeout"), { status: 408 })), { kind: "timeout", status: 408 })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("aborted"), { name: "AbortError" })), { kind: "timeout", status: undefined })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("Request was aborted."))), { kind: "timeout", status: undefined })
  assert.deepEqual(classifyLlmExtractError(Object.assign(new Error("denied"), { status: 401 })), { kind: "auth", status: 401 })
  assert.deepEqual(classifyLlmExtractError(new Error("unknown boom")), { kind: "error", status: undefined })
})

test("G-025: assessFleetTask forwards auxiliary_reasoning_effort and timeoutMs/rejectRedirects", async () => {
  let captured: any = null
  const res = await assessFleetTask({
    provider: {
      complete: async (params: any) => {
        captured = params
        return { content: '{"suggest":false}' }
      },
    },
    task: "帮我查一下价格",
    allowedTools: ["navigate"],
    auxiliaryReasoningEffort: "none",
    timeoutMs: 9000,
  })
  assert.equal(res.status, "solo")
  assert.equal(captured.reasoning_effort, "none")
  assert.equal(captured.timeoutMs, 9000)
  assert.equal(captured.rejectRedirects, true)
})

function validateAuxiliaryLlmSoT(
  adapterSrc: string,
  skillEngineSrc: string,
  fleetContinuitySrc: string,
  fleetAssessSrc: string,
  meetingMinutesSrc: string,
  meetingAssistSrc: string,
): string[] {
  const errs: string[] = []
  const titleIdx = adapterSrc.indexOf("export async function generateThreadTitle")
  const titleBlock = titleIdx >= 0 ? adapterSrc.slice(titleIdx, titleIdx + 1800) : ""
  if (!titleBlock.includes("llmExtractWithMeta(") || titleBlock.includes("createProvider(")) {
    errs.push("generateThreadTitle must use llmExtractWithMeta, not raw createProvider().complete")
  }
  if (skillEngineSrc.includes("createProvider(") || !skillEngineSrc.includes("llmExtract(")) {
    errs.push("skill-engine llmRerank must use llmExtract, not raw createProvider().complete")
  }
  const settledIdx = fleetContinuitySrc.indexOf("export async function assessSettledFleet")
  const settledBlock = settledIdx >= 0 ? fleetContinuitySrc.slice(settledIdx, settledIdx + 1200) : ""
  if (settledBlock.includes("createProvider(") || !settledBlock.includes("llmExtract(")) {
    errs.push("assessSettledFleet must use llmExtract, not raw createProvider().complete")
  }
  if (!fleetAssessSrc.includes("auxiliaryReasoningEffort(")) {
    errs.push("assessFleetTask must apply auxiliaryReasoningEffort")
  }
  if (!meetingMinutesSrc.includes("classifyLlmExtractError(")) {
    errs.push("meeting-minutes must delegate error classification to classifyLlmExtractError")
  }
  if (!meetingAssistSrc.includes("classifyLlmExtractError(")) {
    errs.push("meeting-assist must delegate error classification to classifyLlmExtractError")
  }
  return errs
}

test("Batch 076 Architecture Guard + Deletion Test negative checks for auxiliary LLM SoT", () => {
  const adapterSrc = fs.readFileSync(repoPath("companion/src/llm/adapter.ts"), "utf8")
  const skillEngineSrc = fs.readFileSync(repoPath("companion/src/skills/skill-engine.ts"), "utf8")
  const fleetContSrc = fs.readFileSync(repoPath("companion/src/orchestrator/fleet-continuity.ts"), "utf8")
  const fleetAssessSrc = fs.readFileSync(repoPath("companion/src/orchestrator/fleet-assessment.ts"), "utf8")
  const minutesSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-minutes.ts"), "utf8")
  const assistSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-assist.ts"), "utf8")

  assert.deepEqual(validateAuxiliaryLlmSoT(adapterSrc, skillEngineSrc, fleetContSrc, fleetAssessSrc, minutesSrc, assistSrc), [])

  // Negative checks: any caller bypassing llmExtract / classifyLlmExtractError must fail
  assert.ok(validateAuxiliaryLlmSoT(adapterSrc.replace("llmExtractWithMeta(", "createProvider("), skillEngineSrc, fleetContSrc, fleetAssessSrc, minutesSrc, assistSrc).length > 0)
  assert.ok(validateAuxiliaryLlmSoT(adapterSrc, skillEngineSrc.replace("llmExtract(", "createProvider("), fleetContSrc, fleetAssessSrc, minutesSrc, assistSrc).length > 0)
  assert.ok(validateAuxiliaryLlmSoT(adapterSrc, skillEngineSrc, fleetContSrc.replace("llmExtract(", "createProvider("), fleetAssessSrc, minutesSrc, assistSrc).length > 0)
  assert.ok(validateAuxiliaryLlmSoT(adapterSrc, skillEngineSrc, fleetContSrc, fleetAssessSrc.replace("auxiliaryReasoningEffort(", "rawEffort("), minutesSrc, assistSrc).length > 0)
  assert.ok(validateAuxiliaryLlmSoT(adapterSrc, skillEngineSrc, fleetContSrc, fleetAssessSrc, minutesSrc, assistSrc.replace("classifyLlmExtractError(", "inlineErr(")).length > 0)
})
