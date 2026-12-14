import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { channel } from 'node:diagnostics_channel'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { isDeepStrictEqual, promisify } from 'node:util'
import WebSocket from 'ws'
import yaml from 'js-yaml'
import { planSummonerShellOpen, resolveSummonerBrowserPath } from '../src/summoner/shell-open'

const gesture = process.env.CMSPARK_QUICK_CHAT_GESTURE
const enabled = process.platform === 'win32' && process.env.CMSPARK_QUICK_CHAT_WINDOWS_917 === '1' && (gesture === 'left' || gesture === 'right')
const execFileAsync = promisify(execFile)
const { observeQuickChatChildren, observeQuickChatDocument, parseHandoffReceipt, uptimeTick } = require(path.resolve('tests/fixtures/quick-chat-windows-children.cjs'))

class Cdp {
  private sequence = 0
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  private failed = false

  constructor(private socket: WebSocket) {
    socket.on('message', raw => {
      let value: any
      try { value = JSON.parse(String(raw)) } catch { return }
      if (!value.id) return
      const entry = this.pending.get(value.id)
      if (!entry) return
      this.pending.delete(value.id)
      clearTimeout(entry.timer)
      value.error ? entry.reject(new Error(value.error.message || 'CDP_REJECTED')) : entry.resolve(value.result)
    })
    const close = () => {
      if (this.failed) return
      this.failed = true
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(new Error('CDP_CLOSED'))
      }
      this.pending.clear()
    }
    socket.on('close', close)
    socket.on('error', close)
  }

  // A call ends by its own timeout, 15 s unless its caller, which keeps one budget for several
  // calls, gives it less.
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15_000): Promise<any> {
    if (this.failed) return Promise.reject(new Error('CDP_CLOSED'))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CDP_TIMEOUT:' + method))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  async attach(targetId: string, timeoutMs = 15_000): Promise<string> {
    const result = await this.call('Target.attachToTarget', { targetId, flatten: true }, undefined, timeoutMs)
    return result.sessionId
  }

  close(): void {
    this.socket.terminate()
  }

  async evaluate(sessionId: string, expression: string, timeoutMs = 15_000): Promise<any> {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs)
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result?.value
  }
}

async function connect(url: string, handshakeTimeoutMs = 5000): Promise<Cdp> {
  const socket = new WebSocket(url, { handshakeTimeout: handshakeTimeoutMs })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  return new Cdp(socket)
}

function exit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
}

async function waitFor<T>(
  probe: () => Promise<T | false> | T | false,
  timeoutMs = 15_000,
  onSample?: (value: T | false, deadlineDeltaMs: number) => void,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    const deadlineDeltaMs = Date.now() - deadline
    onSample?.(value, deadlineDeltaMs)
    if (deadlineDeltaMs >= 0) throw new Error('WAIT_TIMEOUT')
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

function appBrowserExitWaiter(ids: number[], probe: (id: number, signal: 0) => boolean = process.kill) {
  assert.ok(ids.length && ids.every(id => Number.isSafeInteger(id) && id > 0), 'expected positive app browser process IDs')
  const pending = new Set(ids)
  let completion: Promise<true> | undefined
  return () => completion ??= waitFor<true>(() => {
    for (const id of pending) {
      try { probe(id, 0) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') pending.delete(id)
      }
    }
    return pending.size === 0
  })
}

// The disk load of a dispatched experiment has two limits, so that no run waits on it. The
// fixture ends by itself at a cap that counts from the moment its script began and that a caller
// cannot raise above this ceiling; and the side that started it ends the process a minute after
// that ceiling, whatever the fixture is doing then.
const DISK_LOAD_CEILING_MS = 240_000
const DISK_LOAD_KILL_MS = DISK_LOAD_CEILING_MS + 60_000
type DiskLoadFiles = { output: string; stop: string; ready: string }
function startDiskLoadFixture(powershell: string, files: DiskLoadFiles, options: {
  threads: number
  exclude: string
  env: NodeJS.ProcessEnv
  roots?: string[]
  maxMs?: number
}) {
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('tests/fixtures/quick-chat-windows-diskload.ps1'),
    '-OutputFile', files.output, '-StopFile', files.stop, '-ReadyFile', files.ready,
    '-Threads', String(options.threads), '-ExcludeDirectory', options.exclude]
  if (options.roots) for (const directory of options.roots) args.push('-Root', directory)
  if (options.maxMs !== undefined) args.push('-MaxMs', String(options.maxMs))
  return spawn(powershell, args, { cwd: path.resolve('.'), env: options.env, stdio: 'ignore', windowsHide: true, timeout: DISK_LOAD_KILL_MS })
}
// What the fixture wrote, one object per line.
function diskLoadRows(file: string): any[] {
  return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
}

async function requestAppCleanup(tray: ChildProcess) {
  if (!tray.connected) return 'unconfirmed'
  let result: string | undefined
  const onReply = (reply: unknown) => {
    result = reply === 'reaped' || reply === 'already-exited' || reply === 'unowned' ? reply : 'unconfirmed'
  }
  tray.once('message', onReply)
  try {
    tray.send('reap-quick-chat-app', error => { if (error) result = 'unconfirmed' })
    return await waitFor(() => result || (!tray.connected && 'unconfirmed'))
  } finally {
    tray.off('message', onReply)
  }
}

// Conditions that only a dispatched experiment adds beside the acceptance's own flow: readers
// that keep the disk busy, and leaving out the first launch of the app browser that every other
// run takes ahead of the real gesture, so that the gesture itself meets that cold launch.
// A push or pull request run carries neither, and a name that is not one of these is refused, so
// that no run is read as an experiment it did not run. A load names one reader at the least: a
// name for no reader is not an experiment and is refused like any other unknown name.
type QuickChatExperiment = { loadThreads: number; timedCold: boolean }
function parseQuickChatExperiment(value: string): QuickChatExperiment {
  const parts = value ? value.split('+') : []
  const timedCold = parts.filter(part => part === 'timed-cold').length
  const loads = parts.filter(part => /^load-[1-9]\d?$/.test(part))
  if (parts.some(part => part !== 'timed-cold' && !/^load-[1-9]\d?$/.test(part)) || parts.length !== timedCold + loads.length || timedCold > 1 || loads.length > 1) {
    throw new Error('UNKNOWN_QUICK_CHAT_EXPERIMENT:' + value)
  }
  return { loadThreads: loads.length ? Number(loads[0].slice(5)) : 0, timedCold: timedCold === 1 }
}

// The launch rounds a dispatched experiment takes after the acceptance's own first launch, which
// round 0 is. They separate what the machine spends on a first launch from what it spends on
// every launch, which is a diagnostic and not a condition of the result: a run without an
// experiment takes none, so that nothing which is not the acceptance runs beside a plain one.
function warmLaunchRounds(experiment: QuickChatExperiment): number[] {
  return experiment.loadThreads || experiment.timedCold ? [1, 2] : []
}

// The step of a control launch, by the order it takes them.
type LaunchStep = 'start' | 'port' | 'connect' | 'page' | 'attach' | 'document' | 'processes'
// What a launch that did not finish reports of its error: a code, and where that code needs one,
// a name this test or the runtime owns. Never the text of the error, which can name a path of
// the machine. A call is never given more time than the launch has left, so a call that timed
// out with nothing left is the launch's budget ending.
function failureCode(error: unknown, budgetEnded = false): { code: string; detail?: string } {
  const text = error instanceof Error ? error.message : ''
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code
  if (text === 'WAIT_TIMEOUT' || text === 'CDP_CLOSED' || text === 'CDP_REJECTED') return { code: text }
  if (text === 'Opening handshake has timed out') return { code: budgetEnded ? 'WAIT_TIMEOUT' : 'CONNECT_TIMEOUT' }
  // The method is one this test calls; the identifier is one of the runtime's own.
  const timeout = /^CDP_TIMEOUT:([A-Za-z]+(?:\.[A-Za-z]+)?)$/.exec(text)
  if (timeout) return budgetEnded ? { code: 'WAIT_TIMEOUT' } : { code: 'CDP_TIMEOUT', detail: timeout[1] }
  if (code === 'ERR_ASSERTION') return { code: 'ASSERTION' }
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code)) return { code: 'SYSTEM', detail: code }
  return { code: 'OTHER' }
}

// What a launch of the app browser ahead of the real gesture reports about itself.
type FirstLaunchReceipt = {
  skipped?: string
  failure?: { code: string; step: LaunchStep; afterMs: number; detail?: string }
  closed?: boolean
}

// A failure row of the machine pulse's or the disk load's ledger, as the log repeats it: the
// steps and types by name, and numbers within their bounds. Whatever else a row might hold is
// not repeated.
function ledgerError(row: any) {
  const word = (value: unknown, pattern: string) => (typeof value === 'string' && new RegExp(pattern).test(value) ? value : undefined)
  const within = (value: unknown, most: number) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most ? value : undefined)
  return {
    stage: word(row?.stage, '^[a-z-]{1,24}$') ?? 'other', where: word(row?.where, '^[a-z-]{1,24}$'),
    category: word(row?.category, '^[A-Za-z]{1,40}$'), type: word(row?.type, '^[A-Za-z]{1,40}$') ?? 'other', innerType: word(row?.innerType, '^[A-Za-z]{1,40}$'),
    code: word(row?.code, '^(?:NT_[0-9A-F]{8}|TCP_[0-9A-F]{8})$'), hresult: word(row?.hresult, '^0x[0-9A-F]{8}$'),
    native: within(row?.native, 65535), length: within(row?.length, 100000), line: within(row?.line, 100000), n: within(row?.n, 1000000),
  }
}

// The first launch of the app browser on a machine spends time that is the machine's, not the
// gesture's: it pages its own files in from the disk, about 320 MB before its port file exists,
// and its first navigation and first renderer start late as well. The foreground budget of the
// real gesture is ten seconds from the menu release, and on a hosted runner that launch alone
// can exceed it. So between the tray's readiness and the real menu gesture the acceptance takes
// that launch ahead of the gesture, in this order: the disk load of a dispatched experiment,
// the first launch, then the menu. The first launch is timed and recorded on its own and must be
// closed, with nothing of it left, before the gesture; otherwise the run fails there, under its
// own code, instead of going on to the gesture. Only a dispatched experiment that names
// `timed-cold` leaves it out.
async function menuAfterFirstLaunch<T>(experiment: QuickChatExperiment, steps: {
  load: () => Promise<unknown>
  firstLaunch: () => Promise<FirstLaunchReceipt>
  stage: (stage: string) => void
  note: (line: string) => void
  menuStage: string
  openMenu: () => Promise<T>
}): Promise<T> {
  if (experiment.loadThreads) await steps.load()
  if (!experiment.timedCold) {
    steps.stage('APP_BROWSER_FIRST_LAUNCH')
    const first = await steps.firstLaunch()
    steps.note('COLD_LAUNCH_CONTROL_917 ' + JSON.stringify(first))
    assert.equal(first.skipped, undefined, 'the first launch must run before the gesture: ' + first.skipped)
    assert.equal(first.failure, undefined, 'the first launch of the app browser must finish on this machine: ' + JSON.stringify(first.failure))
    if (first.closed !== true) steps.stage('APP_BROWSER_FIRST_LAUNCH_EXIT')
    assert.equal(first.closed, true, 'the first launch must be closed, with nothing of it left, before the gesture')
    steps.stage(steps.menuStage)
  }
  return await steps.openMenu()
}

