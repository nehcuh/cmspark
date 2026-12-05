import assert from "node:assert/strict"
import { createRequire } from "node:module"

const yaml = createRequire(new URL("../../companion/package.json", import.meta.url))("js-yaml")

export const FAST_GATE_STEP_NAME = "Fast gate (version, generated outputs, architecture, UI, audits)"
export const FAST_GATE_COMMAND = "bash scripts/fast-gate.sh"
export const FAST_GATE070_CONSOLIDATED_STEPS = Object.freeze([
  "Check runtime module boundaries",
  "Supply-chain audit — companion (gating, high+)",
  "Supply-chain audit — companion (high+)",
  "Sidepanel visual-hygiene gate (#321 PR-1)",
  "Supply-chain audit — chrome-extension PRODUCTION deps (gating)",
])

const FAST_GATE_STEP = Object.freeze({
  name: FAST_GATE_STEP_NAME,
  shell: "bash",
  run: FAST_GATE_COMMAND,
})
const FAST_GATE_LINES = [
  "set -euo pipefail",
  "node --test scripts/tests/fast-gate-contract.test.mjs",
  "bash scripts/check-architecture-ci.sh",
  "node companion/scripts/generate-client-contracts.mjs --check",
  "node companion/scripts/generate-meeting-capture.mjs --check",
  "node companion/scripts/generate-meeting-mp4.mjs --check",
  "npm --prefix chrome-extension run check:ui-hygiene",
  "npm --prefix companion audit --omit=dev --audit-level=high",
  "npm --prefix chrome-extension audit --omit=dev",
]
const ARCHITECTURE_LINES = [
  "set -euo pipefail",
  "node scripts/version-lockstep.mjs --check",
  "node --test scripts/tests/architecture-dependencies.test.mjs",
  "node scripts/architecture-dependencies.mjs",
]
const MAKE_COMMANDS = [
  "@bash scripts/fast-gate.sh",
  "@cd chrome-extension && npm test",
  "@cd chrome-extension && npm run build",
  "@bash scripts/package-chrome-extension.sh",
]

const lines = source => source.replaceAll("\r\n", "\n").split("\n").map(line => line.trim()).filter(Boolean)

function requireLines(source, required, label) {
  const actual = lines(source)
  let previous = -1
  for (const command of required) {
    const indexes = actual.flatMap((line, index) => line === command ? [index] : [])
    assert.equal(indexes.length, 1, `${label}: required command must occur exactly once: ${command}`)
    assert.ok(indexes[0] > previous, `${label}: required command is out of order: ${command}`)
    previous = indexes[0]
  }
}

function job(workflow, file, name) {
  const selected = workflow.jobs?.[name]
  assert.ok(selected, `${file}: missing job ${name}`)
  assert.ok(Array.isArray(selected.steps), `${file}: ${name} must have steps`)
  return selected
}

function requireEntry(workflow, file, name) {
  const selected = job(workflow, file, name)
  const gates = selected.steps.filter(step => step.run === FAST_GATE_COMMAND)
  assert.equal(gates.length, 1, `${file}: ${name} must invoke the shared fast-gate exactly once`)
  assert.deepEqual(gates[0], FAST_GATE_STEP, `${file}: ${name} fast-gate must be unconditional and fail-closed`)
  const gateIndex = selected.steps.indexOf(gates[0])
  const before = selected.steps.slice(0, gateIndex)
  const companionInstalls = before.filter(step => step.run?.includes("cd companion && npm ci"))
  const extensionInstalls = before.filter(step => /cd (?:\.\.\/)?chrome-extension && npm ci/.test(step.run ?? ""))
  assert.equal(companionInstalls.length, 1, `${file}: ${name} needs locked Companion dependencies before fast-gate`)
  assert.equal(extensionInstalls.length, 1, `${file}: ${name} needs locked extension dependencies before fast-gate`)
  assert.equal(companionInstalls[0].env?.ONNXRUNTIME_NODE_INSTALL, "skip", `${file}: ${name} must skip optional ORT downloads`)
  assert.ok(!FAST_GATE070_CONSOLIDATED_STEPS.some(stepName => selected.steps.some(step => step.name === stepName)),
    `${file}: ${name} retains a duplicate gate outside the shared entry`)
  return { selected, gateIndex }
}

function requireMakefile(makefile) {
  const match = /^package-chrome-extension:[ \t]*([^\n]*)\n((?:\t[^\n]*(?:\n|$))*)/m.exec(makefile.replaceAll("\r\n", "\n"))
  assert.ok(match, "Makefile: missing package-chrome-extension target")
  assert.equal(match[1].trim(), "$(COMPANION_STAMP) $(EXTENSION_STAMP)", "Makefile: package target needs both install stamps")
  assert.deepEqual(match[2].trimEnd().split("\n").map(line => line.trim()), MAKE_COMMANDS,
    "Makefile: standalone packaging must run fast-gate, full tests and production build before packaging")
}

export function validateFastGateContract(sources) {
  requireLines(sources.fastGate, FAST_GATE_LINES, "scripts/fast-gate.sh")
  requireLines(sources.architecture, ARCHITECTURE_LINES, "scripts/check-architecture-ci.sh")
  assert.doesNotMatch(sources.fastGate, /\bnpm(?:\s+--prefix\s+\S+)?\s+(?:test|run\s+build)\b/,
    "fast-gate must not duplicate a full test suite or production build")
  assert.doesNotMatch(sources.fastGate, /\|\|\s*(?:true|:)\b/, "fast-gate must not waive failures")

  const ci = yaml.load(sources.ci)
  const release = yaml.load(sources.release)
  const installers = yaml.load(sources.installers)
  requireEntry(ci, "ci.yml", "build")
  requireEntry(release, "release.yml", "preflight")
  requireEntry(installers, "build-installers.yml", "preflight")
  const chrome = requireEntry(installers, "build-installers.yml", "chrome-extension")

  const desktop = job(installers, "build-installers.yml", "desktop")
  assert.equal(desktop.needs, "preflight", "build-installers.yml: desktop matrix must depend on the independent preflight")
  assert.equal(desktop.steps.filter(step => step.run === FAST_GATE_COMMAND).length, 0,
    "build-installers.yml: fast-gate must not repeat for every desktop matrix platform")

  const testIndex = chrome.selected.steps.findIndex(step => step.run === "cd chrome-extension && npm test")
  const buildIndex = chrome.selected.steps.findIndex(step => step.run === "cd chrome-extension && npm run build")
  const packageIndex = chrome.selected.steps.findIndex(step => step.run === "bash scripts/package-chrome-extension.sh")
  const uploadIndex = chrome.selected.steps.findIndex(step => step.uses === "actions/upload-artifact@v4")
  assert.ok(testIndex > chrome.gateIndex, "standalone Chrome ZIP must run the complete npm test after fast-gate")
  assert.ok(buildIndex > testIndex, "standalone Chrome ZIP must run the production build after its full tests")
  assert.ok(packageIndex > buildIndex && uploadIndex > packageIndex,
    "standalone Chrome ZIP packaging/upload must remain after the production build")
  assert.deepEqual(chrome.selected.steps[uploadIndex].with, {
    name: "cmspark-chrome-extension",
    path: "dist-package/chrome-extension/*",
    "if-no-files-found": "error",
  }, "standalone Chrome ZIP artifact contract must not change")

  requireMakefile(sources.makefile)
  return { ci, release, installers }
}

export const printWorkflow = workflow => yaml.dump(workflow, { lineWidth: -1, noRefs: true })
export const parseWorkflow = source => yaml.load(source)
