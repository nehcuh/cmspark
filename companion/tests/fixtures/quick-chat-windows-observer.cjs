const fs = require('node:fs')
const path = require('node:path')
const childProcess = require('node:child_process')

const root = path.resolve(process.env.CMSPARK_917_ROOT || '')
const profile = path.resolve(process.env.CMSPARK_917_PROFILE || '')
const trace = path.resolve(process.env.CMSPARK_917_TRACE || '')
const fallback = process.env.CMSPARK_917_BROWSER_ABSENT === '1'
if (process.platform !== 'win32' || !process.env.CMSPARK_917_ROOT || !trace.startsWith(root + path.sep) || !profile.startsWith(root + path.sep)) {
  throw new Error('QUICK_CHAT_917_OBSERVER_SCOPE')
}
const launches = []
let browserLaunch = 0
const http = require('node:http')
const originalEnd = http.ServerResponse.prototype.end
http.ServerResponse.prototype.end = function(body, ...args) {
  if (!fallback && browserLaunch && this.req?.method === 'GET' && this.req.url === '/' &&
    typeof body === 'string' && body.includes('CMspark 快速对话')) {
    const wait = Math.max(0, browserLaunch + 11500 - Date.now())
    console.log('FG_STAGE html', Date.now() - browserLaunch, 'delay', wait)
    setTimeout(() => { console.log('FG_STAGE release', Date.now() - browserLaunch); originalEnd.call(this, body, ...args) }, wait)
    return this
  }
  return originalEnd.call(this, body, ...args)
}
const originalExists = fs.existsSync
const originalSpawn = childProcess.spawn
const browserExecutable = value => /^(?:chrome|msedge)\.exe$/i.test(path.basename(String(value)))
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
    browserLaunch = Date.now()
    const actual = [...values, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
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
  return originalSpawn.call(this, command, args, options, ...rest)
}

process.on('exit', () => {
  fs.existsSync = originalExists
  childProcess.spawn = originalSpawn
})
