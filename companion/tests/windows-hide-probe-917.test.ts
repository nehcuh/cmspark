import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import WebSocket from 'ws'

const enabled = process.platform === 'win32' && process.env.CMSPARK_QUICK_CHAT_WINDOWS_917_PROBE === '1'
const execFileAsync = promisify(execFile)

async function waitForExit(ids: number[]): Promise<void> {
  const deadline = Date.now() + 15000
  for (;;) {
    const alive = ids.filter(id => {
      try { process.kill(id, 0); return true }
      catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
    })
    if (alive.length === 0) return
    if (Date.now() >= deadline) throw new Error('BROWSER_EXIT_TIMEOUT:' + alive.join(','))
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

async function call(socket: WebSocket, id: number, method: string, params: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP_TIMEOUT:' + method)), 5000)
    socket.once('message', raw => {
      const value = JSON.parse(String(raw))
      if (value.id !== id) return
      clearTimeout(timer)
      value.error ? reject(new Error(value.error.message)) : resolve(value.result)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

test('windowsHide controls whether the same Chromium quick-chat window reaches the desktop', { skip: !enabled, timeout: 120_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmspark-hide917-'))
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>CMspark 快速对话</title><textarea autofocus></textarea>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/`
  const { openLoopbackPage } = await import('../src/summoner-web')
  const { resolveSummonerBrowserPath } = await import('../src/summoner/shell-open')
  const { windowsPowerShellExePath } = await import('../src/process-path')
  const powershell = windowsPowerShellExePath()
  const browserPath = resolveSummonerBrowserPath('win32')
  assert.ok(browserPath)

  async function observe(windowsHide: boolean) {
    const profile = path.join(root, windowsHide ? 'hidden' : 'visible')
    const portFile = path.join(profile, 'DevToolsActivePort')
    const opened = await openLoopbackPage(url, {
      browserPath,
      userDataDir: profile,
      spawn: async (command, args, options) => {
        const child = spawn(command, [...args, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], { ...options, windowsHide })
        await once(child, 'spawn')
        return child
      },
    })
    assert.equal(opened, true)
    const lines = await (async () => {
      const deadline = Date.now() + 15000
      for (;;) {
        try {
          const parts = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
          if (parts.length === 2 && /^\d+$/.test(parts[0])) return parts
        } catch { /* browser is starting */ }
        if (Date.now() >= deadline) throw new Error('DEVTOOLS_TIMEOUT')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    })()
    const socket = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`, { handshakeTimeout: 5000 })
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    const processIds: number[] = []
    try {
      const process = await call(socket, 1, 'SystemInfo.getProcessInfo')
      processIds.push(...process.processInfo.map((entry: any) => entry.id))
      const browser = process.processInfo.find((entry: any) => entry.type === 'browser' && entry.id > 0)
      assert.ok(browser)
      const pages = await (await fetch(`http://127.0.0.1:${lines[0]}/json/list`)).json() as any[]
      const page = pages.find(entry => entry.type === 'page' && entry.url === url)
      assert.ok(page)
      const window = await call(socket, 2, 'Browser.getWindowForTarget', { targetId: page.id })
      const { stdout } = await execFileAsync(powershell, [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-File', path.resolve('tests/fixtures/quick-chat-windows-driver.ps1'),
        '-Action', 'process', '-OwnerPid', String(browser.id),
      ], { timeout: 15000, windowsHide: true })
      return { windowsHide, browserPid: browser.id, bounds: window.bounds, windows: JSON.parse(stdout) }
    } finally {
      await call(socket, 3, 'Browser.close').catch(() => {})
      socket.close()
      await waitForExit(processIds)
      console.log('BROWSER_EXIT_917', windowsHide, JSON.stringify(processIds))
    }
  }

  let failure: unknown
  try {
    const hidden = await observe(true)
    const visible = await observe(false)
    console.log('WINDOWS_HIDE_917 ' + JSON.stringify({ hidden, visible }))
    assert.equal(hidden.windows.every((row: { visible: boolean }) => !row.visible), true, 'windowsHide=true must not produce a visible top-level window')
    assert.equal(visible.windows.some((row: { visible: boolean }) => row.visible), true, 'windowsHide=false must produce a visible top-level window')
  } catch (error) {
    failure = error
    throw error
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    try {
      fs.rmSync(root, { recursive: true, force: true })
    } catch (cleanupError) {
      if (failure) console.error('CLEANUP_FAILURE', cleanupError)
      else throw cleanupError
    }
  }
})
