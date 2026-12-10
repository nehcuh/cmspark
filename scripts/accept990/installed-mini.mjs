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
const LAYOUT_DOC = {
  version: 2, detected: 'English',
  blocks: [
    { type: 'paragraph', text: { s: 'Alpha Bravo Charlie', edits: [{ s: 'Alpha Bravo Charlie', t: '甲 乙 丙' }] } },
    { type: 'table',
      headers: [{ s: 'Item', edits: [{ s: 'Item', t: '项目' }] }, { s: 'Code', edits: [] }],
      rows: [
        [{ s: 'Delta Echo 42', edits: [{ s: 'Delta Echo', t: '丁 戊' }] }, { s: 'K-77', edits: [] }],
        [{ s: 'Golf Hotel India', edits: [{ s: 'Golf Hotel India', t: '己 庚 辛' }] }, { s: '', edits: [] }],
      ] },
    { type: 'code', text: { s: 'const answer = 42;', edits: [] } },
  ],
}
const EXPECT_LAYOUT_PLAIN = '甲 乙 丙\n\n项目\tCode\n丁 戊 42\tK-77\n己 庚 辛\t\n\nconst answer = 42;'
const EXPECT_LAYOUT_MARKDOWN = '甲 乙 丙\n\n| 项目 | Code |\n| --- | --- |\n| 丁 戊 42 | K-77 |\n| 己 庚 辛 |  |\n\n```\nconst answer = 42;\n```'
const EXPECT_LAYOUT_HTML = '<p>甲 乙 丙</p>\n<table><thead><tr><th>项目</th><th>Code</th></tr></thead><tbody><tr><td>丁 戊 42</td><td>K-77</td></tr><tr><td>己 庚 辛</td><td></td></tr></tbody></table>\n<pre><code>const answer = 42;</code></pre>'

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
      entry.image_parts = images.length
      entry.image_bytes = Math.floor(base64.length * 0.75)
      entry.image_sha256 = base64 ? createHash('sha256').update(base64).digest('hex') : null
      entry.prompt_length = prompt.length
      entry.prompt_sha256 = createHash('sha256').update(prompt).digest('hex')
      content = JSON.stringify(LAYOUT_DOC)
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
record.receiver = { base_url: baseUrl, dictionary: DICT, layout_document: LAYOUT_DOC }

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

  // -------------------------------------------------- CASE A: quick translation, real Enter keys
  stage('QUICK_OPEN')
  await invokeOrb('quick')
  quickSession = await findPage('view=translate')
  await waitFor(() => cdp.evaluate(quickSession, `document.hasFocus() && document.activeElement?.id === 'mini-translation-input'`), 15000, 'quick input focus')
  check('quick_entry_focus', true)
  await setSelect(quickSession, 0, 'English')
  await setSelect(quickSession, 1, '简体中文')
  const quickTarget = await waitFor(async () => {
    const labels = await miniText(quickSession)
    return labels.find(t => t.includes('仅将上方文字发送到')) || false
  }, 15000, 'quick receiver preview')
  check('quick_receiver_preview', quickTarget.includes('text-fixture') && quickTarget.includes('127.0.0.1'), quickTarget)
  record.cases.quick_receiver_preview = quickTarget

  stage('QUICK_MULTILINE_TYPING')
  const LINES = ['Alpha Bravo Charlie', '', 'Delta Echo 42', 'Golf Hotel India']
  const SOURCE = LINES.join('\n')
  for (let i = 0; i < LINES.length; i++) {
    if (LINES[i]) await cdp.call('Input.insertText', { text: LINES[i] }, quickSession)
    if (i < LINES.length - 1) await enter(quickSession)
  }
  check('plain_enter_inserts_newlines_including_blank_line', (await textareaValue(quickSession)) === SOURCE, await textareaValue(quickSession))
  check('plain_enter_does_not_submit', calls.length === 0, calls.length)
  await shot(quickSession, 'quick-multiline-draft')

  stage('QUICK_SUBMIT_CTRL_ENTER')
  const expectedQuick = translateText(SOURCE)
  await ctrlEnter(quickSession)
  await waitFor(async () => (await resultText(quickSession)) !== null, 20000, 'quick translation result')
  check('explicit_submit_keeps_draft_unchanged', (await textareaValue(quickSession)) === SOURCE)
  const quickResult = await resultText(quickSession)
  check('quick_multiline_translation_complete', quickResult === expectedQuick, { expected: expectedQuick, actual: quickResult })
  check('quick_request_count_after_ctrl_enter', calls.length === 1, calls.length)
  const quickCall = calls[0]
  check('quick_receiver_got_exact_multiline_text', quickCall.text === SOURCE, { expected: SOURCE, actual: quickCall.text })
  check('quick_text_only_no_image', quickCall.contains_image === false && quickCall.has_tools === false)
  record.cases.quick = { source: SOURCE, expected: expectedQuick, actual: quickResult, receiver_text: quickCall.text }
  await shot(quickSession, 'quick-multiline-result')

  stage('QUICK_COPY')
  await cdp.call('Page.bringToFront', {}, quickSession)
  await click(quickSession, '复制译文')
  await waitFor(async () => (await statusText(quickSession)).some(t => t.includes('已复制')), 8000, 'copy feedback')
  const quickClip = await clipText()
  check('quick_clipboard_matches_translation', quickClip === expectedQuick, { expected: expectedQuick, actual: quickClip })
  record.cases.quick.clipboard = quickClip

  stage('QUICK_CANCEL')
  holdText = true
  await click(quickSession, '翻译为简体中文')
  await waitFor(() => calls.length === 2, 10000, 'held quick request')
  await click(quickSession, '停止翻译')
  await waitFor(async () => (await statusText(quickSession)).some(t => t.includes('已停止翻译')), 8000, 'stop notice')
  await waitFor(() => calls[1].aborted, 10000, 'receiver observed cancel')
  check('cancel_stops_request_at_receiver', calls[1].aborted === true && calls[1].responded === false)
  check('cancel_shows_no_result', (await resultText(quickSession)) === null)
  record.cases.quick_cancel = { request_seq: calls[1].seq, aborted: calls[1].aborted }
  holdText = false

  stage('QUICK_RESUBMIT_AFTER_CANCEL')
  await click(quickSession, '翻译为简体中文')
  await waitFor(async () => (await resultText(quickSession)) !== null, 20000, 'quick resubmit result')
  check('quick_resubmit_succeeds', (await resultText(quickSession)) === expectedQuick)
  check('quick_submit_total', calls.filter(c => c.model === 'text-fixture').length === 3, calls.length)

  // -------------------------------------------------- CASE B: screenshot via product orb + picker
  stage('CAPTURE_OPEN')
  region = run(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(REPO, 'scripts', 'accept990', 'region-text-driver.ps1'),
    '-TrayPid', String(record.tray_pid), '-Finished', finished])
  await waitFor(() => /^READY\r?$/m.test(region.out()), 20000, 'fabricated target window READY: ' + region.err())
  await invokeOrb('capture')
  captureSession = await findPage('view=translate_image')
  const encoded = await waitFor(() => cdp.evaluate(captureSession, `document.querySelector('img[alt="框选的原图"]')?.src.split(',')[1] || ''`), 20000, 'claimed region image')
  const png = Buffer.from(encoded, 'base64')
  const regionInfo = { width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.length, sha256: createHash('sha256').update(png).digest('hex') }
  fs.writeFileSync(path.join(OUT, 'claimed-region.png'), png)
  check('captured_region_dimensions', regionInfo.width === 550 && regionInfo.height === 210, regionInfo)
  record.cases.capture = { region: regionInfo }
  fs.writeFileSync(finished, '')
  const regionExit = await waitFor(async () => {
    const result = await Promise.race([region.done, sleep(200).then(() => null)])
    return result || false
  }, 15000, 'region driver exit')
  check('region_driver_clean', regionExit.code === 0, regionExit.err)

  stage('LAYOUT_TIMEOUT_THEN_RETRY')
  // Fictional content is English: select it explicitly. With 自动识别 the product rightly
  // rejects a version-2 layout document whose detected language cannot be verified.
  await setSelect(captureSession, 0, 'English')
  const layoutTarget = await waitFor(async () => {
    const labels = await miniText(captureSession)
    return labels.find(t => t.includes('将把当前选区图片发送到')) || false
  }, 15000, 'layout receiver preview')
  check('layout_receiver_preview_with_timeout', layoutTarget.includes('vision-fixture') && layoutTarget.includes('（超时 5 秒）'), layoutTarget)
  record.cases.layout_receiver_preview = layoutTarget
  holdVision = true
  const timeoutStart = Date.now()
  await click(captureSession, '翻译为简体中文')
  await waitFor(() => calls.some(c => c.model === 'vision-fixture'), 10000, 'held vision request')
  await waitFor(async () => (await alertText(captureSession)).some(t => t.includes('截图翻译在 5 秒时限内未完成')), 25000, 'screenshot timeout error: ' + JSON.stringify(await alertText(captureSession)))
  record.cases.layout_timeout = { elapsed_ms: Date.now() - timeoutStart, alert: await alertText(captureSession) }
  check('screenshot_timeout_error_surface', true, record.cases.layout_timeout)
  await waitFor(() => calls.find(c => c.model === 'vision-fixture').aborted, 10000, 'timed-out vision request aborted')
  await shot(captureSession, 'layout-timeout')
  holdVision = false
  await click(captureSession, '重试翻译')
  await waitFor(() => cdp.evaluate(captureSession, `!!document.querySelector('.mini-translation-result')`), 25000, 'layout result after retry')
  check('layout_retry_after_timeout_succeeds', true)
  record.cases.layout_timeout.retry_succeeded = true

  stage('LAYOUT_RESULT_FIDELITY')
  const cellText = await cdp.evaluate(captureSession, `[...document.querySelectorAll('.mini-translation-document table tr')].map(r=>[...r.querySelectorAll('th,td')].map(c=>c.textContent))`)
  check('layout_rendered_table_structure', JSON.stringify(cellText) === JSON.stringify([['项目', 'Code'], ['丁 戊 42', 'K-77'], ['己 庚 辛', '']]), cellText)
  const paragraph = await cdp.evaluate(captureSession, `document.querySelector('.mini-translation-document p')?.textContent`)
  check('layout_paragraph_translated', paragraph === '甲 乙 丙', paragraph)
  const code = await cdp.evaluate(captureSession, `document.querySelector('.mini-translation-document pre code')?.textContent`)
  check('layout_code_preserved', code === 'const answer = 42;', code)
  await cdp.evaluate(captureSession, `(()=>{const d=[...document.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent==='查看识别原文');if(d)d.open=true;return !!d})()`)
  const sourcePreview = await cdp.evaluate(captureSession, `[...document.querySelectorAll('details .mini-prose')].map(e=>e.textContent)`)
  check('layout_source_preview_original', JSON.stringify(sourcePreview) === JSON.stringify(['Alpha Bravo Charlie\n\nItem\tCode\nDelta Echo 42\tK-77\nGolf Hotel India\t\n\nconst answer = 42;']), sourcePreview)
  await shot(captureSession, 'layout-result-rendered')

  await click(captureSession, '源码')
  const markdown = await cdp.evaluate(captureSession, `document.querySelector('.mini-translation-result pre code')?.textContent`)
  check('layout_markdown_source', markdown === EXPECT_LAYOUT_MARKDOWN, { expected: EXPECT_LAYOUT_MARKDOWN, actual: markdown })
  await cdp.call('Page.bringToFront', {}, captureSession)
  await click(captureSession, '复制 Markdown 源码')
  await waitFor(async () => (await statusText(captureSession)).some(t => t.includes('已复制')), 8000, 'markdown copy feedback')
  const markdownClip = await clipText()
  check('layout_markdown_clipboard', markdownClip === EXPECT_LAYOUT_MARKDOWN, { expected: EXPECT_LAYOUT_MARKDOWN, actual: markdownClip })
  await setLayoutFormat('html')
  await click(captureSession, '源码')
  const htmlSource = await cdp.evaluate(captureSession, `document.querySelector('.mini-translation-result pre code')?.textContent`)
  check('layout_html_source', htmlSource === EXPECT_LAYOUT_HTML, { expected: EXPECT_LAYOUT_HTML, actual: htmlSource })
  await setLayoutFormat('text')
  const plainView = await cdp.evaluate(captureSession, `document.querySelector('.mini-translation-result .mini-prose')?.textContent`)
  check('layout_plain_text_view', plainView === EXPECT_LAYOUT_PLAIN, { expected: EXPECT_LAYOUT_PLAIN, actual: plainView })
  await click(captureSession, '复制译文')
  await waitFor(async () => (await statusText(captureSession)).some(t => t.includes('已复制')), 8000, 'plain copy feedback')
  const plainClip = await clipText()
  check('layout_plain_clipboard', plainClip === EXPECT_LAYOUT_PLAIN, { expected: EXPECT_LAYOUT_PLAIN, actual: plainClip })
  record.cases.layout = { table: cellText, markdown, markdown_clipboard: markdownClip, html: htmlSource, plain_clipboard: plainClip }
  await shot(captureSession, 'layout-result-plain')

  stage('OCR_THEN_TEXT_TRANSLATION')
  await click(captureSession, '只译文字')
  const ocrOutcome = await waitFor(async () => {
    const value = await textareaValue(captureSession)
    if (value && value.trim()) return { ok: true, value }
    const notices = await statusText(captureSession)
    if (notices.some(t => t.includes('本机') && t.includes('失败')) || (await alertText(captureSession)).length) return { ok: false, notices, alerts: await alertText(captureSession) }
    return false
  }, 55000, 'real Windows OCR result')
  check('real_os_ocr_returned_text', ocrOutcome.ok === true, ocrOutcome)
  const ocrText = ocrOutcome.value
  const ocrLabels = await miniText(captureSession)
  record.cases.ocr = { text: ocrText, labels: ocrLabels }
  check('ocr_language_label', ocrLabels.some(t => t.includes('本机 OCR 语言')), ocrLabels)
  const normalized = ocrText.replace(/\r\n/g, '\n')
  check('ocr_reads_all_fabricated_lines', /Alpha/i.test(normalized) && /Bravo/i.test(normalized) && /Charlie/i.test(normalized) &&
    /Delta/i.test(normalized) && /Echo/i.test(normalized) && /42/.test(normalized) && /Golf/i.test(normalized) && /Hotel/i.test(normalized) && /India/i.test(normalized), normalized)
  await shot(captureSession, 'ocr-text')
  await click(captureSession, '翻译为简体中文')
  await waitFor(async () => (await resultText(captureSession)) !== null, 20000, 'ocr translation result')
  const ocrCall = calls[calls.length - 1]
  check('ocr_translation_sent_exact_ocr_text', ocrCall.text === ocrText, { expected: ocrText, actual: ocrCall.text })
  const ocrExpected = translateText(ocrText)
  const ocrResult = await resultText(captureSession)
  check('ocr_translation_complete_multiline', ocrResult === ocrExpected, { expected: ocrExpected, actual: ocrResult })
  record.cases.ocr.translation = ocrResult
  await cdp.call('Page.bringToFront', {}, captureSession)
  await click(captureSession, '复制译文')
  await waitFor(async () => (await statusText(captureSession)).some(t => t.includes('已复制')), 8000, 'ocr copy feedback')
  const ocrClip = await clipText()
  check('ocr_clipboard_matches', ocrClip === ocrExpected, { expected: ocrExpected, actual: ocrClip })
  record.cases.ocr.clipboard = ocrClip
  await shot(captureSession, 'ocr-translation-result')

  stage('FINAL_COUNTS')
  record.requests = calls.map(({ release, ...entry }) => entry)
  const textCalls = calls.filter(c => c.model === 'text-fixture')
  const visionCalls = calls.filter(c => c.model === 'vision-fixture')
  check('submit_counts', textCalls.length === 4 && visionCalls.length === 2, { text: textCalls.length, vision: visionCalls.length })
  check('cancel_counts', textCalls.filter(c => c.aborted).length === 1 && visionCalls.filter(c => c.aborted).length === 1,
    { text_aborted: textCalls.filter(c => c.aborted).length, vision_aborted: visionCalls.filter(c => c.aborted).length })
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

async function setLayoutFormat(value) {
  const actual = await cdp.evaluate(captureSession, `(()=>{const el=[...document.querySelectorAll('.mini-translation-result select')][0];if(!el)return 'missing';
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,${JSON.stringify(value)});
    el.dispatchEvent(new Event('change',{bubbles:true}));return el.value})()`, true)
  if (actual !== value) throw new Error('LAYOUT_FORMAT_FAILED ' + actual)
}