function readAppPort(file: string, observe: (state: string) => void) {
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)
    const valid = lines.length === 2 && /^\d+$/.test(lines[0]) && lines[1].startsWith('/devtools/browser/')
    observe(valid ? 'port-valid' : 'port-invalid')
    return valid && lines
  } catch (error) {
    observe((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'port-missing' : 'port-unreadable')
    return false
  }
}

test('the app port probe distinguishes a missing, incomplete and valid dedicated file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-chat-port-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'DevToolsActivePort')
  const states: string[] = []
  const probe = () => readAppPort(file, value => states.push(value))
  assert.equal(probe(), false)
  fs.writeFileSync(file, '23407\n')
  assert.equal(probe(), false)
  fs.writeFileSync(file, '23407\r\n/devtools/browser/fixture')
  assert.deepEqual(probe(), ['23407', '/devtools/browser/fixture'])
  assert.deepEqual(states, ['port-missing', 'port-invalid', 'port-valid'])
})

test('a dispatched quick-chat experiment names one disk load and, to leave out the first launch, timed-cold', () => {
  assert.deepEqual(parseQuickChatExperiment(''), { loadThreads: 0, timedCold: false })
  assert.deepEqual(parseQuickChatExperiment('load-4'), { loadThreads: 4, timedCold: false })
  assert.deepEqual(parseQuickChatExperiment('timed-cold'), { loadThreads: 0, timedCold: true })
  assert.deepEqual(parseQuickChatExperiment('timed-cold+load-8'), { loadThreads: 8, timedCold: true })
  assert.deepEqual(parseQuickChatExperiment('load-2+timed-cold'), { loadThreads: 2, timedCold: true })
  for (const unknown of ['none', 'cold-control', 'cold-control+load-2', 'timed-cold+timed-cold', 'timed-cold+cold-control', 'load-2+load-4',
    'load-', 'load-0', 'load-00', 'load-01', 'load-123', 'warm', ' timed-cold', 'timed-cold+', '+load-2', 'Timed-Cold']) {
    assert.throws(() => parseQuickChatExperiment(unknown), /UNKNOWN_QUICK_CHAT_EXPERIMENT:/, unknown)
  }
})

test('the diagnostic launch rounds after the first one belong to a dispatched experiment only', () => {
  // A plain run, a push, a pull request or a dispatch without an input, takes none of them.
  assert.deepEqual(warmLaunchRounds(parseQuickChatExperiment('')), [])
  assert.deepEqual(warmLaunchRounds(parseQuickChatExperiment('load-8')), [1, 2])
  assert.deepEqual(warmLaunchRounds(parseQuickChatExperiment('timed-cold')), [1, 2])
  assert.deepEqual(warmLaunchRounds(parseQuickChatExperiment('timed-cold+load-8')), [1, 2])
})

test('a launch that did not finish reports a code and names of its own, never the text of its error', () => {
  const path = 'C:\\controlled\\' + 'private\\browser.exe'
  const reported = (error: unknown) => JSON.stringify(failureCode(error))
  assert.deepEqual(failureCode(new Error('WAIT_TIMEOUT')), { code: 'WAIT_TIMEOUT' })
  assert.deepEqual(failureCode(new Error('CDP_CLOSED')), { code: 'CDP_CLOSED' })
  assert.deepEqual(failureCode(new Error('CDP_REJECTED')), { code: 'CDP_REJECTED' })
  assert.deepEqual(failureCode(new Error('Opening handshake has timed out')), { code: 'CONNECT_TIMEOUT' })
  assert.deepEqual(failureCode(new Error('CDP_TIMEOUT:Target.getTargets')), { code: 'CDP_TIMEOUT', detail: 'Target.getTargets' })
  assert.deepEqual(failureCode(new Error('CDP_TIMEOUT:Runtime.evaluate')), { code: 'CDP_TIMEOUT', detail: 'Runtime.evaluate' })
  // A call gets no more time than the launch has left: one that timed out with nothing left
  // is the launch's budget ending, wherever the launch stood.
  for (const error of [new Error('Opening handshake has timed out'), new Error('CDP_TIMEOUT:Target.getTargets'),
    new Error('CDP_TIMEOUT:Runtime.evaluate'), new Error('CDP_TIMEOUT:SystemInfo.getProcessInfo')]) {
    assert.deepEqual(failureCode(error, true), { code: 'WAIT_TIMEOUT' }, error.message)
  }
  assert.deepEqual(failureCode(new Error('CDP_CLOSED'), true), { code: 'CDP_CLOSED' })
  assert.deepEqual(failureCode(Object.assign(new Error('spawn ' + path + ' ENOENT'), { code: 'ENOENT' })), { code: 'SYSTEM', detail: 'ENOENT' })
  assert.deepEqual(failureCode(Object.assign(new Error(path), { code: 'ERR_ASSERTION' })), { code: 'ASSERTION' })
  // A message is never the code: neither a timeout of some other text, nor a message that
  // merely contains one, nor an identifier with anything but capital letters in it.
  for (const error of [new Error('CDP_TIMEOUT:' + path), new Error('x WAIT_TIMEOUT'), new Error('WAIT_TIMEOUT ' + path),
    new Error('CDP_TIMEOUT:Target.getTargets ' + path), new Error(JSON.stringify({ exception: { description: 'Error: ' + path } })),
    Object.assign(new Error(path), { code: path }), Object.assign(new Error(path), { code: 'no such code' }), path, undefined]) {
    assert.deepEqual(failureCode(error), { code: 'OTHER' }, String(error))
  }
  for (const error of [new Error('WAIT_TIMEOUT'), new Error('CDP_TIMEOUT:SystemInfo.getProcessInfo'),
    Object.assign(new Error(path), { code: 'ENOENT' }), new Error(path)]) {
    assert.equal(reported(error).includes('controlled'), false, 'the report of a failure carries no path')
  }
})

test('a failure row of the pulse or the load ledger is repeated with names and bounded numbers only', () => {
  const repeated = (row: unknown) => JSON.parse(JSON.stringify(ledgerError(row)))
  const path = 'C:\\controlled\\' + 'private\\pulse.jsonl'
  // What the ledgers write for a failure, and what such a row must not be able to add.
  assert.deepEqual(repeated({
    k: 'error', stage: 'pulse', where: 'defender-events', category: 'ObjectNotFound', type: 'ItemNotFoundException', innerType: 'ItemNotFoundException',
    hresult: '0x80070002', native: null, length: 57, line: 214, message: path, script: path,
  }), {
    stage: 'pulse', where: 'defender-events', category: 'ObjectNotFound', type: 'ItemNotFoundException', innerType: 'ItemNotFoundException',
    hresult: '0x80070002', length: 57, line: 214,
  })
  // A name outside its shape, and a number outside its bound, is left out or named as other.
  assert.deepEqual(repeated({
    stage: path, where: 7, type: 'a'.repeat(41), category: 'not a name', innerType: path, code: 'TCP_1234ZZ', hresult: '0x8007000',
    native: 70000, length: -1, line: 1.5, n: Number.NaN, message: path,
  }), { stage: 'other', type: 'other' })
  assert.deepEqual(repeated(null), { stage: 'other', type: 'other' })
  assert.equal(JSON.stringify(ledgerError({ stage: path, message: path, where: path })).includes('controlled'), false)
})

test('the first launch of the app browser runs ahead of the real menu gesture in every run but a dispatched timed-cold experiment', async () => {
  const calls: string[] = []
  const steps = (first: FirstLaunchReceipt) => ({
    load: async () => { calls.push('load') },
    firstLaunch: async () => { calls.push('first-launch'); return first },
    stage: (stage: string) => { calls.push('stage:' + stage) },
    note: (line: string) => { calls.push(line.split(' ')[0]) },
    menuStage: 'REAL_TRAY_MENU',
    openMenu: async () => { calls.push('open-menu'); return 'menu' },
  })
  const closed: FirstLaunchReceipt = { closed: true }
  // A push or pull request run: no disk load, and the first launch before the menu.
  assert.equal(await menuAfterFirstLaunch(parseQuickChatExperiment(''), steps(closed)), 'menu')
  assert.deepEqual(calls, ['stage:APP_BROWSER_FIRST_LAUNCH', 'first-launch', 'COLD_LAUNCH_CONTROL_917', 'stage:REAL_TRAY_MENU', 'open-menu'])
  calls.length = 0
  await menuAfterFirstLaunch(parseQuickChatExperiment('load-8'), steps(closed))
  assert.deepEqual(calls, ['load', 'stage:APP_BROWSER_FIRST_LAUNCH', 'first-launch', 'COLD_LAUNCH_CONTROL_917', 'stage:REAL_TRAY_MENU', 'open-menu'])
  // A first launch that did not run, did not finish or was not closed ends the run before the
  // menu, with the last stage it recorded as its failure code. Every way a step of the launch
  // can stop is a receipt of one shape: a code, the step and a bounded number.
  const stopped = (step: LaunchStep, code: string, afterMs: number, detail?: string) => ({ code, step, afterMs, ...(detail ? { detail } : {}) })
  for (const [first, code] of [
    [{ skipped: 'no-browser' }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ skipped: 'not-hosted', closed: true }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ skipped: 'no-app-browser' }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ failure: stopped('port', 'WAIT_TIMEOUT', 60000) }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ failure: stopped('start', 'SYSTEM', 3, 'ENOENT'), closed: true }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ failure: stopped('document', 'CDP_TIMEOUT', 45000, 'Runtime.evaluate'), closed: false }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ failure: stopped('processes', 'ASSERTION', 5810) }, 'APP_BROWSER_FIRST_LAUNCH'],
    [{ closed: false }, 'APP_BROWSER_FIRST_LAUNCH_EXIT'],
    [{}, 'APP_BROWSER_FIRST_LAUNCH_EXIT'],
  ] as Array<[FirstLaunchReceipt, string]>) {
    calls.length = 0
    await assert.rejects(menuAfterFirstLaunch(parseQuickChatExperiment(''), steps(first)),
      (error: NodeJS.ErrnoException) => error.code === 'ERR_ASSERTION' && /^the first launch/.test(error.message), JSON.stringify(first))
    const stages = calls.filter(call => call.startsWith('stage:')).map(call => call.slice(6))
    assert.deepEqual(stages, ['APP_BROWSER_FIRST_LAUNCH', ...(code === 'APP_BROWSER_FIRST_LAUNCH_EXIT' ? [code] : [])], JSON.stringify(first))
    assert.deepEqual(calls.filter(call => !call.startsWith('stage:')), ['first-launch', 'COLD_LAUNCH_CONTROL_917'], JSON.stringify(first))
  }
  // Only a dispatched experiment that names it leaves the first launch out.
  calls.length = 0
  await menuAfterFirstLaunch(parseQuickChatExperiment('timed-cold+load-8'), steps(closed))
  assert.deepEqual(calls, ['load', 'open-menu'])
})

