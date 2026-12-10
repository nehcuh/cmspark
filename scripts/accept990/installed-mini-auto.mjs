// Installed-product acceptance for #990: CMspark-Setup-v1.17.1-windows-x64.exe on a fresh
// Windows x64 desktop. Product = the public installer only; this file is test tooling.
// Isolated CMSPARK_DATA_DIR, fictional text/window, loopback OpenAI-compatible receiver with
// deterministic fixed responses. No live configuration, credentials or real screenshots.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const OUT = process.env.ACCEPT990_OUT || path.join(os.tmpdir(), 'accept990-out')
const REPO = process.env.ACCEPT990_REPO || process.cwd()
const INST = process.env.ACCEPT990_INSTDIR || path.join(process.env.LOCALAPPDATA || '', 'CMspark')
fs.mkdirSync(OUT, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'accept990-work-'))
const data = path.join(root, 'data')
fs.mkdirSync(data, { recursive: true })

const record = {
  product: { installer: 'CMspark-Setup-v1.17.1-windows-x64.exe', install_dir: INST },
  started_at: new Date().toISOString(),
  stages: [], checks: [], requests: [], cases: {},
}
let failed = null
const check = (name, ok, detail) => {
  record.checks.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  console.log('ACCEPT990_CHECK ' + JSON.stringify({ name, ok: !!ok, detail }))
  if (!ok) throw new Error('CHECK_FAILED ' + name + (detail === undefined ? '' : ' ' + JSON.stringify(detail)))
}
const stage = name => { record.stages.push({ name, at: new Date().toISOString() }); console.log('ACCEPT990_STAGE ' + name) }
const save = () => {
  fs.writeFileSync(path.join(OUT, 'run-record.json'), JSON.stringify({ ...record, failed, finished_at: new Date().toISOString() }, null, 2))
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(probe, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last
  for (;;) {
    try { const value = await probe(); if (value) return value; last = value } catch (error) { last = String(error) }
    if (Date.now() >= deadline) throw new Error('WAIT_TIMEOUT ' + label + ' last=' + JSON.stringify(last))
    await sleep(100)
  }
}
const children = []
function run(file, args, options = {}) {
  const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...options })
  children.push(child)
  let out = '', err = ''
  child.stdout.on('data', c => { out += c })
  child.stderr.on('data', c => { err += c })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal, out, err }))
  })
  return { child, done, out: () => out, err: () => err }
}
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
async function ps(command, timeoutMs = 30000) {
  const p = run(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command])
  const result = await Promise.race([p.done, sleep(timeoutMs).then(() => { try { p.child.kill() } catch {} ; throw new Error('PS_TIMEOUT') })])
  if (result.code !== 0) throw new Error('PS_FAILED ' + result.err.slice(-2000) + result.out.slice(-1000))
  return result.out
}
const psJson = async command => {
  const raw = await ps(command)
  return raw.trim() ? JSON.parse(raw) : []
}
// Base64 read-back: the PowerShell console code page would otherwise turn CJK into '?'.
const clipText = async () => {
  const b64 = (await ps('$t = Get-Clipboard -Raw; if ($null -eq $t) { "" } else { [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$t)) }')).trim()
  return Buffer.from(b64, 'base64').toString('utf8').replace(/\r\n/g, '\n')
}

