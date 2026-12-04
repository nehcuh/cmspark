import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

function validateNormConvergence(inputs: {
  armAcceptanceYml: string
  linuxArmYml: string
  extPkgJson: string
  hygieneScript: string
  claudeMd: string
  agentsMd: string
}): string[] {
  const errs: string[] = []
  for (const [name, yml] of [
    ["arm-acceptance.yml", inputs.armAcceptanceYml],
    ["linux-integration-arm.yml", inputs.linuxArmYml],
  ] as const) {
    if (yml.includes("process.version !== 'v22.")) {
      errs.push(`${name} must read expected Node version from .nvmrc instead of hardcoding process.version`)
    }
    if (!yml.includes("readFileSync('.nvmrc'")) {
      errs.push(`${name} must read .nvmrc in Verify runtime`)
    }
  }
  if (!inputs.linuxArmYml.includes("node scripts/run-tests.mjs")) {
    errs.push("linux-integration-arm.yml must run companion tests via scripts/run-tests.mjs")
  }
  if (!inputs.extPkgJson.includes("node scripts/run-tests.mjs")) {
    errs.push("chrome-extension/package.json test script must use recursive scripts/run-tests.mjs")
  }
  const scopeMatch = /const SCOPE = \[([\s\S]*?)\]/.exec(inputs.hygieneScript)
  const scopeCount = scopeMatch ? Array.from(scopeMatch[1].matchAll(/"([^"]+)"/g)).length : 0
  if (scopeCount < 50) {
    errs.push(`check-sidepanel-raw-colors.mjs SCOPE must lock all clean sidepanel files (expected >=50, found ${scopeCount})`)
  }
  for (const dead of ["InputArea", "security-token.ts", "input-validation"]) {
    if (inputs.claudeMd.includes(dead)) {
      errs.push(`CLAUDE.md references deleted/non-existent path: ${dead}`)
    }
  }
  if (!inputs.claudeMd.includes("docs/architecture-inventory.md") || !inputs.agentsMd.includes("docs/architecture-inventory.md")) {
    errs.push("Both AGENTS.md and CLAUDE.md must link to docs/architecture-inventory.md")
  }
  return errs
}

test("Batch 085: CLAUDE.md referenced key architecture paths exist on disk", () => {
  const mustExist = [
    "docs/architecture-inventory.md",
    "docs/adr/030-architecture-entropy-governance.md",
    "docs/governance/architecture-entropy-task-pool.md",
    "docs/governance/architecture-entropy-progress.md",
    "chrome-extension/src/sidepanel/components/ChatView.tsx",
    "chrome-extension/src/sidepanel/components/FocusBand.tsx",
    "chrome-extension/src/sidepanel/components/ThreadList.tsx",
    "chrome-extension/src/background/page-sanitizer.ts",
    "chrome-extension/scripts/run-tests.mjs",
    "companion/src/security/confirm-response.ts",
    "companion/src/security/companion-confirmations.ts",
  ]
  for (const rel of mustExist) {
    assert.equal(fs.existsSync(repoPath(rel)), true, `missing referenced path: ${rel}`)
  }
})

test("Batch 085 Architecture Guard + Deletion Test negative checks", () => {
  const inputs = {
    armAcceptanceYml: fs.readFileSync(repoPath(".github/workflows/arm-acceptance.yml"), "utf8"),
    linuxArmYml: fs.readFileSync(repoPath(".github/workflows/linux-integration-arm.yml"), "utf8"),
    extPkgJson: fs.readFileSync(repoPath("chrome-extension/package.json"), "utf8"),
    hygieneScript: fs.readFileSync(repoPath("chrome-extension/scripts/check-sidepanel-raw-colors.mjs"), "utf8"),
    claudeMd: fs.readFileSync(repoPath("CLAUDE.md"), "utf8"),
    agentsMd: fs.readFileSync(repoPath("AGENTS.md"), "utf8"),
  }
  assert.deepEqual(validateNormConvergence(inputs), [])

  // Negative 1: hardcoding Node version in ARM workflow fails
  assert.ok(validateNormConvergence({ ...inputs, armAcceptanceYml: inputs.armAcceptanceYml + "\nprocess.version !== 'v22.23.4'" }).length > 0)
  // Negative 2: reverting extension test runner to flat glob fails
  assert.ok(validateNormConvergence({ ...inputs, extPkgJson: inputs.extPkgJson.replace("node scripts/run-tests.mjs", "node --test .test-dist/tests/*.test.js") }).length > 0)
  // Negative 3: reintroducing dead path InputArea in CLAUDE.md fails
  assert.ok(validateNormConvergence({ ...inputs, claudeMd: inputs.claudeMd + "\nInputArea" }).length > 0)
  // Negative 4: shrinking UI hygiene SCOPE back to 7 files fails
  assert.ok(validateNormConvergence({ ...inputs, hygieneScript: 'const SCOPE = ["a","b","c"]' }).length > 0)
})
