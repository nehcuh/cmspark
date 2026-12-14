// #1095 Exercise the release collector offline. Archives contain inert data.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(join(root, 'companion/package.json'))
const Zip = require('adm-zip')
const yaml = require('js-yaml')
const tag = 'v' + require('./package.json').version
const workflow = name => yaml.load(readFileSync(join(root, '.github/workflows', name + '.yml'), 'utf8'))
const release = workflow('release').jobs
const checks = workflow('rust-desktop')
const script = join(root, 'scripts/stage-native-release.sh')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const zipName = system => 'CMspark-Native-' + tag + '-' + system + '.zip'
const entries = {
  Linux: ['cmspark-native', 'README.txt', 'audio-licenses.txt'],
  Windows: ['CMsparkNative.exe', 'README.txt', 'audio-licenses.txt'],
  macOS: ['CMspark Native.app/', ...['', 'Info.plist', 'MacOS/', 'MacOS/CMsparkNative', 'Resources/',
    'Resources/CMspark.icns', 'Resources/whisper-licenses.txt', '_CodeSignature/', '_CodeSignature/CodeResources'
  ].map(name => 'CMspark Native.app/Contents/' + name)]
}

function archive(names, target = 'linux-x64') {
  const zip = new Zip()
  const label = 'CMspark Native ' + tag.slice(1) + '\n' + target + '\n'
  for (const name of names) zip.addFile(name, Buffer.from(name.endsWith('/') ? '' : name === 'README.txt' ? label : 'inert'))
  return zip.toBuffer()
}

