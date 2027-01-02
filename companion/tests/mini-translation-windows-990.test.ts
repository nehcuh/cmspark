import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { inspect } from 'node:util'
import WebSocket from 'ws'
import type { DesktopMiniAction } from '../src/mini/desktop-mini'
import { CdpHandshakeError, connectCdpSocket, parseDevToolsActivePort, verifyBrowserEndpoint, type ChildExit } from './helpers/mini-cdp-connect'
import { describePairingPage, isPairingPageReady, probePairingPage } from './helpers/mini-pairing-page'

const enabled = process.platform === 'win32' && process.env.CMSPARK_MINI_NATIVE_TRANSLATION === '1'
const supply = require(path.resolve('../scripts/tests/cockpit-bridge-browser-supply.cjs'))
const admission = require(path.resolve('../scripts/tests/cockpit-bridge-browser-admission.cjs'))

class Cdp {
  private sequence = 0
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  private failed = false
  private workerLoaded = false
  private workerWaiter?: { resolve: () => void; reject: (error: Error) => void }

  constructor(private ws: WebSocket) {
    ws.on('message', raw => {
      let value: any
      try { value = JSON.parse(String(raw)) } catch { return }
      if (value.method === 'Inspector.workerScriptLoaded') {
        this.workerLoaded = true
        this.workerWaiter?.resolve()
        this.workerWaiter = undefined
      }
      if (!value.id) return
      const entry = this.pending.get(value.id)
      if (!entry) return
      this.pending.delete(value.id)
      clearTimeout(entry.timer)
      value.error ? entry.reject(new Error(value.error.message || 'CDP_REJECTED')) : entry.resolve(value.result)
    })
    ws.on('close', () => this.close(new Error('CDP_CLOSED')))
    ws.on('error', () => this.close(new Error('CDP_ERROR')))
  }

  private close(error: Error): void {
    if (this.failed) return
    this.failed = true
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    this.workerWaiter?.reject(error)
    this.workerWaiter = undefined
  }

  workerScriptReady(timeoutMs = 15_000): Promise<void> {
    if (this.workerLoaded) return Promise.resolve()
    if (this.workerWaiter) return Promise.reject(new Error('CDP_WORKER_WAITER_EXISTS'))
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.workerWaiter = undefined
        reject(new Error('CDP_WORKER_READY_TIMEOUT'))
      }, timeoutMs)
      this.workerWaiter = {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: error => { clearTimeout(timer); reject(error) },
      }
    })
  }

  call(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    if (this.failed) return Promise.reject(new Error('CDP_CLOSED'))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('CDP_TIMEOUT:' + method))
      }, 15_000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  async attach(targetId: string): Promise<string> {
    const result = await this.call('Target.attachToTarget', { targetId, flatten: true })
    return result.sessionId
  }

  async evaluate(sessionId: string, expression: string): Promise<any> {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result?.value
  }
}

async function connect(url: string, chromeExit?: Promise<ChildExit>): Promise<Cdp> {
  console.error('CDP_CONNECT', url)
  try {
    const { ws, diagnostic } = await connectCdpSocket(url, { handshakeTimeoutMs: 5000, chromeExit })
    console.error('CDP_CONNECT_OPEN', JSON.stringify(diagnostic))
    return new Cdp(ws)
  } catch (error) {
    if (error instanceof CdpHandshakeError) {
      console.error('CDP_HANDSHAKE_DIAGNOSTIC', JSON.stringify(error.diagnostic))
    }
    console.error('CDP_CONNECT_ERROR', inspect(error))
    throw error
  }
}

function exit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
}

function waitForRegionReady(
  child: ChildProcess,
  regionExit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>,
  getOutput: () => string,
  getError: () => string,
  timeoutMs = 15_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const onData = () => {
      if (/^READY\r?$/m.test(getOutput())) finish()
    }
    const timer = setTimeout(() => finish(new Error('WAIT_TIMEOUT')), timeoutMs)
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      error ? reject(error) : resolve()
    }
    child.stdout?.on('data', onData)
    onData()
    void regionExit.then(
      result => finish(new Error(`region driver exited before READY code=${result.code} signal=${result.signal} ${getError()}`.trim())),
      error => finish(error instanceof Error ? error : new Error(String(error))),
    )
  })
}

