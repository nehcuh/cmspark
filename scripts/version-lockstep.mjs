#!/usr/bin/env node
// Synchronize every current release anchor from companion/package.json.
// The manifest names locations only; historical release sections are never
// rewritten and JSON is edited at string-token ranges rather than serialized.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..")
const SEMVER = /^\d+\.\d+\.\d+$/

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function readText(root, relative) {
  return fs.readFileSync(path.join(root, relative), "utf8")
}

function loadManifest(root) {
  const manifest = JSON.parse(readText(root, "scripts/version-manifest.json"))
  if (!manifest.sourceOfTruth || !Array.isArray(manifest.files)) {
    throw new Error("scripts/version-manifest.json: sourceOfTruth and files are required")
  }
  return manifest
}

function readSourceVersion(root, manifest) {
  let pkg
  try {
    pkg = JSON.parse(readText(root, manifest.sourceOfTruth))
  } catch (error) {
    throw new Error(`${manifest.sourceOfTruth}: cannot read version SoT: ${error.message}`)
  }
  if (typeof pkg.version !== "string" || !SEMVER.test(pkg.version)) {
    throw new Error(`${manifest.sourceOfTruth}: version must be numeric x.y.z`)
  }
  return pkg.version
}

function changelogEntry(changelogPath, text, version) {
  const escaped = escapeRegExp(version)
  const strict = new RegExp(
    `^## \\[${escaped}\\] — (\\d{4}-\\d{2}-\\d{2})（(正式发布|发布准备)）\\r?$`,
    "gm",
  )
  const matches = [...text.matchAll(strict)]
  if (matches.length > 1) {
    throw new Error(`${changelogPath}: current version heading occurs ${matches.length} times`)
  }
  const anyHeading = new RegExp(`^## \\[${escaped}\\][^\\r\\n]*`, "m")
  if (matches.length === 0 && anyHeading.test(text)) {
    throw new Error(`${changelogPath}: [${version}] heading must use '— YYYY-MM-DD（正式发布|发布准备）'`)
  }
  const match = matches[0]
  return {
    version,
    date: match?.[1] ?? new Date().toISOString().slice(0, 10),
    stage: match?.[2] ?? "发布准备",
    exists: Boolean(match),
  }
}

function sourceVersionLabel(metadata) {
  return metadata.stage === "正式发布"
    ? `源码版本 **${metadata.version}（已于 ${metadata.date} 正式发布）**`
    : `源码开发版本 **${metadata.version}（尚未正式发布）**`
}

function renderTemplate(template, groups, metadata) {
  return template
    .replace(/\$(\d+)/g, (_, index) => groups[Number(index) - 1] ?? "")
    .replaceAll("{{version}}", metadata.version)
    .replaceAll("{{releaseStage}}", metadata.stage)
    .replaceAll("{{sourceVersionLabel}}", sourceVersionLabel(metadata))
}

function applyTextAnchor(filePath, text, anchor, metadata) {
  const flags = anchor.flags ?? ""
  const regex = new RegExp(anchor.pattern, flags.includes("g") ? flags : `${flags}g`)
  let count = 0
  const rendered = text.replace(regex, (...args) => {
    count += 1
    return renderTemplate(anchor.replacement, args.slice(1, -2), metadata)
  })
  if (count !== 1) {
    throw new Error(`${filePath}: ${anchor.name} must match exactly once (found ${count})`)
  }
  return rendered
}

function insertBeforeFirstVersionSection(filePath, text, section, firstHeading) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n"
  const match = firstHeading.exec(text)
  if (!match || match.index === undefined) {
    throw new Error(`${filePath}: no existing version section; refusing to guess where current notes belong`)
  }
  const prefix = text.slice(0, match.index)
  const separator = prefix.endsWith(eol + eol) ? "" : prefix.endsWith(eol) ? eol : eol + eol
  return prefix + separator + section.replaceAll("\n", eol) + text.slice(match.index)
}

