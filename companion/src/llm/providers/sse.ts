import { IncompleteToolBatch } from "./wire-error"

/** Shared UTF-8 SSE framing. Provider-specific payloads and finish semantics stay in each adapter. */
interface SsePayload { name?: string; data: string }
const MAX_EVENT = 16 * 1024 * 1024

export async function* readSse(
  body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>, signal?: AbortSignal,
): AsyncGenerator<SsePayload> {
  const decoder = new TextDecoder("utf-8", { fatal: true })
  // Only classify a byte decoding failure here. Preserve transport,
  // cancellation and reader errors for the caller's recovery policy.
  const decode = (data?: Uint8Array, options?: { stream?: boolean }) => {
    try { return decoder.decode(data, options) }
    catch { throw new IncompleteToolBatch() }
  }
  let buffer = ""
  const feed = async function* (): AsyncGenerator<string> {
    if (isReadableStream(body)) {
      const reader = body.getReader()
      let ended = false
      try {
        while (true) {
          if (signal?.aborted) {
            const err = new Error("aborted")
            err.name = "AbortError"
            throw err
          }
          const { done, value } = await reader.read()
          if (done) { ended = true; break }
          if (value) yield decode(value, { stream: true })
        }
        yield decode()
      } finally {
        try {
          if (!ended) await reader.cancel().catch(() => {})
          reader.releaseLock()
        } catch {
          /* ignore */
        }
      }
    } else {
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        if (signal?.aborted) {
          const err = new Error("aborted")
          err.name = "AbortError"
          throw err
        }
        yield decode(chunk, { stream: true })
      }
      yield decode()
    }
  }

  let currentEvent: string | undefined
  let dataLines: string[] = []
  let size = 0

  const flushEvent = function* (): Generator<SsePayload> {
    if (dataLines.length === 0 && currentEvent === undefined) return
    const data = dataLines.join("\n")
    size = 0
    dataLines = []
    const name = currentEvent
    currentEvent = undefined
    yield { name, data }
  }

  for await (const text of feed()) {
    buffer += text
    let nl: number
    while ((nl = buffer.indexOf("\n")) >= 0) {
      let line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      if (line.endsWith("\r")) line = line.slice(0, -1)

      if (line === "") {
        // event boundary
        yield* flushEvent()
        continue
      }
      if (line.startsWith(":") || line.startsWith(" ")) {
        // comment / ignore
        continue
      }
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim()
        continue
      }
      if (line.startsWith("data:")) {
        // Spec: optional single space after colon
        let payload = line.slice(5)
        if (payload.startsWith(" ")) payload = payload.slice(1)
        size += payload.length + 1
        if (size > MAX_EVENT) throw new Error("SSE event too large")
        dataLines.push(payload)
        continue
      }
      // ignore id: retry: etc.
    }
    if (buffer.length + size > MAX_EVENT) throw new Error("SSE event too large")
  }

  // trailing event without final blank line
  if (buffer.length > 0) {
    let line = buffer
    if (line.endsWith("\r")) line = line.slice(0, -1)
    if (line.startsWith("data:")) {
      let payload = line.slice(5)
      if (payload.startsWith(" ")) payload = payload.slice(1)
      dataLines.push(payload)
    } else if (line.startsWith("event:")) {
      currentEvent = line.slice(6).trim()
    }
  }
  yield* flushEvent()
}

function isReadableStream(x: unknown): x is ReadableStream<Uint8Array> {
  return (
    typeof x === "object" &&
    x !== null &&
    typeof (x as ReadableStream<Uint8Array>).getReader === "function"
  )
}