async function waitFor<T>(probe: () => Promise<T | false> | T | false, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() >= deadline) throw new Error('WAIT_TIMEOUT')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

test('Windows native Mini quick translation focuses input and screenshot translation claims the owned region before any model call', {
  skip: !enabled,
  timeout: 180_000,
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-mini990-'))
  const data = path.join(root, 'data')
  const events = path.join(root, 'events.jsonl')
  const daemonLog = path.join(root, 'daemon.log')
  const chromeLog = path.join(root, 'chrome.log')
  const finished = path.join(root, 'finished')
  let stage = 'CONFIG'
  let daemon: ChildProcess | undefined
  let chrome: ChildProcess | undefined
  let region: ChildProcess | undefined
  let cdp: Cdp | undefined
  let client: any
  let mini: any
  let miniActionError: unknown
  let completed = false

  t.after(async () => {
    if (region && region.exitCode === null && region.signalCode === null) {
      try { fs.writeFileSync(finished, '') } catch { /* best effort */ }
      try { region.kill() } catch { /* best effort */ }
      await exit(region).catch(() => {})
    }
    try { await mini?.stop() } catch { /* best effort */ }
    try { client?.disconnect() } catch { /* best effort */ }
    try { cdp?.call('Browser.close').catch(() => {}) } catch { /* best effort */ }
    if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
      try { chrome.kill() } catch { /* best effort */ }
      await exit(chrome).catch(() => {})
    }
    if (daemon) {
      if (daemon.exitCode === null && daemon.signalCode === null) {
        try { daemon.kill() } catch { /* best effort */ }
        await exit(daemon).catch(() => {})
      }
    }
    if (!completed && fs.existsSync(daemonLog)) console.error(fs.readFileSync(daemonLog, 'utf8').slice(-6000))
    if (!completed && fs.existsSync(chromeLog)) console.error(fs.readFileSync(chromeLog, 'utf8').slice(-6000))
    fs.rmSync(root, { recursive: true, force: true })
  })

  try {
    // Finish unpacking and validating the browser before starting any
    // native UI. Do not overlap hundreds of MB of writes with Mini startup.
    stage = 'BROWSER_SUPPLY'
    const pin = supply.selectPin(admission)
    const archive = path.join(root, 'chrome-win64.zip')
    await supply.download(pin, archive)
    const executable = await supply.extract(archive, path.join(root, 'browser'), pin)
    const extension = path.join(root, 'extension')
    fs.cpSync(path.resolve('../chrome-extension/build/chrome-mv3-prod'), extension, { recursive: true, dereference: false })
    const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'))

    stage = 'CONFIG'
    fs.mkdirSync(data)
    process.env.CMSPARK_DATA_DIR = data
    process.env.CMSPARK_SKIP_LOGIN_ENV = '1'
    const config = await import('../src/config')
    const current = config.getConfig()
    config.saveConfig({
      ...current,
      llm: { ...current.llm, base_url: 'http://127.0.0.1:9/v1', api_key: 'fixture-990', model_name: 'fixture-990' },
      vision: { ...current.vision!, enabled: false },
      mcp: { ...current.mcp, enabled: false, servers: {} },
    }, { llmKey: true })
    assert.equal(current.port, 23401)
    const health = async () => {
      try {
        const response = await fetch('http://127.0.0.1:23401/healthz', { signal: AbortSignal.timeout(1000) })
        return response.ok
      } catch { return false }
    }
    assert.equal(await health(), false, 'an existing Companion occupies the acceptance endpoint')

    stage = 'DAEMON'
    const daemonEnv = {
      ...process.env,
      CMSPARK_DATA_DIR: data,
      CMSPARK_SKIP_LOGIN_ENV: '1',
      NODE_OPTIONS: '--require=' + path.resolve('tests/fixtures/mini-translation-observer.cjs'),
      CMSPARK_MINI990_SERVICE: path.resolve('dist/mini/translation-service.js'),
      CMSPARK_MINI990_EVENTS: events,
      OPENAI_API_KEY: 'fixture-990',
      ANTHROPIC_API_KEY: 'fixture-990',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
    daemon = spawn(process.execPath, ['dist/index.js', 'daemon', 'start'], {
      cwd: path.resolve('.'),
      env: daemonEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    daemon.stdout!.on('data', chunk => fs.appendFileSync(daemonLog, chunk))
    daemon.stderr!.on('data', chunk => fs.appendFileSync(daemonLog, chunk))
    await waitFor(health, 15_000)
    const secret = fs.readFileSync(path.join(data, 'ws_secret'), 'utf8').trim()
    assert.match(secret, /^[a-f0-9]{64}$/)

    stage = 'MINI'
    const { CompanionClient } = await import('../src/tray/companion-client')
    client = new CompanionClient({ host: '127.0.0.1', port: 23401, reconnectInterval: 5000, maxReconnectAttempts: 0 })
    await client.connect()
    const { WindowsMini } = await import('../src/mini/windows-mini')
    const { captureMiniRegion } = await import('../src/mini/region-capture')
    const { isMiniCapture, openMiniAction } = await import('../src/mini/actions')
    let quickDone = false
    let quickOpened = false
    let quickError: unknown
    const actionTrace: string[] = []
    const run = async (action: DesktopMiniAction, signal: AbortSignal, timing?: { seconds: 3 | 5 | 10; region?: string }) => {
      actionTrace.push(`${action}:start`)
      try {
        if (action === 'chat') return
        const image = isMiniCapture(action) ? await captureMiniRegion(signal, timing) : undefined
        if (isMiniCapture(action)) actionTrace.push(image ? `${action}:captured(${image.length})` : `${action}:capture_null`)
        if (image === null || signal.aborted) return
        await openMiniAction(client, action, image)
        actionTrace.push(`${action}:opened`)
        if (action === 'translate') quickOpened = true
      } catch (error) {
        actionTrace.push(`${action}:error`)
        miniActionError = error
        if (action === 'translate') quickError = error
        throw error
      } finally {
        if (action === 'translate') quickDone = true
      }
    }
    let miniVisible = false
    mini = new WindowsMini(data, run, visible => { miniVisible = visible }, message => { miniActionError = message })
    await mini.start()

    stage = 'BROWSER_LAUNCH'
    // Recheck the staged binary immediately before running it.
    assert.equal(createHash('sha256').update(fs.readFileSync(executable)).digest('hex'), pin.executableSHA256)
    const profile = path.join(root, 'profile-' + randomBytes(6).toString('hex'))
    chrome = spawn(executable, [
      '--user-data-dir=' + profile,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ], { env: { ...daemonEnv, USERPROFILE: root, HOME: root }, stdio: ['ignore', 'pipe', 'pipe'] })
    chrome.stdout!.on('data', chunk => fs.appendFileSync(chromeLog, chunk))
    chrome.stderr!.on('data', chunk => fs.appendFileSync(chromeLog, chunk))
    const chromeExit = exit(chrome)
    stage = 'BROWSER_PORT'
    const portStarted = performance.now()
    const portFile = path.join(profile, 'DevToolsActivePort')
    const startup = {
      spawned: !!chrome.pid, polls: 0, portState: 'unobserved',
      profileMs: null as number | null, defaultMs: null as number | null,
    }
    const endpoint = await Promise.race([
      waitFor(() => {
        const elapsed = Math.ceil(performance.now() - portStarted)
        startup.polls++
        if (startup.profileMs === null && fs.existsSync(profile)) startup.profileMs = elapsed
        if (startup.defaultMs === null && fs.existsSync(path.join(profile, 'Default'))) startup.defaultMs = elapsed
        try {
          const parsed = parseDevToolsActivePort(fs.readFileSync(portFile, 'utf8'))
          startup.portState = parsed ? 'ready' : 'incomplete'
          return parsed ?? false
        } catch (error) {
          startup.portState = (error as NodeJS.ErrnoException).code ?? 'unknown'
          return false
        }
      }, 15_000),
      chromeExit.then(result => {
        throw new Error(`chrome exited code=${result.code} signal=${result.signal}`)
      }),
    ]).finally(() => console.error('BROWSER_STARTUP', JSON.stringify(startup)))
    stage = 'BROWSER_VERSION'
    const fileMs = Math.ceil(performance.now() - portStarted)
    if (fileMs >= 15_000) throw new Error('BROWSER_PORT_BUDGET')
    const discovery = new AbortController()
    const budget = setTimeout(() => discovery.abort(), 15_000 - fileMs)
    try {
      await Promise.race([
        verifyBrowserEndpoint(endpoint, discovery.signal),
        chromeExit.then(() => { throw new Error('BROWSER_VERSION_EXIT') }),
      ])
      if (performance.now() - portStarted > 15_000) throw new Error('BROWSER_PORT_BUDGET')
    } finally {
      clearTimeout(budget)
      discovery.abort()
      console.error('CDP_DISCOVERY', JSON.stringify({ fileMs, totalMs: Math.ceil(performance.now() - portStarted) }))
    }
    stage = 'BROWSER_HANDSHAKE'
    const socketBase = 'ws://127.0.0.1:' + endpoint.port
    cdp = await connect(socketBase + endpoint.wsPath, chromeExit)
    stage = 'BROWSER_WORKER'
    const targets = async () => (await cdp!.call('Target.getTargets')).targetInfos as any[]
    const worker = await waitFor(async () => {
      const rows = await targets()
      return rows.find(row => row.type === 'service_worker' && new URL(row.url).pathname === '/' + manifest.background.service_worker)
    }, 15_000)
    const workerSession = await cdp.attach(worker.targetId)
    await cdp.workerScriptReady()
    await cdp.call('Runtime.enable', {}, workerSession)
    const extensionId = await cdp.evaluate(workerSession, 'chrome.runtime.id')
    assert.match(extensionId, /^[a-p]{32}$/)

    stage = 'PAIR'
    const pairingUrl = `chrome-extension://${extensionId}/${manifest.side_panel.default_path}`
    const pairingTarget = await cdp.call('Target.createTarget', { url: pairingUrl })
    const pairingSession = await cdp.attach(pairingTarget.targetId)
    await cdp.call('Runtime.enable', {}, pairingSession)
    // Until the extension navigation commits, the tab shows its initial empty document: readyState is already
    // "complete" there and chrome.runtime does not exist. On the hosted runner the network service restarts once
    // per launch (#1090); while that restart is in flight the commit comes later than the first probe, so only
    // the committed pairing page counts as loaded.
    let pairingPage: Awaited<ReturnType<typeof probePairingPage>> | undefined
    try {
      await waitFor(async () => {
        pairingPage = await probePairingPage(expression => cdp!.evaluate(pairingSession, expression))
        return isPairingPageReady(pairingPage, pairingUrl, extensionId)
      }, 15_000)
    } catch (error) {
      // Which document the tab was last seen showing tells a navigation that never committed from a slow one.
      throw new Error(`${describePairingPage(pairingPage, pairingUrl)} (${error instanceof Error ? error.message : String(error)})`)
    }
    const paired = await cdp.evaluate(pairingSession,
      `chrome.runtime.sendMessage({type:'ws.setSecret',secret:${JSON.stringify(secret)}})`)
    assert.equal(paired?.ok, true)
    await waitFor(async () => {
      const status = await cdp!.evaluate(pairingSession, `chrome.runtime.sendMessage({type:'getStatus'})`)
      const connected = status?.connectionState === 'connected'
      // WindowsMini.start() launches PowerShell. WPF reports visibility after ContentRendered.
      stage = connected ? 'MINI_RENDERED' : 'PAIR'
      return connected && miniVisible
    }, 15_000)

    const powershell = (await import('../src/process-path')).windowsPowerShellExePath()
    const invoke = async (mode: 'quick' | 'capture') => {
      const child = spawn(powershell, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-File', path.resolve('tests/fixtures/mini-translation-windows-driver.ps1'), '-Mode', mode,
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      let stderr = ''
      child.stderr!.on('data', chunk => { stderr = (stderr + chunk).slice(-3000) })
      const result = await exit(child)
      assert.deepEqual(result, { code: 0, signal: null }, stderr)
    }
    const findPage = async (suffix: string) => {
      try {
        const page = await waitFor(async () => {
          const rows = await targets()
          return rows.find(row => row.type === 'page' && row.url.startsWith(`chrome-extension://${extensionId}/tabs/mini.html?${suffix}`))
        }, 15_000)
        return cdp!.attach(page.targetId)
      } catch (error) {
        console.error('MINI_PAGE_DIAGNOSTIC', suffix, inspect({
          miniActionError,
          actionTrace,
          regionExit: region ? { code: region.exitCode, signal: region.signalCode } : undefined,
          regionError,
          regionOutput,
          targets: await targets(),
        }))
        throw error
      }
    }
    const observed = () => fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim() : ''
    assert.equal(observed(), '')

    stage = 'QUICK_FOCUS'
    await invoke('quick')
    const quickSession = await findPage('view=translate')
    await cdp.call('Runtime.enable', {}, quickSession)
    await waitFor(() => cdp!.evaluate(quickSession,
      `document.hasFocus() && document.activeElement?.id === 'mini-translation-input'`), 15_000)
    assert.equal(observed(), '')
    // Wait for WindowsMini.perform('translate') to settle so this.action is cleared before capture,
    // and require this round's quick translate open request to have succeeded.
    await waitFor(() => quickDone, 15_000)
    await new Promise<void>(resolve => setImmediate(resolve))
    if (quickError) throw quickError instanceof Error ? quickError : new Error(String(quickError))
    assert.equal(quickOpened, true, `quick translate open did not complete (${actionTrace.join(', ')})`)

    stage = 'CAPTURE_REGION'
    region = spawn(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', path.resolve('tests/fixtures/mini-region-driver.ps1'),
      '-OwnerPid', String(process.pid), '-Mode', 'select', '-Finished', finished,
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let regionError = ''
    let regionOutput = ''
    region.stdout!.on('data', chunk => { regionOutput = (regionOutput + chunk).slice(-3000) })
    region.stderr!.on('data', chunk => { regionError = (regionError + chunk).slice(-3000) })
    const regionExit = exit(region)
    // Wait for the TopMost driver canvas to finish ShowDialog/Activate (READY) before opening the picker,
    // matching mini-region-native.test.ts so driver activation cannot deactivate and cancel MiniRegionPicker.
    await waitForRegionReady(region, regionExit, () => regionOutput, () => regionError, 15_000)
    await invoke('capture')
    const captureSession = await findPage('view=translate_image')
    await cdp.call('Runtime.enable', {}, captureSession)
    const encoded = await waitFor(() => cdp!.evaluate(captureSession,
      `document.querySelector('img[alt="框选的原图"]')?.src.split(',')[1] || ''`), 15_000)
    const { decodePngToRgba } = await import('../src/computer/png-decode')
    const { width, height, rgba } = decodePngToRgba(Buffer.from(encoded, 'base64'))
    assert.equal(width, 31)
    assert.equal(height, 23)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const start: number = 4 * (y * width + x)
      assert.deepEqual(Array.from(rgba.subarray(start, start + 4)), x < 9 ? [25, 89, 171, 255] : [219, 113, 44, 255])
    }
    assert.equal(observed(), '')
    assert.equal(regionError, '')
    fs.writeFileSync(finished, '')
    assert.deepEqual(await regionExit, { code: 0, signal: null }, regionError)

    completed = true
    console.log('MINI_WINDOWS_990 ' + JSON.stringify({ quickInputFocused: true, region: { width, height, ownedPixels: true }, translation_run: 0, ocr: 0 }))
  } catch (error) {
    console.error('ACCEPTANCE_FAILURE', stage, inspect(error))
    throw new Error(`${stage}: ${error instanceof Error ? error.message : String(error)}`)
  }
})
