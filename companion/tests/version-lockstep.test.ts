// Thin compatibility wrapper for the shared version implementation. The
// manifest, checker and synchronizer live in scripts/version-lockstep.mjs;
// this file intentionally contains no second list of release anchors.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"

function repositoryRoot(): string {
  for (const candidate of [
    path.join(__dirname, "..", "..", ".."),
    path.join(__dirname, "..", ".."),
  ]) {
    if (fs.existsSync(path.join(candidate, "scripts", "version-manifest.json"))) return candidate
  }
  throw new Error("cannot locate repository root")
}

const REPO = repositoryRoot()
const MANIFEST = JSON.parse(
  fs.readFileSync(path.join(REPO, "scripts", "version-manifest.json"), "utf8"),
) as {
  sourceOfTruth: string
  files: Array<{ path: string; json?: string[][]; text?: Array<{ replacement: string }> }>
}

function runVersionEntry(root: string, args: string[]) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "version-lockstep.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
  })
}

function makeRealCopy(t: { after: (callback: () => void) => void }): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-version-lockstep-")))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const files = new Set([
    "scripts/version-manifest.json",
    "scripts/version-lockstep.mjs",
    ...MANIFEST.files.map(entry => entry.path),
  ])
  for (const relative of files) {
    const destination = path.join(root, relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(path.join(REPO, relative), destination)
  }
  return root
}

function sections(text: string, heading: RegExp): Map<string, string> {
  const flags = heading.flags.includes("g") ? heading.flags : `${heading.flags}g`
  const matches = [...text.matchAll(new RegExp(heading.source, flags))]
  const result = new Map<string, string>()
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]
    const start = match.index
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length
    result.set(match[0].replace(/\r$/, ""), text.slice(start, end))
  }
  return result
}

function assertHistoryPreserved(before: string, after: string, heading: RegExp): void {
  const afterSections = sections(after, heading)
  for (const [title, body] of sections(before, heading)) {
    assert.equal(afterSections.get(title), body, `historical section changed: ${title}`)
  }
}

test("version lockstep compatibility wrapper delegates to the shared checker", () => {
  const result = runVersionEntry(REPO, ["--check"])
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const current = JSON.parse(fs.readFileSync(path.join(REPO, MANIFEST.sourceOfTruth), "utf8")).version as string
  assert.ok(result.stdout.includes(current))
})

