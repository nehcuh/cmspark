// WebSocket client for companion communication
//
// Designed for MV3 service worker lifecycle:
// - Uses chrome.alarms for reconnection (setInterval dies on worker suspend)
// - On worker wake, checks state and reconnects if needed
// - No setInterval for pings — relies on server-side WS protocol ping/pong
//
// P0-2B authentication: the companion challenges every new connection; the
// extension must reply with proof = HMAC-SHA256(sharedSecret, nonce) before any
// app message is accepted. The shared secret is pasted once by the user
// (Settings → 连接 → WS 配对密钥) and stored in chrome.storage.local. "connected"
// means AUTHENTICATED — onStateChange("connected") fires only after auth.ok, so
// every existing send site (config.get on connect, tab.navigated push, log.event)
// is automatically gated behind auth. While not yet paired, we stop reconnecting
// (no storm) until a secret is provided.

type ConnectionState = "connected" | "connecting" | "disconnected"

interface WSClientOptions {
  url: string
  onMessage: (msg: any) => void
  onStateChange: (state: ConnectionState) => void
  /** Socket-owned channels must end even when badge updates are intentionally silent. */
  onConnectionLost?: () => void
}

const WS_SECRET_KEY = "wsSharedSecret"

/** HMAC-SHA256(secret, message) → hex, via Web Crypto. Matches the companion's
 *  crypto.createHmac("sha256", secret).update(nonce): both use the UTF-8 bytes of
 *  the hex secret as the key and the UTF-8 bytes of the nonce as the message. */
async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  )
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message))
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

export class WSClient {
  private url: string
  private ws: WebSocket | null = null
  private state: ConnectionState = "disconnected"
  private reconnectAttempts = 0
  private onMessage: (msg: any) => void
  private onStateChange: (state: ConnectionState) => void
  private onConnectionLost?: () => void

  /** Authenticated = companion accepted our handshake. App sends are gated on this. */
  private authenticated = false
  private fileUploadParts = false
  private chatContextControls = false
  private taskWindows = false
  private meetingAuth: object = {}
  private meetingObserved: { socket: WebSocket; gen: number; auth: object } | null = null
  private meetingPing: { socket: WebSocket; gen: number; auth: object; id: string } | null = null
  private meetingOwner: { captureId: string; socket: WebSocket; gen: number; auth: object } | null = null
  private meetingBegin: { id: unknown; captureId: string; socket: WebSocket; gen: number; auth: object } | null = null
  /** Messages sent before auth.ok; flushed once authenticated. */
  private pending: object[] = []
  /** No secret stored yet (first run, not paired). Suppress reconnect storm. */
  private unpaired = false
  /** Socket generation (#290): bumped on every connect(). Handlers capture the
   *  generation of their socket and ignore events once it has advanced, so an
   *  orphan socket's late onclose/onmessage can never tear down or answer on
   *  behalf of the current connection. */
  private generation = 0
  private cockpitIdle: { socket: WebSocket; gen: number; id: string; settled: boolean;
    resolve: (value: { state: "IDLE" | "BUSY" | "UNKNOWN"; isCurrent(): boolean }) => void } | null = null

  invalidateCockpitIdle(): void {
    const pending = this.cockpitIdle; this.cockpitIdle = null
    if (pending && !pending.settled) { pending.settled = true; pending.resolve({ state: "UNKNOWN", isCurrent: () => false }) }
  }

  requestCockpitIdle(): Promise<{ state: "IDLE" | "BUSY" | "UNKNOWN"; isCurrent(): boolean }> {
    const socket = this.ws, gen = this.generation
    if (!this.authenticated || socket?.readyState !== WebSocket.OPEN || this.cockpitIdle) return Promise.resolve({ state: "UNKNOWN", isCurrent: () => false })
    return new Promise(resolve => {
      const probe = { socket, gen, id: crypto.randomUUID(), settled: false, resolve }
      this.cockpitIdle = probe
      try { socket.send(JSON.stringify({ type: "cockpit.idle.get", id: probe.id })) }
      catch { this.invalidateCockpitIdle() }
    })
  }