test('a push or pull request run carries no experiment: it starts no disk load and takes the first launch', async () => {
  const workflow: any = yaml.load(fs.readFileSync(path.resolve('../.github/workflows/quick-chat-windows.yml'), 'utf8'))
  assert.deepEqual(workflow.on.push, { branches: ['main'] })
  assert.ok('pull_request' in workflow.on)
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ['experiment'])
  const input = workflow.on.workflow_dispatch.inputs.experiment
  assert.equal(input.default, '')
  // The experiment reaches the test from one place only: the input of a dispatch, which is
  // empty in every other run.
  const job = workflow.jobs['quick-chat-windows']
  assert.equal(workflow.env?.CMSPARK_917_EXPERIMENT, undefined)
  assert.equal(job.env?.CMSPARK_917_EXPERIMENT, undefined)
  const carriers = job.steps.filter((step: any) => step.env?.CMSPARK_917_EXPERIMENT !== undefined)
  assert.deepEqual(carriers.map((step: any) => step.env.CMSPARK_917_EXPERIMENT), ['${{ inputs.experiment }}'])
  assert.deepEqual(carriers.map((step: any) => step.run), ['node companion/scripts/run-tests.mjs .test-dist/tests/quick-chat-windows-917.test.js'])
  // What such a run then does: the first launch before the menu, and no reader anywhere.
  const calls: string[] = []
  await menuAfterFirstLaunch(parseQuickChatExperiment(input.default), {
    load: async () => { calls.push('load') },
    firstLaunch: async () => { calls.push('first-launch'); return { closed: true } },
    stage: () => {},
    note: () => {},
    menuStage: 'REAL_TRAY_MENU',
    openMenu: async () => { calls.push('open-menu') },
  })
  assert.deepEqual(calls, ['first-launch', 'open-menu'])
})

test('the disk load of a dispatched experiment ends by itself at a cap that no caller can raise', { skip: process.platform !== 'win32' || !process.env.CMSPARK_917_EXPERIMENT }, async t => {
  // Skipped in every natural run: only a dispatch with an experiment ever starts the fixture.
  const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-loadcap-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const image = path.join(root, 'image')
  fs.mkdirSync(image)
  const sizes = [5, 6].map(mega => mega << 20)
  for (const size of sizes) fs.writeFileSync(path.join(image, `file-${size}.bin`), Buffer.alloc(size, 0x5a))
  const env = { ...process.env, TEMP: root, TMP: root }
  const started = Date.now()
  const files = { output: path.join(root, 'load.jsonl'), stop: path.join(root, 'load.stop'), ready: path.join(root, 'load.ready') }
  // No stop file is ever written: the load has to end at its cap.
  const child = startDiskLoadFixture(powershell, files, { threads: 2, exclude: '', roots: [image], maxMs: 1500, env })
  const ended = await Promise.race([
    exit(child),
    new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 90_000); timer.unref() }),
  ])
  if (ended === null) child.kill()
  assert.notEqual(ended, null, 'the load must end on its own')
  assert.equal(ended?.code, 0, 'the fixture exits without an error')
  const rows = diskLoadRows(files.output)
  const compiled = rows.find(row => row?.k === 'stage' && row.where === 'compiled')
  const start = rows.find(row => row?.k === 'start')
  const end = rows.find(row => row?.k === 'end')
  console.log('DISK_LOAD_CAP_917', JSON.stringify({
    scriptMs: Date.now() - started, compiledAfterMs: compiled?.clock, budgetMs: start?.budgetMs, walkMs: start?.walkMs,
    files: start?.files, endedAfterMs: end?.t, seconds: rows.filter(row => row?.k === 'load').length,
  }))
  assert.deepEqual(rows.filter(row => row?.k === 'error'), [])
  assert.ok(Number.isInteger(compiled?.clock) && compiled.clock >= 0, 'the script records when its readers were compiled')
  assert.equal(start?.files, 2)
  assert.equal(start?.bytes, sizes.reduce((total, size) => total + size, 0))
  assert.equal(start?.roots, 1)
  assert.equal(start?.threads, 2)
  // The cap counts from the moment the script began: what its compile took is taken off it.
  assert.equal(start?.budgetMs, Math.max(1000, 1500 - compiled.clock))
  assert.ok(end && end.t >= start.budgetMs && end.t <= start.budgetMs + 2000, 'the load ended at its cap, and only there')
  assert.equal(fs.existsSync(files.ready), true)
  assert.equal(fs.existsSync(files.stop), false)
  // Above the ceiling, or under its floor, the script is refused before it begins.
  for (const maxMs of [DISK_LOAD_CEILING_MS + 1, 999]) {
    const refused = { output: path.join(root, `refused-${maxMs}.jsonl`), stop: path.join(root, 'refused.stop'), ready: path.join(root, 'refused.ready') }
    const result = await exit(startDiskLoadFixture(powershell, refused, { threads: 2, exclude: '', roots: [image], maxMs, env }))
    assert.notEqual(result.code, 0, 'a cap of ' + maxMs + ' ms is refused')
    assert.equal(fs.existsSync(refused.output), false, 'a refused cap starts no load')
  }
  // The ceiling this side waits for is the fixture's own.
  const fixture = fs.readFileSync(path.resolve('tests/fixtures/quick-chat-windows-diskload.ps1'), 'utf8')
  assert.equal(Number(/ValidateRange\(1000, (\d+)\)/.exec(fixture)?.[1]), DISK_LOAD_CEILING_MS)
  assert.equal(DISK_LOAD_KILL_MS - DISK_LOAD_CEILING_MS, 60_000)
})

test('document timing records only the first exact loopback GET and cannot leak page data', async t => {
  const server = http.createServer((_req, res) => res.end('private-body'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const rows: Array<{ role: string; event: string; tick: number }> = []
  t.after(observeQuickChatDocument(address.port, (row: typeof rows[number]) => rows.push(row)))
  const call = async (path: string, method = 'GET') => {
    const reply = await fetch('http://127.0.0.1:' + address.port + path, { method, headers: { cookie: 'private-cookie' } })
    assert.equal(await reply.text(), 'private-body')
  }
  await call('/api/health')
  await call('/?private')
  await call('/', 'POST')
  assert.equal(rows.length, 0)
  await call('/')
  await call('/')
  assert.deepEqual(rows.map(row => row.event), ['request', 'finish'])
  for (const row of rows) {
    assert.equal(row.role, 'document')
    assert.deepEqual(Object.keys(row).sort(), ['event', 'role', 'tick'])
    assert.ok(Number.isSafeInteger(row.tick))
  }
  assert.ok(rows[0].tick <= rows[1].tick)
})

test('child receipts bind actual asynchronous spawn and exit to the app and its own helper', async t => {
  const exe = process.execPath
  const script = 'fixture-handoff.ps1'
  const profile = 'fixture-profile'
  const rows: Array<{ role: string; event: string; pid: number; tick: number; code?: number; appPid?: number;
    receipt?: string; reason?: string; attempted?: boolean }> = []
  t.after(observeQuickChatChildren({ profile, isBrowser: (file: string) => file === exe, helperExe: exe, helperScript: script },
    (row: typeof rows[number]) => rows.push(row)).stop)
  // The pipe keeps this particular child alive until both execFile calls finish.
  const app = spawn(exe, ['-e', 'process.stdin.resume()', '--', '--app=http://127.0.0.1:23403/', '--user-data-dir=' + profile],
    { stdio: ['pipe', 'ignore', 'ignore'] })
  const done = exit(app)
  try {
    await new Promise<void>((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject) })
    const payload = "process.stdout.write('QC917 101 entry\\n'); setImmediate(() => process.stdout.write('QC917 102 wait new-input\\n')); process.exitCode = 7"
    const helperArgs = ['-e', payload, '--', '-File', script, '41', String(app.pid), exe, '100']
    const unrelated = [...helperArgs]
    unrelated[6] = '0'
    unrelated[1] = "process.stdout.write('QC917 101 entry\\nQC917 102 send send-nonzero\\n'); process.exitCode = 7"
    await assert.rejects(execFileAsync(exe, unrelated), { code: 7 })
    await assert.rejects(execFileAsync(exe, helperArgs), { code: 7 })
  } finally {
    app.stdin!.end()
    await done
  }
  assert.deepEqual(rows.map(row => [row.role, row.event, row.code]), [
    ['app', 'spawn', undefined], ['helper', 'spawn', undefined], ['helper', 'exit', 7], ['helper', 'handoff', undefined], ['app', 'exit', 0],
  ])
  assert.equal(rows[0].pid, app.pid)
  assert.equal(rows[1].appPid, app.pid)
  assert.equal(rows[1].pid, rows[2].pid)
  assert.equal(rows[3].pid, rows[1].pid)
  assert.deepEqual([rows[3].receipt, rows[3].reason, rows[3].attempted], ['complete', 'new-input', false])
  assert.ok(rows.every((row, i) => i === 0 || row.tick >= rows[i - 1].tick))
})

test('handoff evidence distinguishes absent, interrupted and out-of-schema stdout', () => {
  const entry = 'QC917 101 entry\r\n'
  const complete = { receipt: 'complete', entryTick: 101, returnTick: 102, stage: 'identity', reason: 'process-start', attempted: false }
  assert.deepEqual(parseHandoffReceipt(''), { receipt: 'missing' })
  assert.deepEqual(parseHandoffReceipt(entry), { receipt: 'entry-only', entryTick: 101 })
  // The distance of the browser's creation time from the recorded spawn is one signed number
  // of at most five digits on the second line, and nothing else is.
  assert.deepEqual(parseHandoffReceipt(entry + 'QC917 102 identity process-start d=3\r\n'), { ...complete, startDelta: 3 })
  assert.deepEqual(parseHandoffReceipt(entry + 'QC917 102 identity process-start d=-3\n'), { ...complete, startDelta: -3 })
  assert.deepEqual(parseHandoffReceipt(entry + 'QC917 102 identity process-start d=99999\n'), { ...complete, startDelta: 99999 })
  assert.deepEqual(parseHandoffReceipt(entry + 'QC917 102 identity process-start d=-99999\n'), { ...complete, startDelta: -99999 })
  assert.deepEqual(parseHandoffReceipt(entry + 'QC917 102 send send-nonzero d=0\n'),
    { receipt: 'complete', entryTick: 101, returnTick: 102, stage: 'send', reason: 'send-nonzero', attempted: true, startDelta: 0 })
  for (const invalid of [null, entry + entry, entry + 'QC917 100 wait expired\n', entry + 'QC917 101 wait send-zero\n',
    entry + 'arbitrary text\n', entry + '\n', 'QC917 9007199254740992 entry\n', 'x'.repeat(129),
    entry + 'QC917 102 identity process-start d=100000\n', entry + 'QC917 102 identity process-start d=-100000\n',
    entry + 'QC917 102 identity process-start d=+3\n', entry + 'QC917 102 identity process-start d=3 ms\n',
    entry + 'QC917 102 identity process-start d=\n', entry + 'QC917 102 identity process-start d=3 extra\n',
    entry + 'QC917 102 identity process-start d=3 d=4\n', entry + 'QC917 102 identity process-start d=1.5\n',
    entry + 'QC917 102 identity process-start D=3\n', entry + 'QC917 102 identity process-start d=C:\\controlled\n']) {
    assert.deepEqual(parseHandoffReceipt(invalid), { receipt: 'invalid' }, String(invalid))
  }
})

test('an asynchronous app launch error has neither a spawned PID nor an exit receipt', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-chat-spawn-error-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const missing = path.join(dir, 'missing.exe')
  const rows: Array<{ event: string; pid: number; reason: string }> = []
  const observer = observeQuickChatChildren({ profile: dir, isBrowser: (file: string) => file === missing, matchesAppLaunch: () => true },
    (row: typeof rows[number]) => rows.push(row))
  t.after(observer.stop)
  const child = spawn(missing, ['--app=http://127.0.0.1:23403/', '--user-data-dir=' + dir])
  await assert.rejects(exit(child), { code: 'ENOENT' })
  assert.deepEqual(rows.map(row => [row.event, row.pid, row.reason]), [['error', 0, 'missing']])
  assert.equal(await observer.reapApp(), 'unowned')
})