test("real copy synchronizes every manifest anchor without rewriting history or JSON layout", t => {
  const root = makeRealCopy(t)
  const current = JSON.parse(fs.readFileSync(path.join(root, MANIFEST.sourceOfTruth), "utf8")).version as string
  const target = "9.9.9"
  const changelogBefore = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8")
  const statusBefore = fs.readFileSync(path.join(root, "docs", "release-status.md"), "utf8")
  const jsonBefore = new Map<string, string>()

  // Deliberately use non-default indentation and CRLF. A JSON.stringify-based
  // implementation would rewrite the whole file and fail the exact comparison.
  for (const entry of MANIFEST.files.filter(candidate => candidate.json)) {
    const file = path.join(root, entry.path)
    const text = fs.readFileSync(file, "utf8")
      .replace(/^( +)/gm, spaces => " ".repeat(spaces.length * 2))
      .replace(/\n/g, "\r\n")
    fs.writeFileSync(file, text)
    jsonBefore.set(entry.path, text)
  }

  const synced = runVersionEntry(root, ["--set", target])
  assert.equal(synced.status, 0, synced.stderr || synced.stdout)
  const checked = runVersionEntry(root, ["--check"])
  assert.equal(checked.status, 0, checked.stderr || checked.stdout)

  for (const entry of MANIFEST.files.filter(candidate => candidate.json)) {
    const file = path.join(root, entry.path)
    const after = fs.readFileSync(file, "utf8")
    const parsed = JSON.parse(after)
    for (const versionPath of entry.json ?? []) {
      let value: unknown = parsed
      for (const key of versionPath) value = (value as Record<string, unknown>)[key]
      assert.equal(value, target, `${entry.path}: ${versionPath.join(".")}`)
    }
    assert.doesNotMatch(after, /(?<!\r)\n/, `${entry.path}: CRLF was not preserved`)
    assert.equal(
      after.replaceAll(target, current),
      jsonBefore.get(entry.path),
      `${entry.path}: bytes outside version tokens changed`,
    )
  }
  for (const entry of MANIFEST.files.filter(candidate =>
    !candidate.json && candidate.path !== "CHANGELOG.md" && candidate.path !== "docs/release-status.md"
  )) {
    const after = fs.readFileSync(path.join(root, entry.path), "utf8")
    assert.ok(after.includes(target), `${entry.path}: new current version is missing`)
    assert.ok(!after.includes(current), `${entry.path}: stale current version remains outside history`)
  }

  assertHistoryPreserved(
    changelogBefore,
    fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
    /^## \[\d+\.\d+\.\d+\] — \d{4}-\d{2}-\d{2}（(?:正式发布|发布准备)）\r?$/m,
  )
  assertHistoryPreserved(
    statusBefore,
    fs.readFileSync(path.join(root, "docs", "release-status.md"), "utf8"),
    /^## \d+\.\d+\.\d+ (?:正式发布|发布准备)\r?$/m,
  )
  assert.match(changelogBefore, /^## \[1\.13\.2\]/m, "fixture must contain the 1.13.2 history guard")

  // The README is copied into packages by both Windows packaging paths. Break
  // each shipped version anchor independently so none can hide behind another.
  const readmePath = "companion/README.txt"
  const readmeFile = path.join(root, readmePath)
  const syncedReadme = fs.readFileSync(readmeFile, "utf8")
  for (const [label, currentAnchor, staleAnchor] of [
    ["title", `CMspark Browser Agent v${target}`, "CMspark Browser Agent v9.9.8"],
    ["Setup filename", `CMspark-Setup-v${target}.exe`, "CMspark-Setup-v9.9.8.exe"],
    ["Windows zip filename", `cmspark-v${target}-windows-x64.zip`, "cmspark-v9.9.8-windows-x64.zip"],
  ] as const) {
    assert.ok(syncedReadme.includes(currentAnchor), `synchronized README ${label} is missing`)
    fs.writeFileSync(readmeFile, syncedReadme.replace(currentAnchor, staleAnchor))
    const rejectedReadme = runVersionEntry(root, ["--check"])
    assert.notEqual(rejectedReadme.status, 0, `stale README ${label} must produce a nonzero exit`)
    assert.match(rejectedReadme.stderr, /companion\/README\.txt/)
    assert.match(rejectedReadme.stderr, /9\.9\.9/)
  }
  fs.writeFileSync(readmeFile, syncedReadme)

  // Mutation / negative evidence: one stale MCP anchor must fail closed and
  // name its file, even though every other anchor remains synchronized.
  const brokenPath = "companion/src/outbound-mcp/stdio-server.ts"
  const brokenFile = path.join(root, brokenPath)
  const healthy = fs.readFileSync(brokenFile, "utf8")
  fs.writeFileSync(brokenFile, healthy.replace(`version: "${target}"`, 'version: "9.9.8"'))
  const rejected = runVersionEntry(root, ["--check"])
  assert.notEqual(rejected.status, 0, "a stale anchor must produce a nonzero exit")
  assert.match(rejected.stderr, /companion\/src\/outbound-mcp\/stdio-server\.ts/)
  assert.match(rejected.stderr, /9\.9\.9/)

  // Deletion Test: removing the shared manifest cannot turn the gate into a
  // vacuous pass. Keeping it also avoids a second file inventory in this test.
  fs.rmSync(path.join(root, "scripts", "version-manifest.json"))
  const deleted = runVersionEntry(root, ["--check"])
  assert.notEqual(deleted.status, 0, "deleting the shared manifest must fail closed")
  assert.match(deleted.stderr, /version-manifest\.json/)
})

test("resetting to an existing formal release preserves legacy status bytes", t => {
  const root = makeRealCopy(t)
  const target = "1.8.0"
  const statusFile = path.join(root, "docs", "release-status.md")
  const before = fs.readFileSync(statusFile)
  // GitHub Windows checkouts use CRLF. Match the fixture's actual newline so
  // the legacy-heading assertion tests release preservation, not host EOL.
  const eol = before.includes(Buffer.from("\r\n")) ? "\r\n" : "\n"
  const legacyHeading = Buffer.from(`## ${target}${eol}`)
  const beforeStart = before.indexOf(legacyHeading)
  assert.notEqual(beforeStart, -1, "real release-status fixture must contain the bare 1.8.0 heading")

  const synced = runVersionEntry(root, ["--set", target])
  assert.equal(synced.status, 0, synced.stderr || synced.stdout)
  const after = fs.readFileSync(statusFile)
  const afterStart = after.indexOf(legacyHeading)
  assert.notEqual(afterStart, -1, "the legacy heading must not gain a release-stage suffix")
  assert.deepEqual(
    after.subarray(afterStart),
    before.subarray(beforeStart),
    "the selected legacy section and every older byte must remain unchanged",
  )
  assert.equal(after.includes(Buffer.from(`## ${target} 正式发布`)), false)
  assert.ok(after.includes(Buffer.from(`源码版本 **${target}（已于 2026-11-24 正式发布）**`)))
  assert.equal(runVersionEntry(root, ["--check"]).status, 0)
})

test("existing formal release metadata drives every source status projection", t => {
  const root = makeRealCopy(t)
  const current = JSON.parse(fs.readFileSync(path.join(root, MANIFEST.sourceOfTruth), "utf8")).version as string
  const target = "9.9.9"
  const changelogFile = path.join(root, "CHANGELOG.md")
  const changelog = fs.readFileSync(changelogFile, "utf8")
  const currentHeading = changelog.split("\n").find(line => line.startsWith(`## [${current}] — `))
  assert.ok(currentHeading)
  const formalHeading = currentHeading.replace(`[${current}]`, `[${target}]`).replace("发布准备", "正式发布")
  fs.writeFileSync(changelogFile, changelog.replace(currentHeading, `${formalHeading}\n\n${currentHeading}`))

  const synced = runVersionEntry(root, [target])
  assert.equal(synced.status, 0, synced.stderr || synced.stdout)
  const date = formalHeading.match(/(\d{4}-\d{2}-\d{2})/)?.[1]
  assert.ok(date)
  const expected = `源码版本 **${target}（已于 ${date} 正式发布）**`
  for (const entry of MANIFEST.files.filter(candidate =>
    candidate.text?.some(anchor => anchor.replacement.includes("{{sourceVersionLabel}}"))
  )) {
    assert.ok(fs.readFileSync(path.join(root, entry.path), "utf8").includes(expected), entry.path)
  }
  const claude = MANIFEST.files.find(entry => entry.text?.some(anchor => anchor.replacement.includes("{{releaseStage}}")))
  assert.ok(claude)
  assert.ok(fs.readFileSync(path.join(root, claude.path), "utf8").includes(`活切点 ${target}（正式发布）`))
  assert.equal(runVersionEntry(root, ["--check"]).status, 0)
})