// ---------------------------------------------------------------- loopback model receiver
const DICT = { alpha: '甲', bravo: '乙', charlie: '丙', delta: '丁', echo: '戊', golf: '己', hotel: '庚', india: '辛' }
const translateText = s => s.replace(/[A-Za-z]+/g, word => DICT[word.toLowerCase()] || '译')
// Contract-correct fixed responses for the default 自动识别 layout paths (validated locally
// against the release parseTranslation before dispatch).
const DOC_EN_AUTO = { version: 1, detected: 'English', blocks: [
  { type: 'paragraph', text: [{ s: 'Alpha Bravo Charlie', lang: 'English', t: '甲 乙 丙' }] },
  { type: 'paragraph', text: [{ s: 'Delta Echo ', lang: 'English', t: '丁 戊 ' }, { s: '42', lang: 'neutral' }] },
  { type: 'paragraph', text: [{ s: 'Golf Hotel India', lang: 'English', t: '己 庚 辛' }] },
] }
const DOC_MIX_AUTO = { version: 1, detected: 'mixed', blocks: [
  { type: 'paragraph', text: [{ s: '注意：', lang: '简体中文' }, { s: 'Payment failed', lang: 'English' }, { s: ' ', lang: 'neutral' }, { s: '42', lang: 'neutral' }] },
  { type: 'paragraph', text: [{ s: '保留原文。', lang: '简体中文' }] },
  { type: 'paragraph', text: [{ s: 'Alpha Bravo Charlie', lang: 'English' }] },
] }
const DOC_MIX_EXPLICIT = { version: 2, detected: 'mixed', blocks: [
  { type: 'paragraph', text: { s: '注意：Payment failed 42', edits: [{ s: 'Payment failed', t: '支付失败' }] } },
  { type: 'paragraph', text: { s: '保留原文。', edits: [] } },
  { type: 'paragraph', text: { s: 'Alpha Bravo Charlie', edits: [{ s: 'Alpha Bravo Charlie', t: '甲 乙 丙' }] } },
] }
const EXPECT_EN_PLAIN = '甲 乙 丙\n\n丁 戊 42\n\n己 庚 辛'
const EXPECT_EN_SOURCE = 'Alpha Bravo Charlie\n\nDelta Echo 42\n\nGolf Hotel India'
const EXPECT_MIX_PLAIN = '注意：支付失败 42\n\n保留原文。\n\n甲 乙 丙'
const EXPECT_MIX_SOURCE = '注意：Payment failed 42\n\n保留原文。\n\nAlpha Bravo Charlie'

// Module scope: the loopback receiver looks up the fixture by the selection's SHA-256.
const fixtures = {}

let holdText = false, holdVision = false
const calls = []
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    const entry = { seq: calls.length + 1, at: new Date().toISOString(), method: req.method, url: req.url, aborted: false, responded: false }
    calls.push(entry)
    res.on('close', () => { if (!res.writableEnded) entry.aborted = true })
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { entry.parse_error = true }
    entry.model = body.model
    entry.max_tokens = body.max_tokens
    entry.has_tools = body.tools !== undefined
    const messages = Array.isArray(body.messages) ? body.messages : []
    entry.message_count = messages.length
    const last = messages[messages.length - 1] || {}
    let content
    if (body.model === 'vision-fixture') {
      const parts = Array.isArray(last.content) ? last.content : []
      const images = parts.filter(p => p && p.type === 'image_url')
      const prompt = parts.filter(p => p && p.type === 'text').map(p => p.text).join('\n')
      const url = String(images[0]?.image_url?.url || '')
      const base64 = url.includes(',') ? url.slice(url.indexOf(',') + 1) : ''
      // Exact bytes and SHA of the decoded fictional PNG, as instructed.
      const bytes = Buffer.from(base64, 'base64')
      const sha = createHash('sha256').update(bytes).digest('hex')
      entry.image_parts = images.length
      entry.image_bytes = bytes.length
      entry.image_sha256 = sha
      entry.prompt_length = prompt.length
      entry.prompt_sha256 = createHash('sha256').update(prompt).digest('hex')
      entry.prompt_has_v1 = prompt.includes('"version":1')
      entry.prompt_has_v2 = prompt.includes('"version":2')
      const fixture = fixtures[sha]
      const schema = entry.prompt_has_v2 ? 'explicit' : 'auto'
      entry.fixture = fixture ? schema : 'unknown_image'
      // An unregistered selection must not produce a plausible-looking translation.
      content = JSON.stringify(fixture?.[schema] || { version: 1, detected: 'unknown', blocks: [] })
    } else {
      entry.text = typeof last.content === 'string' ? last.content : JSON.stringify(last.content)
      entry.contains_image = raw.includes('image_url')
      content = JSON.stringify({ version: 1, detected: 'English', blocks: [{ type: 'paragraph', text: [{ s: entry.text, lang: 'English', t: translateText(entry.text || '') }] }] })
    }
    const respond = () => {
      if (res.destroyed || res.writableEnded) return
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
      entry.responded = true
    }
    entry.release = respond
    const held = (body.model === 'vision-fixture' && holdVision) || (body.model !== 'vision-fixture' && holdText)
    entry.held = held
    if (!held) respond()
    console.log('ACCEPT990_MODEL_CALL ' + JSON.stringify({ seq: entry.seq, model: entry.model, held, text: entry.text, image_bytes: entry.image_bytes }))
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
record.receiver = { base_url: baseUrl, fixture_selection: 'per claimed selection SHA-256', docs: { DOC_EN_AUTO, DOC_MIX_AUTO, DOC_MIX_EXPLICIT } }

