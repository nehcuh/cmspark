#!/usr/bin/env node
/**
 * Recursive extension test runner (parity with companion/scripts/run-tests.mjs).
 * Discovers all `.test.js` files under `.test-dist/tests/` recursively so nested
 * test subdirectories are never silently skipped by a single-level shell glob.
 */
import { readdirSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const TESTS_DIR = join(EXT_ROOT, ".test-dist", "tests")

function collectTestFiles(dir) {
  const found = []
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) found.push(...collectTestFiles(full))
    else if (entry.endsWith(".test.js")) found.push(full)
  }
  return found
}

const requested = process.argv.slice(2)
const files = requested.length > 0 ? requested : collectTestFiles(TESTS_DIR)
if (files.length === 0) {
  console.error(`[extension run-tests] No compiled test files found under ${TESTS_DIR}`)
  process.exit(1)
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  cwd: EXT_ROOT,
  stdio: "inherit",
})
process.exit(result.status ?? 1)
