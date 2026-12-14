const { channel } = require('node:diagnostics_channel')
const { errorMonitor, once } = require('node:events')
const os = require('node:os')

// Node 22 on Windows reads GetTickCount64 for os.uptime(), including in another process.
const uptimeTick = () => Math.round(os.uptime() * 1000)

const selectionRefusals = ['before-selection', 'expired', 'input-unavailable', 'new-input']
const handoffReasons = new Map([
  ['identity', ['process-handle', 'process-start', 'browser-executable']],
  ['source', ['no-source', 'source-identity', 'source-visible']],
  ['wait', [...selectionRefusals, 'source-changed', 'process-exited']],
  ['recheck', [...selectionRefusals, 'target-changed', 'target-popup', 'source-identity', 'source-changed']],
  ['send', ['send-zero', 'send-nonzero']],
])

// The receipt is two lines, an entry and the refusal or send result. The second line carries one
// number once both clocks were read: the browser's creation time against the recorded spawn, in
// milliseconds, signed and no larger than five digits.
function parseHandoffReceipt(output) {
  if (output === '') return { receipt: 'missing' }
  if (typeof output !== 'string' || output.length > 128) return { receipt: 'invalid' }
  const match = /^QC917 (\d+) entry\r?\n(?:QC917 (\d+) ([a-z]+) ([a-z-]+)(?: d=(-?\d{1,5}))?\r?\n)?$/.exec(output)
  if (!match || match[0] !== output) return { receipt: 'invalid' }
  const [, entry, returned, stage, reason, delta] = match
  const entryTick = Number(entry)
  if (!Number.isSafeInteger(entryTick)) return { receipt: 'invalid' }
  if (!returned) return { receipt: 'entry-only', entryTick }
  const returnTick = Number(returned)
  if (!Number.isSafeInteger(returnTick) || returnTick < entryTick || !handoffReasons.get(stage)?.includes(reason)) {
    return { receipt: 'invalid' }
  }
  const attempted = stage === 'send'
  return { receipt: 'complete', entryTick, returnTick, stage, reason, attempted, ...(delta === undefined ? {} : { startDelta: Number(delta) }) }
}

function observeQuickChatChildren({ profile, isBrowser, matchesAppLaunch, helperExe, helperScript }, record) {
  let app
  let helperSeen = false
  function identify(child) {
    const args = child.spawnargs || []
    if (!app && isBrowser(child.spawnfile) && args.includes('--app=http://127.0.0.1:23403/') &&
        args.includes('--user-data-dir=' + profile)) {
      return { role: 'app' }
    }
    const file = args.indexOf('-File')
    if (helperSeen || !app?.pid || child.spawnfile !== helperExe || file < 0 || args[file + 1] !== helperScript ||
        args[file + 3] !== String(app.pid) || args[file + 4] !== app.spawnfile) return
    helperSeen = true
    return { role: 'helper', trayPid: Number(args[file + 2]), appPid: app.pid, selectionTick: Number(args[file + 5]) }
  }
  function created({ process: child }) {
    const publish = (owner, event, fields) => record({ ...owner, event, tick: uptimeTick(), parentPid: process.pid, pid: child.pid || 0, ...fields })
    // errorMonitor observes ENOENT without consuming the caller's error event.
    const failed = error => {
      const owner = identify(child)
      if (owner) publish(owner, 'error', { reason: error.code === 'ENOENT' ? 'missing' : 'other' })
    }
    child.once(errorMonitor, failed)
    child.once('spawn', () => {
      child.off(errorMonitor, failed)
      const owner = identify(child)
      if (!owner) return
      if (owner.role === 'app') app = child
      publish(owner, 'spawn')
      child.once('exit', (code, signal) => publish(owner, 'exit', { code, signal, killed: child.killed }))
      if (owner.role === 'helper') {
        let output = ''
        child.stdout?.on('data', chunk => {
          if (output !== null) output = output.length + chunk.length <= 128 ? output + chunk : null
        })
        // close follows the stdout drain. An exit code alone conveys no handoff result.
        child.once('close', () => publish(owner, 'handoff', parseHandoffReceipt(output)))
      }
    })
  }
  const children = channel('child_process')
  children.subscribe(created)
  return {
    stop: () => children.unsubscribe(created),
    async reapApp() {
      if (!app || !matchesAppLaunch?.(app)) return 'unowned'
      if (app.exitCode !== null || app.signalCode !== null) return 'already-exited'
      // On Windows ChildProcess.kill uses the original process HANDLE.
      if (!app.kill()) return 'unconfirmed'
      await once(app, 'exit')
      return 'reaped'
    },
  }
}

// The Chrome app target URL exists before the first document commits. Observe
// the first matching HTTP exchange independently of the renderer and caption.
// Never write the URL, headers, cookie or response body to the trace.
function observeQuickChatDocument(port, record) {
  const starts = channel('http.server.request.start')
  let active = true
  function stop() {
    active = false
    starts.unsubscribe(start)
  }
  function start({ request, response }) {
    if (!active || request.socket.localAddress !== '127.0.0.1' || request.socket.localPort !== port ||
        request.headers.host !== '127.0.0.1:' + port || request.method !== 'GET' || request.url !== '/') return
    starts.unsubscribe(start)
    const emit = event => {
      if (active) record({ role: 'document', event, tick: uptimeTick() })
    }
    emit('request')
    response.once('finish', () => emit(response.statusCode === 200 ? 'finish' : 'non-200'))
    response.once('close', () => { if (!response.writableFinished) emit('interrupted') })
  }
  starts.subscribe(start)
  return stop
}

module.exports = { observeQuickChatChildren, observeQuickChatDocument, parseHandoffReceipt, uptimeTick }