// ---------------------------------------------------------------- minimal CDP client
class Cdp {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    ws.addEventListener('message', event => {
      let value
      try { value = JSON.parse(String(event.data)) } catch { return }
      if (!value.id) return
      const entry = this.pending.get(value.id)
      if (!entry) return
      this.pending.delete(value.id)
      clearTimeout(entry.timer)
      value.error ? entry.reject(new Error(value.error.message || 'CDP_REJECTED')) : entry.resolve(value.result)
    })
    ws.addEventListener('close', () => {
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('CDP_CLOSED')) }
      this.pending.clear()
    })
  }
  static async connect(url) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', () => reject(new Error('CDP_WS_ERROR ' + url)), { once: true })
      setTimeout(() => reject(new Error('CDP_WS_TIMEOUT')), 15000)
    })
    return new Cdp(ws)
  }
  call(method, params = {}, sessionId) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP_TIMEOUT ' + method)) }, 25000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }
  async attach(targetId) { return (await this.call('Target.attachToTarget', { targetId, flatten: true })).sessionId }
  async evaluate(sessionId, expression, userGesture = false) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, sessionId)
    if (result.exceptionDetails) throw new Error('PAGE_EVAL ' + JSON.stringify(result.exceptionDetails).slice(0, 1500))
    return result.result?.value
  }
}

let cdp, chrome, region, quickSession, captureSession
const finished = path.join(root, 'finished')
const shot = async (session, name) => {
  try {
    const png = (await cdp.call('Page.captureScreenshot', { format: 'png' }, session)).data
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(png, 'base64'))
  } catch (error) { console.log('ACCEPT990_SCREENSHOT_SKIP ' + name + ' ' + error.message) }
}
const clickJs = text => `(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)});if(!b)return 'missing';if(b.disabled)return 'disabled';b.click();return 'clicked'})()`
const click = async (session, text) => {
  const result = await cdp.evaluate(session, clickJs(text), true)
  if (result !== 'clicked') throw new Error('CLICK_FAILED ' + text + ' ' + result)
}
const bodyText = session => cdp.evaluate(session, 'document.body.innerText')
const miniText = session => cdp.evaluate(session, `[...document.querySelectorAll('.mini-model')].map(e=>e.textContent)`)
const textareaValue = session => cdp.evaluate(session, `document.getElementById('mini-translation-input')?.value ?? null`)
const resultText = session => cdp.evaluate(session, `document.querySelector('.mini-translation-result .mini-prose')?.textContent ?? null`)
const alertText = session => cdp.evaluate(session, `[...document.querySelectorAll('[role="alert"]')].map(e=>e.textContent)`)
const statusText = session => cdp.evaluate(session, `[...document.querySelectorAll('[role="status"]')].map(e=>e.textContent)`)
async function setSelect(session, index, value) {
  const actual = await cdp.evaluate(session, `(()=>{const el=document.querySelectorAll('.mini-language-pair select')[${index}];if(!el)return 'missing';
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('change',{bubbles:true}));return el.value})()`)
  if (actual !== value) throw new Error('SELECT_FAILED ' + index + ' ' + actual)
}
async function key(session, { key, code, vk, text, modifiers = 0, ctrlDown = false }) {
  await cdp.call('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) }, session)
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: ctrlDown ? 2 : 0 }, session)
}
const enter = session => key(session, { key: 'Enter', code: 'Enter', vk: 13, text: '\r' })
async function ctrlEnter(session) {
  await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 2 }, session)
  await key(session, { key: 'Enter', code: 'Enter', vk: 13, modifiers: 2, ctrlDown: true })
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 0 }, session)
}
const invokeOrb = async mode => {
  const p = run(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(REPO, 'companion', 'tests', 'fixtures', 'mini-translation-windows-driver.ps1'), '-Mode', mode])
  const result = await p.done
  if (result.code !== 0) throw new Error('ORB_DRIVER ' + mode + ' ' + result.err.slice(-2000))
}
const snapshotProcesses = async label => {
  const rows = await psJson(`Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -like '${INST.replace(/'/g, "''")}*') -or ($_.CommandLine -match 'mini-orb\\.ps1|mini-region\\.ps1|computer-ocr\\.ps1') } | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Depth 3 -Compress`)
  record.processes = { ...(record.processes || {}), [label]: rows }
  return Array.isArray(rows) ? rows : [rows]
}