function ensureChangelogSection(filePath, text, metadata) {
  if (metadata.exists) return text
  if (!/^## \[Unreleased\]\r?$/m.test(text)) {
    throw new Error(`${filePath}: ## [Unreleased] is required before adding ${metadata.version}`)
  }
  const section = `## [${metadata.version}] — ${metadata.date}（${metadata.stage}）\n\n`
  return insertBeforeFirstVersionSection(filePath, text, section, /^## \[\d+\.\d+\.\d+\]/m)
}

function ensureReleaseStatusSection(filePath, text, metadata) {
  const escaped = escapeRegExp(metadata.version)
  const headings = [...text.matchAll(new RegExp(`^## ${escaped}[^\\r\\n]*`, "gm"))]
  if (headings.length > 1) {
    throw new Error(`${filePath}: current version section occurs ${headings.length} times`)
  }
  // An existing section is release history, even when it is the selected
  // version. Preserve legacy headings such as "## 1.8.0" byte-for-byte.
  if (headings.length === 1) return text
  const expected = `## ${metadata.version} ${metadata.stage}`
  return insertBeforeFirstVersionSection(
    filePath,
    text,
    `${expected}\n\n`,
    /^## \d+\.\d+\.\d+(?:[ \t][^\r\n]*)?\r?$/m,
  )
}

// JSON.parse proves validity; this small scanner then locates only the requested
// string values. It deliberately retains every byte outside those version tokens.
function jsonVersionRanges(filePath, text, requestedPaths) {
  JSON.parse(text)
  const targets = new Map(requestedPaths.map(valuePath => [JSON.stringify(valuePath), valuePath]))
  const found = new Map()

  function skipSpace(index) {
    while (/\s/.test(text[index] ?? "")) index += 1
    return index
  }

  function stringToken(index) {
    const start = index
    index += 1
    while (index < text.length) {
      if (text[index] === "\\") {
        index += 2
      } else if (text[index] === '"') {
        index += 1
        return { end: index, value: JSON.parse(text.slice(start, index)) }
      } else {
        index += 1
      }
    }
    throw new Error(`${filePath}: unterminated JSON string`)
  }

  function scanValue(index, valuePath) {
    index = skipSpace(index)
    if (text[index] === '"') return stringToken(index).end
    if (text[index] === "{") {
      index = skipSpace(index + 1)
      if (text[index] === "}") return index + 1
      while (index < text.length) {
        if (text[index] !== '"') throw new Error(`${filePath}: expected JSON object key`)
        const key = stringToken(index)
        index = skipSpace(key.end)
        if (text[index] !== ":") throw new Error(`${filePath}: expected ':' after JSON object key`)
        index = skipSpace(index + 1)
        const childPath = [...valuePath, key.value]
        const target = targets.get(JSON.stringify(childPath))
        if (target && text[index] === '"') {
          const value = stringToken(index)
          found.set(JSON.stringify(childPath), { start: index + 1, end: value.end - 1 })
        }
        index = skipSpace(scanValue(index, childPath))
        if (text[index] === "}") return index + 1
        if (text[index] !== ",") throw new Error(`${filePath}: expected ',' or '}'`)
        index = skipSpace(index + 1)
      }
    }
    if (text[index] === "[") {
      index = skipSpace(index + 1)
      if (text[index] === "]") return index + 1
      let item = 0
      while (index < text.length) {
        index = skipSpace(scanValue(index, [...valuePath, String(item)]))
        item += 1
        if (text[index] === "]") return index + 1
        if (text[index] !== ",") throw new Error(`${filePath}: expected ',' or ']'`)
        index = skipSpace(index + 1)
      }
    }
    while (index < text.length && !/[\s,\]}]/.test(text[index])) index += 1
    return index
  }

  scanValue(0, [])
  const ranges = requestedPaths.map(valuePath => {
    const key = JSON.stringify(valuePath)
    const range = found.get(key)
    if (!range) throw new Error(`${filePath}: JSON string ${key} was not found`)
    return { ...range, name: key }
  })
  return ranges
}

