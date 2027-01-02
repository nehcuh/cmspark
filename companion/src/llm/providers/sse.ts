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

  const field = function* (line: string): Generator<SsePayload> {
    if (!line) { yield* flushEvent(); return }
    if (line.startsWith(":")) return
    const sep = line.indexOf(":")
    const key = sep < 0 ? line : line.slice(0, sep)
    const value = sep < 0 ? "" : line.slice(sep + 1 + Number(line[sep + 1] === " "))
    if (key === "event") currentEvent = value.trim()
    if (key === "data") {
      size += value.length + 1
      if (size > MAX_EVENT) throw new IncompleteToolBatch()
      dataLines.push(value)
    }
  }

  // CR and LF each terminate a line. A CRLF pair, even across separate
  // decoded chunks or an empty UTF-8 partial read, terminates only one.
  let afterCR = false
  for await (const text of feed()) {
    if (!text) continue
    let start = afterCR && text[0] === "\n" ? 1 : 0
    afterCR = false
    for (let i = start; i < text.length; i++) {
      if (text[i] !== "\r" && text[i] !== "\n") continue
      if (buffer.length + i - start > MAX_EVENT) throw new IncompleteToolBatch()
      yield* field(buffer + text.slice(start, i))
      buffer = ""
      if (text[i] === "\r") {
        if (text[i + 1] === "\n") i++
        else if (i + 1 === text.length) afterCR = true
      }
      start = i + 1
    }
    buffer += text.slice(start)
    if (buffer.length + size > MAX_EVENT) throw new IncompleteToolBatch()
  }
  if (buffer) yield* field(buffer)
  yield* flushEvent()
}

function isReadableStream(x: unknown): x is ReadableStream<Uint8Array> {
  return (
    typeof x === "object" &&
    x !== null &&
    typeof (x as ReadableStream<Uint8Array>).getReader === "function"
  )
}
