import assert from 'node:assert/strict'
import { spawn, execFile as execFileCallback } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

// Temporary release acceptance for #918. This file is not part of the product.
// It refuses every non-hosted environment so an invocation cannot address a live desktop.
const execFile = promisify(execFileCallback)
const args = {}
for (let index = 0; index < process.argv.slice(2).length; index += 2) {
  const values = process.argv.slice(2)
  args[values[index].replace(/^--/, '')] = values[index + 1]
}
assert.equal(process.platform, 'darwin')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.RUNNER_OS, 'macOS')
const root = path.resolve(args.root || '')
const app = path.resolve(args.app || '')
const driverBinary = path.resolve(args.driver || '')
const chromeBinary = args.chrome ? path.resolve(args.chrome) : ''
const runnerTemp = path.resolve(process.env.RUNNER_TEMP || '')
assert.ok(root.startsWith(runnerTemp + path.sep), 'owned root must be below RUNNER_TEMP')
assert.ok(app.startsWith(root + path.sep) && app.endsWith('/CMspark.app'))
assert.ok(driverBinary.startsWith(root + path.sep))
assert.ok(!chromeBinary || chromeBinary.startsWith(root + path.sep))
const data = path.join(root, 'data')
const home = path.join(root, 'home')
const tmp = path.join(root, 'tmp')
const evidence = path.join(root, 'evidence')
const extension = path.join(app, 'Contents', 'Resources', 'chrome-extension')
const appExecutable = path.join(app, 'Contents', 'MacOS', 'CMspark')
const trayExecutable = path.join(app, 'Contents', 'Resources', 'cmspark-tray')
const bundledNode = path.join(app, 'Contents', 'Resources', 'node')
const bundledAgent = path.join(app, 'Contents', 'Resources', 'cmspark-agent.js')
const secretFile = path.join(data, 'ws_secret')
const hiddenFile = path.join(data, 'mini-hidden')
const syntheticQuery = 'MINI918-ZEBRA-7429'
const syntheticTitle = 'Synthetic 918 Knowledge Marker'
const childEnv = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
  HOME: home,
  CFFIXED_USER_HOME: home,
  TMPDIR: tmp,
  CMSPARK_DATA_DIR: data,
  CMSPARK_SKIP_LOGIN_ENV: '1',
  LANG: 'en_US.UTF-8',
  TZ: 'UTC',
}
const receipt = {
  schema: 1,
  issue: 918,
  release: 'v1.17.1',
  commit: 'a3e51763f5338882eed78ed3ed80561676fff821',
  artifact: 'CMspark-v1.17.1-macOS-arm64.dmg',
  artifactSha256: 'df0184b0b1b192ec972aec2495a79af9fc7fd948e141a91373ed0a37c64a430f',
  boundary: 'PUBLIC_DMG_ISOLATED_COPY_REAL_PACKAGED_TRAY_COMPANION_EXTENSION_OWNED_GUI_AND_DATA',
  platform: { os: process.platform, arch: process.arch, release: os.release(), runner: process.env.RUNNER_ENVIRONMENT },
  entries: {}, stages: {}, limitations: [], passed: false,
}
const guiRows = []
const children = new Set()
const claimRequests = new Map()
let claimResult
let browser, browserCdp, workerCdp, driver, appRun, secret, browserDevtoolsPort
let finished = false

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function poll(description, fn, timeout = 15000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value } catch (error) { last = error }
    await sleep(50)
  }
  throw new Error(`${description}${last ? `: ${last.message}` : ''}`)
}
function log(phase, fields = {}) {
  const row = { phase, ...fields }
  guiRows.push(row)
  console.log('MINI918_NODE ' + JSON.stringify(row))
}
function spawnOwned(executable, argv, options = {}) {
  const child = spawn(executable, argv, options)
  child.spawned = new Promise((resolve, reject) => {
    child.once('spawn', () => { child.didSpawn = true; children.add(child); resolve() })
    child.once('error', reject)
  })
  child.closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  child.stderr?.on('error', () => {})
  child.stdout?.on('error', () => {})
  return child
}
async function stopOwned(child, signal = 'SIGTERM') {
  if (!child?.didSpawn || child.exitCode !== null || child.signalCode !== null) return
  try { process.kill(child.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
  await Promise.race([child.closed, sleep(5000)])
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
    await Promise.race([child.closed, sleep(2000)])
  }
}
async function health() {
  try { return (await fetch('http://127.0.0.1:23401/healthz', { signal: AbortSignal.timeout(700) })).ok }
  catch { return false }
}
async function recordCompanionListener() {
  const { stdout } = await execFile('/usr/sbin/lsof', ['-nP', '-iTCP@127.0.0.1:23401', '-sTCP:LISTEN', '-Fpcn'])
  const fields = stdout.split('\n').filter(Boolean)
  const pidRow = fields.find(row => row.startsWith('p'))
  const commandRow = fields.find(row => row.startsWith('c'))
  const endpointRow = fields.find(row => row.startsWith('n'))
  assert.ok(pidRow && commandRow && endpointRow, 'Companion listener identity unavailable')
  const pid = Number(pidRow.slice(1))
  const { stdout: executable } = await execFile('/bin/ps', ['-p', String(pid), '-o', 'comm='])
  const listener = { pid, command: commandRow.slice(1), endpoint: endpointRow.slice(1), executable: executable.trim() }
  assert.ok(listener.executable === bundledNode || listener.executable === appExecutable, 'listener is not the isolated packaged process')
  receipt.stages.companionListener = { status: 'passed', ...listener }
  log('companion-listener-verified', listener)
}
async function startApp(suffix) {
  assert.equal(await health(), false, 'an unrelated Companion already owns the port')
  const output = fs.createWriteStream(path.join(root, `app-${suffix}.log`), { flags: 'a', mode: 0o600 })
  const child = spawnOwned(appExecutable, [], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(output, { end: false })
  child.stderr.pipe(output, { end: false })
  child.logStream = output
  await child.spawned
  await poll('packaged Companion did not become healthy', health, 30000)
  receipt.stages.companionLoopback = { status: 'passed', consumer: 'node-fetch', endpoint: 'http://127.0.0.1:23401/healthz' }
  const pid = await poll('packaged Swift tray process was not found', async () => {
    const { stdout } = await execFile('/bin/ps', ['-axo', 'pid=,comm='])
    const rows = stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean)
    const matches = rows.filter(row => row[2] === trayExecutable)
    if (matches.length > 1) throw new Error('ambiguous packaged tray PIDs')
    return matches.length === 1 ? Number(matches[0][1]) : null
  }, 20000)
  appRun = { child, trayPid: pid, output }
  log('packaged-app-started', { invocation: suffix, trayPid: pid })
  return appRun
}
async function stopAppNormally() {
  if (!appRun) return
  const closing = appRun
  await Promise.race([closing.child.closed, sleep(20000).then(() => { throw new Error('packaged app did not exit after tray quit') })])
  await poll('Companion remained healthy after product quit', async () => !(await health()), 15000)
  await poll('packaged tray survived product quit', async () => {
    try { process.kill(closing.trayPid, 0); return false } catch (error) { return error.code === 'ESRCH' }
  }, 10000)
  closing.logStream.end()
  log('packaged-app-quit', { trayPid: appRun.trayPid, companionStopped: true })
  appRun = undefined
}

class CDP {
  constructor(url) { this.url = url; this.serial = 0; this.pending = new Map(); this.listeners = new Map() }
  on(method, listener) {
    const listeners = this.listeners.get(method) || []
    listeners.push(listener)
    this.listeners.set(method, listeners)
  }
  async connect() {
    this.ws = new WebSocket(this.url)
    this.ws.addEventListener('message', event => {
      let frame
      try { frame = JSON.parse(String(event.data)) } catch { return }
      if (!frame.id) {
        for (const listener of this.listeners.get(frame.method) || []) {
          try { listener(frame.params || {}) } catch {}
        }
        return
      }
      const pending = this.pending.get(frame.id)
      if (!pending) return
      this.pending.delete(frame.id)
      clearTimeout(pending.timer)
      if (frame.error) pending.reject(new Error(frame.error.message || 'CDP error'))
      else pending.resolve(frame.result || {})
    })
    this.ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('CDP closed')) }
      this.pending.clear()
    })
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP open timeout')), 5000)
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      this.ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket error')) }, { once: true })
    })
    return this
  }
  call(method, params = {}, timeout = 10000) {
    const id = ++this.serial
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression, timeout = 10000) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluation failed')
    return result.result?.value
  }
  close() { try { this.ws?.close() } catch {} }
}
async function targets() {
  const port = fs.readFileSync(path.join(root, 'profile', 'DevToolsActivePort'), 'utf8').trim().split('\n')[0]
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })
  const sockets = new Map((await response.json()).map(row => [row.id, row.webSocketDebuggerUrl]))
  const infos = browserCdp ? (await browserCdp.call('Target.getTargets')).targetInfos : []
  return infos.map(row => ({ ...row, id: row.targetId, webSocketDebuggerUrl: sockets.get(row.targetId) }))
}
async function targetWhere(description, predicate, timeout = 15000) {
  try {
    return await poll(description, async () => {
      const rows = (await targets()).filter(row => row.webSocketDebuggerUrl)
      const matches = rows.filter(predicate)
      if (matches.length > 1) throw new Error(`${description}: ambiguous targets=${matches.length}`)
      return matches[0]
    }, timeout)
  } catch (error) {
    const census = (await targets()).map(row => ({ id: row.id, type: row.type, url: row.url, hasSocket: !!row.webSocketDebuggerUrl }))
    log('target-census', { description, targets: census })
    throw error
  }
}
async function connectTarget(target) { return new CDP(target.webSocketDebuggerUrl).connect() }
async function observeExtensionWebSocket(cdp) {
  const frame = payload => { try { return JSON.parse(payload) } catch { return undefined } }
  cdp.on('Network.webSocketCreated', event => log('extension-ws-created', { url: event.url }))
  cdp.on('Network.webSocketHandshakeResponseReceived', event => log('extension-ws-handshake', { status: event.response?.status }))
  cdp.on('Network.webSocketFrameReceived', event => {
    const msg = frame(event.response?.payloadData)
    if (msg?.type === 'mini.result' && claimRequests.has(msg.id)) {
      const request = claimRequests.get(msg.id)
      const png = msg.ok && typeof msg.image_base64 === 'string' ? Buffer.from(msg.image_base64, 'base64') : undefined
      claimResult = {
        id: msg.id, action: request.action, ok: msg.ok === true, error: msg.error,
        ...(png ? { bytes: png.length, sha256: crypto.createHash('sha256').update(png).digest('hex'), width: png.readUInt32BE(16), height: png.readUInt32BE(20) } : {}),
      }
      log('extension-capture-claim-result', claimResult)
    } else log('extension-ws-received', { type: msg?.type || 'non-json' })
  })
  cdp.on('Network.webSocketFrameSent', event => {
    const msg = frame(event.response?.payloadData)
    if (msg?.type === 'mini.request' && msg.op === 'claim') {
      claimRequests.set(msg.id, { action: msg.action })
      log('extension-capture-claim-sent', { id: msg.id, action: msg.action })
    } else log('extension-ws-sent', { type: msg?.type || 'non-json', ...(msg?.type === 'mini.request' ? { op: msg.op } : {}) })
  })
  cdp.on('Network.webSocketFrameError', event => log('extension-ws-error', { error: event.errorMessage }))
  cdp.on('Network.webSocketClosed', () => log('extension-ws-closed'))
  await cdp.call('Network.enable')
}
async function diagnoseNetLog() {
  try {
    const text = await fsp.readFile(path.join(root, 'chrome-netlog.json'), 'utf8')
    let raw
    try { raw = JSON.parse(text) } catch {
      const netErrors = [...text.matchAll(/"net_error"\s*:\s*(-?\d+)/g)].map(match => Number(match[1]))
      receipt.entries.netlog = { status: 'partial', netErrors: [...new Set(netErrors)] }
      await fsp.writeFile(path.join(evidence, 'netlog-summary.json'), JSON.stringify(receipt.entries.netlog, null, 2) + '\n', { mode: 0o600 })
      log('browser-netlog-summary', receipt.entries.netlog)
      return
    }
    const names = raw.constants?.logEventTypes || {}
    const byId = Object.fromEntries(Object.entries(names).map(([name, id]) => [id, name]))
    const phaseNames = raw.constants?.logEventPhase || {}
    const phaseById = Object.fromEntries(Object.entries(phaseNames).map(([name, id]) => [id, name]))
    const allowed = new Set(['net_error', 'error', 'error_code', 'address', 'port', 'host', 'url', 'status', 'status_line', 'result', 'load_state', 'description', 'source_dependency', 'proxy_string', 'proxy_list'])
    const rawEvents = raw.events || []
    const isLocal = params => {
      const url = params?.url || ''
      return /^(ws|http):\/\/(127\.0\.0\.1|localhost):23401/.test(url) || (browserDevtoolsPort && new RegExp(`^http://127\\.0\\.0\\.1:${browserDevtoolsPort}/`).test(url)) || /^(127\.0\.0\.1|\[?::1\]?)/.test(params?.address || '')
    }
    const localSources = new Set(rawEvents.filter(event => isLocal(event.params)).map(event => event.source?.id))
    for (let pass = 0; pass < 8; pass++) {
      for (const event of rawEvents) if (localSources.has(event.params?.source_dependency?.id)) localSources.add(event.source?.id)
    }
    const events = []
    for (const event of rawEvents) {
      const type = byId[event.type] || String(event.type)
      const networkEvent = /SOCKET|WEBSOCKET|HTTP_TRANSACTION|URL_REQUEST|HOST_RESOLVER|CONNECT_JOB|NETWORK_DELEGATE|PERMISSION|LOCAL_NETWORK|TRANSPORT/.test(type)
      const proxyEvent = /PROXY|PAC|DHCP/.test(type)
      if (!networkEvent && !proxyEvent) continue
      const eventLocal = localSources.has(event.source?.id) || isLocal(event.params)
      if (!eventLocal && !proxyEvent && !/PERMISSION|LOCAL_NETWORK/.test(type)) continue
      const params = Object.fromEntries(Object.entries(event.params || {}).filter(([key]) => allowed.has(key) && (key !== 'url' || eventLocal)).map(([key, value]) => {
        if (key === 'proxy_string' || key === 'proxy_list') return [key, /^\s*DIRECT\s*$/i.test(String(value)) ? 'DIRECT' : 'CONFIGURED_PROXY']
        return [key, value]
      }))
      events.push({ type, phase: phaseById[event.phase] || event.phase, time: event.time, source: event.source, params })
    }
    const summary = events.slice(-400)
    const netErrors = [...new Set(summary.map(row => row.params.net_error).filter(value => value !== undefined))]
    receipt.entries.netlog = { sanitizedEvents: summary.length, netErrors, localSourceIds: [...localSources] }
    await fsp.writeFile(path.join(evidence, 'netlog-summary.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 })
    log('browser-netlog-summary', receipt.entries.netlog)
  } catch (error) {
    receipt.entries.netlog = { status: 'unavailable', reason: error.message }
  }
}
async function diagnoseExtensionLoad() {
  let page
  try {
    const created = await browserCdp.call('Target.createTarget', { url: 'chrome://extensions' })
    const target = await targetWhere('extension diagnostics page missing', row => row.id === created.targetId, 5000)
    page = await connectTarget(target)
    const diagnostics = await poll('extension diagnostics did not render', () => page.evaluate(`(()=>{
      const manager=document.querySelector('extensions-manager')
      const list=manager?.shadowRoot?.querySelector('extensions-item-list')
      if(!list?.shadowRoot)return null
      return [...list.shadowRoot.querySelectorAll('extensions-item')].map(item=>({
        id:item.data?.id,name:item.data?.name,path:item.data?.path,state:item.data?.state,
        manifestErrors:item.data?.manifestErrors,runtimeErrors:item.data?.runtimeErrors,
        installWarnings:item.data?.installWarnings
      }))
    })()`), 5000)
    log('chrome-extension-load-diagnostics', { items: diagnostics })
    await closePage(page, target)
  } catch (error) {
    log('chrome-extension-load-diagnostics-unavailable', { error: error.message })
    page?.close()
  }
}
async function closePage(cdp, target) {
  if (cdp) { try { await cdp.call('Page.close') } catch {} cdp.close() }
  await poll('owned Chrome page did not close', async () => !(await targets()).some(row => row.id === target.id), 10000).catch(() => {})
}
async function startChrome() {
  const candidates = chromeBinary ? [chromeBinary] : [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ]
  const executable = candidates.find(candidate => fs.existsSync(candidate))
  assert.ok(executable, 'no isolated Chrome executable on hosted runner')
  const manifest = JSON.parse(await fsp.readFile(path.join(extension, 'manifest.json'), 'utf8'))
  assert.equal(manifest.manifest_version, 3)
  assert.ok(manifest.background?.service_worker)
  const chromeLog = fs.createWriteStream(path.join(root, 'chrome.log'), { flags: 'a', mode: 0o600 })
  const chrome = spawnOwned(executable, [
    `--user-data-dir=${path.join(root, 'profile')}`,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check',
    '--disable-component-update', '--no-service-autorun', '--password-store=basic',
    '--enable-logging=stderr', '--log-level=0', '--vmodule=*/extensions/*=2',
    `--log-net-log=${path.join(root, 'chrome-netlog.json')}`, '--net-log-capture-mode=Default', 'about:blank',
  ], { env: childEnv, stdio: ['ignore', 'ignore', 'pipe'] })
  chrome.stderr.pipe(chromeLog, { end: false })
  chrome.logStream = chromeLog
  await chrome.spawned
  browser = chrome
  const portFile = path.join(root, 'profile', 'DevToolsActivePort')
  const parts = await poll('isolated Chrome DevTools port missing', () => {
    try { const rows = fs.readFileSync(portFile, 'utf8').trim().split('\n'); return rows.length === 2 ? rows : null } catch { return null }
  })
  const browserWs = `ws://127.0.0.1:${parts[0]}${parts[1]}`
  browserDevtoolsPort = Number(parts[0])
  browserCdp = await new CDP(browserWs).connect()
  const workerPath = path.join(extension, manifest.background.service_worker)
  const version = await browserCdp.call('Browser.getVersion')
  receipt.platform.browser = version.product
  log('isolated-chrome-started', { product: version.product, worker: manifest.background.service_worker, workerBytes: fs.statSync(workerPath).size })
  let workerTarget
  let extensionId
  try {
    const settingsCreated = await browserCdp.call('Target.createTarget', { url: 'chrome://extensions' })
    const settingsTarget = await targetWhere('extension settings page missing', row => row.id === settingsCreated.targetId, 5000)
    const settingsPage = await connectTarget(settingsTarget)
    await poll('Chrome developerPrivate API missing', () => settingsPage.evaluate("typeof chrome.developerPrivate?.getProfileConfiguration === 'function'"), 5000)
    const profile = () => settingsPage.evaluate('chrome.developerPrivate.getProfileConfiguration().then(p=>({inDeveloperMode:p.inDeveloperMode,controlled:p.isDeveloperModeControlledByPolicy,canLoadUnpacked:p.canLoadUnpacked}))')
    const before = await profile()
    assert.equal(before.controlled, false, 'isolated Chrome developer mode is policy controlled')
    assert.equal(before.canLoadUnpacked, true, 'isolated Chrome refuses unpacked extensions')
    if (!before.inDeveloperMode) await settingsPage.evaluate('chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}).then(()=>true)')
    assert.equal((await profile()).inDeveloperMode, true)
    await closePage(settingsPage, settingsTarget)
    const loaded = await browserCdp.call('Extensions.loadUnpacked', { path: fs.realpathSync(extension) })
    assert.match(loaded.id, /^[a-p]{32}$/)
    extensionId = loaded.id
    log('packaged-extension-loaded', { api: 'Extensions.loadUnpacked', id: extensionId })
    workerTarget = await targetWhere('packaged extension worker missing', row => row.type === 'service_worker' && row.url.startsWith(`chrome-extension://${extensionId}/`) && row.url.endsWith('/' + manifest.background.service_worker), 20000)
  } catch (error) {
    await diagnoseExtensionLoad()
    throw error
  }
  workerCdp = await connectTarget(workerTarget)
  await observeExtensionWebSocket(workerCdp)
  await workerCdp.call('Runtime.enable')
  await poll('packaged extension worker context was not ready', () => workerCdp.evaluate('chrome.runtime.id'))
  const extensionOrigin = `chrome-extension://${extensionId}`
  const pairingUrl = `${extensionOrigin}/${manifest.side_panel.default_path}`
  await workerCdp.evaluate(`chrome.tabs.create({url:${JSON.stringify(pairingUrl)},active:true}).then(tab=>tab.id)`)
  const pairingTarget = await targetWhere('owned pairing page missing', row => row.type === 'page' && row.url === pairingUrl)
  const pairingPage = await connectTarget(pairingTarget)
  await poll('pairing page extension API was not ready', () => pairingPage.evaluate("document.readyState === 'complete' && typeof chrome.runtime?.sendMessage === 'function'"), 15000)
  // Let the initial unpaired socket finish before setSecret replaces it; immediate
  // replacement otherwise creates a second CONNECTING socket in the same turn.
  await sleep(1500)
  secret = (await fsp.readFile(secretFile, 'utf8')).trim()
  assert.match(secret, /^[a-f0-9]{64}$/)
  const paired = await pairingPage.evaluate(`chrome.runtime.sendMessage({type:'ws.setSecret',secret:${JSON.stringify(secret)}})`)
  assert.equal(paired?.ok, true)
  try {
    await poll('packaged extension did not authenticate', async () => {
      const state = await pairingPage.evaluate("chrome.runtime.sendMessage({type:'getStatus'})")
      return state?.connectionState === 'connected'
    }, 15000)
  } catch (error) {
    const state = await pairingPage.evaluate(`Promise.all([
      chrome.runtime.sendMessage({type:'getStatus'}),
      chrome.runtime.sendMessage({type:'ws.getPairingStatus'}),
      chrome.action.getBadgeText({})
    ]).then(([status,pairing,badge])=>({status,pairing,badge}))`)
    log('packaged-extension-auth-state', state)
    const loopbackHttp = await pairingPage.evaluate(`Promise.race([
      fetch('http://127.0.0.1:23401/healthz',{mode:'no-cors'}).then(r=>({resolved:true,type:r.type,status:r.status})).catch(e=>({error:e.message})),
      new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),3000))
    ])`)
    const loopbackWebSocket = await pairingPage.evaluate(`new Promise(resolve=>{
      let settled=false
      const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value)}
      const timer=setTimeout(()=>{try{socket.close()}catch{};finish({timeout:true})},4000)
      const socket=new WebSocket('ws://127.0.0.1:23401/')
      socket.onopen=()=>{finish({opened:true});try{socket.close()}catch{}}
      socket.onerror=()=>finish({error:true})
      socket.onclose=event=>finish({opened:false,closed:true,code:event.code})
    })`)
    const loopbackDevtools = await pairingPage.evaluate(`Promise.race([
      fetch('http://127.0.0.1:${parts[0]}/json/version',{mode:'no-cors'}).then(r=>({resolved:true,type:r.type,status:r.status})).catch(e=>({error:e.message})),
      new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),3000))
    ])`)
    receipt.entries.browserConnection = { status: 'failed', connection: state.status, pairing: state.pairing, badge: state.badge, loopbackHttp, loopbackWebSocket, loopbackDevtools }
    log('browser-loopback-diagnostics', { loopbackHttp, loopbackWebSocket, loopbackDevtools })
    try {
      const localNetworkPermission = await browserCdp.call('Browser.getPermission', { permission: { name: 'local-network-access' } })
      receipt.entries.localNetworkPermission = localNetworkPermission
      log('browser-local-network-permission', localNetworkPermission)
    } catch (permissionError) {
      receipt.entries.localNetworkPermission = { status: 'unavailable', reason: permissionError.message }
    }
    await diagnoseBrowserAX().catch(inspectionError => {
      receipt.entries.browserPermissionPrompts = { status: 'unavailable', reason: inspectionError.message }
    })
    try { await browserCdp.call('Browser.close', {}, 2000) } catch {}
    await Promise.race([browser.closed, sleep(3000)])
    await diagnoseNetLog()
    throw error
  }
  const authenticated = {
    state: await pairingPage.evaluate("chrome.runtime.sendMessage({type:'getStatus'})"),
    badge: await workerCdp.evaluate('chrome.action.getBadgeText({})'),
  }
  log('packaged-extension-authenticated', { ...authenticated, manifestVersion: manifest.version, name: manifest.name })
  receipt.entries.browserConnection = { status: 'connected', ...authenticated }
  receipt.stages.browserPairing = { status: 'passed', state: authenticated.state.connectionState }
  await closePage(pairingPage, pairingTarget)
}
class Driver {
  constructor(child) {
    this.child = child; this.pending = new Map(); this.serial = 0; this.rows = []
    let buffer = ''
    child.stdout.on('data', chunk => {
      buffer += chunk.toString()
      for (;;) {
        const newline = buffer.indexOf('\n'); if (newline < 0) break
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
        if (line.startsWith('MINI918 ')) {
          const row = JSON.parse(line.slice(8)); this.rows.push(row); guiRows.push(row)
          console.log('MINI918_GUI ' + JSON.stringify(row))
          if (row.phase === 'ready') { this.readyRow = row; this.readyResolve?.(row) }
          if (row.id && (row.phase === 'done' || row.phase === 'error')) {
            const pending = this.pending.get(row.id); if (!pending) continue
            this.pending.delete(row.id); clearTimeout(pending.timer)
            row.phase === 'done' ? pending.resolve(row) : pending.reject(new Error(row.error))
          }
        } else if (line.trim()) console.log('MINI918_GUI_RAW ' + line)
      }
    })
    child.stderr.on('data', chunk => console.log('MINI918_GUI_STDERR ' + chunk.toString().trim()))
    child.closed.then(result => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(`driver closed ${JSON.stringify(result)}`)) }
      this.pending.clear()
    })
  }
  async ready() {
    if (this.readyRow) return this.readyRow
    const promise = new Promise(resolve => { this.readyResolve = resolve })
    return Promise.race([promise, sleep(10000).then(() => { throw new Error('driver ready timeout') })])
  }
  async command(command, timeout = 20000) {
    const id = `c${++this.serial}`
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`driver command timeout: ${command}`)) }, timeout)
      this.pending.set(id, { resolve, reject, timer })
    })
    this.child.stdin.write(`${id} ${command}\n`)
    return promise
  }
}
async function startDriver() {
  const child = spawnOwned(driverBinary, [String(appRun.trayPid)], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
  await child.spawned
  driver = new Driver(child)
  const ready = await driver.ready()
  assert.equal(ready.axTrusted, true, 'hosted GUI driver has no pre-existing accessibility trust')
  log('native-driver-ready', ready)
  return ready
}
async function stopDriver() {
  if (!driver) return
  driver.child.stdin.end()
  await Promise.race([driver.child.closed, sleep(2000)])
  if (driver.child.exitCode === null && driver.child.signalCode === null) await stopOwned(driver.child)
  driver = undefined
}
async function diagnoseBrowserAX() {
  const child = spawnOwned(driverBinary, [String(appRun.trayPid), String(browser.pid)], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
  const inspector = new Driver(child)
  try {
    await child.spawned
    await inspector.ready()
    const result = await inspector.command('browser-dialogs')
    receipt.entries.browserPermissionPrompts = result.prompts
    log('browser-permission-prompt-inspection', { prompts: result.prompts })
  } finally {
    inspector.child.stdin.end()
    await Promise.race([inspector.child.closed, sleep(2000)])
    await stopOwned(inspector.child)
  }
}
async function redactFile(source, destination) {
  try {
    let text = await fsp.readFile(source, 'utf8')
    if (secret) text = text.split(secret).join('[redacted-owned-secret]')
    await fsp.writeFile(destination, text, { mode: 0o600 })
  } catch {}
}
async function redactDaemonEvidence(destination) {
  try {
    const rows = []
    for (const name of await fsp.readdir(path.join(data, 'logs'))) {
      if (!name.endsWith('.log') && !name.endsWith('.jsonl')) continue
      const text = await fsp.readFile(path.join(data, 'logs', name), 'utf8')
      for (const line of text.split('\n')) {
        if (!/auth|websocket|ws[-_ ]|23401|error/i.test(line)) continue
        rows.push(`${name}: ${line}`)
      }
    }
    let text = rows.join('\n') + '\n'
    if (secret) text = text.split(secret).join('[redacted-owned-secret]')
    text = text.replace(/\b[a-f0-9]{64}\b/gi, '[redacted-64hex]')
    await fsp.writeFile(destination, text, { mode: 0o600 })
  } catch {}
}
async function finishReceipt(error) {
  receipt.finishedAt = new Date().toISOString()
  if (error) receipt.error = error.message
  await fsp.mkdir(evidence, { recursive: true, mode: 0o700 })
  await fsp.writeFile(path.join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  await fsp.writeFile(path.join(evidence, 'gui.jsonl'), guiRows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 })
  await redactFile(path.join(root, 'app-1.log'), path.join(evidence, 'app-1.log'))
  await redactFile(path.join(root, 'app-2.log'), path.join(evidence, 'app-2.log'))
  await redactFile(path.join(root, 'chrome.log'), path.join(evidence, 'chrome.log'))
  await redactDaemonEvidence(path.join(evidence, 'daemon-auth.log'))
}

try {
  await fsp.mkdir(evidence, { recursive: true, mode: 0o700 })
  const knowledgeDir = path.join(data, 'knowledge', 'global')
  for (const directory of [data, home, tmp, knowledgeDir, path.join(home, '.cmspark-agent', 'logs')]) await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
  await fsp.writeFile(hiddenFile, '', { mode: 0o600 })
  await fsp.writeFile(path.join(data, '.paired'), '', { mode: 0o600 })
  await fsp.writeFile(path.join(knowledgeDir, 'mini918-synthetic.md'), `---\nid: mini918-synthetic\ntitle: ${syntheticTitle}\ndescription: ${syntheticQuery}\ntags: [synthetic, mini918]\n---\nOWNED MINI 918 synthetic search token ${syntheticQuery}. No real data.\n`, { mode: 0o600 })
  const version = await fsp.readFile(path.join(app, 'Contents', 'Info.plist'), 'utf8')
  assert.match(version, /<key>CFBundleShortVersionString<\/key>\s*<string>1\.17\.1<\/string>/)
  assert.ok(fs.existsSync(trayExecutable) && fs.existsSync(bundledNode) && fs.existsSync(bundledAgent))
  log('release-artifact-accepted', { version: '1.17.1', copiedFromReadOnlyDmg: true })

  await startApp('1')
  await recordCompanionListener()
  const nativeReady = await startDriver()
  assert.equal(nativeReady.screenCapture, true, 'screen capture is not already authorized; no request will be made')
  await driver.command('enable')
  assert.equal(fs.existsSync(hiddenFile), false, 'tray enable did not clear the hidden preference')
  receipt.entries.trayEnable = 'real status-menu action showed the packaged native orb'

  // Authentication is the gate for both remaining consumers; a failed gate records
  // normal NetLog diagnostics and stops before another native selection.
  await startChrome()

  await driver.command('search')
  const searchTarget = await targetWhere('real extension search popup missing', row => row.type === 'page' && row.url.includes('/tabs/mini.html?view=search'), 20000)
  const searchPage = await connectTarget(searchTarget)
  await poll('search UI did not render', () => searchPage.evaluate("document.querySelector('h1')?.textContent === '资料搜索' && !!document.querySelector('#mini-query')"))
  await searchPage.evaluate(`(()=>{const input=document.querySelector('#mini-query');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(syntheticQuery)});input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('form').requestSubmit();return true})()`)
  const hits = await poll('preseeded synthetic knowledge hit did not appear', () => searchPage.evaluate(`(()=>{const rows=[...document.querySelectorAll('.mini-hit')];if(!rows.length)return null;return{count:rows.length,marker:rows.some(row=>row.querySelector('strong')?.textContent===${JSON.stringify(syntheticTitle)})}})()`), 20000)
  assert.equal(hits.marker, true, 'search results do not contain the preseeded synthetic entry')
  await searchPage.evaluate(`(()=>{const row=[...document.querySelectorAll('.mini-hit')].find(row=>row.querySelector('strong')?.textContent===${JSON.stringify(syntheticTitle)});row.click();return true})()`)
  await poll('synthetic knowledge result did not open its actual document', () => searchPage.evaluate(`(()=>{const article=document.querySelector('article');return article?.querySelector('h2')?.textContent===${JSON.stringify(syntheticTitle)}&&article.textContent.includes(${JSON.stringify(syntheticQuery)})?true:null})()`), 15000)
  receipt.entries.search = { popup: 'tabs/mini.html?view=search', queryMarker: syntheticQuery, hitCount: hits.count, titleMatched: true, actualDocumentReadBack: true }
  receipt.stages.miniSearch = { status: 'passed', hitCount: hits.count, readBack: true }
  await closePage(searchPage, searchTarget)

  claimRequests.clear()
  claimResult = undefined
  await driver.command('todo')
  const reviewTarget = await targetWhere('real screenshot todo review missing', row => row.type === 'page' && row.url.includes('/tabs/workspace.html') && row.url.includes('#todos/capture/mini/'), 25000)
  const reviewPage = await connectTarget(reviewTarget)
  const preview = await poll('screenshot review preview did not load', () => reviewPage.evaluate(`(async()=>{const img=document.querySelector('img[alt="待识别的截图"]');if(!img||!img.complete||img.naturalWidth<100||img.naturalHeight<50||!img.src.startsWith('data:image/png;base64,'))return null;const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='识别待办');if(!button||button.getBoundingClientRect().width===0)return null;const encoded=img.src.slice(img.src.indexOf(',')+1);const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));const digest=await crypto.subtle.digest('SHA-256',bytes);const sha256=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');return{width:img.naturalWidth,height:img.naturalHeight,bytes:bytes.length,sha256,hasReviewButton:true}})()`), 30000)
  await poll('extension did not claim the staged Companion capture', () => claimResult, 10000)
  assert.equal(claimResult.ok, true, claimResult.error || 'Companion capture claim failed')
  assert.equal(claimResult.action, 'todo')
  assert.equal(claimResult.sha256, preview.sha256, 'claimed bytes differ from the actual product preview')
  receipt.entries.screenshotTodo = { review: 'tabs/workspace.html?view=todos&capture=todo', preview, claim: { ok: true, sha256: claimResult.sha256, bytes: claimResult.bytes }, modelSubmitted: false }
  receipt.stages.captureClaim = { status: 'passed', bytes: claimResult.bytes, sha256: claimResult.sha256 }
  receipt.stages.browserPreview = { status: 'passed', width: preview.width, height: preview.height, reviewButton: true }
  await closePage(reviewPage, reviewTarget)

  receipt.passed = true
  await finishReceipt()
  finished = true
  console.log('MINI918_RESULT ' + JSON.stringify(receipt))
} catch (error) {
  console.error(error)
  await finishReceipt(error)
} finally {
  workerCdp?.close()
  await stopDriver()
  if (browser?.didSpawn) {
    try { await browserCdp?.call('Browser.close', {}, 2000) } catch {}
    browserCdp?.close()
    await stopOwned(browser)
    browser.logStream?.end()
  }
  if (appRun) {
    try {
      const stop = spawnOwned(bundledNode, [bundledAgent, 'daemon', 'stop'], { env: childEnv, stdio: 'ignore' })
      await stop.spawned; await Promise.race([stop.closed, sleep(5000)])
    } catch {}
    await stopOwned(appRun.child)
    try { process.kill(appRun.trayPid, 'SIGTERM') } catch {}
    appRun.output.end()
  }
  for (const child of children) await stopOwned(child).catch(() => {})
  if (!finished && !fs.existsSync(path.join(evidence, 'receipt.json'))) await finishReceipt(new Error('unfinished acceptance'))
  // Cleanup must not leave a successful evidence run pinned by an owned child handle.
  process.exit(finished ? 0 : 1)
}