function applyJsonVersions(filePath, text, paths, version) {
  const ranges = jsonVersionRanges(filePath, text, paths)
  let rendered = text
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    rendered = rendered.slice(0, range.start) + version + rendered.slice(range.end)
  }
  return rendered
}

function renderEntry(entry, original, metadata) {
  let rendered = original
  if (entry.section === "changelog") {
    rendered = ensureChangelogSection(entry.path, rendered, metadata)
  } else if (entry.section === "release-status") {
    rendered = ensureReleaseStatusSection(entry.path, rendered, metadata)
  } else if (entry.section) {
    throw new Error(`${entry.path}: unknown section kind ${entry.section}`)
  }
  if (entry.json) rendered = applyJsonVersions(entry.path, rendered, entry.json, metadata.version)
  for (const anchor of entry.text ?? []) {
    rendered = applyTextAnchor(entry.path, rendered, anchor, metadata)
  }
  return rendered
}

export function synchronizeVersions({ root = DEFAULT_ROOT, version, check = false } = {}) {
  const manifest = loadManifest(root)
  const currentVersion = readSourceVersion(root, manifest)
  const targetVersion = version ?? currentVersion
  if (!SEMVER.test(targetVersion)) throw new Error("version must be numeric x.y.z")
  if (check && version) throw new Error("--check does not accept a new version")

  const originals = new Map()
  for (const entry of manifest.files) originals.set(entry.path, readText(root, entry.path))
  const changelogPath = manifest.files.find(entry => entry.section === "changelog")?.path
  if (!changelogPath) throw new Error("scripts/version-manifest.json: changelog section is required")
  const metadata = changelogEntry(changelogPath, originals.get(changelogPath), targetVersion)

  const changes = []
  const failures = []
  for (const entry of manifest.files) {
    const original = originals.get(entry.path)
    try {
      const rendered = renderEntry(entry, original, metadata)
      if (rendered !== original) changes.push({ path: entry.path, original, rendered })
    } catch (error) {
      failures.push(error.message)
    }
  }

  if (check) {
    for (const change of changes) {
      failures.push(`${change.path}: current anchor differs from ${manifest.sourceOfTruth} version ${targetVersion}`)
    }
    return { version: targetVersion, changes: [], failures }
  }
  if (failures.length === 0) {
    for (const change of changes) fs.writeFileSync(path.join(root, change.path), change.rendered, "utf8")
  }
  return { version: targetVersion, changes: changes.map(change => change.path), failures }
}

function usage() {
  console.log(`Usage:\n  node scripts/version-lockstep.mjs --check\n  node scripts/version-lockstep.mjs <x.y.z>\n  node scripts/version-lockstep.mjs --set <x.y.z>`)
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    usage()
    return 0
  }
  const check = argv.includes("--check")
  const setIndex = argv.indexOf("--set")
  const positional = argv.filter(arg => arg !== "--check")
  let version
  if (setIndex >= 0) {
    if (argv.length !== 2 || setIndex !== 0) {
      usage()
      return 2
    }
    version = argv[1]
  } else if (positional.length > 0) {
    if (positional.length !== 1) {
      usage()
      return 2
    }
    version = positional[0]
  }
  if (!check && !version) {
    usage()
    return 2
  }
  try {
    const result = synchronizeVersions({ version, check })
    if (result.failures.length > 0) {
      for (const failure of result.failures) console.error(`[version-lockstep] FAIL ${failure}`)
      return 1
    }
    if (check) {
      console.log(`[version-lockstep] OK: all current anchors match companion/package.json ${result.version}`)
    } else {
      console.log(`[version-lockstep] ${result.changes.length ? `updated ${result.changes.length} files` : "already synchronized"} at ${result.version}`)
      for (const file of result.changes) console.log(`  ${file}`)
    }
    return 0
  } catch (error) {
    console.error(`[version-lockstep] FAIL ${error.message}`)
    return 1
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SCRIPT_PATH)) {
  process.exitCode = main(process.argv.slice(2))
}
