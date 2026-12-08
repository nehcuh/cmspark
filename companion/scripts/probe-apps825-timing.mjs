/**
 * THROWAWAY probe for #1046 windows-native step 17 / activity-apps-825 test 6.
 *
 * Purpose: attribute the wall time of the Apps producer fixture to
 *   (a) host cost      — powershell.exe spawn + Add-Type C# compile
 *   (b) fixture cost   — synthetic row construction + ConvertTo-Json
 *   (c) enumerator     — the real Apps block extracted from activity-windows.ps1
 * so the timeout failure can be attributed to the right component.
 *
 * Not a test. Deleted once the evidence is collected.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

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

/** Byte-for-byte the template the test writes, minus the outer try/finally. */
function verbatimScript() {
  return `param([string]$Root)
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
foreach ($count in @(201,4096,4097,7)) {
  ${ROWS}
  try { $raw=Invoke-Apps825; $results += [ordered]@{count=$count;raw=[string]$raw;error=$null} }
  catch { $results += [ordered]@{count=$count;raw=$null;error=[string]$_.Exception.Message} }
}
ConvertTo-Json -Depth 4 -Compress -InputObject @($results)
`
}

/** Same work, plus per-phase Stopwatch attribution. Semantics unchanged. */
function instrumentedScript() {
  return `param([string]$Root)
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
$timings=@()
foreach ($count in @(201,4096,4097,7)) {
  $swBuild=[Diagnostics.Stopwatch]::StartNew()
  ${ROWS}
  $swBuild.Stop()
  $swInvoke=[Diagnostics.Stopwatch]::StartNew()
  try { $raw=Invoke-Apps825; $results += [ordered]@{count=$count;raw=[string]$raw;error=$null} }
  catch { $results += [ordered]@{count=$count;raw=$null;error=[string]$_.Exception.Message} }
  $swInvoke.Stop()
  $timings += [ordered]@{count=$count;build_ms=$swBuild.ElapsedMilliseconds;invoke_ms=$swInvoke.ElapsedMilliseconds}
}
$swJson=[Diagnostics.Stopwatch]::StartNew()
$json=ConvertTo-Json -Depth 4 -Compress -InputObject @($results)
$swJson.Stop()
ConvertTo-Json -Depth 4 -Compress -InputObject ([ordered]@{timings=$timings;json_ms=$swJson.ElapsedMilliseconds;json_bytes=$json.Length;results=$results})
`
}

/** Host-only cost: spawn + Add-Type compile + one tiny JSON. */
function preambleScript() {
  return `param([string]$Root)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
${ADD_TYPE}
ConvertTo-Json -Depth 4 -Compress -InputObject @([ordered]@{ok=$true})
`
}

async function runPs(script, args, timeoutMs) {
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
      ok: false,
      wall_ms: Date.now() - started,
      code: Number.isSafeInteger(error?.code) ? error.code : null,
      killed: typeof error?.killed === 'boolean' ? error.killed : null,
      signal: error?.signal ?? null,
      stderr: String(error?.stderr ?? '').slice(0, 400),
    }
  }
}

function write(name, text) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-apps825-'))
  const script = path.join(directory, name)
  fs.writeFileSync(script, text, { flag: 'wx' })
  return { directory, script }
}

function report(label, value) {
  console.log(`PROBE ${label} ${JSON.stringify(value)}`)
}

const PREAMBLE_TIMEOUT = 120_000
const WORK_TIMEOUT = 300_000

// (1) host cost only
for (let i = 0; i < 3; i++) {
  const { directory, script } = write('preamble.ps1', preambleScript())
  const r = await runPs(script, ['-Root', directory], PREAMBLE_TIMEOUT)
  report(`preamble#${i}`, { ok: r.ok, wall_ms: r.wall_ms, code: r.code, killed: r.killed, signal: r.signal })
  fs.rmSync(directory, { recursive: true, force: true })
}

