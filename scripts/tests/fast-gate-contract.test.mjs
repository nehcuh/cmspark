import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import {
  FAST_GATE070_CONSOLIDATED_STEPS,
  FAST_GATE_COMMAND,
  parseWorkflow,
  printWorkflow,
  validateFastGateContract,
} from "./fast-gate-contract.mjs"

const read = name => fs.readFileSync(new URL("../../" + name, import.meta.url), "utf8")
const sources = () => ({
  ci: read(".github/workflows/ci.yml"),
  release: read(".github/workflows/release.yml"),
  installers: read(".github/workflows/build-installers.yml"),
  fastGate: read("scripts/fast-gate.sh"),
  architecture: read("scripts/check-architecture-ci.sh"),
  makefile: read("Makefile"),
})

test("#070 real parsed YAML and scripts satisfy the shared fast-gate contract", () => {
  validateFastGateContract(sources())
})

const requiredScriptLines = {
  fastGate: [
    "set -euo pipefail",
    "node --test scripts/tests/fast-gate-contract.test.mjs",
    "bash scripts/check-architecture-ci.sh",
    "node companion/scripts/generate-client-contracts.mjs --check",
    "node companion/scripts/generate-meeting-capture.mjs --check",
    "node companion/scripts/generate-meeting-mp4.mjs --check",
    "npm --prefix chrome-extension run check:ui-hygiene",
    "npm --prefix companion audit --omit=dev --audit-level=high",
    "npm --prefix chrome-extension audit --omit=dev",
  ],
  architecture: [
    "set -euo pipefail",
    "node scripts/version-lockstep.mjs --check",
    "node --test scripts/tests/architecture-dependencies.test.mjs",
    "node scripts/architecture-dependencies.mjs",
  ],
}
for (const [key, commands] of Object.entries(requiredScriptLines)) {
  for (const command of commands) {
    test(`#070 Deletion Test rejects script without: ${command}`, () => {
      const actual = sources()
      validateFastGateContract(actual)
      const mutated = actual[key].replace(command + "\n", "")
      assert.notEqual(mutated, actual[key], "negative fixture must really delete the required command")
      assert.throws(() => validateFastGateContract({ ...actual, [key]: mutated }), { code: "ERR_ASSERTION" })
    })
  }
}

const workflowCases = [
  ["ci", "build", "main CI"],
  ["release", "preflight", "Release preflight"],
  ["installers", "preflight", "installers preflight"],
  ["installers", "chrome-extension", "standalone Chrome ZIP"],
]
for (const [key, jobName, label] of workflowCases) {
  test(`#070 Deletion Test rejects ${label} without the shared entry`, () => {
    const actual = sources()
    validateFastGateContract(actual)
    const workflow = parseWorkflow(actual[key])
    workflow.jobs[jobName].steps = workflow.jobs[jobName].steps.filter(step => step.run !== FAST_GATE_COMMAND)
    assert.throws(() => validateFastGateContract({ ...actual, [key]: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
  })
  test(`#070 Deletion Test rejects ${label} without Companion install ORT control`, () => {
    const actual = sources()
    validateFastGateContract(actual)
    const workflow = parseWorkflow(actual[key])
    const gate = workflow.jobs[jobName].steps.findIndex(step => step.run === FAST_GATE_COMMAND)
    const install = workflow.jobs[jobName].steps.slice(0, gate).find(step => step.run?.includes("cd companion && npm ci"))
    assert.ok(install)
    delete install.env.ONNXRUNTIME_NODE_INSTALL
    assert.throws(() => validateFastGateContract({ ...actual, [key]: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
  })
  for (const dependency of ["companion", "extension"]) {
    test(`#070 Deletion Test rejects ${label} without ${dependency} locked install`, () => {
      const actual = sources()
      validateFastGateContract(actual)
      const workflow = parseWorkflow(actual[key])
      const gate = workflow.jobs[jobName].steps.findIndex(step => step.run === FAST_GATE_COMMAND)
      const matches = run => dependency === "companion"
        ? run.includes("cd companion && npm ci")
        : /cd (?:\.\.\/)?chrome-extension && npm ci/.test(run)
      const install = workflow.jobs[jobName].steps.slice(0, gate).find(step => matches(step.run ?? ""))
      assert.ok(install, "negative fixture must locate the real locked install")
      const before = install.run.split("\n")
      const after = before.filter(line => !matches(line))
      assert.equal(after.length, before.length - 1, "negative fixture must delete exactly one dependency command")
      install.run = after.join("\n")
      assert.throws(() => validateFastGateContract({ ...actual, [key]: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
    })
  }
}

test("#070 Deletion Test rejects a desktop matrix detached from preflight", () => {
  const actual = sources()
  validateFastGateContract(actual)
  const workflow = parseWorkflow(actual.installers)
  delete workflow.jobs.desktop.needs
  assert.throws(() => validateFastGateContract({ ...actual, installers: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
})

test("#070 Deletion Test rejects repeating fast-gate in every desktop matrix leg", () => {
  const actual = sources()
  validateFastGateContract(actual)
  const workflow = parseWorkflow(actual.installers)
  workflow.jobs.desktop.steps.push({ name: "duplicate matrix gate", run: FAST_GATE_COMMAND })
  assert.throws(() => validateFastGateContract({ ...actual, installers: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
})

for (const [label, command] of [
  ["full extension tests", "cd chrome-extension && npm test"],
  ["production extension build", "cd chrome-extension && npm run build"],
  ["extension packaging", "bash scripts/package-chrome-extension.sh"],
]) {
  test(`#070 Deletion Test rejects standalone Chrome ZIP without ${label}`, () => {
    const actual = sources()
    validateFastGateContract(actual)
    const workflow = parseWorkflow(actual.installers)
    workflow.jobs["chrome-extension"].steps = workflow.jobs["chrome-extension"].steps.filter(step => step.run !== command)
    assert.throws(() => validateFastGateContract({ ...actual, installers: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
  })
}

test("#070 Deletion Test rejects restoring a duplicate legacy gate", () => {
  const actual = sources()
  validateFastGateContract(actual)
  const workflow = parseWorkflow(actual.ci)
  workflow.jobs.build.steps.push({ name: FAST_GATE070_CONSOLIDATED_STEPS[0], run: "bash scripts/check-architecture-ci.sh" })
  assert.throws(() => validateFastGateContract({ ...actual, ci: printWorkflow(workflow) }), { code: "ERR_ASSERTION" })
})

const makeCommands = [
  "@bash scripts/fast-gate.sh",
  "@cd chrome-extension && npm test",
  "@cd chrome-extension && npm run build",
  "@bash scripts/package-chrome-extension.sh",
  "$(COMPANION_STAMP) ",
  "$(EXTENSION_STAMP)",
]
for (const required of makeCommands) {
  test(`#070 Deletion Test rejects Makefile package target without ${required.trim()}`, () => {
    const actual = sources()
    validateFastGateContract(actual)
    const target = "package-chrome-extension: $(COMPANION_STAMP) $(EXTENSION_STAMP)"
    const makefile = required.startsWith("$(")
      ? actual.makefile.replace(target, target.replace(required, ""))
      : actual.makefile.replace(required, "")
    assert.notEqual(makefile, actual.makefile)
    if (required.startsWith("$(")) assert.ok(!makefile.includes(target), "negative fixture must delete the target dependency")
    assert.throws(() => validateFastGateContract({ ...actual, makefile }), { code: "ERR_ASSERTION" })
  })
}