test('a reused app PID, mismatched launch or missing ownership cannot signal a replacement', async t => {
  const profile = 'synthetic-profile'
  const args = ['chrome.exe', '--app=http://127.0.0.1:23403/', '--user-data-dir=' + profile]
  const signal = t.mock.fn(() => { throw new Error('unexpected signal') })
  t.mock.method(process, 'kill', signal)
  const child = () => Object.assign(new EventEmitter(), {
    spawnfile: args[0], spawnargs: [...args], pid: 417, exitCode: null as number | null, signalCode: null, kill: signal,
  })
  for (const matchesAppLaunch of [undefined, () => false, () => true]) {
    const observer = observeQuickChatChildren({ profile, isBrowser: (file: string) => file === args[0], matchesAppLaunch }, () => {})
    try {
      assert.equal(await observer.reapApp(), 'unowned')
      const original = child()
      channel('child_process').publish({ process: original })
      original.emit('spawn')
      if (matchesAppLaunch?.()) {
        original.exitCode = 0
        original.emit('exit', 0, null)
        const replacement = child()
        replacement.spawnargs = ['chrome.exe']
        channel('child_process').publish({ process: replacement })
        replacement.emit('spawn')
        assert.equal(await observer.reapApp(), 'already-exited')
      } else {
        assert.equal(await observer.reapApp(), 'unowned')
      }
    } finally { observer.stop() }
  }
  assert.equal(signal.mock.callCount(), 0)
})

test('the app owner reaps its own live test child and confirms exit on that same handle', async t => {
  const args = ['-e', 'setTimeout(() => {}, 5000)', '--', '--app=http://127.0.0.1:23403/', '--user-data-dir=synthetic']
  const observer = observeQuickChatChildren({
    profile: 'synthetic', isBrowser: (file: string) => file === process.execPath,
    matchesAppLaunch: (child: ChildProcess) => isDeepStrictEqual(child.spawnargs, [process.execPath, ...args]),
  }, () => {})
  t.after(observer.stop)
  const child = spawn(process.execPath, args, { stdio: 'ignore' })
  await once(child, 'spawn')
  assert.equal(await observer.reapApp(), 'reaped')
  assert.equal(child.signalCode, 'SIGTERM')
  assert.equal(await observer.reapApp(), 'already-exited')
})

test('app cleanup retires each observed exit even if another app child is still alive and Windows reuses the PID', async () => {
  const calls: number[][] = []
  const live = new Set([11])
  let accessDenied = true
  const waitForExit = appBrowserExitWaiter([11, 22, 33], (id, signal) => {
    calls.push([id, signal])
    if (live.has(id)) return true
    if (accessDenied && id === 33) throw Object.assign(new Error(), { code: 'EPERM' })
    throw Object.assign(new Error(), { code: 'ESRCH' })
  })
  const result = waitForExit()
  assert.deepEqual(calls, [[11, 0], [22, 0], [33, 0]])
  live.delete(11)
  live.add(22) // an unrelated process acquires the retired app PID
  accessDenied = false
  await result
  assert.equal(waitForExit(), result, 'the after hook must reuse the original completion')
  const laterCalls = calls.slice(3)
  assert.ok(laterCalls.every(([id]) => id !== 22), 'the reused PID must never be probed again')
  assert.deepEqual(laterCalls, [[11, 0], [33, 0]])
})

test('an unconfirmed app exit fails at the original deadline and cleanup cannot start a second wait', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const waitForExit = appBrowserExitWaiter([11], () => true)
  const result = waitForExit()
  await Promise.resolve() // let waitFor schedule its first poll
  t.mock.timers.tick(15_000)
  await assert.rejects(result, /WAIT_TIMEOUT/)
  assert.equal(waitForExit(), result)
})

test('Windows tray cleanup releases a private lock through its original browser handle before root removal', { skip: !enabled }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-chat-owned-'))
  const profile = path.join(root, 'profile')
  const file = path.join(root, 'held')
  const ownerScript = path.join(root, 'owner.cjs')
  const exe = path.join(root, 'chrome.exe')
  const source = path.join(root, 'holder.cs')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(source, `using System;
using System.IO;
class Holder {
  static void Main() {
    string root = Environment.GetEnvironmentVariable("CMSPARK_917_ROOT");
    using (File.Create(Path.Combine(root, "held"))) {
      File.WriteAllText(Path.Combine(root, "ready"), "");
      var clock = System.Diagnostics.Stopwatch.StartNew();
      while (!File.Exists(Path.Combine(root, "release")) && clock.ElapsedMilliseconds < 8000)
        System.Threading.Thread.Sleep(25);
    }
  }
}`)
  const compiler = path.join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  await execFileAsync(compiler, ['/noconfig', '/nologo', '/reference:' + path.join(path.dirname(compiler), 'System.dll'), '/out:' + exe, source], { windowsHide: true, timeout: 10_000 })
  const planner = path.resolve('dist/summoner/shell-open.js')
  fs.writeFileSync(ownerScript, `
    const { planSummonerShellOpen } = require(${JSON.stringify(planner)})
    const plan = planSummonerShellOpen('http://127.0.0.1:23403/', {
      platform: 'win32', browserPath: process.argv[3], userDataDir: process.env.CMSPARK_917_PROFILE
    })
    if (process.argv[4] === 'ambiguous') plan.args.push('--user-data-dir=unowned')
    const child = require('node:child_process').spawn(plan.command, plan.args, { detached: true, stdio: 'ignore' })
    if (process.argv[4] === 'ambiguous') child.kill = () => {
      require('node:fs').writeFileSync(process.env.CMSPARK_917_ROOT + '/unexpected-signal', '')
      return false
    }
    process.channel.ref()
  `)
  for (const mode of ['live', 'ambiguous']) {
    const tray = spawn(process.execPath, ['--require', path.resolve('tests/fixtures/quick-chat-windows-observer.cjs'), ownerScript, 'tray', exe, mode], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
      env: { ...process.env, CMSPARK_917_ROOT: root, CMSPARK_917_PROFILE: profile, CMSPARK_917_TRACE: path.join(root, 'trace'),
        CMSPARK_917_BROWSER_ABSENT: '0', CMSPARK_917_SLOW_DOCUMENT: '0' },
    })
    // On Node 22, a parent-initiated IPC disconnect can leave 'close' pending after 'exit'.
    const stopped = once(tray, 'exit')
    try {
      await waitFor(() => fs.existsSync(path.join(root, 'ready')))
      const locked = () => assert.throws(() => fs.unlinkSync(file),
        (error: NodeJS.ErrnoException) => ['EBUSY', 'EPERM', 'EACCES'].includes(error.code!))
      locked()
      const result = await requestAppCleanup(tray)
      assert.equal(result, mode === 'live' ? 'reaped' : 'unowned')
      if (mode === 'live') fs.unlinkSync(file)
      else {
        locked()
        assert.equal(fs.existsSync(path.join(root, 'unexpected-signal')), false)
      }
      t.diagnostic(JSON.stringify({ mode, result, lockedAfterReply: mode === 'ambiguous' }))
    } finally {
      fs.writeFileSync(path.join(root, 'release'), '')
      if (tray.connected) tray.disconnect()
      assert.deepEqual(await stopped, [0, null])
    }
    const log = path.join(root, 'app-children.jsonl')
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(rows.map(row => [row.role, row.event, row.pid, row.killed]), [
      ['app', 'spawn', rows[0].pid, undefined], ['app', 'exit', rows[0].pid, mode === 'live'],
    ])
    for (const name of ['ready', 'release', 'app-children.jsonl']) fs.unlinkSync(path.join(root, name))
  }
})

test('Windows fallback cleanup closes only the original selected tab when UIA enumerations change', { skip: !enabled }, async () => {
  const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('tests/fixtures/quick-chat-tab-cleanup-control.ps1')], { windowsHide: true, timeout: 15_000 })
  assert.equal(stdout.trim(), 'tab cleanup controls passed')
})

test('the pulse and load ledgers report a failure of their own as a category and numbers, never the message', { skip: !enabled }, async () => {
  const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('tests/fixtures/quick-chat-ledger-failure-control.ps1')], { windowsHide: true, timeout: 15_000 })
  assert.equal(stdout.trim(), 'ledger failure controls passed')
})

test('the staged foreground helper reports its first refusal or native send result only with both acceptance flags', { skip: !enabled }, async () => {
  const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.resolve('tests/fixtures/quick-chat-handoff-control.ps1'),
    '-Helper', path.resolve('dist/host-scripts-win/quick-chat-foreground.ps1'), '-ParentPid', String(process.pid)],
  { windowsHide: true, timeout: 15_000 })
  const rows: Array<{scenario: string; output: string; attempts: number}> = JSON.parse(stdout)
  // The last number of a row is the receipt's distance of the browser's creation time from the
  // recorded spawn: none before both clocks were read, else what the scenario staged, saturated.
  assert.deepEqual(rows.map(row => {
    const evidence = parseHandoffReceipt(row.output)
    return [row.scenario, row.attempts, evidence.receipt, evidence.stage, evidence.reason, evidence.attempted,
      evidence.entryTick, evidence.returnTick, evidence.startDelta]
  }), [
    ['wrong-exe', 0, 'complete', 'identity', 'browser-executable', false, 1453, 1453, 0],
    ['no-source', 0, 'complete', 'source', 'no-source', false, 1453, 1453, 0],
    ['new-input', 0, 'complete', 'wait', 'new-input', false, 1453, 1453, 0],
    ['late', 0, 'complete', 'wait', 'expired', false, 11001, 11001, 0],
    ['recheck-input', 0, 'complete', 'recheck', 'new-input', false, 1453, 1453, 0],
    ['send-zero', 1, 'complete', 'send', 'send-zero', true, 1453, 1453, 0],
    ['valid', 1, 'complete', 'send', 'send-nonzero', true, 1453, 1453, 0],
    ['exact', 1, 'complete', 'send', 'send-nonzero', true, 11000, 11000, 0],
    ['fresh-spawn', 1, 'complete', 'send', 'send-nonzero', true, 1453, 1453, 8],
    ['reused-pid', 0, 'complete', 'identity', 'process-start', false, 1453, 1453, 60000],
    ['reused-pid-hour', 0, 'complete', 'identity', 'process-start', false, 1453, 1453, 99999],
    ['disabled', 1, 'missing', undefined, undefined, undefined, undefined, undefined, undefined],
    ['no-opt-in', 1, 'missing', undefined, undefined, undefined, undefined, undefined, undefined],
  ])
  // Every receipt fits what its reader keeps, with the number on its second line.
  for (const row of rows) {
    assert.equal(row.output.length <= 128, true, row.scenario)
    if (row.scenario !== 'disabled' && row.scenario !== 'no-opt-in') {
      assert.match(row.output, /^QC917 \d+ entry\r?\nQC917 \d+ [a-z]+ [a-z-]+ d=-?\d{1,5}\r?\n$/, row.scenario)
    }
  }
})

// null means the predicate did not observe that input.
type TrayReadyRead = {
  pidKnown: boolean
  miniMarker: boolean | null
  statusFile: 'missing' | 'read-error' | 'invalid-json' | 'parsed' | null
  running: boolean | null
  reachable: boolean | null
  autoStartObserved: boolean | null
  burstDeltaMs: number | 'invalid' | null
}

type TrayReadySample = TrayReadyRead & { ready: boolean; deadlineDeltaMs: number }

// Keep signed differences only, saturated at the respective wait budget.
function boundedDelta(delta: number, budget: number): number {
  return Math.max(-budget, Math.min(budget, delta))
}

