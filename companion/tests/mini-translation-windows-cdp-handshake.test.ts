import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import test from 'node:test'
import { WebSocketServer } from 'ws'
import {
  CdpHandshakeError,
  connectCdpSocket,
  parseDevToolsActivePort,
  verifyBrowserEndpoint,
  type ChildExit,
} from './helpers/mini-cdp-connect'

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      assert.ok(addr && typeof addr === 'object')
      resolve(addr.port)
    })
  })
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => resolve())
    if (server instanceof http.Server) server.closeAllConnections()
  })
}

test('#990 parseDevToolsActivePort accepts complete port + browser path and rejects partial/malformed lines', () => {
  assert.deepEqual(
    parseDevToolsActivePort('50183\r\n/devtools/browser/cb2dbb37-ffbe-4a51-83bb-3c06a7d64595\r\n'),
    { port: 50183, wsPath: '/devtools/browser/cb2dbb37-ffbe-4a51-83bb-3c06a7d64595' },
  )
  for (const bad of [
    '',
    '50183\n',
    '0\n/devtools/browser/abc',
    '70000\n/devtools/browser/abc',
    '50183\n/devtools/browser/',
    '50183\n/devtools/browser/abc extra',
    '50183\n/devtools/page/abc',
  ]) {
    assert.equal(parseDevToolsActivePort(bad), null, `should reject: ${JSON.stringify(bad)}`)
  }
})

test('#990 port publication alone does not release the browser connection', { timeout: 5000 }, async t => {
  let n = 0
  let answer!: (value: http.ServerResponse) => void
  const received = new Promise<http.ServerResponse>(resolve => { answer = resolve })
  const server = http.createServer((req, res) => {
    n++
    assert.equal(req.url, '/json/version')
    answer(res)
  })
  const port = await listen(server)
  t.after(() => closeServer(server))
  let ready = false
  const check = verifyBrowserEndpoint({ port, wsPath: '/devtools/browser/ours' }, AbortSignal.timeout(3000))
    .then(() => { ready = true })
  const response = await received
  assert.equal(ready, false)
  response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/ours` }))
  await check
  assert.equal(ready, true)
  assert.equal(n, 1)
})

test('#990 reject a stale profile, a redirect and a stalled browser without retrying', { timeout: 5000 }, async t => {
  let n = 0
  let stalled!: () => void
  const waiting = new Promise<void>(resolve => { stalled = resolve })
  const server = http.createServer((_req, res) => {
    n++
    if (n === 1) res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/stale` }))
    else if (n === 2) res.writeHead(302, { Location: '/other' }).end()
    else stalled()
  })
  const port = await listen(server)
  t.after(() => closeServer(server))
  const endpoint = { port, wsPath: '/devtools/browser/ours' }
  await assert.rejects(verifyBrowserEndpoint(endpoint, AbortSignal.timeout(3000)), /IDENTITY/)
  await assert.rejects(verifyBrowserEndpoint(endpoint, AbortSignal.timeout(3000)), /HTTP_302/)
  const control = new AbortController()
  const refused = assert.rejects(verifyBrowserEndpoint(endpoint, control.signal), { name: 'AbortError' })
  await waiting
  control.abort()
  await refused
  assert.equal(n, 3)
})

test('#990 connectCdpSocket positive: records TCP connect, Upgrade write, and HTTP 101 open', async t => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/devtools/browser/test-ok' })
  await new Promise<void>(resolve => wss.once('listening', () => resolve()))
  const addr = wss.address()
  assert.ok(addr && typeof addr === 'object')
  t.after(() => new Promise<void>(resolve => {
    for (const client of wss.clients) client.terminate()
    wss.close(() => resolve())
  }))

  const { ws, diagnostic } = await connectCdpSocket(
    `ws://127.0.0.1:${addr.port}/devtools/browser/test-ok`,
    { handshakeTimeoutMs: 5000 },
  )
  try {
    assert.equal(diagnostic.outcome, 'open')
    assert.equal(diagnostic.socketAssigned, true)
    assert.equal(diagnostic.tcpConnected, true)
    assert.equal(diagnostic.requestFinished, true)
    assert.equal(diagnostic.upgradeStatus, 101)
    assert.equal(diagnostic.chromeExited, null)
    assert.equal(diagnostic.errorCode, null)
  } finally {
    ws.terminate()
  }
})