// (2) verbatim fixture, generous timeout — real total cost
for (let i = 0; i < 3; i++) {
  const { directory, script } = write('producer.ps1', verbatimScript())
  const r = await runPs(script, ['-Root', directory], WORK_TIMEOUT)
  let summary = { ok: r.ok, wall_ms: r.wall_ms, code: r.code, killed: r.killed, signal: r.signal, stderr: r.stderr }
  if (r.ok) {
    try {
      const parsed = JSON.parse(r.stdout)
      summary.counts = parsed.map((row) => row.count)
      summary.errors = parsed.map((row) => row.error)
      summary.raw_bytes = parsed.map((row) => (row.raw ? row.raw.length : 0))
    } catch (error) {
      summary.parse_error = String(error?.message)
    }
  }
  report(`verbatim#${i}`, summary)
  fs.rmSync(directory, { recursive: true, force: true })
}

// (3) instrumented — per-phase attribution
for (let i = 0; i < 2; i++) {
  const { directory, script } = write('producer-timed.ps1', instrumentedScript())
  const r = await runPs(script, ['-Root', directory], WORK_TIMEOUT)
  let summary = { ok: r.ok, wall_ms: r.wall_ms, code: r.code, killed: r.killed, signal: r.signal, stderr: r.stderr }
  if (r.ok) {
    try {
      const parsed = JSON.parse(r.stdout)
      summary.timings = parsed.timings
      summary.json_ms = parsed.json_ms
      summary.json_bytes = parsed.json_bytes
      summary.counts = parsed.results.map((row) => row.count)
      summary.errors = parsed.results.map((row) => row.error)
      const sum = parsed.timings.reduce((acc, row) => acc + row.build_ms + row.invoke_ms, 0) + parsed.json_ms
      summary.attributed_ms = sum
      summary.unattributed_ms = r.wall_ms - sum
    } catch (error) {
      summary.parse_error = String(error?.message)
    }
  }
  report(`instrumented#${i}`, summary)
  fs.rmSync(directory, { recursive: true, force: true })
}

// (4) same input under census-like contention, pre-fix budget vs post-fix budget.
// Four concurrent fixtures on a 2-vCPU windows-latest runner reproduce the
// 1.3-2.4x slowdown seen in the failing census lane. Only the runPs budget
// differs between the two groups; the 8401-row input is byte-identical.
async function loadedGroup(label, timeoutMs, parallel) {
  const runs = await Promise.all(Array.from({ length: parallel }, (_, index) => {
    const { directory, script } = write(`producer-${index}.ps1`, verbatimScript())
    return runPs(script, ['-Root', directory], timeoutMs).then((r) => {
      fs.rmSync(directory, { recursive: true, force: true })
      const summary = { ok: r.ok, wall_ms: r.wall_ms, code: r.code, killed: r.killed, signal: r.signal, stderr: r.stderr }
      if (r.ok) {
        try {
          const parsed = JSON.parse(r.stdout)
          summary.counts = parsed.map((row) => row.count)
          summary.errors = parsed.map((row) => row.error)
          summary.raw_bytes = parsed.map((row) => (row.raw ? row.raw.length : 0))
        } catch (error) { summary.parse_error = String(error?.message) }
      }
      return summary
    })
  }))
  report(label, runs)
}
await loadedGroup('loaded-prefix-15000-p8', 15_000, 8)
await loadedGroup('loaded-postfix-60000-p8', 60_000, 8)
await loadedGroup('loaded-prefix-15000-p12', 15_000, 12)
await loadedGroup('loaded-postfix-60000-p12', 60_000, 12)

// (5) the real compiled test through the real runner (sets CMSPARK_TEST_RUN_DIR)
const testFile = path.join(companion, '.test-dist', 'tests', 'activity-apps-825.test.js')
if (fs.existsSync(testFile)) {
  const r = spawnSync(process.execPath, [path.join(companion, 'scripts', 'run-tests.mjs'), '.test-dist/tests/activity-apps-825.test.js'], {
    cwd: companion, stdio: 'inherit', env: { ...process.env },
  })
  report('realtest', { status: r.status, signal: r.signal })
} else {
  report('realtest', { skipped: 'NO_TEST_DIST' })
}
