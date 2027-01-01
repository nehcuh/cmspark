import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const source = readFileSync(new URL('../create-dmg.sh', import.meta.url), 'utf8')
const block = source.slice(source.indexOf('# Reuse the fully signed'), source.indexOf('# --- Step 4: Create DMG ---'))

test('compact archives use the existing verified native stage and signing flow', () => {
  const pack = readFileSync(new URL('../package.sh', import.meta.url), 'utf8')
  assert.match(pack, /release-guard\.sh[\s\S]+verify-macos-architecture\.sh[\s\S]+create-dmg\.sh" --compact[\s\S]+# --- Step 8: Zip/)
  assert.match(source, /codesign --force --deep[\s\S]+signed tray differs from staging[\s\S]+# Reuse the fully signed/)
  assert.match(block, /BYTES > 100000000/)
  assert.match(block, /-xJf[\s\S]+codesign --verify[\s\S]+diff -qr --no-dereference[\s\S]+mv -f/)
})

// Use the actual local archiver, extraction and validation block. Only the signing
// command is a fixture here. The full packaging command checks real signatures.
test('compact extraction refuses a broken link, failed verification or excess bytes before replacement', {skip: process.platform !== 'darwin'}, t => {
  const root = mkdtempSync(join(tmpdir(), 'archive with spaces-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, 'dist-package')
  const stage = join(out, 'stage')
  const app = join(stage, 'CMspark.app')
  const files = join(app, 'Contents/Resources')
  mkdirSync(files, { recursive: true })
  mkdirSync(join(app, 'Contents/MacOS'))
  writeFileSync(join(app, 'Contents/MacOS/CMspark'), 'host', { mode: 0o755 })
  writeFileSync(join(files, 'node'), 'runtime', { mode: 0o755 })
  const link = join(files, 'cmspark-host')
  symlinkSync('../MacOS/CMspark', link)
  const archive = join(out, 'test.app.tar.xz')
  const run = (code = block, sign = 'return 0') => spawnSync('/bin/bash', ['-c',
    'set -euo pipefail\ncodesign() { ' + sign + '; }\n' + code, 'test', '--compact'], {
    encoding: 'utf8', env: { ...process.env, ROOT_DIR: root, DMG_DIR: stage, APP_BUNDLE: app, DMG_NAME: 'test.dmg' },
  })
  const ok = run()
  assert.equal(ok.status, 0, ok.stderr)
  assert.ok(readFileSync(archive).length > 0)
  writeFileSync(archive, 'last good')
  assert.notEqual(run(block, 'return 1').status, 0)
  assert.notEqual(run(block, 'printf damaged > "$RESTORED/Contents/Resources/node"').status, 0)
  assert.match(run(block.replace('100000000', '1')).stderr, /exceeds 100 MB/)
  rmSync(link)
  symlinkSync('node', link)
  assert.notEqual(run().status, 0)
  assert.equal(readFileSync(archive, 'utf8'), 'last good')
  assert.deepEqual(readdirSync(out).sort(), ['stage', 'test.app.tar.xz'])
})