test('#990 connectCdpSocket negative: TCP accepted + Upgrade flushed without HTTP 101 reports timeout and terminates socket', async t => {
  const sockets = new Set<net.Socket>()
  let receivedUpgrade = false
  let serverSawClose = false
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.on('data', chunk => {
      if (chunk.toString('utf8').includes('Upgrade: websocket')) receivedUpgrade = true
    })
    socket.on('close', () => {
      serverSawClose = true
      sockets.delete(socket)
    })
  })
  const port = await listen(server)
  t.after(async () => {
    for (const s of sockets) s.destroy()
    await closeServer(server)
  })

  await assert.rejects(
    () => connectCdpSocket(`ws://127.0.0.1:${port}/devtools/browser/stall-101`, { handshakeTimeoutMs: 150 }),
    (err: unknown) => {
      assert.ok(err instanceof CdpHandshakeError)
      assert.match(err.message, /Opening handshake has timed out/)
      assert.equal(err.diagnostic.outcome, 'timeout')
      assert.equal(err.diagnostic.socketAssigned, true)
      assert.equal(err.diagnostic.tcpConnected, true)
      assert.equal(err.diagnostic.requestFinished, true)
      assert.equal(err.diagnostic.upgradeStatus, null)
      assert.equal(err.diagnostic.chromeExited, null)
      return true
    },
  )
  assert.equal(receivedUpgrade, true)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(serverSawClose, true, 'timed-out handshake must terminate underlying socket')
})

test('#990 connectCdpSocket negative: unexpected HTTP 404 rejects immediately instead of hanging', async t => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404, 'Not Found')
    res.end('no target')
  })
  const port = await listen(server)
  t.after(() => closeServer(server))

  await assert.rejects(
    () => connectCdpSocket(`ws://127.0.0.1:${port}/devtools/browser/missing`, { handshakeTimeoutMs: 5000 }),
    (err: unknown) => {
      assert.ok(err instanceof CdpHandshakeError)
      assert.match(err.message, /Unexpected server response: 404/)
      assert.equal(err.diagnostic.outcome, 'unexpected_response')
      assert.equal(err.diagnostic.tcpConnected, true)
      assert.equal(err.diagnostic.requestFinished, true)
      assert.equal(err.diagnostic.upgradeStatus, 404)
      assert.equal(err.diagnostic.errorCode, 'HTTP_404')
      return true
    },
  )
})

test('#990 connectCdpSocket negative: closed loopback port distinguishes tcpConnected=false error', async () => {
  const probe = net.createServer()
  const port = await listen(probe)
  await closeServer(probe)

  await assert.rejects(
    () => connectCdpSocket(`ws://127.0.0.1:${port}/devtools/browser/closed`, { handshakeTimeoutMs: 5000 }),
    (err: unknown) => {
      assert.ok(err instanceof CdpHandshakeError)
      assert.equal(err.diagnostic.outcome, 'error')
      assert.equal(err.diagnostic.tcpConnected, false)
      assert.equal(err.diagnostic.upgradeStatus, null)
      assert.equal(err.diagnostic.errorCode, 'ECONNREFUSED')
      return true
    },
  )
})

test('#990 connectCdpSocket negative: browser exit during stalled handshake aborts immediately and terminates socket', async t => {
  const sockets = new Set<net.Socket>()
  let serverSawClose = false
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.resume()
    socket.on('close', () => {
      serverSawClose = true
      sockets.delete(socket)
    })
  })
  const port = await listen(server)
  t.after(async () => {
    for (const s of sockets) s.destroy()
    await closeServer(server)
  })

  const chromeExit = new Promise<ChildExit>(resolve => {
    setTimeout(() => resolve({ code: 1, signal: null }), 40)
  })
  const started = Date.now()
  await assert.rejects(
    () => connectCdpSocket(`ws://127.0.0.1:${port}/devtools/browser/chrome-died`, { handshakeTimeoutMs: 5000, chromeExit }),
    (err: unknown) => {
      assert.ok(err instanceof CdpHandshakeError)
      assert.match(err.message, /chrome exited during CDP handshake code=1 signal=null/)
      assert.equal(err.diagnostic.outcome, 'chrome_exit')
      assert.deepEqual(err.diagnostic.chromeExited, { code: 1, signal: null })
      assert.equal(err.diagnostic.errorCode, 'CHROME_EXIT')
      return true
    },
  )
  assert.ok(Date.now() - started < 1500, 'chromeExit must abort handshake promptly instead of waiting 5000ms')
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(serverSawClose, true, 'chromeExit race must terminate pending handshake socket')
})
