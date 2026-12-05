import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { classifyError, ERROR_CODE_LEVELS } from "../src/security"
import { buildMcpConfirmationDenialResult } from "../src/mcp/dispatch"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("Batch 082/086: 7 composite codes resist substring downgrade and PATH_ESCAPE stays recoverable", () => {
  const compositeNonRecoverable = [
    "EMERGENCY_STOP_UNAVAILABLE",
    "OUTBOUND_CONFIRM_REQUIRED",
    "ORCHESTRATOR_GATE_ERROR",
    "SETTINGS_REQUIRED",
    "SPAWN_INTENT_FAILED",
    "SPAWN_BRIEF_FAILED",
    "SPAWN_PACK_FAILED",
  ] as const
  for (const code of compositeNonRecoverable) {
    assert.equal(ERROR_CODE_LEVELS.get(code), "non_recoverable", `${code} must be explicitly non_recoverable`)
    assert.equal(
      classifyError("nested helper not found / element_not_found / timeout", { error_code: code }),
      "non_recoverable",
      `${code} must not be downgraded to recoverable by nested diagnostic substrings`,
    )
  }
  assert.equal(ERROR_CODE_LEVELS.get("PATH_ESCAPE"), "recoverable")
  assert.equal(classifyError("PATH_ESCAPE: outside sandbox", { error_code: "PATH_ESCAPE" }), "recoverable")
})

test("Batch 082 (G-035): buildMcpConfirmationDenialResult normalizes reasons consistently", () => {
  const denied = buildMcpConfirmationDenialResult({
    label: "MCP tool demo/rm",
    decisionReason: "denied",
    forceConfirm: false,
    auditEvent: "security.mcp_critical_denied",
    auditMeta: { server: "demo", tool: "rm" },
    securityConfig: {},
    trustLevel: "manual",
  })
  assert.equal(denied.success, false)
  assert.equal(denied.error, "Security Block: MCP tool demo/rm denied by user")

  // Impossible "approved" reason on a non-approved decision normalizes to unavailable
  const fallback = buildMcpConfirmationDenialResult({
    label: "MCP meta-tool mcp_read_resource (demo)",
    decisionReason: "approved",
    forceConfirm: false,
    auditEvent: "security.mcp_meta_critical_denied",
    auditMeta: { server: "demo", tool: "mcp_read_resource" },
    securityConfig: {},
    trustLevel: "manual",
  })
  assert.equal(fallback.success, false)
  assert.match(fallback.error, /confirmation unavailable before dispatch/)
})

function validateBoardErrorConsistency(boardServiceSrc: string): string[] {
  const errs: string[] = []
  // Every BOARD_HOST_INVALID return in board/service.ts must agree with ERROR_CODE_LEVELS ("recoverable")
  assert.equal(ERROR_CODE_LEVELS.get("BOARD_HOST_INVALID"), "recoverable")
  const regex = /error_code:\s*"(BOARD_HOST_INVALID)"[\s\S]{0,80}?recoverable:\s*(true|false)/g
  let m: RegExpExecArray | null
  while ((m = regex.exec(boardServiceSrc))) {
    if (m[2] !== "true") {
      errs.push(`board/service.ts emits ${m[1]} with recoverable: ${m[2]}, contradicting ERROR_CODE_LEVELS ("recoverable")`)
    }
  }
  return errs
}

function validateMcpConfirmDenialHelper(dispatchSrc: string): string[] {
  const errs: string[] = []
  const calls = dispatchSrc.match(/buildMcpConfirmationDenialResult\(/g) || []
  if (calls.length < 2) {
    errs.push(`mcp/dispatch.ts must use buildMcpConfirmationDenialResult() in both tool & meta-tool paths (found ${calls.length})`)
  }
  const rawNormalizations = dispatchSrc.match(/decision\.reason === "approved" \? "unavailable"/g) || []
  if (rawNormalizations.length > 0) {
    errs.push("mcp/dispatch.ts must not duplicate inline decision.reason normalization outside buildMcpConfirmationDenialResult")
  }
  return errs
}

test("Batch 082 Architecture Guard + Deletion Test negative checks", () => {
  const boardSrc = fs.readFileSync(repoPath("companion/src/board/service.ts"), "utf8")
  const dispatchSrc = fs.readFileSync(repoPath("companion/src/mcp/dispatch.ts"), "utf8")

  assert.deepEqual(validateBoardErrorConsistency(boardSrc), [])
  assert.deepEqual(validateMcpConfirmDenialHelper(dispatchSrc), [])

  // Negative 1: reintroducing recoverable: false on BOARD_HOST_INVALID fails
  const badBoard = boardSrc.replace(
    'error_code: "BOARD_HOST_INVALID",\n        recoverable: true,',
    'error_code: "BOARD_HOST_INVALID",\n        recoverable: false,',
  )
  assert.ok(validateBoardErrorConsistency(badBoard).length > 0)

  // Negative 2: restoring inline reason normalization in dispatch.ts fails
  const badDispatch = dispatchSrc + '\nconst r = decision.reason === "approved" ? "unavailable" : decision.reason\n'
  assert.ok(validateMcpConfirmDenialHelper(badDispatch).length > 0)
})
