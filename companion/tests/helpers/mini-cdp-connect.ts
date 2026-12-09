import type { ClientRequest } from 'node:http'
import type { Socket } from 'node:net'
import WebSocket from 'ws'

export type ChildExit = { code: number | null; signal: NodeJS.Signals | null }

export type CdpHandshakeOutcome =
  | 'open'
  | 'timeout'
  | 'unexpected_response'
  | 'chrome_exit'
  | 'error'

export type CdpHandshakeDiagnostic = {
  socketAssigned: boolean
  socketAssignedMs: number | null
  tcpConnected: boolean
  tcpConnectedMs: number | null
  requestFinished: boolean
  requestFinishedMs: number | null
  upgradeStatus: number | null
  chromeExited: ChildExit | null
  elapsedMs: number
  outcome: CdpHandshakeOutcome
  errorCode: string | null
}

export class CdpHandshakeError extends Error {
  readonly diagnostic: CdpHandshakeDiagnostic
  constructor(message: string, diagnostic: CdpHandshakeDiagnostic, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'CdpHandshakeError'
    this.diagnostic = diagnostic
  }
}

export function parseDevToolsActivePort(raw: string): { port: number; wsPath: string } | null {
  const parts = raw.trim().split(/\r?\n/)
  if (parts.length !== 2) return null
  if (!/^[1-9]\d{0,4}$/.test(parts[0])) return null
  const port = Number(parts[0])
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  if (!/^\/devtools\/browser\/[a-zA-Z0-9-]+$/.test(parts[1])) return null
  return { port, wsPath: parts[1] }
}

/**
 * Connect to a DevTools browser WebSocket within the exact existing handshakeTimeoutMs
 * (default 5000ms), distinguishing socket assignment, TCP connect, HTTP Upgrade write,
 * HTTP 101/unexpected-response, timeout, and early browser exit, and always terminating
 * the socket on failure.
 */
export async function connectCdpSocket(
  url: string,
  opts: {
    handshakeTimeoutMs?: number
    chromeExit?: Promise<ChildExit>
  } = {},
): Promise<{ ws: WebSocket; diagnostic: CdpHandshakeDiagnostic }> {
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5000
  const startedAt = Date.now()
  const elapsed = () => Date.now() - startedAt
  const diagnostic: CdpHandshakeDiagnostic = {
    socketAssigned: false,
    socketAssignedMs: null,
    tcpConnected: false,
    tcpConnectedMs: null,
    requestFinished: false,
    requestFinishedMs: null,
    upgradeStatus: null,
    chromeExited: null,
    elapsedMs: 0,
    outcome: 'error',
    errorCode: null,
  }

  const ws = new WebSocket(url, { handshakeTimeout: handshakeTimeoutMs })
  const req = (ws as unknown as { _req?: ClientRequest })._req
  const attachSocket = (socket: Socket) => {
    if (!diagnostic.socketAssigned) {
      diagnostic.socketAssigned = true
      diagnostic.socketAssignedMs = elapsed()
    }
    const markConnected = () => {
      if (!diagnostic.tcpConnected) {
        diagnostic.tcpConnected = true
        diagnostic.tcpConnectedMs = elapsed()
      }
    }
    if (!socket.connecting && !socket.destroyed) markConnected()
    else socket.once('connect', markConnected)
  }
  if (req && typeof req.once === 'function') {
    if (req.socket) attachSocket(req.socket)
    else req.once('socket', attachSocket)
    if (req.writableFinished) {
      diagnostic.requestFinished = true
      diagnostic.requestFinishedMs = elapsed()
    } else {
      req.once('finish', () => {
        if (!diagnostic.requestFinished) {
          diagnostic.requestFinished = true
          diagnostic.requestFinishedMs = elapsed()
        }
      })
    }
  }

  return await new Promise<{ ws: WebSocket; diagnostic: CdpHandshakeDiagnostic }>((resolve, reject) => {
    let settled = false
    const onUpgrade = (response: { statusCode?: number }) => {
      diagnostic.upgradeStatus = typeof response.statusCode === 'number' ? response.statusCode : 101
    }
    const onOpen = () => {
      if (settled) return
      settled = true
      diagnostic.elapsedMs = elapsed()
      diagnostic.outcome = 'open'
      if (diagnostic.upgradeStatus === null) diagnostic.upgradeStatus = 101
      cleanupListeners()
      resolve({ ws, diagnostic })
    }
    const fail = (outcome: Exclude<CdpHandshakeOutcome, 'open'>, error: Error, errorCode: string | null = null) => {
      if (settled) return
      settled = true
      diagnostic.elapsedMs = elapsed()
      diagnostic.outcome = outcome
      diagnostic.errorCode = errorCode
      cleanupListeners()
      // Keep an error sink attached while terminating so teardown cannot emit an unhandled error.
      ws.on('error', () => {})
      try { req?.destroy() } catch { /* best effort */ }
      try { ws.terminate() } catch { /* best effort */ }
      reject(new CdpHandshakeError(error.message, { ...diagnostic }, error))
    }
    const onUnexpectedResponse = (_request: ClientRequest, response: { statusCode?: number; statusMessage?: string; resume?: () => void }) => {
      diagnostic.upgradeStatus = typeof response.statusCode === 'number' ? response.statusCode : null
      try { response.resume?.() } catch { /* drain body */ }
      fail(
        'unexpected_response',
        new Error(`Unexpected server response: ${response.statusCode ?? 'unknown'}${response.statusMessage ? ` ${response.statusMessage}` : ''}`),
        response.statusCode ? `HTTP_${response.statusCode}` : null,
      )
    }
    const onError = (error: Error & { code?: string }) => {
      const code = typeof error.code === 'string' ? error.code : null
      const isTimeout = /Opening handshake has timed out/i.test(error.message)
      fail(isTimeout ? 'timeout' : 'error', error, code)
    }
    const cleanupListeners = () => {
      ws.off('upgrade', onUpgrade)
      ws.off('open', onOpen)
      ws.off('unexpected-response', onUnexpectedResponse)
      ws.off('error', onError)
    }

    ws.once('upgrade', onUpgrade)
    ws.once('open', onOpen)
    ws.once('unexpected-response', onUnexpectedResponse)
    ws.once('error', onError)

    if (opts.chromeExit) {
      void opts.chromeExit.then(
        result => {
          if (settled) return
          diagnostic.chromeExited = result
          fail('chrome_exit', new Error(`chrome exited during CDP handshake code=${result.code} signal=${result.signal}`), 'CHROME_EXIT')
        },
        error => {
          if (settled) return
          fail('chrome_exit', error instanceof Error ? error : new Error(String(error)), 'CHROME_EXIT_ERROR')
        },
      )
    }
  })
}
