// Pure Node/owned-FS controls. No native signature result or binary download.
import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import * as collector from '../collect-app-gallery-reference-70.mjs'
import { requireHostedWindows, downloadArchive, parseSample, ARCHIVE_LIMIT } from '../collect-app-gallery-reference-70.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'companion/src/apps/preset-gallery-references.json'), 'utf8'))
function owned(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-gallery70-cpu-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'archive.zip')
}
test('#70 collector refuses local execution without acquisition or native calls', () => {
  assert.throws(() => requireHostedWindows('darwin', {}), /HOSTED_WINDOWS_ONLY/)
  assert.throws(() => requireHostedWindows('win32', { GITHUB_ACTIONS: 'true' }), /HOSTED_WINDOWS_ONLY/)
  assert.doesNotThrow(() => requireHostedWindows('win32', { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Windows' }))
})
test('#70 fixed artifact mutation rejects before file creation/fetch', async t => {
  const target = owned(t)
  const changed = structuredClone(catalog[0]); changed.reference.artifactURL = 'https://example.invalid/other.zip'
  await assert.rejects(downloadArchive(changed, target, () => { throw Error('must not fetch') }), /UNPINNED_ARTIFACT/)
  assert.equal(fs.existsSync(target), false)
})
test('#70 exclusive archive preserves a preexisting owned file and does not fetch', async t => {
  const target = owned(t); fs.writeFileSync(target, 'preserve-exact')
  await assert.rejects(downloadArchive(catalog[0], target, () => { throw Error('must not fetch') }), { code: 'EEXIST' })
  assert.equal(fs.readFileSync(target, 'utf8'), 'preserve-exact')
})
test('#70 actual streamed bytes with wrong pin are removed, adjacent data preserved, request aborted', async t => {
  const target = owned(t), sibling = target + '.owned'
  fs.writeFileSync(sibling, 'preserve')
  let signal, calls = 0
  await assert.rejects(downloadArchive(catalog[0], target, async (url, opts) => {
    calls++; signal = opts.signal
    assert.equal(url, catalog[0].reference.artifactURL); assert.equal(opts.redirect, 'manual')
    return new Response('owned inert bytes, not a signed binary')
  }), /PACKAGE_SHA_MISMATCH/)
  assert.equal(calls, 1); assert.equal(signal.aborted, true)
  assert.equal(fs.existsSync(target), false); assert.equal(fs.readFileSync(sibling, 'utf8'), 'preserve')
})
test('#70 oversized content-length rejects without consuming/writing body', async t => {
  const target = owned(t)
  await assert.rejects(downloadArchive(catalog[0], target, async () => new Response('inert', { headers: { 'content-length': String(ARCHIVE_LIMIT + 1) } })), /ARCHIVE_LIMIT/)
  assert.equal(fs.existsSync(target), false)
})
test('#70 body byte limit also applies when content-length is absent', async t => {
  const target = owned(t)
  // Inert iterator seam: the bound rejects before touching/hash-writing bytes.
  // No 384MiB allocation or archive download is needed for this negative control.
  const response = { status: 200, headers: new Headers(), body: (async function* () { yield { byteLength: ARCHIVE_LIMIT + 1 } })() }
  await assert.rejects(downloadArchive(catalog[0], target, async () => response), /ARCHIVE_LIMIT/)
  assert.equal(fs.existsSync(target), false)
})
for (const location of ['http://release-assets.githubusercontent.com/owned', 'https://example.invalid/owned', 'https://user:pass@release-assets.githubusercontent.com/owned']) {
  test(`#70 unapproved redirect is rejected (${new URL(location).protocol}/${new URL(location).hostname})`, async t => {
    const target = owned(t); let calls = 0
    await assert.rejects(downloadArchive(catalog[0], target, async () => { calls++; return new Response(null, { status: 302, headers: { location } }) }), /REDIRECT_REJECTED/)
    assert.equal(calls, 1); assert.equal(fs.existsSync(target), false)
  })
}
test('#70 finite approved-host redirect loop cannot continue indefinitely', async t => {
  const target = owned(t); let calls = 0
  await assert.rejects(downloadArchive(catalog[0], target, async () => { calls++; return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/owned' } }) }), /REDIRECT_REJECTED/)
  assert.equal(calls, 4); assert.equal(fs.existsSync(target), false)
})
test('#70 download exception cleans exact partially owned archive', async t => {
  const target = owned(t)
  const failure = Error('OWNED_FETCH_FAILURE')
  await assert.rejects(downloadArchive(catalog[0], target, async () => { throw failure }), e => e === failure)
  assert.equal(fs.existsSync(target), false)
})
test('#70 download observation records request failure without leaking the exception', async t => {
  const target = owned(t), trace = {}, failure = Error('INERT_PRIVATE_PATH_OR_URL')
  await assert.rejects(downloadArchive(catalog[0], target, async () => { throw failure }, trace), e => e === failure)
  assert.deepEqual(trace, { origin: 'REQUEST', thrown: 'REQUEST', cleanup: ['CLOSE_RETURNED', 'UNLINK_RETURNED'] })
  assert.equal(JSON.stringify(trace).includes('INERT_PRIVATE_PATH_OR_URL'), false)
  assert.equal(fs.existsSync(target), false)
})
test('#70 close failure preserves actual thrown error and records both close attempts', async t => {
  const target = owned(t), trace = {}, failure = Error('INERT_REQUEST'), closeError = Error('INERT_CLOSE')
  const open = fs.openSync, close = fs.closeSync
  let archiveFd, closeCalls = 0
  try {
    fs.openSync = (...args) => { const fd = open(...args); if (args[0] === target) archiveFd = fd; return fd }
    fs.closeSync = fd => { if (fd === archiveFd && ++closeCalls === 1) throw closeError; return close(fd) }
    await assert.rejects(downloadArchive(catalog[0], target, async () => { throw failure }, trace), e => e === closeError)
    assert.deepEqual(trace, { origin: 'REQUEST', thrown: 'CLOSE', cleanup: ['CLOSE_THREW', 'FINALLY_CLOSE_RETURNED'] })
    assert.equal(JSON.stringify(trace).includes('INERT_'), false)
    assert.equal(closeCalls, 2)
  } finally { fs.openSync = open; fs.closeSync = close }
})
test('#70 rejected diagnostic sink cannot replace the original failure', async t => {
  const target = owned(t), failure = Error('INERT_ORIGINAL')
  const trace = new Proxy({}, { set() { throw Error('INERT_SINK') } })
  await assert.rejects(downloadArchive(catalog[0], target, async () => { throw failure }, trace), e => e === failure)
  assert.equal(fs.existsSync(target), false)
})
test('#70 download observation is a closed projection, including hostile accessors', () => {
  const candidate = { origin: 'REQUEST', thrown: 'REQUEST', cleanup: ['CLOSE_RETURNED', 'UNLINK_RETURNED'], private: 'SECRET_DO_NOT_ECHO' }
  const projected = collector.projectDownloadTrace(candidate)
  assert.deepEqual(projected, { kind: 'GALLERY70_DOWNLOAD_OBSERVATION', origin: 'REQUEST', downloadThrown: 'REQUEST', cleanup: ['CLOSE_RETURNED', 'UNLINK_RETURNED'] })
  assert.equal(JSON.stringify(projected).includes('SECRET_DO_NOT_ECHO'), false)
  for (const bad of [null, { ...candidate, origin: 'SECRET_DO_NOT_ECHO' }, { ...candidate, cleanup: ['SECRET_DO_NOT_ECHO'] }, { ...candidate, cleanup: Array(4).fill('CLOSE_RETURNED') }, new Proxy({}, { get() { throw Error('SECRET_DO_NOT_ECHO') } })]) assert.equal(collector.projectDownloadTrace(bad), null)
})
test('#70 observation snapshots changing fields and events before validating', () => {
  let originReads = 0, eventReads = 0
  const cleanup = ['CLOSE_RETURNED']
  Object.defineProperty(cleanup, 0, { get() { return ++eventReads === 1 ? 'CLOSE_RETURNED' : 'SECRET_EVENT' } })
  const candidate = { get origin() { return ++originReads === 1 ? 'REQUEST' : 'SECRET_ORIGIN' }, thrown: 'REQUEST', cleanup }
  const value = collector.projectDownloadTrace(candidate)
  assert.deepEqual(value, { kind: 'GALLERY70_DOWNLOAD_OBSERVATION', origin: 'REQUEST', downloadThrown: 'REQUEST', cleanup: ['CLOSE_RETURNED'] })
  assert.equal(originReads, 1); assert.equal(eventReads, 1)
  assert.doesNotMatch(JSON.stringify(value), /SECRET/)
  assert.equal(collector.projectDownloadTrace({ origin: 'REQUEST', thrown: 'REQUEST', cleanup: Array(1) }), null)
})
for (const [name, response, phase] of [
  ['redirect', () => new Response(null, { status: 302, headers: { location: 'https://example.invalid/secret' } }), 'REDIRECT'],
  ['status', () => new Response(null, { status: 503 }), 'STATUS'],
  ['length', () => new Response('inert', { headers: { 'content-length': String(ARCHIVE_LIMIT + 1) } }), 'LENGTH'],
  ['stream', () => ({ status: 200, headers: new Headers(), body: (async function* () { throw Error('SECRET_STREAM') })() }), 'BODY_READ'],
]) {
  test(`#70 download observation classifies ${name} without exposing its payload`, async t => {
    const target = owned(t), trace = {}
    await assert.rejects(downloadArchive(catalog[0], target, async () => response(), trace))
    assert.equal(trace.origin, phase)
    assert.equal(trace.thrown, phase)
    assert.deepEqual(trace.cleanup, ['CLOSE_RETURNED', 'UNLINK_RETURNED'])
    assert.doesNotMatch(JSON.stringify(trace), /SECRET|example\.invalid/)
  })
}
test('#70 zero-progress archive write fails once and cleans only the owned file', async t => {
  const target = owned(t), sibling = target + '.owned'
  fs.writeFileSync(sibling, 'preserve')
  const open = fs.openSync, write = fs.writeSync, stop = Error('OWNED_SECOND_WRITE')
  let archiveFd, writes = 0
  try {
    fs.openSync = (...args) => { const fd = open(...args); if (args[0] === target) archiveFd = fd; return fd }
    fs.writeSync = (...args) => {
      if (args[0] !== archiveFd) return write(...args)
      if (++writes === 1) return 0
      throw stop // Bounds the negative control if the old loop retries.
    }
    await assert.rejects(downloadArchive(catalog[0], target, async () => new Response('owned inert bytes')), /ARCHIVE_WRITE_NO_PROGRESS/)
    assert.equal(writes, 1)
    assert.equal(fs.existsSync(target), false)
    assert.equal(fs.readFileSync(sibling, 'utf8'), 'preserve')
  } finally {
    fs.openSync = open; fs.writeSync = write
  }
})
for (const invalid of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, undefined]) {
  test(`#70 invalid write progress ${String(invalid)} fails closed`, async t => {
    const target = owned(t), sibling = target + '.owned'
    fs.writeFileSync(sibling, 'preserve')
    const open = fs.openSync, write = fs.writeSync, stop = Error('OWNED_SECOND_WRITE')
    let archiveFd, writes = 0
    try {
      fs.openSync = (...args) => { const fd = open(...args); if (args[0] === target) archiveFd = fd; return fd }
      fs.writeSync = (...args) => {
        if (args[0] !== archiveFd) return write(...args)
        if (++writes === 1) return invalid
        throw stop
      }
      await assert.rejects(downloadArchive(catalog[0], target, async () => new Response('owned inert bytes')), /ARCHIVE_WRITE_NO_PROGRESS/)
      assert.equal(writes, 1)
      assert.equal(fs.existsSync(target), false)
      assert.equal(fs.readFileSync(sibling, 'utf8'), 'preserve')
    } finally { fs.openSync = open; fs.writeSync = write }
  })
}
test('#70 partial archive writes keep advancing before pin refusal', async t => {
  const target = owned(t), bytes = 'owned inert bytes'
  const open = fs.openSync, write = fs.writeSync
  let archiveFd, writes = 0, total = 0
  try {
    fs.openSync = (...args) => { const fd = open(...args); if (args[0] === target) archiveFd = fd; return fd }
    fs.writeSync = (...args) => {
      if (args[0] !== archiveFd) return write(...args)
      writes++
      const written = write(args[0], args[1], args[2], Math.min(args[3], 2))
      total += written
      return written
    }
    await assert.rejects(downloadArchive(catalog[0], target, async () => new Response(bytes)), /PACKAGE_SHA_MISMATCH/)
    assert.ok(writes > 1)
    assert.equal(total, Buffer.byteLength(bytes))
    assert.equal(fs.existsSync(target), false)
  } finally {
    fs.openSync = open; fs.writeSync = write
  }
})
test('#70 partial writes preserve exact bytes when the owned fixture pin matches', async t => {
  const target = owned(t), bytes = 'owned inert archive bytes'
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-gallery70-matching-pin-'))
  t.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }))
  const scripts = path.join(fixtureRoot, 'scripts'), data = path.join(fixtureRoot, 'companion/src/apps')
  fs.mkdirSync(scripts, { recursive: true }); fs.mkdirSync(data, { recursive: true })
  fs.copyFileSync(path.join(root, 'scripts/collect-app-gallery-reference-70.mjs'), path.join(scripts, 'collector.mjs'))
  const rows = structuredClone(catalog)
  rows[0].reference.packageSHA256 = createHash('sha256').update(bytes).digest('hex')
  fs.writeFileSync(path.join(data, 'preset-gallery-references.json'), JSON.stringify(rows))
  const { downloadArchive: download } = await import(pathToFileURL(path.join(scripts, 'collector.mjs')).href)
  const open = fs.openSync, write = fs.writeSync
  let archiveFd, writes = 0
  try {
    fs.openSync = (...args) => { const fd = open(...args); if (args[0] === target) archiveFd = fd; return fd }
    fs.writeSync = (...args) => {
      if (args[0] !== archiveFd) return write(...args)
      writes++
      return write(args[0], args[1], args[2], Math.min(args[3], 2))
    }
    const result = await download(rows[0], target, async () => new Response(bytes))
    assert.ok(writes > 1)
    assert.deepEqual(result, { bytes: Buffer.byteLength(bytes), sha256: rows[0].reference.packageSHA256 })
    assert.equal(fs.readFileSync(target, 'utf8'), bytes)
  } finally { fs.openSync = open; fs.writeSync = write }
})
test('#70 malformed/unsigned wire cannot be promoted to certificate evidence', () => {
  for (const raw of ['{}', 'null', '{"signatureStatus":"NotSigned"}', '[]', 'not-json', 'x'.repeat(16_385)]) {
    assert.throws(() => parseSample(raw, catalog[0]))
  }
})
test('#70 production PS source binds exact entry, same archive handle and leaf DER, never whole extracts or launches', () => {
  // Static binding only. This is explicitly not PowerShell parsing or native execution.
  const ps = fs.readFileSync(path.join(root, 'scripts/fixtures/app-gallery-reference-70.ps1'), 'utf8')
  assert.ok(ps.includes('$candidate.FullName -ceq $EntryName'))
  assert.ok(ps.includes("if ($matchCount -ne 1) { throw 'EXACT_ONE_ENTRY_REQUIRED' }"))
  assert.ok(ps.includes('foreach ($candidate in $zip.Entries)'))
  assert.ok(ps.includes('$hash.ComputeHash($archive)'))
  assert.ok(ps.includes('$archive.Position = 0'))
  assert.ok(ps.includes('[IO.FileMode]::CreateNew'))
  assert.ok(ps.includes('$signature.SignerCertificate.RawData'))
  assert.ok(ps.indexOf('$held = [IO.File]::Open') < ps.indexOf('Get-AuthenticodeSignature -LiteralPath'))
  assert.equal(/ExtractToDirectory|Expand-Archive|Start-Process|Invoke-Item|Thumbprint/.test(ps), false)
})

function cliFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-gallery70-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const copy = path.join(dir, 'actual'), scripts = path.join(copy, 'scripts'), data = path.join(copy, 'companion/src/apps')
  fs.mkdirSync(scripts, { recursive: true }); fs.mkdirSync(data, { recursive: true })
  const entry = path.join(scripts, 'collect-app-gallery-reference-70.mjs')
  fs.copyFileSync(path.join(root, 'scripts/collect-app-gallery-reference-70.mjs'), entry)
  fs.copyFileSync(path.join(root, 'companion/src/apps/preset-gallery-references.json'), path.join(data, 'preset-gallery-references.json'))
  const alias = path.join(dir, 'alias')
  fs.symlinkSync(copy, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const guard = path.join(dir, 'child-deny.cjs')
  fs.writeFileSync(guard, `const cp=require('node:child_process');let child=0,network=0,native=0;
for(const n of ['exec','execFile','execSync','execFileSync','spawn','spawnSync','fork'])cp[n]=()=>{child++;throw Error('CHILD_BLOCKED')};
require('node:net').Socket.prototype.connect=()=>{network++;throw Error('NETWORK_BLOCKED')};
globalThis.fetch=async()=>{network++;throw Error('NETWORK_BLOCKED')};process.dlopen=()=>{native++;throw Error('NATIVE_BLOCKED')};
require('node:module').syncBuiltinESMExports();process.on('exit',()=>console.error(JSON.stringify({guard:'gallery70-cli',child,network,native})));`)
  const invoke = script => {
    // Only this owned Node CLI may run. No inherited GHA credentials/config or
    // hosted opt-in; no output argument means acquisition is unreachable too.
    const result = spawnSync(process.execPath, ['--require', guard, script], {
      env: { PATH: process.env.PATH, TMPDIR: os.tmpdir(), LANG: 'C.UTF-8', GITHUB_ACTIONS: 'false', RUNNER_OS: 'NotHosted' },
      encoding: 'utf8', timeout: 5_000, maxBuffer: 65_536,
    })
    assert.equal(result.error, undefined); assert.equal(result.signal, null)
    const lines = result.stderr.trim().split('\n')
    const receipt = JSON.parse(lines.find(line => line.startsWith('{"guard":"gallery70-cli"')) || 'null')
    assert.deepEqual(receipt, { guard: 'gallery70-cli', child: 0, network: 0, native: 0 })
    t.diagnostic(JSON.stringify({ cli: path.basename(script), naturalExit: result.status, guard: receipt }))
    return result
  }
  return { entry, aliasEntry: path.join(alias, 'scripts', path.basename(entry)), missing: path.join(scripts, 'missing.mjs'), invoke }
}
test('#70 actual canonical CLI rejects unsupported host with no external effects', t => {
  const f = cliFixture(t), result = f.invoke(fs.realpathSync(f.entry))
  assert.equal(result.status, 1); assert.match(result.stderr, /HOSTED_WINDOWS_ONLY/)
})
test('#70 actual alias CLI runs the same gate instead of silent success', t => {
  const f = cliFixture(t), result = f.invoke(f.aliasEntry)
  assert.equal(result.status, 1); assert.match(result.stderr, /HOSTED_WINDOWS_ONLY/)
})
test('#70 actual missing CLI entry cannot silently succeed', t => {
  const f = cliFixture(t), result = f.invoke(f.missing)
  assert.notEqual(result.status, 0); assert.match(result.stderr, /MODULE_NOT_FOUND/)
})
test('#70 entry identity refuses missing/unsupported metadata and accepts an actual file alias', t => {
  const f = cliFixture(t)
  assert.equal(typeof collector.isCLIEntrypoint, 'function')
  assert.equal(collector.isCLIEntrypoint(undefined, pathToFileURL(f.entry).href), false)
  assert.equal(collector.isCLIEntrypoint(f.missing, pathToFileURL(f.entry).href), false)
  assert.equal(collector.isCLIEntrypoint(f.entry, 'https://example.invalid/entry.mjs'), false)
  assert.equal(collector.isCLIEntrypoint(f.aliasEntry, pathToFileURL(f.entry).href), true)
})

// Static/source and real JS producer controls only: hosted Desktop PS5.1 still
// decides whether fixed module discovery and signature sampling succeed.
test('#70 sampler avoids Utility cmdlets and preserves Security discovery without changing the 15s runner', () => {
  const ps = fs.readFileSync(path.join(root, 'scripts/fixtures/app-gallery-reference-70.ps1'), 'utf8')
  assert.ok(ps.includes("$compressionIdentity = 'System.IO.Compression, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089'"))
  assert.ok(ps.includes('$compressionAssembly = [Reflection.Assembly]::Load($compressionIdentity)'))
  assert.ok(ps.includes('$compressionAssembly.FullName -cne $compressionIdentity'))
  assert.ok(ps.includes("[object]::ReferenceEquals($compressionAssembly.GetType('System.IO.Compression.ZipArchive', $true).Assembly, $compressionAssembly)"))
  assert.doesNotMatch(ps, /Add-Type|LoadWithPartialName|LoadFrom|LoadFile|Microsoft\.PowerShell\.Utility\\|\bConvertTo-Json\b|\bWrite-Output\b/)
  assert.ok(ps.includes('[Console]::Out.WriteLine([string]::Format([System.Globalization.CultureInfo]::InvariantCulture,'))
  assert.ok(ps.includes('$buffer = [byte[]]::new(65536)'))
  assert.doesNotMatch(ps, /\|\s*Where-Object|\bNew-Object\b/)
  assert.ok(ps.includes('Microsoft.PowerShell.Security\\Get-AuthenticodeSignature'))
  const source = fs.readFileSync(path.join(root, 'scripts/collect-app-gallery-reference-70.mjs'), 'utf8')
  assert.match(source, /const raw = await runPs\(/)
  assert.doesNotMatch(source, /timeoutMs\s*:/)
})
test('#70 actual failure projection retains only fixed stages and finite child facts', () => {
  assert.equal(typeof collector.sampleFailureDiagnostic, 'function')
  const secret = 'OWNED_INERT_SENTINEL_DO_NOT_ECHO'
  const result = collector.sampleFailureDiagnostic({
    stderr: 'GALLERY70_PHASE=ENTERED:1\r\n' + secret + '\nGALLERY70_PHASE=ASSEMBLY_READY:9\n',
    stdout: secret, message: secret, code: secret, killed: true, signal: 'SIGTERM',
  })
  assert.deepEqual(result, { kind: 'GALLERY70_SAMPLE_FAILURE',
    phases: [{ phase: 'ENTERED', elapsed_ms: 1 }, { phase: 'ASSEMBLY_READY', elapsed_ms: 9 }],
    code: null, killed: true, signal: 'SIGTERM', phaseState: 'VALID_PHASE_PREFIX', bodyState: 'NOT_OBSERVED',
    stderrCodeUnits: ('GALLERY70_PHASE=ENTERED:1\r\n' + secret + '\nGALLERY70_PHASE=ASSEMBLY_READY:9\n').length })
  assert.equal(JSON.stringify(result).includes(secret), false)
})
test('#70 failure projection refuses unknown, reordered, duplicate, oversized and injected markers', () => {
  assert.equal(typeof collector.sampleFailureDiagnostic, 'function')
  for (const stderr of [
    'GALLERY70_PHASE=UNKNOWN_SECRET:4', 'prefix GALLERY70_PHASE=ENTERED:1',
    'GALLERY70_PHASE=ASSEMBLY_READY:9\nGALLERY70_PHASE=ENTERED:10',
    'GALLERY70_PHASE=ENTERED:1\nGALLERY70_PHASE=ENTERED:2',
    'GALLERY70_PHASE=ENTERED:999999999999999999999',
    'GALLERY70_PHASE=ENTERED:1 extra', 'x'.repeat(16 * 1024 * 1024 + 1),
  ]) assert.deepEqual(collector.sampleFailureDiagnostic({ stderr }).phases, [])
  assert.deepEqual(collector.sampleFailureDiagnostic(null), {
    kind: 'GALLERY70_SAMPLE_FAILURE', phases: [], code: null, killed: false, signal: null, phaseState: 'STDERR_MISSING', bodyState: 'UNAVAILABLE', stderrCodeUnits: null })
  assert.equal(collector.sampleFailureDiagnostic({ code: 1 }).code, 1)
  assert.equal(collector.sampleFailureDiagnostic({ code: 'ENOENT' }).code, 'ENOENT')
  assert.equal(collector.sampleFailureDiagnostic({ signal: 'OWNED_UNKNOWN' }).signal, null)
})

test('#70 finite failure fields snapshot actual accessors once before admission', () => {
  let signalReads = 0, stderrReads = 0
  const error = {
    get signal() { return ++signalReads === 1 ? 'SIGTERM' : 'OWNED_INERT_SENTINEL_DO_NOT_ECHO' },
    get stderr() { return ++stderrReads === 1 ? 'GALLERY70_PHASE=ENTERED:1' : 'GALLERY70_PHASE=UNKNOWN_SECRET:2' },
  }
  const result = collector.sampleFailureDiagnostic(error)
  assert.equal(signalReads, 1); assert.equal(stderrReads, 1)
  assert.equal(result.signal, 'SIGTERM')
  assert.deepEqual(result.phases, [{ phase: 'ENTERED', elapsed_ms: 1 }])
  assert.equal(JSON.stringify(result).includes('OWNED_INERT_SENTINEL_DO_NOT_ECHO'), false)
})

test('#70 extraction boundary reports a strict prefix through buffer readiness', () => {
  const phases = ['ENTERED', 'ASSEMBLY_READY', 'ARCHIVE_VERIFIED', 'ZIP_OPENED',
    'ENTRY_SELECTED', 'ENTRY_OPENED', 'OUTPUT_OPENED', 'BUFFER_READY', 'ENTRY_WRITTEN',
    'EXE_VERIFIED', 'SIGNATURE_ENTERED', 'SIGNATURE_RETURNED', 'COMPLETE']
  for (let length = 1; length <= phases.length; length++) {
    const prefix = phases.slice(0, length)
    const stderr = prefix.map((phase, i) => `GALLERY70_PHASE=${phase}:${i}`).join('\r\n')
    assert.deepEqual(collector.sampleFailureDiagnostic({ stderr }).phases,
      prefix.map((phase, i) => ({ phase, elapsed_ms: i })))
  }
  for (const stderr of [
    'GALLERY70_PHASE=ENTERED:0\nGALLERY70_PHASE=ZIP_OPENED:1',
    phases.slice(0, 4).map((phase, i) => `GALLERY70_PHASE=${phase}:${i}`).join('\n') + '\nGALLERY70_PHASE=ZIP_OPENED:4',
  ]) assert.deepEqual(collector.sampleFailureDiagnostic({ stderr }).phases, [])
})

// New finite diagnostic controls: empty phases alone never establish startup.
test('#70 empty phase diagnostic distinguishes unavailable, empty and rejected streams',()=>{
 const inputs=[[undefined,'STDERR_MISSING',null,'UNAVAILABLE'],[null,'STDERR_MISSING',null,'UNAVAILABLE'],[7,'STDERR_NONSTRING',null,'UNAVAILABLE'],['','NO_PHASE_MARKERS',0,'NOT_OBSERVED'],['opaque inert','NO_PHASE_MARKERS',12,'NOT_OBSERVED'],['A😀B','NO_PHASE_MARKERS',4,'NOT_OBSERVED'],['GALLERY70_PHASE=UNKNOWN:0','INVALID_PHASE_CHAIN','GALLERY70_PHASE=UNKNOWN:0'.length,'NOT_OBSERVED'],['x'.repeat(16*1024*1024+1),'STDERR_LIMIT',null,'UNAVAILABLE']];
 for(const[stderr,phaseState,units,bodyState]of inputs){const v=collector.sampleFailureDiagnostic({stderr,killed:true,signal:'SIGTERM'});assert.equal(v.phaseState,phaseState);assert.equal(v.stderrCodeUnits,units);assert.equal(v.bodyState,bodyState);assert.deepEqual(v.phases,[])}
})
test('#70 clock independent body marker is exact, single and does not reflect arbitrary stderr',()=>{
 const marker='GALLERY70_BODY_ENTERED=1',secret='OWNED_UNKNOWN_SENTINEL';
 for(const eol of['\n','\r\n']){const v=collector.sampleFailureDiagnostic({stderr:marker+eol+secret+eol+'GALLERY70_PHASE=ENTERED:0'});assert.equal(v.bodyState,'OBSERVED');assert.equal(v.phaseState,'VALID_PHASE_PREFIX');assert.deepEqual(v.phases,[{phase:'ENTERED',elapsed_ms:0}]);assert.equal(JSON.stringify(v).includes(secret),false)}
 for(const raw of[marker+'\n'+marker,marker+' extra','prefix '+marker,'GALLERY70_BODY_ENTERED='+secret])assert.equal(collector.sampleFailureDiagnostic({stderr:raw}).bodyState,'INVALID_BODY_MARKER');
})
test('#70 phase diagnostic does not equate malformed or BOM markers with a valid empty prefix',()=>{
 for(const raw of['\uFEFFGALLERY70_PHASE=ENTERED:0','prefix GALLERY70_PHASE=ENTERED:0','GALLERY70_PHASE=ASSEMBLY_READY:1','GALLERY70_PHASE=ENTERED:1\nGALLERY70_PHASE=ENTERED:2']){const v=collector.sampleFailureDiagnostic({stderr:raw});assert.equal(v.phaseState,'INVALID_PHASE_CHAIN');assert.deepEqual(v.phases,[])}
})
test('#70 body observation precedes guards and clock but leaves original phase location and PS statements intact',()=>{
 const ps=fs.readFileSync(path.join(root,'scripts/fixtures/app-gallery-reference-70.ps1'),'utf8'),marker="[Console]::Error.WriteLine('GALLERY70_BODY_ENTERED=1')";assert.equal(ps.split(marker).length,2);assert.ok(ps.indexOf(marker)<ps.indexOf("$ErrorActionPreference = 'Stop'"));assert.ok(ps.indexOf(marker)<ps.indexOf('$phaseClock ='));assert.ok(ps.indexOf("'GALLERY70_PHASE=ENTERED:'")>ps.indexOf('$phaseClock ='));
})

// Whole-source inverse anchor: verifies that lines 1–79 and 82–85 restore
// byte-for-byte to lines 1–79 and 81–84 of pre-a3ecd5f2 (0de4976d) SHA-256
// while pinning the exact literal emitter lines 80–81. Source anchor only, not PowerShell execution.
test('#70 cmdlet-free direct JSON emission preserves the complete signed sampler inverse', () => {
  const source = fs.readFileSync(path.join(root, 'scripts/fixtures/app-gallery-reference-70.ps1'), 'utf8')
  const oldLine = "  [ordered]@{entry=$EntryName; exeBytes=$written; exeSHA256=$exeHash; signatureStatus=$signature.Status.ToString(); certificateSHA256DER=$certificateHash; subject=$signature.SignerCertificate.Subject; collectedAtUTC=[DateTime]::UtcNow.ToString('o'); psVersion=$PSVersionTable.PSVersion.ToString(); machine='x64'; fileVersion=$fileVersion} | Microsoft.PowerShell.Utility\\ConvertTo-Json -Compress"
  const directLines = [
    "  $jsonString = { param($v) if ($null -eq $v) { return 'null' }; $s = [string]$v; $sb = [Text.StringBuilder]::new($s.Length + 2); [void]$sb.Append('\"'); for ($i = 0; $i -lt $s.Length; $i++) { $ch = $s[$i]; $cp = [int]$ch; if ($cp -eq 34) { [void]$sb.Append('\\\"') } elseif ($cp -eq 92) { [void]$sb.Append('\\\\') } elseif ($cp -eq 8) { [void]$sb.Append('\\b') } elseif ($cp -eq 12) { [void]$sb.Append('\\f') } elseif ($cp -eq 10) { [void]$sb.Append('\\n') } elseif ($cp -eq 13) { [void]$sb.Append('\\r') } elseif ($cp -eq 9) { [void]$sb.Append('\\t') } elseif ($cp -lt 32 -or $cp -gt 126) { [void]$sb.Append('\\u' + $cp.ToString('x4', [System.Globalization.CultureInfo]::InvariantCulture)) } else { [void]$sb.Append($ch) } }; [void]$sb.Append('\"'); return $sb.ToString() }",
    "  [Console]::Out.WriteLine([string]::Format([System.Globalization.CultureInfo]::InvariantCulture, '{{\"entry\":{0},\"exeBytes\":{1},\"exeSHA256\":{2},\"signatureStatus\":{3},\"certificateSHA256DER\":{4},\"subject\":{5},\"collectedAtUTC\":{6},\"psVersion\":{7},\"machine\":\"x64\",\"fileVersion\":{8}}}', [object[]]@((& $jsonString $EntryName), $written, (& $jsonString $exeHash), (& $jsonString ($signature.Status.ToString())), (& $jsonString $certificateHash), (& $jsonString ($signature.SignerCertificate.Subject)), (& $jsonString ([DateTime]::UtcNow.ToString('o'))), (& $jsonString ($PSVersionTable.PSVersion.ToString())), (& $jsonString $fileVersion))))",
  ].join('\n')
  const inverse = text => {
    const lf = text.replace(/\r\n/g, '\n')
    assert.equal(lf.split(directLines).length, 2, 'one exact cmdlet-free direct JSON emission replacing ConvertTo-Json')
    const restored = lf.replace(directLines, oldLine)
    assert.equal(createHash('sha256').update(restored).digest('hex'), "a44c7353317649beb41c807121af8cfc8601dd86999a66074e88f3244e8520cf", 'all original fields, expressions, native guards, budget and cleanup remain exact')
  }
  inverse(source)
  inverse(source.replace(/\r?\n/g, '\r\n'))
  for (const mutated of [
    source.replace('"certificateSHA256DER":{4}', '"certificateSHA256DER":"changed"'),
    source.replace("-cne 'Valid'", "-cne 'NotSigned'"),
    source.replace('} finally {', '} # removed-finally {'),
    source.replace('[Console]::Out.WriteLine', 'Write-Output'),
  ]) {
    assert.notEqual(mutated, source)
    assert.throws(() => inverse(mutated))
  }
})

// Production parseSample drift check against the actual checked-in hosted Windows
// witness (never a self-roundtrip of catalog strings) plus serialization edge & null controls.
test('#70 actual hosted Windows witness parses via production parseSample and matches catalog without subject drift', () => {
  const witness = JSON.parse(fs.readFileSync(path.join(root, 'docs/evidence/app-gallery-reference-70/hosted-windows-reference.json'), 'utf8'))
  assert.equal(witness.samples.length, catalog.length)
  for (let i = 0; i < catalog.length; i++) {
    const app = catalog[i]
    const sample = witness.samples[i]
    assert.equal(sample.token, app.token)
    assert.match(sample.nativeStdout, /^[\x0a\x0d\x20-\x7e]+$/, 'hosted nativeStdout must remain pure 7-bit ASCII on the wire')
    const parsed = parseSample(sample.nativeStdout, app)
    assert.equal(parsed.subject, sample.subject)
    assert.equal(parsed.subject, app.reference.observedSubject, `${app.token} catalog subject must match actual hosted witness`)
    assert.equal(parsed.certificateSHA256DER, app.reference.expectedCertificateSHA256DER)
    assert.equal(parsed.exeSHA256, app.reference.referenceEXESHA256)
    assert.equal(sample.packageSHA256, app.reference.packageSHA256)
    assert.equal(parsed.collectedAtUTC, sample.collectedAtUTC)
  }
  // Notepad++ true X.509 ST=Île-de-France must stay escaped as \u00ce on the wire
  // and never drift back to ASCII S=Ile-de-France.
  const nppSample = witness.samples[0]
  assert.ok(nppSample.nativeStdout.includes('S=\\u00cele-de-France'), 'wire JSON must escape non-ASCII Î as \\u00ce')
  const nppParsed = parseSample(nppSample.nativeStdout, catalog[0])
  assert.ok(nppParsed.subject.includes('S=Île-de-France'))
  assert.equal(nppParsed.subject.includes('S=Ile-de-France'), false)
  // Drift negative control: prior ASCII S=Ile-de-France would diverge from catalog.
  const asciiDrifted = nppSample.nativeStdout.replace('S=\\u00cele-de-France', 'S=Ile-de-France')
  assert.notEqual(parseSample(asciiDrifted, catalog[0]).subject, catalog[0].reference.observedSubject)
  // Production parseSample accepts valid ASCII-escaped backslash, controls, DEL, BMP, and surrogate pair,
  // and rejects null certificate/metadata fields with SAMPLE_WIRE.
  const baseObj = JSON.parse(nppSample.nativeStdout)
  const expectedEdgeSubject = 'CN="Test \\ Co" \b\f\n\r\t\u0000\u0001\u001f\u007f S=Île-de-France 中文 😀'
  const edgeWire = nppSample.nativeStdout.replace(
    `"subject":"E=don.h@free.fr, CN=\\"NOTEPAD++\\", O=\\"NOTEPAD++\\", L=Paris, S=\\u00cele-de-France, C=FR"`,
    `"subject":"CN=\\"Test \\\\ Co\\" \\b\\f\\n\\r\\t\\u0000\\u0001\\u001f\\u007f S=\\u00cele-de-France \\u4e2d\\u6587 \\ud83d\\ude00"`,
  )
  assert.notEqual(edgeWire, nppSample.nativeStdout)
  assert.match(edgeWire, /^[\x0a\x0d\x20-\x7e]+$/)
  assert.equal(parseSample(edgeWire, catalog[0]).subject, expectedEdgeSubject)
  for (const field of ['subject', 'fileVersion', 'certificateSHA256DER', 'signatureStatus']) {
    const mutated = JSON.stringify({ ...baseObj, [field]: null })
    assert.throws(() => parseSample(mutated, catalog[0]), /SAMPLE_WIRE/, `null ${field} must be rejected by parseSample`)
  }
})

// Safe Windows system/profile env allowlist for isolated PS 5.1 emitter tests:
// excludes PSModulePath (so PS7 paths never leak into PS 5.1) and all CI/auth secrets.
const EMITTER_PS51_SAFE_ENV_KEYS = new Set([
  'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'TEMP', 'TMP', 'PATH', 'PATHEXT', 'OS',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)',
])

function buildEmitterPs51Env(sourceEnv = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(sourceEnv || {})) {
    if (typeof value !== 'string') continue
    const upper = key.toUpperCase()
    if (upper === 'PSMODULEPATH' || !EMITTER_PS51_SAFE_ENV_KEYS.has(upper)) continue
    env[key] = value
  }
  return env
}

function buildEmitterPs51Argv(scriptPath) {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
}

// Bounded, redacted failure/completion observation for the isolated PS 5.1 emitter test.
// Distinguishes pre-body startup timeouts, mid-script stalls, and post-complete teardown
// stalls without echoing raw stdout, raw stderr, argv, paths, or env values.
function projectEmitterPs51Observation(result, elapsedMs) {
  const order = ['ENTERED', 'CASES_EMITTED', 'RECORDS_EMITTED', 'COMPLETE']
  const bodyMarker = 'GALLERY70_EMITTER_BODY_ENTERED=1'
  const rawStderr = result?.stderr
  const rawStdout = result?.stdout
  const stderrAvailable = typeof rawStderr === 'string' && rawStderr.length <= 65536
  const stdoutAvailable = typeof rawStdout === 'string' && rawStdout.length <= 65536
  let phaseState = rawStderr == null ? 'STDERR_MISSING'
    : typeof rawStderr !== 'string' ? 'STDERR_NONSTRING'
    : !stderrAvailable ? 'STDERR_LIMIT' : 'NO_PHASE_MARKERS'
  let bodyState = stderrAvailable ? 'NOT_OBSERVED' : 'UNAVAILABLE'
  const phases = []
  let last = -1, lastElapsed = -1, unexpectedStderrLines = 0
  if (stderrAvailable) {
    for (const line of rawStderr.split(/\r?\n/)) {
      if (line === '') continue
      if (line.includes('GALLERY70_EMITTER_BODY_ENTERED=')) {
        bodyState = line === bodyMarker && bodyState === 'NOT_OBSERVED'
          ? 'OBSERVED' : 'INVALID_BODY_MARKER'
        if (bodyState !== 'OBSERVED') unexpectedStderrLines++
        continue
      }
      if (line.includes('GALLERY70_EMITTER_PHASE=')) {
        const match = /^GALLERY70_EMITTER_PHASE=([A-Z_]+):(0|[1-9]\d{0,8})$/.exec(line)
        const index = match ? order.indexOf(match[1]) : -1
        const elapsed = match ? Number(match[2]) : -1
        if (phaseState === 'INVALID_PHASE_CHAIN' || index !== last + 1 || elapsed < lastElapsed) {
          phases.length = 0; phaseState = 'INVALID_PHASE_CHAIN'; unexpectedStderrLines++; continue
        }
        phases.push({ phase: order[index], elapsed_ms: elapsed })
        phaseState = 'VALID_PHASE_PREFIX'
        last = index; lastElapsed = elapsed
        continue
      }
      unexpectedStderrLines++
    }
  }
  const errCode = result?.error?.code
  const status = result?.status
  const signal = result?.signal
  const stdoutLines = stdoutAvailable
    ? (rawStdout.trimEnd() === '' ? 0 : rawStdout.trimEnd().split(/\r?\n/).length)
    : null
  return {
    kind: 'GALLERY70_EMITTER_TEST_OBSERVATION',
    bodyState,
    phaseState,
    phases,
    unexpectedStderrLines: stderrAvailable ? unexpectedStderrLines : null,
    stdoutLineCount: stdoutLines,
    stdoutCodeUnits: stdoutAvailable ? rawStdout.length : null,
    stderrCodeUnits: stderrAvailable ? rawStderr.length : null,
    errorCode: ['ETIMEDOUT', 'ENOENT', 'EACCES', 'EPERM', 'ENOBUFS', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(errCode) ? errCode : null,
    status: Number.isInteger(status) && status >= -2147483648 && status <= 4294967295 ? status : null,
    signal: ['SIGTERM', 'SIGKILL', 'SIGINT'].includes(signal) ? signal : null,
    elapsedMs: Number.isFinite(elapsedMs) && elapsedMs >= 0 ? Math.min(Math.round(elapsedMs), 3_600_000) : null,
  }
}

test('#70 PS 5.1 emitter test uses real -File argv, safe non-secret Windows env, and redacted phase boundaries', () => {
  const secret = 'SENTINEL_SECRET_VALUE_987654'
  const filteredEnv = buildEmitterPs51Env({
    SystemRoot: 'C:\\Windows',
    Path: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\runneradmin',
    LOCALAPPDATA: 'C:\\Users\\runneradmin\\AppData\\Local',
    PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules',
    PSMODULEPATH: 'C:\\other',
    GITHUB_TOKEN: secret,
    ACTIONS_RUNTIME_TOKEN: secret,
    CUSTOM_SECRET: secret,
  })
  assert.equal(filteredEnv.SystemRoot, 'C:\\Windows')
  assert.equal(filteredEnv.USERPROFILE, 'C:\\Users\\runneradmin')
  assert.equal(filteredEnv.LOCALAPPDATA, 'C:\\Users\\runneradmin\\AppData\\Local')
  assert.equal('PSModulePath' in filteredEnv, false)
  assert.equal('PSMODULEPATH' in filteredEnv, false)
  assert.equal(JSON.stringify(filteredEnv).includes(secret), false)

  const argv = buildEmitterPs51Argv('C:\\temp\\emitter-test.ps1')
  assert.deepEqual(argv, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\temp\\emitter-test.ps1'])
  assert.equal(argv.includes('-EncodedCommand'), false)
  assert.equal(argv.includes('-Command'), false)

  // Positive control: full 4-phase completion with CRLF or LF and zero unexpected stderr.
  for (const eol of ['\n', '\r\n']) {
    const ok = projectEmitterPs51Observation({
      status: 0,
      signal: null,
      stdout: Array.from({ length: 10 }, (_, i) => `line-${i}`).join(eol) + eol,
      stderr: [
        'GALLERY70_EMITTER_BODY_ENTERED=1',
        'GALLERY70_EMITTER_PHASE=ENTERED:1',
        'GALLERY70_EMITTER_PHASE=CASES_EMITTED:3',
        'GALLERY70_EMITTER_PHASE=RECORDS_EMITTED:5',
        'GALLERY70_EMITTER_PHASE=COMPLETE:6',
      ].join(eol) + eol,
    }, 2017.4)
    assert.equal(ok.bodyState, 'OBSERVED')
    assert.equal(ok.phaseState, 'VALID_PHASE_PREFIX')
    assert.equal(ok.phases.length, 4)
    assert.equal(ok.phases[3].phase, 'COMPLETE')
    assert.equal(ok.unexpectedStderrLines, 0)
    assert.equal(ok.stdoutLineCount, 10)
    assert.equal(ok.errorCode, null)
    assert.equal(ok.status, 0)
    assert.equal(ok.elapsedMs, 2017)
  }

  // Negative controls: distinguish pre-body, mid-script, and post-complete ETIMEDOUT and never leak raw text.
  const preBody = projectEmitterPs51Observation({
    error: Object.assign(new Error(`spawnSync ${secret} ETIMEDOUT`), { code: 'ETIMEDOUT', path: secret, spawnargs: [secret] }),
    status: null,
    signal: 'SIGTERM',
    stdout: '',
    stderr: '',
  }, 15155)
  assert.equal(preBody.bodyState, 'NOT_OBSERVED')
  assert.equal(preBody.phaseState, 'NO_PHASE_MARKERS')
  assert.deepEqual(preBody.phases, [])
  assert.equal(preBody.stdoutLineCount, 0)
  assert.equal(preBody.errorCode, 'ETIMEDOUT')
  assert.equal(preBody.signal, 'SIGTERM')
  assert.equal(JSON.stringify(preBody).includes(secret), false)

  const midScript = projectEmitterPs51Observation({
    error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    status: null,
    signal: 'SIGTERM',
    stdout: Array.from({ length: 7 }, () => secret).join('\n') + '\n',
    stderr: `GALLERY70_EMITTER_BODY_ENTERED=1\r\nGALLERY70_EMITTER_PHASE=ENTERED:12\r\nGALLERY70_EMITTER_PHASE=CASES_EMITTED:24\r\n${secret}\r\n`,
  }, 15002)
  assert.equal(midScript.bodyState, 'OBSERVED')
  assert.equal(midScript.phaseState, 'VALID_PHASE_PREFIX')
  assert.deepEqual(midScript.phases.map(p => p.phase), ['ENTERED', 'CASES_EMITTED'])
  assert.equal(midScript.unexpectedStderrLines, 1)
  assert.equal(midScript.stdoutLineCount, 7)
  assert.equal(JSON.stringify(midScript).includes(secret), false)

  const postComplete = projectEmitterPs51Observation({
    error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    status: null,
    signal: 'SIGTERM',
    stdout: Array.from({ length: 10 }, (_, i) => `ok-${i}`).join('\n') + '\n',
    stderr: [
      'GALLERY70_EMITTER_BODY_ENTERED=1',
      'GALLERY70_EMITTER_PHASE=ENTERED:5',
      'GALLERY70_EMITTER_PHASE=CASES_EMITTED:10',
      'GALLERY70_EMITTER_PHASE=RECORDS_EMITTED:15',
      'GALLERY70_EMITTER_PHASE=COMPLETE:16',
    ].join('\n') + '\n',
  }, 15010)
  assert.equal(postComplete.bodyState, 'OBSERVED')
  assert.equal(postComplete.phases.length, 4)
  assert.equal(postComplete.phases[3].phase, 'COMPLETE')
  assert.equal(postComplete.stdoutLineCount, 10)
  assert.equal(postComplete.errorCode, 'ETIMEDOUT')

  // Malformed/out-of-order/non-monotonic/duplicate/BOM markers and oversized streams reject cleanly.
  const badChain = projectEmitterPs51Observation({
    status: 0,
    stdout: '',
    stderr: 'GALLERY70_EMITTER_BODY_ENTERED=1\nGALLERY70_EMITTER_PHASE=COMPLETE:0\n',
  }, 10)
  assert.equal(badChain.phaseState, 'INVALID_PHASE_CHAIN')
  assert.deepEqual(badChain.phases, [])
  assert.equal(badChain.unexpectedStderrLines, 1)

  const nonMonotonic = projectEmitterPs51Observation({
    status: 0,
    stdout: '',
    stderr: 'GALLERY70_EMITTER_BODY_ENTERED=1\nGALLERY70_EMITTER_PHASE=ENTERED:5\nGALLERY70_EMITTER_PHASE=CASES_EMITTED:4\n',
  }, 10)
  assert.equal(nonMonotonic.phaseState, 'INVALID_PHASE_CHAIN')
  assert.deepEqual(nonMonotonic.phases, [])

  for (const badBody of [
    '\uFEFFGALLERY70_EMITTER_BODY_ENTERED=1\n',
    'GALLERY70_EMITTER_BODY_ENTERED=1\nGALLERY70_EMITTER_BODY_ENTERED=1\n',
  ]) {
    const res = projectEmitterPs51Observation({ status: 0, stdout: '', stderr: badBody }, 10)
    assert.equal(res.bodyState, 'INVALID_BODY_MARKER')
    assert.ok(res.unexpectedStderrLines >= 1)
  }

  const oversized = projectEmitterPs51Observation({ status: 0, stdout: 'x'.repeat(65537), stderr: 'y'.repeat(65537) }, 10)
  assert.equal(oversized.phaseState, 'STDERR_LIMIT')
  assert.equal(oversized.bodyState, 'UNAVAILABLE')
  assert.equal(oversized.stdoutLineCount, null)
})

// Isolated hosted Windows PS 5.1 behavioral test executing the exact extracted
// $jsonString helper (line 80) and Console::Out.WriteLine emitter (line 81) from
// app-gallery-reference-70.ps1 via the real -File entry with no network, binary
// download, or signature claim, preserving the 15s timeout and redacted phase bounds.
test('#70 hosted Windows PS 5.1 executes actual $jsonString emitter across backslash, controls, DEL, surrogate pair, and null', {
  skip: process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true'
    ? 'actual hosted Windows PowerShell 5.1 required'
    : false,
}, t => {
  const psLines = fs.readFileSync(path.join(root, 'scripts/fixtures/app-gallery-reference-70.ps1'), 'utf8').split(/\r?\n/)
  const jsonStringLine = psLines.find(line => line.trimStart().startsWith('$jsonString = '))
  const emitLine = psLines.find(line => line.includes('[Console]::Out.WriteLine([string]::Format('))
  assert.ok(jsonStringLine && emitLine, 'actual emitter lines 80-81 must exist in app-gallery-reference-70.ps1')
  const script = [
    "[Console]::Error.WriteLine('GALLERY70_EMITTER_BODY_ENTERED=1')",
    "$ErrorActionPreference = 'Stop'",
    "if ($PSVersionTable.PSEdition -cne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'PS51_REQUIRED' }",
    "$phaseClock = [System.Diagnostics.Stopwatch]::StartNew()",
    "[Console]::Error.WriteLine('GALLERY70_EMITTER_PHASE=ENTERED:' + $phaseClock.ElapsedMilliseconds)",
    jsonStringLine.trim(),
    "$cases = @(",
    "  ('CN=\"Test \\ Co\"'),",
    "  (([string][char]8) + ([char]12) + ([char]10) + ([char]13) + ([char]9) + ([char]0) + ([char]1) + ([char]31)),",
    "  ([string][char]127),",
    "  ('S=' + [char]0x00CE + 'le-de-France ' + [char]0x4E2D + [char]0x6587),",
    "  (([string][char]0xD83D) + ([char]0xDE00)),",
    "  (''),",
    "  ($null)",
    ")",
    "foreach ($c in $cases) { [Console]::Out.WriteLine((& $jsonString $c)) }",
    "[Console]::Error.WriteLine('GALLERY70_EMITTER_PHASE=CASES_EMITTED:' + $phaseClock.ElapsedMilliseconds)",
    `$EntryName = '${catalog[0].reference.referenceEXERelativePath}'`,
    "[long]$written = 8546288",
    `$exeHash = '${catalog[0].reference.referenceEXESHA256}'`,
    `$certificateHash = '${catalog[0].reference.expectedCertificateSHA256DER}'`,
    "$edgeSubject = 'CN=\"Test \\ Co\" ' + ([char]8) + ([char]12) + ([char]10) + ([char]13) + ([char]9) + ([char]0) + ([char]1) + ([char]31) + ([char]127) + ' S=' + ([char]0x00CE) + 'le-de-France ' + ([char]0x4E2D) + ([char]0x6587) + ' ' + ([char]0xD83D) + ([char]0xDE00)",
    "$signature = [pscustomobject]@{ Status = 'Valid'; SignerCertificate = [pscustomobject]@{ Subject = $edgeSubject } }",
    `$fileVersion = '${catalog[0].reference.release}'`,
    emitLine.trim(),
    "$fileVersion = $null",
    emitLine.trim(),
    `$fileVersion = '${catalog[0].reference.release}'`,
    "$signature = [pscustomobject]@{ Status = 'Valid'; SignerCertificate = [pscustomobject]@{ Subject = $null } }",
    emitLine.trim(),
    "[Console]::Error.WriteLine('GALLERY70_EMITTER_PHASE=RECORDS_EMITTED:' + $phaseClock.ElapsedMilliseconds)",
    "[Console]::Error.WriteLine('GALLERY70_EMITTER_PHASE=COMPLETE:' + $phaseClock.ElapsedMilliseconds)",
  ].join('\r\n') + '\r\n'
  assert.match(script, /^[\r\n\x20-\x7e]+$/, 'synthesized PS 5.1 test file must remain pure 7-bit ASCII')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-gallery70-emitter-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const scriptPath = path.join(dir, 'emitter-test.ps1')
  fs.writeFileSync(scriptPath, script, { flag: 'wx', mode: 0o600, encoding: 'utf8' })
  const env = buildEmitterPs51Env(process.env)
  const startedAt = Date.now()
  const actual = spawnSync(
    path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    buildEmitterPs51Argv(scriptPath),
    { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 15000, maxBuffer: 65536 },
  )
  const obs = projectEmitterPs51Observation(actual, Date.now() - startedAt)
  if (actual.error !== undefined || actual.status !== 0 || obs.bodyState !== 'OBSERVED' ||
      obs.phaseState !== 'VALID_PHASE_PREFIX' || obs.phases.length !== 4 || obs.unexpectedStderrLines !== 0) {
    assert.fail('GALLERY70_EMITTER_PS51_FAILED ' + JSON.stringify(obs))
  }
  const lines = actual.stdout.trimEnd().split(/\r?\n/)
  assert.equal(lines.length, 10)
  for (const line of lines) assert.match(line, /^[\x20-\x7e]+$/, 'PS 5.1 emitter must output pure 7-bit ASCII')
  assert.equal(lines[0], '"CN=\\"Test \\\\ Co\\""')
  assert.equal(lines[1], '"\\b\\f\\n\\r\\t\\u0000\\u0001\\u001f"')
  assert.equal(lines[2], '"\\u007f"')
  assert.equal(lines[3], '"S=\\u00cele-de-France \\u4e2d\\u6587"')
  assert.equal(lines[4], '"\\ud83d\\ude00"')
  assert.equal(lines[5], '""')
  assert.equal(lines[6], 'null')
  const expectedEdgeSubject = 'CN="Test \\ Co" \b\f\n\r\t\u0000\u0001\u001f\u007f S=Île-de-France 中文 😀'
  assert.equal(parseSample(lines[7], catalog[0]).subject, expectedEdgeSubject)
  assert.ok(lines[8].includes('"fileVersion":null'))
  assert.throws(() => parseSample(lines[8], catalog[0]), /SAMPLE_WIRE/)
  assert.ok(lines[9].includes('"subject":null'))
  assert.throws(() => parseSample(lines[9], catalog[0]), /SAMPLE_WIRE/)
})

// Exercise the finite-stage contract through the existing CI test entry.
import "./app-gallery-failure-stage-incident.test.mjs"
