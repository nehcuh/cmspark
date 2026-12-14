const fs = require('node:fs')
const { isDeepStrictEqual } = require('node:util')
const path = require('node:path')
const childProcess = require('node:child_process')
const { observeQuickChatChildren, observeQuickChatDocument } = require('./quick-chat-windows-children.cjs')

const root = path.resolve(process.env.CMSPARK_917_ROOT || '')
const profile = path.resolve(process.env.CMSPARK_917_PROFILE || '')
const trace = path.resolve(process.env.CMSPARK_917_TRACE || '')
const fallback = process.env.CMSPARK_917_BROWSER_ABSENT === '1'
if (process.platform !== 'win32' || !process.env.CMSPARK_917_ROOT || !trace.startsWith(root + path.sep) || !profile.startsWith(root + path.sep)) {
  throw new Error('QUICK_CHAT_917_OBSERVER_SCOPE')
}
const debugArgs = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
const launches = []
const originalExists = fs.existsSync
const originalSpawn = childProcess.spawn
// Opt in on the isolated Windows runner to keep the Chromium startup caption visible
// past the ten-second foreground budget. The real tray, window, and input remain in charge.
function delayFirstAppDocument(appUrl) {
  const { ServerResponse } = require('node:http')
  const releaseAt = Date.now() + 11_500
  const end = ServerResponse.prototype.end
  ServerResponse.prototype.end = function (body, ...args) {
    if (this.req?.method === 'GET' && this.req.headers.host === appUrl.host &&
        this.req.url === appUrl.pathname + appUrl.search && typeof body === 'string' && body.includes('<title>CMspark 快速对话</title>')) {
      ServerResponse.prototype.end = end
      setTimeout(() => end.call(this, body, ...args), Math.max(0, releaseAt - Date.now()))
      return this
    }
    return end.call(this, body, ...args)
  }
}
const browserExecutable = value => /^(?:chrome|msedge)\.exe$/i.test(path.basename(String(value)))
if (!fallback) {
  const pending = []
  let scheduled = false
  function flush() {
    scheduled = false
    if (!pending.length) return
    try { fs.appendFileSync(path.join(root, 'app-children.jsonl'), pending.splice(0).join('\n') + '\n') }
    catch { console.error('QUICK_CHAT_CHILD_TRACE_WRITE_FAILED') }
  }
  const record = row => {
    pending.push(JSON.stringify(row))
    if (!scheduled) { scheduled = true; setImmediate(flush) }
  }
  const stopDocument = process.argv[2] === 'tray' ? observeQuickChatDocument(23403, record) : null
  const { stop, reapApp } = observeQuickChatChildren({
    profile, isBrowser: browserExecutable,
    matchesAppLaunch(child) {
      const { planSummonerShellOpen } = require(path.resolve('dist/summoner/shell-open.js'))
      const plan = planSummonerShellOpen('http://127.0.0.1:23403/', {
        platform: 'win32', browserPath: child.spawnfile, userDataDir: profile,
      })
      return plan.kind === 'app-window' && isDeepStrictEqual(
        child.spawnargs, [plan.command, ...plan.args, ...debugArgs])
    },
    helperExe: path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    helperScript: path.resolve('dist/host-scripts-win/quick-chat-foreground.ps1'),
  }, record)
  if (typeof process.send === 'function' && process.argv[2] === 'tray') {
    process.once('message', async message => {
      if (message !== 'reap-quick-chat-app') return
      const result = await reapApp().catch(() => 'unconfirmed')
      if (process.connected) process.send(result, () => {})
    })
    process.channel.unref()
  }
  process.once('exit', () => { stopDocument?.(); stop(); flush() })
}
const browserCandidate = value => {
  if (process.platform !== 'win32') return false
  const normalized = path.win32.normalize(String(value)).toLowerCase()
  return /\\(?:google\\chrome|microsoft\\edge)\\application\\(?:chrome|msedge)\.exe$/.test(normalized)
}

if (fallback) {
  fs.existsSync = function (candidate, ...args) {
    if (browserCandidate(candidate)) return false
    return originalExists.call(this, candidate, ...args)
  }
}

childProcess.spawn = function (command, args, options, ...rest) {
  const values = Array.isArray(args) ? args.map(String) : []
  if (browserExecutable(command) && values.some(value => value.startsWith('--app=http://127.0.0.1:'))) {
    if (fallback || values.some(value => value.includes('token=')) || !values.includes('--user-data-dir=' + profile)) {
      throw new Error('QUICK_CHAT_917_APP_SCOPE')
    }
    const actual = [...values, ...debugArgs]
    if (process.env.CMSPARK_917_SLOW_DOCUMENT === '1') {
      delayFirstAppDocument(new URL(values.find(value => value.startsWith('--app=')).slice('--app='.length)))
    }
    launches.push({ kind: 'app-window', executable: path.basename(command), args: actual })
    fs.writeFileSync(trace, JSON.stringify(launches))
    return originalSpawn.call(this, command, actual, options, ...rest)
  }
  if (fallback && path.basename(String(command)).toLowerCase() === 'rundll32.exe') {
    if (values[0] !== 'url.dll,FileProtocolHandler' || !/^http:\/\/127\.0\.0\.1:\d+\/$/.test(values[1] || '')) {
      throw new Error('QUICK_CHAT_917_FALLBACK_SCOPE')
    }
    launches.push({ kind: 'browser-tab', executable: path.basename(command), args: values })
    fs.writeFileSync(trace, JSON.stringify(launches))
  }
  const child = originalSpawn.call(this, command, args, options, ...rest)
  if (values.some(value => path.basename(value).toLowerCase() === 'mini-orb.ps1') &&
      path.resolve(String(options?.env?.CMSPARK_DATA_DIR || '')) === path.join(root, 'data')) {
    const readyFile = path.join(root, `mini-ready-${process.pid}`)
    let pending = ''
    child.stdout?.on('data', chunk => {
      if (fs.existsSync(readyFile)) return
      pending = (pending + String(chunk)).slice(-1024)
      if (/(?:^|\r?\n)ready(?:\r?\n|$)/.test(pending)) fs.writeFileSync(readyFile, 'ready')
    })
  }
  return child
}

process.on('exit', () => {
  fs.existsSync = originalExists
  childProcess.spawn = originalSpawn
})
