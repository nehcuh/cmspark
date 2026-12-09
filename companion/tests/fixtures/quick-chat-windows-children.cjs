const { channel } = require('node:diagnostics_channel')
const { errorMonitor } = require('node:events')
const os = require('node:os')

// Node 22 on Windows reads GetTickCount64 for os.uptime(), including in another process.
const uptimeTick = () => Math.round(os.uptime() * 1000)

function observeQuickChatChildren({ profile, isBrowser, helperExe, helperScript }, record) {
  let app
  let helperSeen = false
  function identify(child) {
    const args = child.spawnargs || []
    if (!app && isBrowser(child.spawnfile) && args.includes('--app=http://127.0.0.1:23403/') &&
        args.includes('--user-data-dir=' + profile)) {
      app = child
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
      publish(owner, 'spawn')
      child.once('exit', (code, signal) => publish(owner, 'exit', { code, signal, killed: child.killed }))
    })
  }
  const children = channel('child_process')
  children.subscribe(created)
  return () => children.unsubscribe(created)
}

module.exports = { observeQuickChatChildren, uptimeTick }
