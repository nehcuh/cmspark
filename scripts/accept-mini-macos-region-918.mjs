import assert from 'node:assert/strict'
import { spawn, execFile as execFileCallback } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { promisify } from 'node:util'

// Temporary #918 completed-region acceptance. Not product code; hosted isolation only.
const execFile = promisify(execFileCallback)
const args = {}
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 2) args[argv[index].replace(/^--/, '')] = argv[index + 1]
assert.equal(process.platform, 'darwin')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.RUNNER_OS, 'macOS')
const root = path.resolve(args.root || '')
const app = path.resolve(args.app || '')
const driverBinary = path.resolve(args.driver || '')
const runnerTemp = path.resolve(process.env.RUNNER_TEMP || '')
assert.ok(root.startsWith(runnerTemp + path.sep), 'owned root must be below RUNNER_TEMP')
assert.ok(app.startsWith(root + path.sep) && app.endsWith('/CMspark.app'))
assert.ok(driverBinary.startsWith(root + path.sep))
const data = path.join(root, 'data')
const companionData = path.join(root, 'companion-data')
const home = path.join(root, 'home')
const tmp = path.join(root, 'tmp')
const evidence = path.join(root, 'evidence')
const appExecutable = path.join(app, 'Contents', 'MacOS', 'CMspark')
const trayExecutable = path.join(app, 'Contents', 'Resources', 'cmspark-tray')
const bundledNode = path.join(app, 'Contents', 'Resources', 'node')
const bundledAgent = path.join(app, 'Contents', 'Resources', 'cmspark-agent.js')
const companionPort = 23591
const proxyPort = 23401
const syntheticRgb = [32, 192, 96]
const children = new Set()
const sockets = new Set()
const guiRows = []
const messageTypes = { trayToCompanion: {}, companionToTray: {} }
const traffic = {
  kind: 'passive-loopback-observer-real-packaged-companion',
  connections: 0,
  websocketFrames: { trayToCompanion: 0, companionToTray: 0 },
  websocketPayloadBytes: { trayToCompanion: 0, companionToTray: 0 },
  authOkCount: 0,
  captureRequests: 0,
}
let driver, appRun, companionLaunch, proxyServer, secret, captureRequest, companionReply
let finished = false
const receipt = {
  schema: 1,
  issue: 918,
  release: 'v1.17.1',
  commit: 'a3e51763f5338882eed78ed3ed80561676fff821',
  artifact: 'CMspark-v1.17.1-macOS-arm64.dmg',
  artifactSha256: 'df0184b0b1b192ec972aec2495a79af9fc7fd948e141a91373ed0a37c64a430f',
  boundary: 'PUBLIC_DMG_ISOLATED_COPY_REAL_TRAY_REAL_COMPANION_PASSIVE_LOOPBACK_OBSERVER_OWNED_SYNTHETIC_WINDOW_ONLY',
  platform: { os: process.platform, arch: process.arch, release: os.release(), runner: process.env.RUNNER_ENVIRONMENT },
  syntheticMarker: { deviceRgb: syntheticRgb, window: 'CMspark Owned Synthetic 918', text: 'OWNED MINI 918 / 虚构靶窗 / SYNTHETIC ONLY / No online data' },
  stages: {
    systemSelection: { status: 'pending' },
    packagedAgent: { status: 'pending' },
    companion: { status: 'pending' },
    browserPreview: { status: 'not-attempted', reason: 'Known hosted browser loopback limitation; this run does not retry pairing or claim a preview.' },
  },
  imageArtifactStored: false,
  passed: false,
}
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
  console.log('MINI918_REGION ' + JSON.stringify(row))
}
function spawnOwned(executable, argv, options = {}) {
  const child = spawn(executable, argv, options)
  child.spawned = new Promise((resolve, reject) => {
    child.once('spawn', () => { child.didSpawn = true; children.add(child); resolve() })
    child.once('error', reject)
  })
  child.closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  return child
}
async function stopOwned(child, signal = 'SIGTERM') {
  if (!child?.didSpawn || child.exitCode !== null || child.signalCode !== null) return
  try { process.kill(child.pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
  await Promise.race([child.closed, sleep(5000)])
}
function childEnv(dataDir) {
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    HOME: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: tmp,
    CMSPARK_DATA_DIR: dataDir,
    CMSPARK_SKIP_LOGIN_ENV: '1',
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
  }
}
async function health(port) {
  try { return (await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(700) })).ok }
  catch { return false }
}
async function captureState() {
  const { stdout } = await execFile('/bin/ps', ['-axo', 'pid=,comm='])
  const screenCaptureProcesses = stdout.split('\n').filter(line => line.trim().endsWith('/usr/sbin/screencapture')).length
  const captureDirectories = (await fsp.readdir(tmp)).filter(name => name.startsWith('cmspark-mini-'))
  let regionBytes = 0
  for (const name of captureDirectories) {
    try { regionBytes += (await fsp.stat(path.join(tmp, name, 'region.png'))).size } catch {}
  }
  const native = await driver.command('capture-state')
  return { screenCaptureProcesses, captureDirectories: captureDirectories.length, regionBytes, orbVisible: native.orbVisible }
}
function countType(direction, type) {
  if (typeof type !== 'string') return
  messageTypes[direction][type] = (messageTypes[direction][type] || 0) + 1
}
function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}
function inspectPng(png) {
  assert.ok(png.length >= 33 && png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
  assert.equal(png.toString('ascii', 12, 16), 'IHDR')
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  const bitDepth = png[24], colorType = png[25], interlace = png[28]
  assert.equal(bitDepth, 8)
  assert.ok(colorType === 2 || colorType === 6)
  assert.equal(interlace, 0)
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  const idat = []
  let offset = 8
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    assert.ok(offset + 12 + length <= png.length)
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length))
    offset += 12 + length
    if (type === 'IEND') break
  }
  const inflated = zlib.inflateSync(Buffer.concat(idat))
  assert.equal(inflated.length, height * (stride + 1))
  let previous = Buffer.alloc(stride)
  let matched = 0
  let input = 0
  for (let y = 0; y < height; y++) {
    const filter = inflated[input++]
    const encoded = inflated.subarray(input, input + stride)
    input += stride
    const row = Buffer.alloc(stride)
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0
      const b = previous[x]
      const c = x >= channels ? previous[x - channels] : 0
      const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? paeth(a, b, c) : -1
      assert.ok(predictor >= 0, `unsupported PNG filter ${filter}`)
      row[x] = (encoded[x] + predictor) & 255
    }
    for (let x = 0; x < width; x++) {
      const at = x * channels
      if (syntheticRgb.every((value, channel) => Math.abs(row[at + channel] - value) <= 3)) matched++
    }
    previous = row
  }
  return {
    bytes: png.length,
    sha256: crypto.createHash('sha256').update(png).digest('hex'),
    width,
    height,
    bitDepth,
    colorType,
    syntheticColorMatchedPixels: matched,
    syntheticColorMatchedRatio: matched / (width * height),
  }
}
function onProductText(direction, text) {
  let msg
  try { msg = JSON.parse(text) } catch { return }
  countType(direction, msg.type)
  if (direction === 'companionToTray' && msg.type === 'auth.ok') traffic.authOkCount++
  if (direction === 'trayToCompanion' && msg.type === 'ui.open_sidepanel' && msg.destination === 'mini_todo') {
    traffic.captureRequests++
    assert.equal(typeof msg.image_base64, 'string')
    const png = Buffer.from(msg.image_base64, 'base64')
    assert.equal(png.toString('base64'), msg.image_base64)
    const inspection = inspectPng(png)
    captureRequest = { rpcId: msg.id, destination: msg.destination, inspection }
    receipt.stages.systemSelection = { status: 'completed', evidence: 'Official agent emitted the post-capture request; selection geometry is recorded in gui.jsonl.' }
    receipt.stages.packagedAgent = { status: 'valid-png-request-observed', ...inspection }
    log('packaged-agent-valid-selection', captureRequest)
  }
  if (direction === 'companionToTray' && captureRequest && msg.id === captureRequest.rpcId) {
    companionReply = { type: msg.type, error_code: msg.error_code, error: msg.error }
    receipt.stages.companion = { status: 'replied', ...companionReply }
    log('real-companion-reply', companionReply)
  }
}
class WebSocketObserver {
  constructor(direction) {
    this.direction = direction
    this.buffer = Buffer.alloc(0)
    this.handshake = true
    this.websocket = false
    this.fragments = []
  }
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (this.handshake) {
      const end = this.buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      const header = this.buffer.toString('latin1', 0, end)
      this.websocket = /upgrade:\s*websocket/i.test(header) || /^HTTP\/1\.1 101/.test(header)
      this.handshake = false
      this.buffer = this.buffer.subarray(end + 4)
      if (!this.websocket) { this.buffer = Buffer.alloc(0); return }
    }
    if (!this.websocket) return
    for (;;) {
      if (this.buffer.length < 2) return
      const first = this.buffer[0], second = this.buffer[1]
      const fin = (first & 128) !== 0, opcode = first & 15
      assert.equal(first & 64, 0, 'compressed WebSocket evidence requires an explicit decoder')
      const masked = (second & 128) !== 0
      let length = second & 127, offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2); offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        const long = this.buffer.readBigUInt64BE(2)
        assert.ok(long <= BigInt(16 * 1024 * 1024))
        length = Number(long); offset = 10
      }
      const maskOffset = offset
      if (masked) offset += 4
      if (this.buffer.length < offset + length) return
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length))
      if (masked) {
        const mask = this.buffer.subarray(maskOffset, maskOffset + 4)
        for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4]
      }
      this.buffer = this.buffer.subarray(offset + length)
      traffic.websocketFrames[this.direction]++
      traffic.websocketPayloadBytes[this.direction] += length
      if (opcode === 1 || opcode === 2 || opcode === 0) {
        this.fragments.push(payload)
        if (fin) {
          const complete = Buffer.concat(this.fragments)
          this.fragments = []
          if (opcode === 1 || (opcode === 0 && complete.length)) onProductText(this.direction, complete.toString('utf8'))
        }
      }
    }
  }
}
async function startProxy() {
  proxyServer = net.createServer(client => {
    traffic.connections++
    sockets.add(client)
    const upstream = net.connect(companionPort, '127.0.0.1')
    sockets.add(upstream)
    const outbound = new WebSocketObserver('trayToCompanion')
    const inbound = new WebSocketObserver('companionToTray')
    client.on('data', chunk => { try { outbound.push(chunk) } catch (error) { log('observer-error', { error: error.message }); client.destroy(error) } })
    upstream.on('data', chunk => { try { inbound.push(chunk) } catch (error) { log('observer-error', { error: error.message }); upstream.destroy(error) } })
    client.on('close', () => sockets.delete(client))
    upstream.on('close', () => sockets.delete(upstream))
    client.on('error', () => {})
    upstream.on('error', () => {})
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise((resolve, reject) => {
    proxyServer.once('error', reject)
    proxyServer.listen(proxyPort, '127.0.0.1', resolve)
  })
  log('passive-loopback-observer-started', { proxyPort, companionPort })
}
async function startCompanion() {
  assert.equal(await health(companionPort), false)
  await fsp.writeFile(path.join(companionData, 'config.json'), JSON.stringify({ port: companionPort }), { mode: 0o600 })
  await fsp.writeFile(path.join(companionData, '.paired'), '', { mode: 0o600 })
  const output = fs.createWriteStream(path.join(root, 'companion-launch.log'), { mode: 0o600 })
  companionLaunch = spawnOwned(bundledNode, [bundledAgent, 'daemon', 'start'], { env: childEnv(companionData), stdio: ['ignore', 'pipe', 'pipe'] })
  companionLaunch.stdout.pipe(output, { end: false })
  companionLaunch.stderr.pipe(output, { end: false })
  companionLaunch.logStream = output
  await companionLaunch.spawned
  await Promise.race([companionLaunch.closed, sleep(10000)])
  await poll('real packaged Companion did not become healthy', () => health(companionPort), 30000)
  const secretFile = path.join(companionData, 'ws_secret')
  await poll('owned Companion secret was not generated', () => fs.existsSync(secretFile), 10000)
  secret = (await fsp.readFile(secretFile, 'utf8')).trim()
  assert.match(secret, /^[a-f0-9]{64}$/)
  await fsp.copyFile(secretFile, path.join(data, 'ws_secret'))
  await fsp.chmod(path.join(data, 'ws_secret'), 0o600)
  log('real-packaged-companion-ready', { port: companionPort })
}
async function startApp() {
  await fsp.writeFile(path.join(data, 'config.json'), JSON.stringify({ port: proxyPort }), { mode: 0o600 })
  await fsp.writeFile(path.join(data, '.paired'), '', { mode: 0o600 })
  await fsp.writeFile(path.join(data, 'mini-hidden'), '', { mode: 0o600 })
  const output = fs.createWriteStream(path.join(root, 'app.log'), { mode: 0o600 })
  const child = spawnOwned(appExecutable, [], { env: childEnv(data), stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(output, { end: false })
  child.stderr.pipe(output, { end: false })
  child.logStream = output
  await child.spawned
  const trayPid = await poll('packaged Swift tray process was not found', async () => {
    const { stdout } = await execFile('/bin/ps', ['-axo', 'pid=,comm='])
    const rows = stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean)
    const matches = rows.filter(row => row[2] === trayExecutable)
    if (matches.length > 1) throw new Error('ambiguous packaged tray PIDs')
    return matches.length === 1 ? Number(matches[0][1]) : null
  }, 20000)
  appRun = { child, trayPid, output }
  await poll('packaged tray did not authenticate through to the real Companion', () => traffic.authOkCount > 0, 20000)
  log('packaged-app-started', { trayPid, authOkCount: traffic.authOkCount })
}
class Driver {
  constructor(child) {
    this.child = child; this.pending = new Map(); this.serial = 0
    let buffer = ''
    child.stdout.on('data', chunk => {
      buffer += chunk.toString()
      for (;;) {
        const newline = buffer.indexOf('\n'); if (newline < 0) break
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
        if (line.startsWith('MINI918 ')) {
          const row = JSON.parse(line.slice(8)); guiRows.push(row)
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
  const child = spawnOwned(driverBinary, [String(appRun.trayPid)], { env: childEnv(data), stdio: ['pipe', 'pipe', 'pipe'] })
  await child.spawned
  driver = new Driver(child)
  const ready = await driver.ready()
  assert.equal(ready.axTrusted, true, 'hosted GUI driver lacks pre-existing accessibility trust')
  assert.equal(ready.screenCapture, true, 'screen capture was not already authorized; no request will be made')
  log('native-driver-ready', ready)
}
async function stopDriver() {
  if (!driver) return
  driver.child.stdin.end()
  await Promise.race([driver.child.closed, sleep(2000)])
  if (driver.child.exitCode === null && driver.child.signalCode === null) await stopOwned(driver.child)
  driver = undefined
}
async function redactFile(source, destination) {
  try {
    let text = await fsp.readFile(source, 'utf8')
    if (secret) text = text.split(secret).join('[redacted-owned-secret]')
    text = text.replace(/\b[a-f0-9]{64}\b/gi, '[redacted-64hex]')
    await fsp.writeFile(destination, text, { mode: 0o600 })
  } catch {}
}
async function finishReceipt(error) {
  receipt.traffic = { ...traffic, messageTypes }
  receipt.finishedAt = new Date().toISOString()
  if (error) receipt.error = error.message
  await fsp.mkdir(evidence, { recursive: true, mode: 0o700 })
  await fsp.writeFile(path.join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  await fsp.writeFile(path.join(evidence, 'gui.jsonl'), guiRows.map(row => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 })
  for (const name of ['app.log', 'companion-launch.log']) await redactFile(path.join(root, name), path.join(evidence, name))
  await redactFile(path.join(data, 'tray-debug.log'), path.join(evidence, 'tray-debug.log'))
}
try {
  for (const directory of [data, companionData, home, tmp, evidence]) await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
  const version = await fsp.readFile(path.join(app, 'Contents', 'Info.plist'), 'utf8')
  assert.match(version, /<key>CFBundleShortVersionString<\/key>\s*<string>1\.17\.1<\/string>/)
  assert.ok(fs.existsSync(trayExecutable) && fs.existsSync(bundledNode) && fs.existsSync(bundledAgent))
  await startCompanion()
  await startProxy()
  await startApp()
  await startDriver()
  await driver.command('enable')
  const selected = await driver.command('todo')
  assert.equal(selected.command, 'todo')
  const dragged = guiRows.find(row => row.phase === 'screenshot-dragged')
  assert.ok(dragged, 'synthetic selection input did not complete')
  assert.equal(dragged.target.width, 480)
  assert.ok(dragged.target.height >= 260 && dragged.target.height <= 310)
  assert.equal(dragged.selection.width, 390)
  assert.equal(dragged.selection.height, 165)
  assert.ok(dragged.selection.x >= dragged.target.x && dragged.selection.y >= dragged.target.y)
  assert.ok(dragged.selection.x + dragged.selection.width <= dragged.target.x + dragged.target.width)
  assert.ok(dragged.selection.y + dragged.selection.height <= dragged.target.y + dragged.target.height)
  let lastStateAt = 0
  try {
    await poll('official agent did not emit a completed selection', async () => {
      if (captureRequest) return captureRequest
      if (Date.now() - lastStateAt >= 2000) {
        lastStateAt = Date.now()
        log('capture-in-progress-state', await captureState())
      }
      return null
    }, 15000)
  } catch (error) {
    log('capture-incomplete-cleanup', await captureState().catch(stateError => ({ error: stateError.message })))
    await driver.command('capture-cancel').catch(cleanupError => log('capture-cleanup-error', { error: cleanupError.message }))
    throw error
  }
  await poll('real Companion did not reply to the selection request', () => companionReply, 10000)
  const image = captureRequest.inspection
  const scaleX = image.width / dragged.selection.width, scaleY = image.height / dragged.selection.height
  assert.ok(Math.abs(scaleX - scaleY) < 0.02 && scaleX >= 1 && scaleX <= 3, 'PNG dimensions do not match the owned selection')
  assert.ok(image.syntheticColorMatchedRatio > 0.5, 'PNG does not predominantly contain the owned synthetic color')
  assert.equal(traffic.captureRequests, 1)
  assert.equal(companionReply.error_code, 'MINI_PANEL_UNAVAILABLE')
  receipt.stages.systemSelection = { status: 'completed', selection: dragged.selection, target: dragged.target }
  receipt.stages.packagedAgent.scale = scaleX
  receipt.stages.companion.note = 'Real packaged Companion replied that no Chrome panel is connected; its capture staging and browser preview were not reached.'
  receipt.passed = true
  await finishReceipt()
  finished = true
  console.log('MINI918_REGION_RESULT ' + JSON.stringify(receipt))
} catch (error) {
  await finishReceipt(error)
  throw error
} finally {
  await stopDriver()
  if (appRun) {
    await stopOwned(appRun.child)
    appRun.output.end()
  }
  for (const socket of sockets) socket.destroy()
  if (proxyServer) await new Promise(resolve => proxyServer.close(resolve))
  try {
    const stop = spawnOwned(bundledNode, [bundledAgent, 'daemon', 'stop'], { env: childEnv(companionData), stdio: 'ignore' })
    await stop.spawned
    await Promise.race([stop.closed, sleep(5000)])
  } catch {}
  companionLaunch?.logStream?.end()
  for (const child of children) await stopOwned(child).catch(() => {})
  if (!finished && !fs.existsSync(path.join(evidence, 'receipt.json'))) await finishReceipt(new Error('unfinished region acceptance'))
}
