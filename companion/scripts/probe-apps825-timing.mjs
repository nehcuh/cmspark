/**
 * THROWAWAY probe for #1046 windows-native step 17 / activity-apps-825 test 6.
 *
 * Measures the POST-FIX shape: one PowerShell process per scale, each on the
 * unmodified production PS_DEFAULT_TIMEOUT_MS=15000. Also settles whether
 * `ConvertTo-Json -InputObject @($results)` unwraps a single-element array.
 *
 * Not a test. Deleted once the evidence is collected.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const companion = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ps1 = path.join(companion, 'src', 'host-use', 'win', 'scripts', 'activity-windows.ps1')
const source = fs.readFileSync(ps1, 'utf8')

function appsProducerParts825(src) {
  const eol = src.includes('\r\n') ? '\r\n' : '\n'
  const functions = src.slice(src.indexOf('function Process-Identity'), src.indexOf('function Window-Info'))
  const start = src.indexOf(`if ($Mode -eq 'Apps') {${eol}  # Window observations`)
  const end = src.indexOf(`} else {${eol}  $h =`, start)
  if (start < 0 || end <= start) throw new Error('APPS_BLOCK_NOT_FOUND')
  if (!functions.includes('function App-Name')) throw new Error('APP_NAME_NOT_FOUND')
  return { functions, body: src.slice(start, end) + '}' }
}

const { functions, body } = appsProducerParts825(source)

const ADD_TYPE = `Add-Type -TypeDefinition 'using System; public class ActivityWindows758 { public static IntPtr[] Windows(){return new IntPtr[0];} public static string Desktop(){return "Default";} }'`

const ROWS = `$fixtureList825=New-Object 'System.Collections.Generic.List[object]'
  for ($index=0;$index -lt $count;$index++) {
    $name=if($index -eq ($count-1)){'AChat'}else{'ZBackground'+$index}
    if ($count -eq 7 -and $index -lt 6) { $name=@('Suite','Suite','suite','SuiteX',('Suite'+[char]0+'X'),('Suite'+[char]0x4e2d))[$index] }
    $fixtureList825.Add([pscustomobject]@{Id=$index+1;SessionId=825;Path=[IO.Path]::Combine($Root,'fake-'+$index+'.exe');ProcessName=$name})
  }
  $fixtureList825.Add([pscustomobject]@{Id=5000;SessionId=826;Path=[IO.Path]::Combine($Root,'foreign.exe');ProcessName='Foreign'})
  $fixtureList825.Add([pscustomobject]@{Id=5001;SessionId=825;Path=[IO.Path]::Combine($Root,'keepass.exe');ProcessName='Protected'})
  $fixtureList825.Add([pscustomobject]@{Id=5002;SessionId=825;Path='';ProcessName='Unresolved'})
  $fixtureList825.Add([pscustomobject]@{Id=5003;SessionId=825;Path=$fixtureList825[0].Path;ProcessName=$fixtureList825[0].ProcessName})
  $script:fixtureRows=$fixtureList825.ToArray()`

/** Byte-for-byte the post-fix template the test now writes. */
function singleCountScript() {
  return `param([string]$Root,[int]$Count)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
${ADD_TYPE}
$ownSession=825
$Mode='Apps'
${functions}
function Get-Process { param($ErrorAction) return $script:fixtureRows }
function Invoke-Apps825 {
${body}
}
$results=@()
foreach ($count in @($Count)) {
  ${ROWS}
  try { $raw=Invoke-Apps825; $results += [ordered]@{count=$count;raw=[string]$raw;error=$null} }
  catch { $results += [ordered]@{count=$count;raw=$null;error=[string]$_.Exception.Message} }
}
ConvertTo-Json -Depth 4 -Compress -InputObject @($results)
`
}

const PS_DEFAULT_TIMEOUT_MS = 15000

