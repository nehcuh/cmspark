import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const EXT_ROOT = join(__dirname, "..", "..")
const GATE_RELATIVE = "scripts/check-sidepanel-raw-colors.mjs"
const GATE_PATH = join(EXT_ROOT, GATE_RELATIVE)
const BOARD_PANEL = "src/sidepanel/components/BoardPanel.tsx"
const gateSource = readFileSync(GATE_PATH, "utf8")

function scopeFrom(source: string): string[] {
  const match = /const SCOPE = \[([\s\S]*?)\]/.exec(source)
  if (!match) assert.fail("checker must declare a SCOPE array")
  return Array.from(match[1].matchAll(/"([^"]+)"/g), (entry) => entry[1])
}

function assertBoardPanelScope(source: string): void {
  assert.ok(
    scopeFrom(source).includes(BOARD_PANEL),
    "scope contract: BoardPanel.tsx must remain in SCOPE",
  )
}

function runGate(root: string): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [join(root, GATE_RELATIVE)], {
    cwd: root,
    encoding: "utf8",
  })
}

function outputOf(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}\n${result.stderr}`
}

function assertExit(result: SpawnSyncReturns<string>, expected: 0 | 1): void {
  assert.equal(result.status, expected, `unexpected checker exit ${result.status}\n${outputOf(result)}`)
}

test("BoardPanel scope contract rejects removing its SCOPE entry", () => {
  assertBoardPanelScope(gateSource)

  const entry = `  "${BOARD_PANEL}",\n`
  const withoutBoardPanel = gateSource.replace(entry, "")
  assert.notStrictEqual(withoutBoardPanel, gateSource, "deletion fixture must remove the real scope entry")
  let contractFailure = ""
  try {
    assertBoardPanelScope(withoutBoardPanel)
  } catch (error) {
    contractFailure = String(error)
  }
  assert.match(contractFailure, /scope contract: BoardPanel\.tsx must remain in SCOPE/)
})

test("checked-in sidepanel hygiene scope exits 0", () => {
  const result = runGate(EXT_ROOT)
  assertExit(result, 0)
  assert.match(result.stdout, /counts: rawColors=0 tokenFallbacks=0 tinyFonts=0/)
})

test("BoardPanel raw color, token fallback, and 9px font each exit 1; repair exits 0", () => {
  const root = mkdtempSync(join(tmpdir(), "cmspark-sidepanel-hygiene-"))
  try {
    mkdirSync(join(root, "scripts"), { recursive: true })
    copyFileSync(GATE_PATH, join(root, GATE_RELATIVE))
    for (const file of scopeFrom(gateSource)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      copyFileSync(join(EXT_ROOT, file), join(root, file))
    }

    const boardPath = join(root, BOARD_PANEL)
    const repairedSource = readFileSync(boardPath, "utf8")
    assertExit(runGate(root), 0)

    const cases = [
      {
        label: "raw color",
        line: 'const hygieneNegative = { background: "#fff" }',
        count: "rawColors=1",
        diagnostic: /raw color in CSS context/,
      },
      {
        label: "token fallback",
        line: "const hygieneNegative = { background: tokens.bgElevated || tokens.bg }",
        count: "tokenFallbacks=1",
        diagnostic: /tokens\.x \|\| fallback anti-pattern/,
      },
      {
        label: "9px font",
        line: "const hygieneNegative = { fontSize: 9 }",
        count: "tinyFonts=1",
        diagnostic: /fontSize 9 below 10px floor/,
      },
    ]

    for (const fixture of cases) {
      writeFileSync(boardPath, `${repairedSource}\n${fixture.line}\n`)
      const violation = runGate(root)
      assertExit(violation, 1)
      assert.ok(violation.stdout.includes(fixture.count), `${fixture.label}: ${outputOf(violation)}`)
      assert.match(violation.stderr, /BoardPanel\.tsx/)
      assert.match(violation.stderr, fixture.diagnostic)

      writeFileSync(boardPath, repairedSource)
      const repaired = runGate(root)
      assertExit(repaired, 0)
      assert.match(repaired.stdout, /counts: rawColors=0 tokenFallbacks=0 tinyFonts=0/)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