  private readonly ALARM_NAME = "cmspark-ws-reconnect"
  private readonly MAX_RECONNECT_DELAY = 30000

  constructor(opts: WSClientOptions) {
    this.url = opts.url
    this.onMessage = opts.onMessage
    this.onStateChange = opts.onStateChange
    this.onConnectionLost = opts.onConnectionLost
  }

  connect(silent = false) {
    // If still open or connecting, skip
    if (this.ws?.readyState === WebSocket.CONNECTING || this.ws?.readyState === WebSocket.OPEN) {
      return
    }

    this.setState("connecting", silent)
    this.invalidateMeetingPcm()

    try {
      this.ws = new WebSocket(this.url)
    } catch {
      this.setState("disconnected", silent)
      this.scheduleReconnect()
      return
    }

    const socket = this.ws
    const gen = ++this.generation
    // Stale-event guard: after any reconnect, events from the previous socket
    // (queued while the worker was suspended) must be ignored (#290).
    const stale = () => gen !== this.generation || this.ws !== socket

    socket.onopen = () => {
      if (stale()) return
      // Stay "connecting" — the companion sends auth.challenge immediately; we
      // promote to "connected" only after auth.ok. (No proactive send here: any
      // pre-auth message is terminated by the companion.)
      this.reconnectAttempts = 0
      this.clearReconnectAlarm()
    }

    socket.onmessage = (event) => {
      if (stale()) return
      let msg: any
      try {
        msg = JSON.parse(event.data)
      } catch {
        return // ignore malformed messages
      }

      // Auth handshake messages are handled inline, never forwarded to the app.
      if (msg.type === "auth.challenge") {
        this.authenticated = false
        this.invalidateCockpitIdle()
        this.invalidateMeetingPcm()
        void this.handleChallenge(msg.nonce, socket, gen)
        return
      }
      if (msg.type === "auth.ok") {
        this.invalidateCockpitIdle()
        this.invalidateMeetingPcm()
        // Lock-step with companion/src/protocol.ts PROTOCOL_VERSION. Missing = accept (MIN).
        const advertised = msg.negotiated_protocol_version ?? msg.protocol_version
        if (advertised !== undefined && advertised !== null && advertised !== 1) {
          try { socket.close() } catch { /* closing */ }
          return
        }
        this.authenticated = true
        this.fileUploadParts = msg.file_upload_parts === 1
        this.chatContextControls = msg.chat_context_controls === 1
        this.taskWindows = msg.task_windows === 1
        this.setState("connected")
        this.flushPending()
        return
      }
      if (msg.type === "auth.failed") {
        // Companion terminates the socket after this; onclose handles state.
        this.authenticated = false
        this.invalidateCockpitIdle()
        this.invalidateMeetingPcm()
        return
      }

      // App-level message. Defense-in-depth: the companion only emits app
      // messages after auth.ok, but never trust wire state alone.
      if (!this.authenticated) return
      if (msg.type === "security.confirmation.request" || msg.type === "security.confirmation.resolved" ||
          msg.type === "security.confirmation.expired" || msg.type === "computer.task.event") this.invalidateCockpitIdle()
      if (msg.type === "error" && this.cockpitIdle?.id === msg.id) this.invalidateCockpitIdle()
      if (msg.type === "cockpit.idle.result") {
        const probe = this.cockpitIdle
        if (!probe || probe.id !== msg.id || probe.settled) return
        let state: "IDLE" | "BUSY" | "UNKNOWN" = "UNKNOWN"
        try {
          const d = Object.getOwnPropertyDescriptors(msg)
          if (Object.keys(d).sort().join() === "id,state,type" && Object.values(d).every(v => "value" in v) &&
              ["IDLE", "BUSY", "UNKNOWN"].includes(d.state.value)) state = d.state.value
        } catch { /* Unknown DTO never closes. */ }
        probe.settled = true
        probe.resolve({ state, isCurrent: () => state === "IDLE" && this.cockpitIdle === probe && this.ws === probe.socket && this.generation === probe.gen && this.authenticated && probe.socket.readyState === WebSocket.OPEN })
        return
      }
      if (msg.type === "system.pong" && this.meetingPing && this.meetingPing.id === msg.id) {
        const probe = this.meetingPing
        this.meetingPing = null
        if (probe.socket === socket && probe.gen === gen && probe.auth === this.meetingAuth && msg.meeting_pcm_contract === 1) {
          this.meetingObserved = { socket, gen, auth: this.meetingAuth }
        } else this.meetingObserved = null
      }
      if (this.meetingBegin && this.meetingBegin.id === msg.id) {
        const begin = this.meetingBegin; this.meetingBegin = null
        if (msg.type === "meeting.started" && msg.continuous_capture?.capture_id === begin.captureId &&
            begin.socket === socket && begin.gen === gen && begin.auth === this.meetingAuth) {
          this.meetingOwner = { captureId: begin.captureId, socket, gen, auth: this.meetingAuth }
        }
      }
      if (this.meetingBegin && msg.type === "meeting.capture.status" &&
          msg.capture_id === this.meetingBegin.captureId && ["finished", "failed"].includes(msg.phase)) this.meetingBegin = null
      try {
        this.onMessage(msg)
      } catch {
        // App handler must never break the WS loop.
      }
    }

    socket.onclose = () => {
      if (stale()) return
      const wasConnected = this.state === "connected"
      this.discardSocket(false)
      this.setState("disconnected", !wasConnected)
      // If unpaired (no secret), don't storm reconnect — wait for setSecret().
      if (!this.unpaired) {
        this.scheduleReconnect()
      }
    }

    socket.onerror = () => {
      if (stale()) return
      this.invalidateCockpitIdle()
      this.invalidateMeetingPcm()
      // onclose will fire after this
    }
  }

