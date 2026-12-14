import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../stage-release-installers.sh', import.meta.url))
const require = createRequire(new URL('../../companion/package.json', import.meta.url))
const Zip = require('adm-zip')
const version = require('./package.json').version
const tag = 'v' + version
const revision = 'ab12'.repeat(10)
const extension = 'CMspark-Chrome-Extension-' + tag + '.zip'
const total = 'SHA256SUMS-INSTALLERS.txt'
const setup = arch => 'CMspark-Setup-' + tag + '-windows-' + arch + '.exe'
const zip = platform => 'cmspark-' + tag + '-' + platform + '.zip'
const sum = (name, bytes) => createHash('sha256').update(bytes).digest('hex') + '  ' + name + '\n'

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'installer staging '))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const out = join(cwd, 'dist-release')
  const artifacts = join(cwd, 'artifacts')
  const chrome = join(artifacts, 'cmspark-chrome-extension')
  mkdirSync(out)
  mkdirSync(chrome, { recursive: true })
  const expected = new Map()
  const add = (dir, name, bytes) => {
    writeFileSync(join(dir, name), bytes)
    if (!expected.has(name)) expected.set(name, Buffer.from(bytes))
  }
  for (const name of [
    ...['linux-x64', 'macos-arm64', 'windows-x64'].map(zip),
    ...['arm64', 'linux-x64', 'windows-x64'].map(target => 'CMspark-Native-' + tag + '-' + target + '.zip'),
    setup('x64'), 'ffmpeg-' + revision + '.tar.gz'
  ]) add(out, name, 'original ' + name)
  const sums = [...expected].map(([name, bytes]) => sum(name, bytes)).join('')
  add(out, 'SHA256SUMS', sums)
  add(out, 'SHA256SUMS.txt', '# SBOM notes\n\n' + sums)
  for (const arch of ['arm64', 'x64']) {
    for (const system of ['macos', 'linux', 'windows']) {
      const platform = system + '-' + arch
      const dir = join(artifacts, 'cmspark-installers-' + platform)
      mkdirSync(dir)
      const names = {
        macos: ['CMspark-' + tag + '-macOS-' + arch + '.dmg'],
        windows: [setup(arch)],
        linux: ['cmspark_' + version + '-1_' + (arch === 'x64' ? 'amd64' : 'arm64') + '.deb',
          'cmspark-' + version + '-1.' + (arch === 'x64' ? 'x86_64' : 'aarch64') + '.rpm']
      }
      for (const name of [zip(platform), ...names[system]]) add(dir, name, 'matrix ' + name)
    }
  }
  writeFileSync(join(chrome, 'README.txt'), 'unpack')
  const pack = (overrides = {}, path = 'manifest.json', prefix = '') => {
    const archive = new Zip()
    const manifest = { manifest_version: 3, name: 'CMspark Browser Agent', version, ...overrides }
    if (path) archive.addFile(path, Buffer.from(prefix + JSON.stringify(manifest)))
    const bytes = path ? archive.toBuffer() : Buffer.from('corrupt')
    add(chrome, extension, bytes)
    add(chrome, extension + '.sha256', sum(extension, bytes))
  }
  pack()
  const run = (...args) => spawnSync('/bin/bash', [script, ...(args.length ? args : [tag, revision])], { cwd, encoding: 'utf8' })
  return { cwd, artifacts, chrome, out, expected, pack, run }
}

test('stages exactly 12 missing assets, preserving all originals and hashing 22 files in C order', t => {
  const { out, expected, run } = fixture(t)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const names = [...expected.keys()].sort()
  assert.equal(names.length, 22)
  assert.deepEqual(readdirSync(out).sort(), [...names, total].sort())
  for (const name of names) assert.deepEqual(readFileSync(join(out, name)), expected.get(name))
  assert.equal(readFileSync(join(out, total), 'utf8'), names.map(name => sum(name, expected.get(name))).join(''))
})

for (const [reason, change] of Object.entries({
  'invalid tag': () => ['v01.2.3', revision],
  'invalid revision': () => [tag, revision.slice(1)],
  'unlisted initial file': ({ out }) => writeFileSync(join(out, '.extra'), 'extra'),
  'modified initial payload': ({ out }) => writeFileSync(join(out, setup('x64')), 'changed'),
  'incomplete base checksums': ({ out }) => writeFileSync(join(out, 'SHA256SUMS'), sum(setup('x64'), 'original ' + setup('x64'))),
  'misleading SBOM': ({ out }) => writeFileSync(join(out, 'SHA256SUMS.txt'), '# missing hashes\n'),
  'extra installer directory': ({ artifacts }) => mkdirSync(join(artifacts, 'cmspark-installers-other')),
  'missing installer': ({ artifacts }) => rmSync(join(artifacts, 'cmspark-installers-windows-arm64', setup('arm64'))),
  'ambiguous installer': ({ chrome }) => writeFileSync(join(chrome, setup('arm64')), 'duplicate'),
  'symlinked installer': ({ artifacts, out }) => {
    const path = join(artifacts, 'cmspark-installers-windows-arm64', setup('arm64'))
    rmSync(path)
    symlinkSync(join(out, setup('x64')), path)
  },
  'wrong extension digest': ({ chrome }) => writeFileSync(join(chrome, extension + '.sha256'), 'bad'),
  'corrupt ZIP with valid digest': ({ pack }) => pack({}, null),
  'nested manifest': ({ pack }) => pack({}, 'dir/manifest.json'),
  'multiple manifest objects': ({ pack }) => pack({}, 'manifest.json', '{}\n'),
  'obsolete extension format': ({ pack }) => pack({ manifest_version: 2 }),
  'different extension': ({ pack }) => pack({ name: 'other' }),
  'stale extension': ({ pack }) => pack({ version: '0.0.0' })
})) {
  test('rejects ' + reason + ' before staging', t => {
    const f = fixture(t)
    const args = change(f) ?? []
    const original = readdirSync(f.out).sort()
    const result = f.run(...args)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /Installer release rejected/)
    assert.deepEqual(readdirSync(f.out).sort(), original)
  })
}

test('a failure while hashing the final set cannot publish a partial checksum file', t => {
  const { cwd, out } = fixture(t)
  writeFileSync(join(cwd, 'sha256sum'), '#!/bin/sh\nif [ "$#" -eq 22 ]; then echo partial; exit 71; fi\nexec shasum -a 256 "$@"\n', { mode: 0o755 })
  const result = spawnSync('/bin/bash', [script, tag, revision], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: cwd + ':' + process.env.PATH }
  })
  assert.equal(result.status, 71, result.stderr)
  assert.equal(existsSync(join(out, total)), false)
})