try {
  // -------------------------------------------------- isolated configuration before first launch
  stage('ISOLATED_CONFIG')
  // Disable the default first-run outbound MCP profile before the product ever starts.
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ mcp: { enabled: false, servers: {} } }, null, 2))
  fs.mkdirSync(path.join(data, 'personal-activity'), { recursive: true })
  fs.writeFileSync(path.join(data, 'personal-activity', 'state.json'), JSON.stringify({
    version: 1, revision: 0,
    config: { enabled: false, allowed_apps: [], ocr_language: 'en-US', interval_ms: 30000, ocr_ai_enabled: false, retention_days: 14, max_storage_mb: 512 },
    sources: [], candidates: [], todos: [],
  }))
  const productEnv = {
    ...process.env,
    CMSPARK_DATA_DIR: data,
    CMSPARK_SKIP_LOGIN_ENV: '1',
    OPENAI_API_KEY: 'fixture', ANTHROPIC_API_KEY: 'fixture',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
  const health = async () => {
    try { return (await fetch('http://127.0.0.1:23401/healthz', { signal: AbortSignal.timeout(1000) })).ok } catch { return false }
  }
  check('endpoint_free_before_install_launch', !(await health()))

  // -------------------------------------------------- launch through the installed product entry
  stage('LAUNCH_INSTALLED_TRAY')
  const vbs = path.join(INST, 'launch-hidden.vbs')
  const launcher = run('wscript.exe', [vbs], { env: productEnv })
  void launcher.done.then(result => console.log('ACCEPT990_VBS_EXIT ' + JSON.stringify(result)))
  await waitFor(health, 90000, 'installed companion healthz')
  record.launched_via = 'wscript.exe "$INSTDIR\\launch-hidden.vbs" (installer finish/desktop/start-menu entry)'
  await sleep(3000)
  const processes = await snapshotProcesses('after_launch')
  const tray = processes.find(p => p.Name === 'node.exe' && /cmspark-agent\.js"?\s+tray\b/.test(p.CommandLine || ''))
  check('installed_tray_process', !!tray, processes.map(p => ({ pid: p.ProcessId, name: p.Name, cmd: p.CommandLine })))
  check('installed_daemon_process', processes.some(p => p.Name === 'node.exe' && /daemon/.test(p.CommandLine || '')))
  check('mini_orb_host_process', processes.some(p => /mini-orb\.ps1/.test(p.CommandLine || '')))
  record.tray_pid = tray.ProcessId
  record.orb_visible_processes = processes.map(p => ({ pid: p.ProcessId, name: p.Name, exe: p.ExecutablePath, cmd: p.CommandLine }))

  // Point only the isolated configuration at the loopback receiver; product re-reads config.json.
  stage('LOOPBACK_MODEL_CONFIG')
  const configFile = path.join(data, 'config.json')
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'))
  config.llm = { ...(config.llm || {}), protocol: 'openai', base_url: baseUrl, model_name: 'text-fixture', api_key: 'fixture' }
  config.vision = { ...(config.vision || {}), enabled: true, reuse_main_model: false, protocol: 'openai', base_url: baseUrl, model_name: 'vision-fixture', api_key: 'fixture', timeout_ms: 30000 }
  config.model_center = { ...(config.model_center || {}), translation: { ...((config.model_center || {}).translation || {}), mode: 'inherit', layout_timeout_ms: 5000 } }
  config.mcp = { ...(config.mcp || {}), enabled: false, servers: {} }
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2))
  record.isolated_config = { data_dir: data, ocr_language: 'en-US', layout_timeout_ms: 5000, llm_model: 'text-fixture', vision_model: 'vision-fixture' }
  await sleep(1500)

  // -------------------------------------------------- browser with the INSTALLED bundled extension
  stage('BROWSER')
  const require = createRequire(path.join(REPO, 'scripts', 'tests', 'noop.cjs'))
  const supply = require(path.join(REPO, 'scripts', 'tests', 'cockpit-bridge-browser-supply.cjs'))
  const admission = require(path.join(REPO, 'scripts', 'tests', 'cockpit-bridge-browser-admission.cjs'))
  const pin = supply.selectPin(admission)
  const archive = path.join(root, 'chrome-win64.zip')
  await supply.download(pin, archive)
  const executable = await supply.extract(archive, path.join(root, 'browser'), pin)
  const extension = path.join(INST, 'chrome-extension')
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'))
  check('bundled_extension_version', manifest.version === '1.17.1', manifest.version)
  record.extension_loaded_from = extension
  const chromeLog = path.join(root, 'chrome.log')
  const profile = path.join(root, 'profile')
  chrome = spawn(executable, [
    '--user-data-dir=' + profile,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { env: { ...productEnv, USERPROFILE: root, HOME: root }, stdio: ['ignore', 'pipe', 'pipe'] })
  chrome.stdout.on('data', c => fs.appendFileSync(chromeLog, c))
  chrome.stderr.on('data', c => fs.appendFileSync(chromeLog, c))
  const portFile = path.join(profile, 'DevToolsActivePort')
  await waitFor(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/).length >= 2, 20000, 'DevToolsActivePort')
  const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
  cdp = await Cdp.connect('ws://127.0.0.1:' + port + wsPath)
  const targets = async () => (await cdp.call('Target.getTargets')).targetInfos
  const worker = await waitFor(async () => (await targets()).find(t => t.type === 'service_worker' && new URL(t.url).pathname === '/' + manifest.background.service_worker), 20000, 'extension service worker')
  const extensionId = new URL(worker.url).host
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('EXTENSION_ID ' + extensionId)
  record.extension_id = extensionId
  stage('PAIR')
  const pairing = await cdp.call('Target.createTarget', { url: `chrome-extension://${extensionId}/${manifest.side_panel.default_path}` })
  const pairingSession = await cdp.attach(pairing.targetId)
  await cdp.call('Runtime.enable', {}, pairingSession)
  await waitFor(() => cdp.evaluate(pairingSession, `document.readyState === 'complete' && typeof chrome !== 'undefined' && !!chrome.runtime?.id`), 15000, 'pairing page')
  const secret = fs.readFileSync(path.join(data, 'ws_secret'), 'utf8').trim()
  const paired = await cdp.evaluate(pairingSession, `chrome.runtime.sendMessage({type:'ws.setSecret',secret:${JSON.stringify(secret)}})`)
  check('extension_paired', paired?.ok === true, paired)
  await waitFor(async () => (await cdp.evaluate(pairingSession, `chrome.runtime.sendMessage({type:'getStatus'})`))?.connectionState === 'connected', 20000, 'extension connected')
  const findPage = async suffix => {
    const page = await waitFor(async () => (await targets()).find(t => t.type === 'page' && t.url.startsWith(`chrome-extension://${extensionId}/tabs/mini.html?${suffix}`)), 20000, 'mini page ' + suffix)
    await cdp.call('Target.activateTarget', { targetId: page.targetId })
    const session = await cdp.attach(page.targetId)
    await cdp.call('Runtime.enable', {}, session)
    return session
  }

  // -------------------------------------------------- CASE A: default 自动识别, English image
  stage('CAPTURE_AUTO_ENGLISH')
  const seenCaptureUrls = new Set()
  // A second capture must not re-attach to the first Mini window (new ticket, new URL).
  const findNewPage = async suffix => {
    const page = await waitFor(async () => (await targets()).find(t => t.type === 'page' &&
      t.url.startsWith(`chrome-extension://${extensionId}/tabs/mini.html?${suffix}`) && !seenCaptureUrls.has(t.url)), 20000, 'new mini page ' + suffix)
    await cdp.call('Target.activateTarget', { targetId: page.targetId })
    const session = await cdp.attach(page.targetId)
    await cdp.call('Runtime.enable', {}, session)
    return session
  }
  const capture = async (variant, markerName) => {
    const marker = path.join(root, markerName)
    region = run(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(REPO, 'scripts', 'accept990', 'region-text-driver.ps1'),
      '-TrayPid', String(record.tray_pid), '-Finished', marker, '-Variant', variant])
    await waitFor(() => /^READY\r?$/m.test(region.out()), 20000, 'fabricated target window READY: ' + region.err())
    await invokeOrb('capture')
    const session = await findNewPage('view=translate_image')
    const url = await cdp.evaluate(session, 'location.href')
    seenCaptureUrls.add(url)
    const encoded = await waitFor(() => cdp.evaluate(session, `document.querySelector('img[alt="框选的原图"]')?.src.split(',')[1] || ''`), 20000, 'claimed region image')
    const png = Buffer.from(encoded, 'base64')
    const info = { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') }
    fs.writeFileSync(path.join(OUT, 'claimed-region-' + variant + '.png'), png)
    check('captured_region_dimensions_' + variant, info.width === 550 && info.height === 210, info)
    fs.writeFileSync(marker, '')
    const regionExit = await waitFor(async () => Promise.race([region.done, sleep(200).then(() => null)]) || false, 15000, 'region driver exit')
    check('region_driver_clean_' + variant, regionExit.code === 0, regionExit.err)
    return { session, url, info, encoded }
  }
  const sourceValue = session => cdp.evaluate(session, `document.querySelectorAll('.mini-language-pair select')[0]?.value`)
  const scopeText = session => cdp.evaluate(session, `document.querySelector('.mini-language-scope')?.textContent`)
  const noticeText = session => cdp.evaluate(session, `document.querySelector('.mini-translation-result p[role="status"]')?.textContent ?? null`)
  const copyPlain = async (session, expected, name) => {
    await setLayoutFormat(session, 'text')
    await cdp.call('Page.bringToFront', {}, session)
    await click(session, '复制译文')
    await waitFor(async () => (await statusText(session)).some(t => t.includes('已复制')), 8000, 'copy feedback')
    const clip = await clipText()
    check(name, clip === expected, { expected, actual: clip })
    return clip
  }

  const en = await capture('english', 'finished-a')
  record.cases.auto_english = { region: en.info, page: en.url }
  fixtures[en.info.sha256] = { auto: DOC_EN_AUTO }
  check('default_source_language_is_auto', (await sourceValue(en.session)) === 'auto', await sourceValue(en.session))
  await setSelect(en.session, 1, '简体中文')
  const autoTarget = await waitFor(async () => {
    const labels = await miniText(en.session)
    return labels.find(t => t.includes('将把当前选区图片发送到')) || false
  }, 15000, 'auto layout receiver preview')
  check('auto_layout_receiver_preview', autoTarget.includes('vision-fixture'), autoTarget)
  record.cases.auto_english.receiver_preview = autoTarget
  check('zero_model_requests_before_submit', calls.length === 0, calls.length)

  stage('AUTO_SUBMIT_SUCCESS')
  await click(en.session, '翻译为简体中文')
  await waitFor(() => cdp.evaluate(en.session, `!!document.querySelector('.mini-translation-document')`), 25000, 'auto layout result')
  check('auto_submit_sent_exactly_one_request', calls.length === 1, calls.length)
  const autoCall = calls[0]
  check('auto_request_used_v1_prompt', autoCall.prompt_has_v1 === true && autoCall.prompt_has_v2 === false,
    { v1: autoCall.prompt_has_v1, v2: autoCall.prompt_has_v2 })
  check('auto_request_carried_same_selection', autoCall.image_sha256 === en.info.sha256 && autoCall.image_bytes === en.info.bytes,
    { expected: { sha: en.info.sha256, bytes: en.info.bytes }, actual: { sha: autoCall.image_sha256, bytes: autoCall.image_bytes } })
  const autoParagraphs = await cdp.evaluate(en.session, `[...document.querySelectorAll('.mini-translation-document p')].map(e=>e.textContent)`)
  check('auto_multiline_translation_readable', JSON.stringify(autoParagraphs) === JSON.stringify(['甲 乙 丙', '丁 戊 42', '己 庚 辛']), autoParagraphs)
  check('auto_detected_source_label', (await scopeText(en.session)) === '识别为英语', await scopeText(en.session))
  const autoPreview = await cdp.evaluate(en.session, `(()=>{const d=[...document.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='查看识别原文');if(d)d.open=true;return d?.querySelector('.mini-prose')?.textContent ?? null})()`)
  check('auto_source_preview_matches_fabricated_image', autoPreview === EXPECT_EN_SOURCE, { expected: EXPECT_EN_SOURCE, actual: autoPreview })
  check('auto_original_image_retained', (await cdp.evaluate(en.session, `document.querySelector('img[alt="框选的原图"]')?.src.split(',')[1] || ''`)) === en.encoded)
  record.cases.auto_english.paragraphs = autoParagraphs
  record.cases.auto_english.clipboard = await copyPlain(en.session, EXPECT_EN_PLAIN, 'auto_plain_clipboard')
  await shot(en.session, 'auto-english-result')

  // -------------------------------------------------- CASE B: default 自动识别 on mixed image
  stage('CAPTURE_AUTO_MIXED')
  const mixed = await capture('mixed', 'finished-b')
  record.cases.auto_mixed = { region: mixed.info, page: mixed.url }
  fixtures[mixed.info.sha256] = { auto: DOC_MIX_AUTO, explicit: DOC_MIX_EXPLICIT }
  check('mixed_default_source_still_auto', (await sourceValue(mixed.session)) === 'auto')
  check('mixed_open_and_claim_sent_nothing_new', calls.length === 1, calls.length)
  await click(mixed.session, '翻译为简体中文')
  await waitFor(async () => (await noticeText(mixed.session)) !== null, 25000, 'mixed notice')
  const mixedNotice = await noticeText(mixed.session)
  check('default_mixed_notice', mixedNotice === '检测到多种语言，请选择只翻译哪一种。', mixedNotice)
  check('mixed_notice_request_count', calls.length === 2, calls.length)
  check('mixed_request_used_v1_prompt', calls[1].prompt_has_v1 === true && calls[1].prompt_has_v2 === false)
  check('mixed_request_carried_same_selection', calls[1].image_sha256 === mixed.info.sha256 && calls[1].image_bytes === mixed.info.bytes)
  check('mixed_has_no_translation_blocks', (await cdp.evaluate(mixed.session, `!!document.querySelector('.mini-translation-document')`)) === false)
  check('mixed_original_image_retained', (await cdp.evaluate(mixed.session, `document.querySelector('img[alt="框选的原图"]')?.src.split(',')[1] || ''`)) === mixed.encoded)
  const mixedPreview = await cdp.evaluate(mixed.session, `(()=>{const d=[...document.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='查看识别原文');if(d)d.open=true;return d?.querySelector('.mini-prose')?.textContent ?? null})()`)
  check('mixed_source_preview_original', mixedPreview === EXPECT_MIX_SOURCE, { expected: EXPECT_MIX_SOURCE, actual: mixedPreview })
  check('mixed_scope_stays_auto', (await scopeText(mixed.session)) === '自动识别原文语言', await scopeText(mixed.session))
  record.cases.auto_mixed.notice = mixedNotice
  await shot(mixed.session, 'auto-mixed-notice')

  stage('EXPLICIT_ENGLISH_SUBMIT')
  await setSelect(mixed.session, 0, 'English')
  check('switching_source_does_not_submit', calls.length === 2, calls.length)
  check('source_change_cleared_notice', (await noticeText(mixed.session)) === null)
  check('explicit_source_scope', (await scopeText(mixed.session)) === '只译英语，其他语言保留原文。', await scopeText(mixed.session))
  await click(mixed.session, '翻译为简体中文')
  await waitFor(() => cdp.evaluate(mixed.session, `!!document.querySelector('.mini-translation-document')`), 25000, 'explicit layout result')
  check('explicit_submit_sent_next_request', calls.length === 3, calls.length)
  const explicitCall = calls[2]
  check('explicit_request_used_v2_prompt', explicitCall.prompt_has_v2 === true && explicitCall.prompt_has_v1 === false,
    { v1: explicitCall.prompt_has_v1, v2: explicitCall.prompt_has_v2 })
  check('explicit_request_same_selection', explicitCall.image_sha256 === mixed.info.sha256 && explicitCall.image_bytes === mixed.info.bytes)
  const explicitParagraphs = await cdp.evaluate(mixed.session, `[...document.querySelectorAll('.mini-translation-document p')].map(e=>e.textContent)`)
  check('explicit_translation_preserves_chinese_and_number',
    JSON.stringify(explicitParagraphs) === JSON.stringify(['注意：支付失败 42', '保留原文。', '甲 乙 丙']), explicitParagraphs)
  record.cases.explicit_english = { paragraphs: explicitParagraphs }
  record.cases.explicit_english.clipboard = await copyPlain(mixed.session, EXPECT_MIX_PLAIN, 'explicit_plain_clipboard')
  await shot(mixed.session, 'explicit-english-result')

  stage('FINAL_COUNTS')
  check('only_three_controlled_requests', calls.length === 3 && calls.every(c => c.model === 'vision-fixture'),
    calls.map(c => ({ seq: c.seq, model: c.model })))
  check('no_request_aborted_in_auto_cases', calls.every(c => !c.aborted), calls.map(c => ({ seq: c.seq, aborted: c.aborted })))
  check('all_model_traffic_loopback', calls.every(c => c.url === '/v1/chat/completions'), calls.map(c => c.url))
  await snapshotProcesses('final')
  stage('DONE')
} catch (error) {
  failed = { message: error.message, stack: error.stack }
  console.error('ACCEPT990_FAILURE ' + error.message)
  try {
    record.failure_context = {
      quick_page: quickSession && cdp ? await bodyText(quickSession).catch(() => null) : null,
      capture_page: captureSession && cdp ? await bodyText(captureSession).catch(() => null) : null,
      region_driver: region ? { out: region.out(), err: region.err() } : null,
      requests: calls.map(({ release, ...entry }) => entry),
    }
    if (quickSession) await shot(quickSession, 'failure-quick')
    if (captureSession) await shot(captureSession, 'failure-capture')
    const vbsLog = path.join(process.env.USERPROFILE || '', '.cmspark-agent', 'logs', 'vbs-launcher.log')
    if (fs.existsSync(vbsLog)) fs.copyFileSync(vbsLog, path.join(OUT, 'vbs-launcher.log'))
    const logs = path.join(data, 'logs')
    if (fs.existsSync(logs)) for (const name of fs.readdirSync(logs)) {
      const file = path.join(logs, name)
      if (fs.statSync(file).isFile()) fs.writeFileSync(path.join(OUT, 'companion-' + name), fs.readFileSync(file))
    }
    await snapshotProcesses('failure').catch(() => {})
  } catch (diagError) { console.error('ACCEPT990_DIAG ' + diagError.message) }
} finally {
  record.requests = calls.map(({ release, ...entry }) => entry)
  try { fs.copyFileSync(path.join(root, 'chrome.log'), path.join(OUT, 'chrome.log')) } catch {}
  try { fs.copyFileSync(path.join(data, 'config.json'), path.join(OUT, 'isolated-config.json')) } catch {}
  save()
  try { fs.writeFileSync(finished, '') } catch {}
  try { region?.child.kill() } catch {}
  try { if (cdp) await cdp.call('Browser.close').catch(() => {}) } catch {}
  try { chrome?.kill() } catch {}
  try {
    await ps(`$env:CMSPARK_INSTALL_STOP_ROOT='${INST.replace(/'/g, "''")}'; & '${path.join(REPO, 'companion', 'stop-installed-agent.ps1').replace(/'/g, "''")}'`, 60000)
  } catch (error) { console.error('ACCEPT990_STOP ' + error.message) }
  try {
    await ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'mini-orb\\.ps1|mini-region\\.ps1' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`, 20000)
  } catch {}
  for (const child of children) { try { if (child.exitCode === null && !child.killed) child.kill() } catch {} }
  try { for (const call of calls) call.release?.() } catch {}
  server.closeAllConnections()
  server.close()
  save()
  console.log('ACCEPT990_RECORD ' + path.join(OUT, 'run-record.json'))
}
if (failed) process.exitCode = 1

async function setLayoutFormat(session, value) {
  const actual = await cdp.evaluate(session, `(()=>{const el=[...document.querySelectorAll('.mini-translation-result select')][0];if(!el)return 'missing';
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('change',{bubbles:true}));return el.value})()`, true)
  if (actual !== value) throw new Error('LAYOUT_FORMAT_FAILED ' + actual)
}