function exercise(change, ok = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'native staging '))
  try {
    const out = join(cwd, 'dist-release')
    mkdirSync(out)
    const integrated = 'cmspark-' + tag + '-linux-x64.zip'
    writeFileSync(join(out, integrated), 'old edition')
    const sources = {}
    const add = (file, bytes) => {
      writeFileSync(file.path, bytes)
      writeFileSync(file.path + '.sha256', hash(bytes) + '  ' + file.name + '\n')
    }
    for (const [os, target] of [['macOS', 'arm64'], ['Linux', 'linux-x64'], ['Windows', 'windows-x64']]) {
      const dir = join(cwd, 'artifacts', 'native-' + os, 'Native-fixture.abc123')
      mkdirSync(dir, { recursive: true })
      const name = zipName(target)
      sources[os] = { dir, name, path: join(dir, name) }
      add(sources[os], archive(entries[os], target))
    }
    const selected = change({ ...sources, add, out }) ?? tag
    const result = spawnSync('bash', [script, selected], { cwd, encoding: 'utf8', timeout: 10000 })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.equal(readFileSync(join(out, integrated), 'utf8'), 'old edition')
    if (ok) {
      assert.equal(result.status, 0, result.stderr)
      assert.equal(readdirSync(out).length, 4)
      for (const { name, path } of Object.values(sources)) {
        assert.equal(hash(readFileSync(join(out, name))), hash(readFileSync(path)))
      }
      writeFileSync(join(out, 'CMspark-Setup-' + tag + '.exe'), 'setup')
      writeFileSync(join(out, 'ffmpeg-source.tar.gz'), 'source')
      const files = readdirSync(out)
      const command = release.release.steps.find(s => s.run?.includes('> SHA256SUMS\n')).run
      const run = command.slice(command.indexOf('cd dist-release'), command.indexOf('# REL-2:'))
      const sums = spawnSync('bash', ['-euc', run], { cwd, encoding: 'utf8' })
      assert.equal(sums.status, 0, sums.stderr)
      const actual = readFileSync(join(out, 'SHA256SUMS'), 'utf8').trimEnd().split('\n').sort()
      assert.deepEqual(actual, files.map(f => hash(readFileSync(join(out, f))) + '  ' + f).sort())
    } else {
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /Native release rejected/)
      assert.deepEqual(readdirSync(out), [integrated])
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

test('the existing package matrix and tested standalone matrix gate only tag-push releases', () => {
  assert.equal(release.native.uses, './.github/workflows/rust-desktop.yml')
  assert.equal(release.native.needs, 'preflight')
  assert.equal(release.native.permissions.contents, 'read')
  assert.equal(release.native.with.release_assets, true)
  assert.equal(checks.on.workflow_call.inputs.release_assets.default, false)
  assert.equal(release.installers.uses, './.github/workflows/build-installers.yml')
  assert.equal(release.installers.permissions.contents, 'read')
  assert.ok(Object.hasOwn(workflow('build-installers').on, 'workflow_call'))
  assert.deepEqual(release.release.needs, ['package', 'native', 'installers'])
  assert.equal(release.release.if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')")
  const steps = checks.jobs.desktop.steps
  const verification = steps.findIndex(s => s.run?.includes('verify_locally_packaged_release_layout'))
  assert.ok(verification >= 0)
  for (const gate of ['package-macos.sh', 'standalone-macos.sh', 'package-native.mjs', 'test result: ok. 1 passed;']) {
    assert.ok(steps[verification].run.includes(gate))
  }
  const upload = steps.at(-1)
  assert.equal(upload.uses, 'actions/upload-artifact@v4')
  assert.equal(upload.if, 'inputs.release_assets')
  assert.match(upload.with.name, /^native-.*runner\.os/)
  assert.equal(upload.with.path, 'dist-package/Native-*/CMspark-Native-v*.zip*')
  assert.equal(upload.with['if-no-files-found'], 'error')
  const publish = release.release.steps
  const hashes = publish.find(s => s.run?.includes('> SHA256SUMS\n')).run
  assert.match(hashes, /bash scripts\/stage-native-release\.sh "\$GITHUB_REF_NAME"/)
  for (const command of ['sha256sum', 'shasum -a 256']) {
    assert.ok(hashes.includes(command + ' cmspark-*.zip CMspark-Native-v*.zip CMspark-Setup-v*.exe ffmpeg-*.tar.gz > SHA256SUMS'))
  }
  const draft = publish.at(-2)
  assert.match(publish.at(-3).run, /bash scripts\/stage-release-installers\.sh/)
  assert.equal(draft.id, 'draft')
  assert.equal(draft.with.draft, true)
  assert.equal(draft.with.prerelease, false)
  for (const name of ['*.zip', '*.dmg', '*.deb', '*.rpm', '*.zip.sha256', 'SHA256SUMS-INSTALLERS.txt']) {
    assert.ok(draft.with.files.split('\n').includes('dist-release/' + name))
  }
  assert.equal(draft.with.fail_on_unmatched_files, true)
  assert.equal(publish.at(-1).env.RELEASE_ID, '${{ steps.draft.outputs.id }}')
})

test('only the complete matching draft is made public', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cmspark-publish-'))
  const dir = join(cwd, 'dist-release')
  try {
    mkdirSync(dir)
    const assets = Array.from({ length: 23 }, (_, i) => {
      const name = 'fixture-' + i
      writeFileSync(join(dir, name), name)
      return { name, digest: 'sha256:' + hash(name), state: 'uploaded', size: name.length }
    })
    const draft = { tag_name: tag, draft: true, prerelease: false, assets }
    const verify = release.release.steps.at(-1).run
    const run = (record, expected = false) => {
      writeFileSync(join(cwd, 'fixture.json'), JSON.stringify(record))
      const result = spawnSync('bash', ['-ec', `
        gh() {
          if [[ $* == 'api repos/fixture/repo/releases/42' ]]; then cat fixture.json
          elif [[ $* == 'api --method PATCH repos/fixture/repo/releases/42 -F draft=false -f make_latest=true --jq .html_url' ]]; then echo published
          else exit 97; fi
        }
        ${verify}`], { cwd, encoding: 'utf8', env: {
          PATH: process.env.PATH, GITHUB_REPOSITORY: 'fixture/repo', GITHUB_REF_NAME: tag, RELEASE_ID: '42', RUNNER_TEMP: cwd,
        } })
      assert.equal(result.status === 0, expected, result.stderr || result.stdout)
      assert.equal(result.stdout.includes('published'), expected)
    }
    run(draft, true)
    run({ ...draft, draft: false })
    run({ ...draft, tag_name: 'v0.0.1' })
    run({ ...draft, assets: assets.slice(1) })
    run({ ...draft, assets: [assets[1], ...assets.slice(1)] })
    run({ ...draft, assets: [{ ...assets[0], state: 'starter' }, ...assets.slice(1)] })
    writeFileSync(join(dir, assets[0].name), 'changed')
    run(draft)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('all three archives survive byte-for-byte beside the integrated ZIP', () => exercise(({ macOS }) => {
  // Optional local acceptance with a package produced by package-macos.sh.
  const source = process.env.CMSPARK_TEST_RELEASE_APPLE_ZIP
  if (source) {
    writeFileSync(macOS.path, readFileSync(source))
    writeFileSync(macOS.path + '.sha256', readFileSync(source + '.sha256'))
  }
}, true))
test('old version cannot be published for the new tag', () => exercise(() => 'v0.0.0'))
test('missing platform cannot fall back to the integrated edition', () => exercise(({Windows}) => rmSync(Windows.path)))
test('modified bytes invalidate the build digest', () => exercise(({Linux}) => writeFileSync(Linux.path, 'edited')))
test('a linked file is rejected before publisher reads it', () => exercise(({Windows, Linux}) => {
  rmSync(Windows.path)
  symlinkSync(Linux.path, Windows.path)
}))
test('additional stale ZIP is ambiguous', () => exercise(({Linux}) => writeFileSync(join(Linux.dir, 'stale.zip'), 'old')))
test('platform swap rejected despite a matching regenerated digest', () => exercise(({Windows, add}) => add(Windows, archive(entries.Linux))))
test('a Linux ARM64 package cannot be published as Linux x64', () => exercise(({Linux, add}) => {
  add(Linux, archive(entries.Linux, 'linux-arm64'))
}))
test('extra executable inside app rejected despite a matching regenerated digest', () => exercise(({macOS, add}) => {
  add(macOS, archive([...entries.macOS, 'CMspark Native.app/Contents/MacOS/Other']))
}))