  /** Respond to the companion's challenge with proof = HMAC(secret, nonce).
   *  If no secret is stored yet, close and mark unpaired (first-run pairing).
   *  The proof is only ever sent on the socket that received the challenge,
   *  and only while that socket is still the current generation (#290). */
  private async handleChallenge(nonce: string, socket: WebSocket, gen: number) {
    const stale = () => gen !== this.generation || this.ws !== socket
    const secret = await this.loadSecret()
    if (stale()) return
    if (!secret) {
      this.unpaired = true
      this.authenticated = false
      try { socket.close() } catch { /* closing */ }
      return
    }
    this.unpaired = false
    try {
      const proof = await hmacSha256Hex(secret, nonce)
      if (stale()) return
      if (socket.readyState === WebSocket.OPEN) {
        // protocol_version: keep in lock-step with companion/src/protocol.ts PROTOCOL_VERSION
        socket.send(
          JSON.stringify({ type: "auth.handshake", proof, protocol_version: 1 }),
        )
      }
    } catch (err) {
      // Web Crypto failure — treat as failed auth; companion will timeout/terminate.
      // Log without the secret so debugging is possible.
      console.warn("[cmspark-ws] auth handshake crypto failed", err)
    }
  }

  private loadSecret(): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([WS_SECRET_KEY], (result) => {
          const s = result[WS_SECRET_KEY]
          resolve(typeof s === "string" && s ? s : null)
        })
      } catch {
        resolve(null)
      }
    })
  }

  /** Store the pairing secret (from Settings) and (re)connect to authenticate. */
  setSecret(secret: string) {
    this.unpaired = false
    chrome.storage.local.set({ [WS_SECRET_KEY]: secret }, () => {
      // Reset backoff so pairing triggers an immediate reconnect.
      this.reconnectAttempts = 0
      this.discardSocket()
      this.connect()
    })
  }

  /** Whether a pairing secret is currently stored (for the Settings UI status). */
  hasSecret(): Promise<boolean> {
    return this.loadSecret().then((s) => s !== null)
  }

  private flushPending() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    while (this.pending.length > 0) {
      const data = this.pending.shift()!
      try { this.ws.send(JSON.stringify(data)) } catch { /* */ }
    }
  }

  send(data: object): boolean {
    // Never replay an admission or stop on a new authenticated connection.
    if (("task_window" in data || "task_window_nonce" in data) && !this.supportsTaskWindows()) return false
    if ((data as any)?.queue_contract !== undefined) return this.sendMeetingPcm(data)
    if ((data as { chat_context?: unknown }).chat_context !== undefined && !this.supportsChatContext()) return false
    const type = (data as { type?: unknown }).type
    if (typeof type === "string" && (type === "meeting.live" || type === "meeting.material" || type.startsWith("meeting.asr.") || type.startsWith("meeting.translation.") || type.startsWith("meeting.visual.") || type.startsWith("meeting.recordings.") ||
        type === "meeting.save_minutes" || type === "meeting.prepare_assist" || type === "meeting.assist") &&
        (!this.authenticated || this.ws?.readyState !== WebSocket.OPEN)) return false
    // Not paired yet — don't open a connection just to have it rejected; the
    // WSClient stays parked until setSecret() supplies a secret.
    if (this.unpaired) return false
    // Authenticated + open → send now.
    if (this.authenticated && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data))
      return true
    }
    // Open but still handshaking → queue until auth.ok (sending pre-auth makes the
    // companion terminate the connection).
    if (this.ws && this.ws.readyState === WebSocket.OPEN && !this.authenticated) {
      this.pending.push(data)
      return true
    }
    // Not open → trigger reconnect.
    if (this.ws && this.ws.readyState !== WebSocket.CONNECTING) {
      this.discardSocket()
      this.setState("disconnected")
      this.connect()
    }
    return false
  }

  supportsTaskWindows() {
    return this.taskWindows && this.supportsChatContext()
  }

  supportsChatContext() {
    return this.authenticated && this.chatContextControls && this.ws?.readyState === WebSocket.OPEN
  }

  supportsFileUploadParts(): boolean {
    return this.authenticated && this.fileUploadParts && this.ws?.readyState === WebSocket.OPEN
  }

  ping() {
    this.send({ type: "system.ping" })
  }

  /** Actual backend observation, not a local extension-version advertisement. */
  observeMeetingPcm(correlationId?: unknown): boolean {
    const socket = this.ws
    if (!socket || !this.authenticated || socket.readyState !== WebSocket.OPEN) return false
    const id = typeof correlationId === "string" && correlationId.length <= 200 ? correlationId : `meeting-pcm-${crypto.randomUUID()}`
    this.meetingPing = { socket, gen: this.generation, auth: this.meetingAuth, id }
    try { socket.send(JSON.stringify({ type: "system.ping", id })); return true }
    catch { this.invalidateMeetingPcm(); return false }
  }

  private sendMeetingPcm(data: object): boolean {
    const observation = this.meetingObserved
    const wire = JSON.stringify(data)
    // Serialization/preparation precedes the last synchronous fence. q1 never
    // enters pending or flushPending and never triggers automatic replay.
    if (!observation || this.ws !== observation.socket || this.generation !== observation.gen ||
        this.meetingAuth !== observation.auth || !this.authenticated || observation.socket.readyState !== WebSocket.OPEN) return false
    const m = data as any
    if (m.queue_contract !== 1) return false
    if (m.type === "meeting.start") {
      if (this.meetingBegin || typeof m.capture_id !== "string" || !m.id) return false
      this.meetingBegin = { id: m.id, captureId: m.capture_id, ...observation }
    } else if (!this.meetingOwner || this.meetingOwner.captureId !== (m.sessionId ?? m.capture_id) ||
        this.meetingOwner.socket !== observation.socket || this.meetingOwner.auth !== observation.auth) return false
    try { observation.socket.send(wire); return true }
    catch { this.invalidateMeetingPcm(); return false }
  }

  private invalidateMeetingPcm(): void {
    const hadMeeting = !!(this.meetingObserved || this.meetingPing || this.meetingOwner || this.meetingBegin)
    this.meetingObserved = null; this.meetingPing = null; this.meetingAuth = {}; this.meetingOwner = null; this.meetingBegin = null
    // Auth resets can precede socket close; end only the explicitly observed meeting actor now.
    if (hadMeeting) { try { this.onMessage({ type: "thread.mutation.connection", state: "disconnected" }) } catch { /* local cleanup only */ } }
  }

  /** Captured authenticated socket identity, invalidated on close/error/auth reset. */
  desktopBrowserConnectionCurrent(): () => boolean {
    const socket = this.ws, gen = this.generation, auth = this.meetingAuth
    return () => !!socket && this.ws === socket && this.generation === gen && this.meetingAuth === auth && this.authenticated && socket.readyState === WebSocket.OPEN
  }

  getState(): ConnectionState {
    return this.state
  }

  /**
   * Lightweight connection snapshot for diagnostics (no secrets).
   * Used by file.upload logging to distinguish unpaired / handshaking / open.
   */
  getDiag(): {
    state: ConnectionState
    authenticated: boolean
    unpaired: boolean
    readyState: number | null
    pending: number
  } {
    return {
      state: this.state,
      authenticated: this.authenticated,
      unpaired: this.unpaired,
      readyState: this.ws ? this.ws.readyState : null,
      pending: this.pending.length,
    }
  }

  /**
   * Called when the service worker wakes up.
   * Checks if the WebSocket is still alive; reconnects if dead.
   */
  checkAndReconnect() {
    // No secret stored — nothing to reconnect with; wait for setSecret().
    if (this.unpaired) return
    if (this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) {
      // Live connection (#290): OPEN or still handshaking after the worker
      // woke — never discard it, just verify liveness. Ping is a no-op while
      // CONNECTING (send() refuses to touch a pre-auth socket).
      this.ping()
      return
    }

    // Connection lost while worker was suspended — reconnect. Close before
    // discarding (aligned with send()/forceReconnect()) so the old socket's
    // handlers can't crosstalk with the new connection; the generation guard
    // then ignores its late onclose (#290).
    this.discardSocket()
    this.setState("disconnected", true)
    this.connect(true)
  }

  /**
   * P1 C-RACE-07: user-initiated reconnect from DisconnectedBanner.
   * Resets backoff and forces a fresh socket even if mid-retry.
   */
  forceReconnect() {
    if (this.unpaired) return
    this.discardSocket()
    this.reconnectAttempts = 0
    this.setState("connecting")
    this.connect(true)
  }

  private setState(state: ConnectionState, silent = false) {
    this.state = state
    if (!silent) {
      this.onStateChange(state)
    }
  }

  private discardSocket(close = true) {
    this.invalidateCockpitIdle()
    this.invalidateMeetingPcm()
    const socket = this.ws
    this.ws = null
    this.authenticated = false
    this.pending = []
    if (!socket) return
    // Null first: a late onclose is stale, and callbacks cannot send on the old peer.
    try { this.onConnectionLost?.() } catch { /* channel cleanup is best-effort */ }
    if (close) { try { socket.close() } catch { /* closing */ } }
  }

  /**
   * Schedule reconnect using chrome.alarms (survives service worker suspension).
   * setInterval/setTimeout are NOT reliable in MV3 service workers.
   * Known limitation (#290, accepted): chrome.alarms clamps sub-minute delays
   * to ~30s, so the 1s/2s/4s backoff collapses to the clamp; the keep-alive
   * ping provides the liveness floor meanwhile. Switching to setTimeout would
   * not survive worker suspension, so alarms stay.
   */
  private scheduleReconnect() {
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), this.MAX_RECONNECT_DELAY)
    this.reconnectAttempts++

    chrome.alarms.create(this.ALARM_NAME, { delayInMinutes: delay / 60000 })
  }

  private clearReconnectAlarm() {
    chrome.alarms.clear(this.ALARM_NAME)
  }
}
