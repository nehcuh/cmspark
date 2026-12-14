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
const yaml = require('js-yaml')
const workflow = name => yaml.load(readFileSync(new URL('../../.github/workflows/' + name + '.yml', import.meta.url), 'utf8'))
const release = workflow('release').jobs
const publish = release.release.steps
const hashes = publish.find(s => s.run?.includes('> SHA256SUMS\n')).run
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

test('the package and installer jobs gate draft publication on tag pushes', () => {
  assert.equal(release.package.needs, 'preflight')
  assert.equal(release.installers.uses, './.github/workflows/build-installers.yml')
  assert.equal(release.installers.permissions.contents, 'read')
  assert.ok(Object.hasOwn(workflow('build-installers').on, 'workflow_call'))
  assert.deepEqual(release.release.needs, ['package', 'installers'])
  assert.equal(release.release.if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')")
  for (const command of ['sha256sum', 'shasum -a 256']) {
    assert.ok(hashes.includes(command + ' cmspark-*.zip CMspark-Setup-v*.exe ffmpeg-*.tar.gz > SHA256SUMS'))
  }
  const draft = publish.at(-2)
  assert.match(publish.at(-3).run, /bash scripts\/stage-release-installers\.sh/)
  assert.equal(draft.id, 'draft')
  assert.equal(draft.with.draft, true)
  assert.equal(draft.with.prerelease, false)
  assert.equal(draft.with.overwrite_files, false)
  assert.deepEqual(draft.with.files.trim().split('\n'), [
    '*.zip', 'CMspark-Setup-v*.exe', 'ffmpeg-*.tar.gz', '*.dmg', '*.deb', '*.rpm',
    '*.zip.sha256', 'SHA256SUMS', 'SHA256SUMS.txt', total
  ].map(name => 'dist-release/' + name))
  assert.equal(draft.with.fail_on_unmatched_files, true)
  assert.equal(publish.at(-1).env.RELEASE_ID, '${{ steps.draft.outputs.id }}')
})

test('stages exactly 12 missing assets, preserving all originals and hashing 19 files in C order', t => {
  const { cwd, out, expected, run } = fixture(t)
  // Exercise the checksum command from the workflow against the actual base set.
  rmSync(join(out, 'SHA256SUMS'))
  const sums = spawnSync('bash', ['-euc', hashes.slice(hashes.indexOf('cd dist-release'), hashes.indexOf('# REL-2:'))],
    { cwd, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  assert.equal(sums.status, 0, sums.stderr)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const names = [...expected.keys()].sort()
  assert.equal(names.length, 19)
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
  writeFileSync(join(cwd, 'sha256sum'), '#!/bin/sh\nif [ "$#" -eq 19 ]; then echo partial; exit 71; fi\nexec shasum -a 256 "$@"\n', { mode: 0o755 })
  const result = spawnSync('/bin/bash', [script, tag, revision], {
    cwd, encoding: 'utf8', env: { ...process.env, PATH: cwd + ':' + process.env.PATH }
  })
  assert.equal(result.status, 71, result.stderr)
  assert.equal(existsSync(join(out, total)), false)
})

test('only the complete matching draft is made public', t => {
  const { cwd, out, run } = fixture(t)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  const assets = readdirSync(out).map(name => {
    const bytes = readFileSync(join(out, name))
    return { name, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), state: 'uploaded', size: bytes.length }
  })
  assert.equal(assets.length, 20)
  const draft = { tag_name: tag, draft: true, prerelease: false, assets }
  const verify = (record, expected = false) => {
    writeFileSync(join(cwd, 'fixture.json'), JSON.stringify(record))
    const checked = spawnSync('bash', ['-ec', `
      gh() {
        if [[ $* == 'api repos/fixture/repo/releases/42' ]]; then cat fixture.json
        elif [[ $* == 'api --method PATCH repos/fixture/repo/releases/42 -F draft=false -f make_latest=true --jq .html_url' ]]; then echo published
        else exit 97; fi
      }
      ${publish.at(-1).run}`], { cwd, encoding: 'utf8', env: {
        PATH: process.env.PATH, GITHUB_REPOSITORY: 'fixture/repo', GITHUB_REF_NAME: tag, RELEASE_ID: '42', RUNNER_TEMP: cwd,
      } })
    assert.equal(checked.status === 0, expected, checked.stderr || checked.stdout)
    assert.equal(checked.stdout.includes('published'), expected)
  }
  verify(draft, true)
  verify({ ...draft, draft: false })
  verify({ ...draft, prerelease: true })
  verify({ ...draft, tag_name: 'v0.0.1' })
  verify({ ...draft, assets: assets.slice(1) })
  verify({ ...draft, assets: [assets[1], ...assets.slice(1)] })
  verify({ ...draft, assets: [{ ...assets[0], state: 'starter' }, ...assets.slice(1)] })
  writeFileSync(join(out, assets[0].name), 'changed')
  verify(draft)
})