test(`Windows tray quick chat (${gesture ?? 'unset'}) opens a real focused app window, preserves draft while expanding, and opens a system browser tab without a browser binary`, {
  skip: !enabled,
  // The first launch ahead of the gesture takes at most 95 s of its own: a budget of 60 s to
  // which every wait of the launch answers, 15 s for the closing call, 15 s to await the exit
  // and 5 s after a kill. The runner's limit grew by 120 s, more than that, so that a slow first
  // launch ends at its own code and never at the runner's.
  timeout: 300_000,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-quick917-'))
  const data = path.join(root, 'data')
  const temporary = path.join(root, 'tmp')
  const profile = path.join(data, 'overlay-chrome')
  const trace = path.join(root, 'launches.json')
  const trayLog = path.join(root, 'tray.log')
  let driverSequence = 0
  const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
  let stage = 'CONFIG'
  let tray: ChildProcess | undefined
  let cdp: Cdp | undefined
  let browserOwnerPid = 0
  let waitForAppBrowserExit: ReturnType<typeof appBrowserExitWaiter> | undefined
  let fallback = false
  let completed = false
  let previousHideFirstRun: number | null | undefined
  let trayOutput = ''
  let companionAutoStartAt = 0
  let retainedProfile = ''
  let pulse: ChildProcess | undefined
  let pulseFile = ''
  let pulseStop = ''
  let diskLoad: ChildProcess | undefined
  let diskLoadFile = ''
  let diskLoadStop = ''
  const experiment = parseQuickChatExperiment(String(process.env.CMSPARK_917_EXPERIMENT || ''))
  let appBrowserGoneAt = 0
  const phases = new Map<string, { firstTick: number; lastTick: number; count: number }>()
  const observe = (phase: string, tick: number = uptimeTick()) => {
    const prior = phases.get(phase)
    if (prior) { prior.lastTick = tick; prior.count++ }
    else phases.set(phase, { firstTick: tick, lastTick: tick, count: 1 })
  }

  const driver = async (action: 'open' | 'measure' | 'watch' | 'quit' | 'close' | 'screenshot' | 'census', isolatedProfile = true, expectedHwnd = 0, foregroundDeadlineTick = 0) => {
    const sequence = ++driverSequence
    const base = path.join(process.env.RUNNER_TEMP || os.tmpdir(), `cmspark-quick-chat-917-${process.pid}-${sequence}-${action}-${gesture}`)
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', path.resolve('tests/fixtures/quick-chat-windows-driver.ps1'), '-Action', action,
      '-Gesture', gesture!, '-OutputFile', base + (action === 'screenshot' ? '.png' : '-immediate.png'), '-EventLog', base + '.jsonl',
      '-IconPng', path.resolve('assets/tray-icon-green.png')]
    if (action !== 'screenshot' && isolatedProfile) args.push('-Profile', profile)
    else if (action !== 'screenshot') args.push('-ExcludeProfile', profile)
    if (action === 'open' || action === 'quit') {
      if (!tray?.pid) throw new Error('TRAY_PID_REQUIRED')
      args.push('-TrayPid', String(tray.pid))
    }
    if (action === 'measure' && isolatedProfile && browserOwnerPid > 0) args.push('-OwnerPid', String(browserOwnerPid))
    if ((action === 'measure' || action === 'close') && !isolatedProfile) args.push('-ExpectedAddress', 'http://127.0.0.1:23403/')
    if (expectedHwnd > 0) args.push('-ExpectedHwnd', String(expectedHwnd))
    if (foregroundDeadlineTick > 0) args.push('-ForegroundDeadlineTick', String(foregroundDeadlineTick))
    const { stdout } = await execFileAsync(powershell, args, { timeout: 25_000, windowsHide: true })
    return stdout.trim() ? JSON.parse(stdout.trim()) : undefined
  }
  const env = (browserAbsent: boolean) => ({
    ...process.env,
    CMSPARK_DATA_DIR: data,
    CMSPARK_SKIP_LOGIN_ENV: '1',
    CMSPARK_917_ROOT: root,
    CMSPARK_917_PROFILE: profile,
    CMSPARK_917_TRACE: trace,
    CMSPARK_917_BROWSER_ABSENT: browserAbsent ? '1' : '0',
    CMSPARK_917_HANDOFF_RECEIPT: browserAbsent ? '0' : '1',
    NODE_OPTIONS: '--require=' + path.resolve('tests/fixtures/quick-chat-windows-observer.cjs'),
    HOME: root,
    USERPROFILE: root,
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'local'),
    TEMP: retainedProfile ? path.join(retainedProfile, 'tmp') : temporary,
    TMP: retainedProfile ? path.join(retainedProfile, 'tmp') : temporary,
    PATH: browserAbsent ? '' : process.env.PATH,
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    OPENAI_API_KEY: 'fixture-917', ANTHROPIC_API_KEY: 'fixture-917',
  })
  const health = async () => {
    try {
      const response = await fetch('http://127.0.0.1:23401/healthz', { signal: AbortSignal.timeout(1000) })
      return response.ok
    } catch { return false }
  }
  const miniReadyFile = () => path.join(root, `mini-ready-${tray?.pid ?? 0}`)
  const trayReady = (read?: TrayReadyRead) => {
    const pidKnown = Boolean(tray?.pid)
    if (read) read.pidKnown = pidKnown
    if (!pidKnown) return false
    const miniMarker = fs.existsSync(miniReadyFile())
    if (read) read.miniMarker = miniMarker
    if (!miniMarker) return false
    let contents: string
    try {
      contents = fs.readFileSync(path.join(data, '.menu-bar-status.json'), 'utf8')
    } catch (error) {
      if (read) read.statusFile = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'read-error'
      return false
    }
    try {
      const state = JSON.parse(contents)
      if (read) read.statusFile = 'parsed'
      const checkedAt = Date.parse(state.lastCheckedAt)
      const finalBurstObserved = !companionAutoStartAt || (Number.isFinite(checkedAt) && checkedAt >= companionAutoStartAt + 7000)
      if (read) {
        read.autoStartObserved = Boolean(companionAutoStartAt)
        if (companionAutoStartAt) {
          read.burstDeltaMs = Number.isFinite(checkedAt)
            ? boundedDelta(checkedAt - (companionAutoStartAt + 7000), 7000)
            : 'invalid'
        }
      }
      const running = state.companionStatus === 'running'
      if (read) read.running = running
      if (!running) return false
      const reachable = state.wsConnected === true
      if (read) read.reachable = reachable
      return reachable && finalBurstObserved
    } catch {
      if (read && read.statusFile === null) read.statusFile = 'invalid-json'
      return false
    }
  }
  const initialTrayReady: { lastBeforeDeadline: TrayReadySample | null; terminal: TrayReadySample | null } = {
    lastBeforeDeadline: null, terminal: null,
  }
  const waitForInitialTrayReady = () => {
    let read: TrayReadyRead
    return waitFor(() => {
      read = {
        pidKnown: false, miniMarker: null, statusFile: null, running: null,
        reachable: null, autoStartObserved: null, burstDeltaMs: null,
      }
      return trayReady(read)
    }, undefined, (ready, delta) => {
      const sample = { ...read, ready, deadlineDeltaMs: boundedDelta(delta, 15_000) }
      if (delta < 0) initialTrayReady.lastBeforeDeadline = sample
      if (ready || delta >= 0) initialTrayReady.terminal = sample
    })
  }
  const stopTray = async () => {
    if (tray && tray.exitCode === null && tray.signalCode === null) {
      try { await driver('quit') } catch { /* retain original failure */ }
      const result = await Promise.race([
        exit(tray),
        new Promise<null>(resolve => setTimeout(() => resolve(null), 30_000)),
      ])
      if (result === null) {
        tray.kill()
        await exit(tray).catch(() => {})
      }
    }
    await execFileAsync(process.execPath, ['dist/index.js', 'daemon', 'stop'], { cwd: path.resolve('.'), env: env(fallback), timeout: 20_000 }).catch(() => {})
  }

  // Diagnostic only: a de-identified machine pulse beside the acceptance. Its absence never
  // changes the result; the saved rows go with the other isolated desktop evidence.
  const pulseReceipt = () => {
    let text: string
    try { text = fs.readFileSync(pulseFile, 'utf8') } catch { return { available: false } }
    const rows: any[] = []
    let unparsable = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { unparsable++ }
    }
    const kinds: Record<string, number> = {}
    for (const row of rows) kinds[String(row?.k)] = (kinds[String(row?.k)] ?? 0) + 1
    const start = rows.find(row => row?.k === 'start')
    const end = rows.find(row => row?.k === 'end')
    return {
      available: rows.length > 0, rows: rows.length, unparsable, ended: Boolean(end), kinds,
      start: start ? { pidOffset: start.pidOffset, nameOffset: start.nameOffset, threadOffset: start.threadOffset, handles: start.handles, io: start.io, wsOffset: start.wsOffset, names: start.names, pdh: start.pdh, counters: start.counters, shape: start.shape, slots: Array.isArray(start.slots) ? start.slots.length : null, probe: start.probe, counterProbe: start.counterProbe } : null,
      errors: rows.filter(row => row?.k === 'error').slice(0, 5).map(ledgerError),
    }
  }
  const startPulse = async () => {
    if (!process.env.RUNNER_TEMP) return
    pulseFile = path.join(process.env.RUNNER_TEMP, `cmspark-quick-chat-917-${process.pid}-pulse-${gesture}.jsonl`)
    pulseStop = path.join(root, 'pulse.stop')
    const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.resolve('tests/fixtures/quick-chat-windows-pulse.ps1'),
      '-OutputFile', pulseFile, '-StopFile', pulseStop, '-ReadyFile', path.join(root, 'pulse.ready'), '-Profile', profile],
    { cwd: path.resolve('.'), env: env(false), stdio: 'ignore', windowsHide: true })
    pulse = child
    let gone = false
    child.once('error', () => { gone = true })
    child.once('exit', () => { gone = true })
    const ready = await waitFor(() => fs.existsSync(path.join(root, 'pulse.ready')) || gone, 10_000).then(() => !gone, () => false)
    console.log('QUICK_CHAT_PULSE_917', JSON.stringify({ started: true, ready }))
  }
  const stopPulse = async () => {
    const child = pulse
    if (!child) return
    pulse = undefined
    fs.writeFileSync(pulseStop, 'stop')
    if (typeof child.pid === 'number') {
      const closed = await Promise.race([
        exit(child).then(() => true, () => true),
        new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 30_000); timer.unref() }),
      ])
      if (closed === null) child.kill()
    }
    console.log('QUICK_CHAT_PULSE_917', JSON.stringify(pulseReceipt()))
  }
  // Diagnostic load of a dispatched experiment only: readers of other large files of the image
  // keep the disk busy while the acceptance starts the app browser. Their counts are saved beside
  // the pulse and never change the result.
  const diskLoadReceipt = () => {
    let text: string
    try { text = fs.readFileSync(diskLoadFile, 'utf8') } catch { return { available: false } }
    const rows: any[] = []
    let unparsable = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { unparsable++ }
    }
    const start = rows.find(row => row?.k === 'start')
    const loads = rows.filter(row => row?.k === 'load')
    const last = loads[loads.length - 1]
    return {
      available: rows.length > 0, unparsable, ended: rows.some(row => row?.k === 'end'),
      start: start ? { threads: start.threads, files: start.files, gigabytes: Math.round(start.bytes / 1e8) / 10, largestMb: Math.round(start.largest / 1e5) / 10 } : null,
      seconds: loads.length, megabytesPerSecond: loads.map(row => row.mbps), millisecondsPerRead: loads.map(row => row.ms),
      slowestReadMs: last ? last.slow : null, filesRead: last ? last.files : null, refused: last ? last.refused : null,
      errors: rows.filter(row => row?.k === 'error').slice(0, 5).map(ledgerError),
    }
  }
  const startDiskLoad = async () => {
    const browserPath = isolatedBrowserPath()
    diskLoadFile = path.join(process.env.RUNNER_TEMP || os.tmpdir(), `cmspark-quick-chat-917-${process.pid}-load-${gesture}.jsonl`)
    diskLoadStop = path.join(root, 'load.stop')
    const child = startDiskLoadFixture(powershell,
      { output: diskLoadFile, stop: diskLoadStop, ready: path.join(root, 'load.ready') },
      { threads: experiment.loadThreads, exclude: browserPath ? path.dirname(browserPath) : '', env: env(false) })
    diskLoad = child
    let gone = false
    child.once('error', () => { gone = true })
    child.once('exit', () => { gone = true })
    // The readers start once the large files of the image are known, which is the load's own cold walk.
    const ready = await waitFor(() => fs.existsSync(path.join(root, 'load.ready')) || gone, 60_000).then(() => !gone, () => false)
    console.log('DISK_LOAD_917', JSON.stringify({ started: true, ready }))
    assert.equal(ready, true, 'the disk load of the experiment must be running before the gesture')
  }
  const stopDiskLoad = async () => {
    const child = diskLoad
    if (!child) return
    diskLoad = undefined
    fs.writeFileSync(diskLoadStop, 'stop')
    if (typeof child.pid === 'number') {
      const closed = await Promise.race([
        exit(child).then(() => true, () => true),
        new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 30_000); timer.unref() }),
      ])
      if (closed === null) child.kill()
    }
    console.log('DISK_LOAD_917', JSON.stringify(diskLoadReceipt()))
  }
  // The browser the product would start under the isolated environment; its path never leaves the job.
  const isolatedBrowserPath = () => {
    const childEnv = env(false)
    const localAppData = process.env.LOCALAPPDATA
    try { process.env.LOCALAPPDATA = childEnv.LOCALAPPDATA; return resolveSummonerBrowserPath('win32', undefined, childEnv.PATH || '') } finally { process.env.LOCALAPPDATA = localAppData }
  }
  // Diagnostic only: sizes of that browser's own files by name relative to its application
  // directory, to compare with what the machine read from disk while starting it.
  const browserFileSizes = () => {
    try {
      const browserPath = isolatedBrowserPath()
      if (!browserPath) return { unavailable: 'no-browser' }
      const base = path.dirname(browserPath)
      const files: [string, number][] = []
      const walk = (dir: string, depth: number) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) { if (depth < 2) walk(full, depth + 1) } else if (entry.isFile()) files.push([path.relative(base, full).replace(/\\/g, '/'), fs.statSync(full).size])
        }
      }
      walk(base, 0)
      const megabytes = (chosen: [string, number][]) => Math.round(chosen.reduce((sum, file) => sum + file[1], 0) / 1048576)
      return {
        files: files.length, totalMb: megabytes(files), localesMb: megabytes(files.filter(file => file[0].startsWith('Locales/'))),
        largest: files.sort((left, right) => right[1] - left[1]).slice(0, 12).map(([name, size]) => [name, Math.round(size / 104857.6) / 10]),
      }
    } catch { return { unavailable: 'unreadable' } }
  }
  // A loopback page of this test for a control launch: one static document with a marker
  // element, served only for the time of that launch, so that a control page never reaches
  // the product's own server.
  const controlPage = async () => {
    const document = '<!doctype html><meta charset="utf-8"><title>control</title><h1>control</h1><p id="control-marker">control</p>'
    const server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      response.end(document)
    })
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    return {
      address: 'http://127.0.0.1:' + (server.address() as net.AddressInfo).port + '/',
      close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() }),
    }
  }
  // The same product launch line into a fresh isolated profile, timed until the page it asked
  // for has loaded and closed with its exit confirmed. Round 0 is the acceptance's own first
  // launch, taken ahead of the real gesture (see menuAfterFirstLaunch); its profile is a fresh
  // directory beside the product's data directory, so that the launch writes nothing of the
  // product's own. Rounds 1 and 2 belong to a dispatched experiment only (see warmLaunchRounds):
  // they run once the app window is known to be gone and separate what the machine spends on a
  // first launch from what it spends on every launch. The launch is ended on every path, over
  // CDP when it was reached and otherwise where it stands, and its closing is confirmed for the
  // process and for every process it owned, so that nothing of it outlives its receipt. The
  // whole of it, the closing included, takes at most 95 s: the budget of 60 s that its waits
  // answer to, 15 s for the closing call, 15 s to await the exit and 5 s after a kill.
  const launchControl = async (round: number, afterExit: boolean, budgetMs: number) => {
    const receipt: Record<string, unknown> = { round }
    let page: Awaited<ReturnType<typeof controlPage>> | undefined
    let child: ChildProcess | undefined
    let warm: Cdp | undefined
    let spawnTick = 0
    let ownedExit: ReturnType<typeof appBrowserExitWaiter> | undefined
    let step: LaunchStep = 'start'
    // One budget for the whole launch, and every wait of it answers to that budget: a poll is
    // asked whether anything is left before it asks the machine anything, and a call to the
    // browser gets what is left and never more than fifteen seconds, so that a launch which is
    // too slow, or which stops answering, ends and is recorded within its budget. Both are read
    // from the machine's uptime, which no change of the wall clock shortens or lengthens. The
    // limit of the polling itself counts by the wall clock and lies beyond the budget, so it can
    // only end a launch early, never late.
    const begunTick = uptimeTick()
    const left = () => Math.max(0, budgetMs - (uptimeTick() - begunTick))
    const within = () => {
      const remaining = budgetMs - (uptimeTick() - begunTick)
      if (remaining <= 0) throw new Error('WAIT_TIMEOUT')
      return Math.ceil(Math.min(15_000, remaining))
    }
    const poll = <T>(probe: () => T | false | Promise<T | false>) => waitFor<T>(() => { within(); return probe() }, budgetMs + 15_000)
    try {
      if (afterExit) {
        if (!process.env.RUNNER_TEMP) { receipt.skipped = 'not-hosted'; return receipt }
        if (!appBrowserGoneAt) { receipt.skipped = 'app-window-unconfirmed'; return receipt }
        receipt.sinceExitMs = uptimeTick() - appBrowserGoneAt
      }
      const dataDir = round === 0 ? path.join(root, `first-launch-${round}`) : path.join(data, `warm-launch-${round}`)
      const childEnv = env(false)
      const browserPath = isolatedBrowserPath()
      if (!browserPath) { receipt.skipped = 'no-browser'; return receipt }
      page = await controlPage()
      const plan = planSummonerShellOpen(page.address, { platform: 'win32', browserPath, userDataDir: dataDir })
      if ('error' in plan || plan.kind !== 'app-window') { receipt.skipped = 'no-app-browser'; return receipt }
      spawnTick = uptimeTick()
      receipt.spawnTick = spawnTick
      child = spawn(plan.command, [...plan.args, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], { env: childEnv, stdio: 'ignore', windowsHide: false })
      await new Promise<void>((resolve, reject) => { child!.once('spawn', resolve); child!.once('error', reject) })
      step = 'port'
      const parts = await poll(() => readAppPort(path.join(dataDir, 'DevToolsActivePort'), () => {}))
      receipt.spawnToPortMs = uptimeTick() - spawnTick
      receipt.portTick = uptimeTick()
      step = 'connect'
      warm = await connect('ws://127.0.0.1:' + parts[0] + parts[1], Math.min(5_000, within()))
      step = 'page'
      const target = await poll(async () => ((await warm!.call('Target.getTargets', {}, undefined, within())).targetInfos as any[]).find(row => row.type === 'page')?.targetId)
      receipt.spawnToPageMs = uptimeTick() - spawnTick
      receipt.pageTick = uptimeTick()
      // A new page target reports its document complete while it still shows the initial
      // empty one, so what counts is the document the launch asked for: its marker exists
      // only after the first navigation has committed, in the first renderer. Everything a
      // page needs the first time, the fonts and the renderer code included, happens there.
      step = 'attach'
      const session = await warm.attach(target, within())
      step = 'document'
      await poll(() => warm!.evaluate(session,
        `location.href === ${JSON.stringify(page!.address)} && document.readyState === 'complete' && document.getElementById('control-marker') !== null`, within()))
      receipt.spawnToDocumentMs = uptimeTick() - spawnTick
      receipt.documentTick = uptimeTick()
      // The processes this launch owns now, so that its closing is confirmed for all of them.
      step = 'processes'
      const owned = ((await warm.call('SystemInfo.getProcessInfo', {}, undefined, within())).processInfo as any[]).map(entry => entry.id)
      receipt.processes = owned.length
      ownedExit = appBrowserExitWaiter(owned)
    } catch (error) {
      // What the launch was doing when it stopped, how long it had taken and a code. The text
      // of the error stays on the machine: it can name a path.
      const { code, detail } = failureCode(error, left() <= 0)
      receipt.failure = { code, step, afterMs: Math.min(99_999, Math.ceil(uptimeTick() - begunTick)), ...(detail ? { detail } : {}) }
    } finally {
      if (warm) { await warm.call('Browser.close').catch(() => {}); warm.close() }
      else if (child && typeof child.pid === 'number') child.kill()
      if (child && spawnTick) {
        // Closing counts only when the process is gone and so is every process the launch owned.
        const gone = ownedExit ? ownedExit().then(() => true, () => false) : Promise.resolve(true)
        const closed = await Promise.race([
          Promise.all([exit(child), gone]).then(() => true, () => true),
          new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 15_000); timer.unref() }),
        ])
        if (closed === null && typeof child.pid === 'number') {
          child.kill()
          await Promise.race([
            exit(child).then(() => true, () => true),
            new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 5_000); timer.unref() }),
          ])
        }
        receipt.ownedGone = await gone
        receipt.closed = (child.exitCode !== null || child.signalCode !== null) && receipt.ownedGone === true
        receipt.totalMs = uptimeTick() - spawnTick
      }
      if (page) await page.close().catch(() => {})
    }
    return receipt
  }

  const systemReg = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  const edgePolicyKey = 'HKCU\\Software\\Policies\\Microsoft\\Edge'
  const readHideFirstRun = async (): Promise<number | null> => {
    try {
      const { stdout } = await execFileAsync(systemReg(), ['query', edgePolicyKey, '/v', 'HideFirstRunExperience'], { timeout: 15_000, windowsHide: true })
      const match = stdout.match(/HideFirstRunExperience\s+REG_DWORD\s+0x([0-9a-f]+)/i)
      assert.ok(match, 'HideFirstRunExperience must be a DWORD when present')
      return Number.parseInt(match[1], 16)
    } catch (error: any) {
      const detail = `${error?.stdout || ''}\n${error?.stderr || ''}\n${error?.message || error}`
      if (error?.code === 1 && /unable to find the specified registry key or value/i.test(detail)) return null
      throw error
    }
  }
  const writeHideFirstRun = async (value: number | null) => {
    const args = value === null
      ? ['delete', edgePolicyKey, '/v', 'HideFirstRunExperience', '/f']
      : ['add', edgePolicyKey, '/v', 'HideFirstRunExperience', '/t', 'REG_DWORD', '/d', String(value), '/f']
    await execFileAsync(systemReg(), args, { timeout: 15_000, windowsHide: true })
    assert.equal(await readHideFirstRun(), value)
  }

  const prepareSystemBrowser = async () => {
    previousHideFirstRun = await readHideFirstRun()
    if (previousHideFirstRun !== 1) await writeHideFirstRun(1)
    assert.equal(await readHideFirstRun(), 1)
    const reg = systemReg()
    const association = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice'
    const { stdout } = await execFileAsync(reg, ['query', association, '/v', 'ProgId'], { timeout: 15_000, windowsHide: true })
    const progId = stdout.match(/ProgId\s+REG_SZ\s+([A-Za-z0-9_.-]+)/)?.[1]
    assert.ok(progId, 'the isolated account must have an HTTP default browser')
    const command = await execFileAsync(reg, ['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve'], { timeout: 15_000, windowsHide: true })
    const executable = command.stdout.match(/"([^"]*(?:msedge|chrome)\.exe)"/i)?.[1]
    assert.ok(executable && fs.existsSync(executable), 'the registered Chromium browser must have an owned executable')
    const profilePath = path.basename(executable).toLowerCase() === 'msedge.exe'
      ? path.join(root, 'local', 'Microsoft', 'Edge', 'User Data')
      : path.join(root, 'local', 'Google', 'Chrome', 'User Data')
    retainedProfile = profilePath
    fs.mkdirSync(path.join(profilePath, 'tmp'), { recursive: true })
    const child = spawn(executable, [
      '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=23407', 'about:blank',
    ], { env: env(true), stdio: 'ignore', windowsHide: false })
    let setupCdp: Cdp | undefined
    let spawned = false
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      spawned = true
      const endpoint = await waitFor(async () => {
        try {
          const response = await fetch('http://127.0.0.1:23407/json/version', { signal: AbortSignal.timeout(500) })
          if (!response.ok) return false
          const value = await response.json() as any
          return typeof value.webSocketDebuggerUrl === 'string' ? value.webSocketDebuggerUrl : false
        } catch { return false }
      })
      setupCdp = await connect(endpoint)
      const processInfo = await setupCdp.call('SystemInfo.getProcessInfo')
      const owner = processInfo.processInfo.find((entry: any) => entry.type === 'browser')
      assert.equal(owner?.id, child.pid, 'the setup browser debug endpoint must belong to the spawned process')
      await setupCdp.call('Browser.close')
      setupCdp.close()
      const closed = await Promise.race([
        exit(child),
        new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 15_000); timer.unref() }),
      ])
      assert.ok(closed, 'the setup browser must close after profile initialization')
      console.log('SYSTEM_BROWSER_INIT_917', JSON.stringify({ progId, executable: path.basename(executable), closed: true }))
      return { progId, executable, profilePath }
    } finally {
      setupCdp?.close()
      if (spawned && child.exitCode === null && child.signalCode === null) {
        child.kill()
        await Promise.race([
          exit(child).catch(() => null),
          new Promise<null>(resolve => { const timer = setTimeout(() => resolve(null), 15_000); timer.unref() }),
        ])
      }
    }
  }

  const removeIsolatedRoot = () => {
    if (!retainedProfile) {
      fs.rmSync(root, { recursive: true, force: true })
      return
    }
    const retained = path.resolve(retainedProfile)
    assert.ok(retained.startsWith(root + path.sep))
    const walk = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const child = path.join(directory, entry.name)
        if (child === retained) continue
        if (entry.isDirectory()) walk(child)
        else fs.rmSync(child, { force: true })
      }
    }
    walk(root)
    console.log('SYSTEM_BROWSER_PROFILE_RETAINED_917', JSON.stringify({ profile: path.relative(root, retained), reason: 'live-default-browser-profile' }))
  }

  t.after(async () => {
    await stopDiskLoad().catch(error => console.error('DISK_LOAD_UNAVAILABLE', failureCode(error).code))
    if (cdp) {
      try { await cdp.call('Browser.close').catch(() => {}) } catch { /* retain the original result */ }
      cdp.close()
    }
    if (!waitForAppBrowserExit && !fallback && tray) {
      const result = await requestAppCleanup(tray).catch(() => 'unconfirmed')
      console.log('APP_BROWSER_CLEANUP_917', result)
      if (result === 'reaped' || result === 'already-exited') appBrowserGoneAt = uptimeTick()
    } else if (fallback || !tray) appBrowserGoneAt = uptimeTick()
    try { await stopTray() } catch { /* best effort */ }
    const children = path.join(root, 'app-children.jsonl')
    const phaseSummary = Object.fromEntries(phases)
    console.log('QUICK_CHAT_PHASES_917', JSON.stringify(phaseSummary))
    try {
      const childEvents = fs.existsSync(children) ? fs.readFileSync(children, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
      console.log('QUICK_CHAT_CHILDREN_917', JSON.stringify(childEvents))
      if (process.env.RUNNER_TEMP) {
        const output = path.join(process.env.RUNNER_TEMP, `cmspark-quick-chat-917-${process.pid}-startup-${gesture}.jsonl`)
        fs.writeFileSync(output, JSON.stringify({ kind: 'app-startup', phases: phaseSummary, children: childEvents, initialTrayReady }) + '\n')
      }
    } catch { console.error('QUICK_CHAT_STARTUP_TRACE_UNAVAILABLE') }
    await waitForAppBrowserExit?.()
    if (waitForAppBrowserExit) appBrowserGoneAt = uptimeTick()
    let policyCleanupError: unknown
    try {
      if (previousHideFirstRun !== undefined) {
        const current = await readHideFirstRun()
        if (current !== previousHideFirstRun) {
          await writeHideFirstRun(previousHideFirstRun)
          console.log('SYSTEM_BROWSER_POLICY_RESTORED_917', JSON.stringify({ from: current, to: previousHideFirstRun }))
        }
      }
    } catch (error) {
      policyCleanupError = error
      console.error('SYSTEM_BROWSER_POLICY_CLEANUP_FAILURE', error)
    }
    console.log('BROWSER_FILES_917', JSON.stringify(browserFileSizes()))
    // The diagnostic rounds of a dispatched experiment only; see warmLaunchRounds. A result is
    // in by now, so nothing of them reaches out of this hook: what fails here is one line, and
    // a profile one of them left open keeps its files without failing the acceptance.
    let roundLeftOpen = false
    for (const round of warmLaunchRounds(experiment)) {
      try {
        const later = await launchControl(round, true, 15_000)
        if (later.closed !== true && later.skipped === undefined) roundLeftOpen = true
        console.log('WARM_LAUNCH_CONTROL_917', JSON.stringify(later))
      } catch (error) {
        roundLeftOpen = true
        console.error('WARM_LAUNCH_CONTROL_917', JSON.stringify({ round, hook: failureCode(error) }))
      }
    }
    await stopPulse().catch(error => console.error('QUICK_CHAT_PULSE_UNAVAILABLE', failureCode(error).code))
    if (!completed && fs.existsSync(trayLog)) console.error(fs.readFileSync(trayLog, 'utf8').slice(-8000))
    try {
      removeIsolatedRoot()
    } catch (error) {
      if (completed && !roundLeftOpen) throw error
      if (completed) console.error('ROOT_CLEANUP_FAILURE', failureCode(error).code)
      else console.error('ROOT_CLEANUP_FAILURE', error)
    }
    if (completed && policyCleanupError) throw policyCleanupError
  })

  try {
    stage = 'DRIVER_DEADLINE_CONTROL'
    const deadlineControl = await execFileAsync(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', path.resolve('tests/fixtures/quick-chat-windows-driver.ps1'), '-Action', 'selftest',
    ], { timeout: 15_000, windowsHide: true })
    assert.deepEqual(JSON.parse(deadlineControl.stdout.trim()), {
      beforeDeadline: 'accepted', afterDeadline: 'rejected', afterClickCount: 0,
      addressRoot: 'accepted', addressWrongPath: 'rejected', foregroundOnTime: 'accepted', foregroundLate: 'rejected', occludedClickCount: 0,
      censusIdentityClickCount: 0, pressPairing: 'down=1;up=1', expiredPressDowns: 0,
    })
    console.log('MENU_DEADLINE_CONTROL_917', deadlineControl.stdout.trim())
    stage = 'CONFIG'
    fs.mkdirSync(data)
    fs.mkdirSync(temporary)
    process.env.CMSPARK_DATA_DIR = data
    process.env.CMSPARK_SKIP_LOGIN_ENV = '1'
    const config = await import('../src/config')
    const current = config.getConfig()
    config.saveConfig({
      ...current,
      llm: { ...current.llm, base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture-917', model_name: 'fixture-917' },
      vision: { ...current.vision!, enabled: false },
      mcp: { ...current.mcp, enabled: false, servers: {} },
    }, { llmKey: true })
    assert.equal(current.port, 23401)
    assert.equal(await health(), false, 'an existing Companion occupies the acceptance endpoint')
    await startPulse().catch(error => console.error('QUICK_CHAT_PULSE_UNAVAILABLE', failureCode(error).code))

    stage = 'TRAY_AND_COMPANION'
    fs.writeFileSync(trace, '[]')
    tray = spawn(process.execPath, ['dist/index.js', 'tray'], { cwd: path.resolve('.'), env: env(false), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    fs.rmSync(miniReadyFile(), { force: true })
    tray.stdout!.on('data', chunk => {
      if (String(chunk).includes('[tray] Companion not running — auto-starting daemon')) companionAutoStartAt = Date.now()
      trayOutput = (trayOutput + chunk).slice(-16000)
      fs.appendFileSync(trayLog, chunk)
    })
    tray.stderr!.on('data', chunk => {
      if (String(chunk).includes('[tray] Companion not running — auto-starting daemon')) companionAutoStartAt = Date.now()
      trayOutput = (trayOutput + chunk).slice(-16000)
      fs.appendFileSync(trayLog, chunk)
    })
    await Promise.race([
      waitFor(health),
      exit(tray).then(result => { throw new Error('tray exited before Companion became ready: ' + JSON.stringify(result)) }),
    ])
    const threadsBefore = fs.existsSync(path.join(data, 'threads')) ? fs.readdirSync(path.join(data, 'threads')).sort() : []

    stage = 'REAL_TRAY_MENU'
    await waitForInitialTrayReady()
    // The first launch of the app browser on this machine ahead of the real gesture, with the
    // disk load of a dispatched experiment beside it; see menuAfterFirstLaunch.
    const menu = await menuAfterFirstLaunch(experiment, {
      load: startDiskLoad,
      firstLaunch: () => launchControl(0, false, 60_000),
      stage: value => { stage = value },
      note: line => console.log(line),
      menuStage: 'REAL_TRAY_MENU',
      openMenu: () => driver('open'),
    })
    console.log('TRAY_MENU_917', gesture, JSON.stringify(menu))
    assert.equal(menu.menuItem, '快速对话')
    assert.equal(menu.gesture, gesture)
    const rect = menu.iconRect.split(',').map(Number)
    assert.equal(Number.isInteger(menu.iconX) && menu.iconX >= rect[0] && menu.iconX < rect[2], true)
    assert.equal(Number.isInteger(menu.iconY) && menu.iconY >= rect[1] && menu.iconY < rect[3], true)
    const mouse = menu.events.filter((event: any) => event.kind === 'mouse' && event.x === menu.iconX && event.y === menu.iconY)
    assert.deepEqual(mouse.map((event: any) => event.flag), gesture === 'left' ? [0x02, 0x04] : [0x08, 0x10])
    assert.equal(menu.menuCandidates.some((candidate: any) => candidate.owned && candidate.items[0] === '快速对话'), true)
    assert.equal(Number.isInteger(menu.menuSelectionTick), true)
    observe('menu-release', menu.menuSelectionTick)
    const foregroundWatch = driver('watch', true, 0, menu.menuSelectionTick + 10000)
      .then(value => ({ value }), error => ({ error }))
    const launches = () => JSON.parse(fs.readFileSync(trace, 'utf8')) as any[]
    await waitFor(() => launches().length === 1)
    assert.equal(launches()[0].kind, 'app-window')
    assert.equal(launches()[0].args.includes('--app=http://127.0.0.1:23403/'), true)
    assert.equal(launches()[0].args.includes('--user-data-dir=' + profile), true)
    assert.equal(launches()[0].args.some((value: string) => value.includes('token=')), false)
    await waitFor(() => trayOutput.includes('[systray2] Mapped action: summoner'))

    stage = 'APP_DEBUG_PORT'
    console.log('BROWSER_LAUNCH', JSON.stringify(launches()[0]))
    const portFile = path.join(profile, 'DevToolsActivePort')
    const parts = await waitFor(() => readAppPort(portFile, observe))
    stage = 'APP_CDP_CONNECT'
    cdp = await connect('ws://127.0.0.1:' + parts[0] + parts[1])
    observe('cdp-connected')
    stage = 'APP_PAGE'
    const target = await waitFor(async () => {
      const rows = (await cdp!.call('Target.getTargets')).targetInfos as any[]
      const page = rows.find(row => row.type === 'page' && row.url === 'http://127.0.0.1:23403/')
      observe(page ? 'page-found' : 'page-missing')
      return page
    }).catch(async error => {
      const rows = (await cdp!.call('Target.getTargets')).targetInfos as any[]
      console.error('BROWSER_TARGETS', JSON.stringify(rows.map(row => ({ type: row.type, url: row.url, title: row.title }))))
      throw error
    })
    const session = await cdp.attach(target.targetId)
    await cdp.call('Runtime.enable', {}, session)
    stage = 'APP_DOM_AND_INPUT_FOCUS'
    await waitFor(async () => {
      const [complete, focus, input, root, title] = await cdp!.evaluate(session,
        `[document.readyState === 'complete', document.hasFocus(), document.activeElement?.id === 'text',
          document.URL === 'http://127.0.0.1:23403/', document.title === 'CMspark 快速对话']`)
      observe(`document-root-${+root}-title-${+title}`)
      observe(`dom-complete-${+complete}-focus-${+focus}-input-${+input}`)
      return complete && focus && input && root && title
    })
    // Browser timing is relative to navigation start, never to the Windows uptime clock.
    const navigation = await cdp.evaluate(session, `(() => {
      const entry = performance.getEntriesByType('navigation')[0]
      if (!entry) return null
      return [entry.requestStart, entry.responseStart, entry.responseEnd, entry.domInteractive].map(Math.round)
    })()`).catch(() => null)
    if (Array.isArray(navigation) && navigation.length === 4 && navigation.every(Number.isSafeInteger)) {
      const [requestStart, responseStart, responseEnd, domInteractive] = navigation
      console.log('QUICK_CHAT_NAVIGATION_MS_917', JSON.stringify({ requestStart, responseStart, responseEnd, domInteractive }))
    }
    const processInfo = await cdp.call('SystemInfo.getProcessInfo')
    stage = 'COMPACT_WINDOW_AND_FOCUS'
    waitForAppBrowserExit = appBrowserExitWaiter(processInfo.processInfo.map((entry: any) => entry.id))
    const windowInfo = await cdp.call('Browser.getWindowForTarget', { targetId: target.targetId })
    console.log('BROWSER_PROCESS_INFO', JSON.stringify(processInfo))
    console.log('BROWSER_WINDOW_INFO', JSON.stringify(windowInfo))
    const browserProcess = processInfo.processInfo.find((entry: any) => entry.type === 'browser' && Number.isInteger(entry.id) && entry.id > 0)
    assert.ok(browserProcess, 'the actual browser process must be identifiable')
    browserOwnerPid = browserProcess.id
    const watchedForeground = await foregroundWatch
    if ('error' in watchedForeground) throw watchedForeground.error
    const timelyForeground = watchedForeground.value
    console.log('TIMELY_FOREGROUND_917', JSON.stringify(timelyForeground))
    assert.equal(timelyForeground.foreground, true)
    assert.equal(timelyForeground.pid, browserOwnerPid)
    assert.equal(timelyForeground.foregroundSampleTick <= menu.menuSelectionTick + 10000, true)
    const compact = await driver('measure')
    assert.equal(timelyForeground.hwnd, compact.hwnd)
    console.log('NATIVE_WINDOW_917 compact', JSON.stringify(compact))
    const compactSize = await cdp.evaluate(session, `[window.outerWidth, window.outerHeight, window.devicePixelRatio]`)
    assert.deepEqual(compactSize.slice(0, 2), [520, 620])
    assert.equal(compact.visible, true)
    assert.equal(Math.round(compact.width / compactSize[2]), 520)
    assert.equal(Math.round(compact.height / compactSize[2]), 620)
    assert.equal(compact.foreground, true)
    await stopDiskLoad()

    const click = async (id: string) => {
      const center = await cdp!.evaluate(session, `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
      await cdp!.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: center[0], y: center[1], button: 'left', clickCount: 1 }, session)
      await cdp!.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: center[0], y: center[1], button: 'left', clickCount: 1 }, session)
    }
    const draft = '917 fictitious draft Δ — keep while resizing'
    await cdp.call('Input.insertText', { text: draft }, session)
    assert.equal(await cdp.evaluate(session, `document.getElementById('text').value`), draft)
    assert.deepEqual(fs.readdirSync(path.join(data, 'threads')).sort(), threadsBefore, 'a draft must not create a conversation')

    stage = 'EXPAND_AND_KEYBOARD_FOCUS'
    const available = await cdp.evaluate(session, '[screen.availWidth, screen.availHeight]')
    const expandedSize = [Math.min(1040, available[0]), Math.min(760, available[1])]
    await click('windowMode')
    await waitFor(() => cdp!.evaluate(session, `window.outerWidth === ${expandedSize[0]} && window.outerHeight === ${expandedSize[1]} && document.getElementById('hud').classList.contains('history') && document.getElementById('sizeLabel').textContent === '收起'`))
    const expanded = await driver('measure')
    console.log('NATIVE_WINDOW_917 expanded', JSON.stringify(expanded))
    assert.equal(expanded.visible, true)
    assert.equal(Math.round(expanded.width / compactSize[2]), expandedSize[0])
    assert.equal(Math.round(expanded.height / compactSize[2]), expandedSize[1])
    assert.equal(await cdp.evaluate(session, `document.getElementById('secHead').textContent`), '历史会话')
    assert.equal(await cdp.evaluate(session, `document.getElementById('text').value`), draft)
    assert.equal(await cdp.evaluate(session, `document.activeElement?.id`), 'windowMode')
    await click('moreActions')
    await waitFor(() => cdp!.evaluate(session, `document.activeElement?.id === 'meetingStart' && document.getElementById('moreActions').getAttribute('aria-expanded') === 'true'`))
    await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, session)
    await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, session)
    await waitFor(() => cdp!.evaluate(session, `document.activeElement?.id === 'moreActions' && document.getElementById('moreActions').getAttribute('aria-expanded') === 'false'`))
    assert.equal(await cdp.evaluate(session, `document.getElementById('text').value`), draft)
    assert.deepEqual(fs.readdirSync(path.join(data, 'threads')).sort(), threadsBefore, 'focus and resize must not send a draft')
    stage = 'APP_BROWSER_EXIT'
    await cdp.call('Browser.close')
    cdp.close()
    cdp = undefined
    // The default browser and its witness may reuse any PID from the app snapshot.
    await waitForAppBrowserExit()
    console.log('APP_BROWSER_EXIT_917', JSON.stringify({ exited: processInfo.processInfo.length }))
    await stopTray()
    tray = undefined

    stage = 'CONTROLLED_SYSTEM_BROWSER_FALLBACK'
    fallback = true
    const systemBrowser = await prepareSystemBrowser()
    assert.ok(systemBrowser)
    retainedProfile = systemBrowser.profilePath
    fs.writeFileSync(trace, '[]')
    fs.writeFileSync(trayLog, '')
    trayOutput = ''
    companionAutoStartAt = 0
    tray = spawn(process.execPath, ['dist/index.js', 'tray'], { cwd: path.resolve('.'), env: env(true), stdio: ['ignore', 'pipe', 'pipe'] })
    fs.rmSync(miniReadyFile(), { force: true })
    tray.stdout!.on('data', chunk => {
      if (String(chunk).includes('[tray] Companion not running — auto-starting daemon')) companionAutoStartAt = Date.now()
      trayOutput = (trayOutput + chunk).slice(-16000)
      fs.appendFileSync(trayLog, chunk)
    })
    tray.stderr!.on('data', chunk => {
      if (String(chunk).includes('[tray] Companion not running — auto-starting daemon')) companionAutoStartAt = Date.now()
      trayOutput = (trayOutput + chunk).slice(-16000)
      fs.appendFileSync(trayLog, chunk)
    })
    await Promise.race([
      waitFor(health),
      exit(tray).then(result => { throw new Error('fallback tray exited before Companion became ready: ' + JSON.stringify(result)) }),
    ])
    await waitFor(trayReady)
    console.log('TRAY_MENU_917', gesture, 'fallback', JSON.stringify(await driver('open')))
    await waitFor(() => launches().length === 1)
    assert.deepEqual(launches()[0], {
      kind: 'browser-tab', executable: 'rundll32.exe',
      args: ['url.dll,FileProtocolHandler', 'http://127.0.0.1:23403/'],
    })
    const tab = await driver('measure', false)
    console.log('NATIVE_WINDOW_917 fallback', JSON.stringify(tab))
    assert.match(tab.title, /^CMspark 快速对话(?: -|$)/)
    assert.equal(tab.address, 'http://127.0.0.1:23403/')
    const tabCleanup = await driver('close', false, tab.hwnd)
    assert.equal(tabCleanup.targetClosed, true)
    assert.equal(tabCleanup.witnessPid, tab.pid)
    assert.equal(tabCleanup.witnessHwnd, tab.hwnd)
    assert.equal(tabCleanup.witnessTitle, 'about:blank')
    assert.equal(tabCleanup.witnessAlive, true)
    console.log('TAB_CLEANUP_917', JSON.stringify(tabCleanup))
    await stopTray()
    tray = undefined

    completed = true
    console.log('QUICK_CHAT_WINDOWS_917 ' + JSON.stringify({
      menu: menu.menuItem,
      compact: { width: compact.width, height: compact.height, focus: 'text', draft: true },
      expanded: { width: expanded.width, height: expanded.height, focus: 'windowMode', draft: true, secondaryEscapeFocus: 'moreActions' },
      fallback: { dispatch: 'rundll32', title: tab.title, address: tab.address, addressSource: tab.addressSource, foreground: tab.foreground },
      sent: 0,
    }))
  } catch (error) {
    await driver('screenshot').catch(snapshotError => console.error('SCREENSHOT_FAILURE', snapshotError))
    console.error('ACCEPTANCE_FAILURE', stage, error)
    console.error('TRAY_TAIL', trayOutput.slice(-6000))
    throw new Error(`${stage}: ${error instanceof Error ? error.message : String(error)}`)
  }
})