async function runPs(script, args, timeoutMs = PS_DEFAULT_TIMEOUT_MS) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PSMODULEPATH') delete env[key]
  const started = Date.now()
  try {
    const result = await execFileAsync(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { encoding: 'utf-8', env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
    )
    return { ok: true, wall_ms: Date.now() - started, stdout: String(result.stdout) }
  } catch (error) {
    return {
      ok: false, wall_ms: Date.now() - started,
      code: Number.isSafeInteger(error?.code) ? error.code : null,
      killed: typeof error?.killed === 'boolean' ? error.killed : null,
      signal: error?.signal ?? null, stderr: String(error?.stderr ?? '').slice(0, 400),
    }
  }
}

function write(name, text) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-apps825-'))
  const script = path.join(directory, name)
  fs.writeFileSync(script, text, { flag: 'wx' })
  return { directory, script }
}

const report = (label, value) => console.log(`PROBE ${label} ${JSON.stringify(value)}`)

function summarize(r) {
  const summary = { ok: r.ok, wall_ms: r.wall_ms, code: r.code, killed: r.killed, signal: r.signal, stderr: r.stderr }
  if (!r.ok) return summary
  const trimmed = r.stdout.trim()
  summary.stdout_head = trimmed.slice(0, 40)
  summary.stdout_tail = trimmed.slice(-40)
  summary.is_array = trimmed.startsWith('[')
  try {
    const parsed = JSON.parse(trimmed)
    const rows = Array.isArray(parsed) ? parsed : [parsed]
    summary.parsed_shape = Array.isArray(parsed) ? 'array' : 'object'
    summary.counts = rows.map((row) => row.count)
    summary.errors = rows.map((row) => row.error)
    summary.raw_bytes = rows.map((row) => (row.raw ? row.raw.length : 0))
  } catch (error) { summary.parse_error = String(error?.message) }
  return summary
}

// (1) settle the single-element ConvertTo-Json shape, one process per scale
const fixture = write('producer.ps1', singleCountScript())
for (const count of [201, 4096, 4097, 7]) {
  report(`single#${count}`, summarize(await runPs(fixture.script, ['-Root', fixture.directory, '-Count', String(count)])))
}

// (2) each scale alone, production 15s budget, three repetitions
for (const count of [201, 4096, 4097, 7]) {
  const walls = []
  for (let i = 0; i < 3; i++) {
    const r = await runPs(fixture.script, ['-Root', fixture.directory, '-Count', String(count)])
    walls.push({ ok: r.ok, wall_ms: r.wall_ms, killed: r.killed, signal: r.signal })
  }
  report(`repeat#${count}`, walls)
}
fs.rmSync(fixture.directory, { recursive: true, force: true })

// (3) the heaviest single scale under census-like contention, still on the
// production 15s budget — the constraint the coordinator asked to preserve.
async function loadedGroup(label, count, parallel) {
  const runs = await Promise.all(Array.from({ length: parallel }, (_, index) => {
    const { directory, script } = write(`producer-${index}.ps1`, singleCountScript())
    return runPs(script, ['-Root', directory, '-Count', String(count)]).then((r) => {
      fs.rmSync(directory, { recursive: true, force: true })
      return summarize(r)
    })
  }))
  report(label, runs)
}
await loadedGroup('loaded-4096-p8', 4096, 8)
await loadedGroup('loaded-4096-p12', 4096, 12)
await loadedGroup('loaded-4097-p12', 4097, 12)

// (4) the real compiled test through the real runner
const testFile = path.join(companion, '.test-dist', 'tests', 'activity-apps-825.test.js')
if (fs.existsSync(testFile)) {
  const r = spawnSync(process.execPath, [path.join(companion, 'scripts', 'run-tests.mjs'), '.test-dist/tests/activity-apps-825.test.js'], {
    cwd: companion, stdio: 'inherit', env: { ...process.env },
  })
  report('realtest', { status: r.status, signal: r.signal })
} else {
  report('realtest', { skipped: 'NO_TEST_DIST' })
}
