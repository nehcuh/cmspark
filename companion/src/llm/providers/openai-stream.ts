import { Stream } from "openai/core/streaming"
import { readSse } from "./sse"
import { IncompleteToolBatch } from "./wire-error"

/** Keep the SDK request/authentication path. Its default SSE decoder replaces
 * invalid UTF-8 before JSON.parse, which can silently change a tool target.
 * Both SDK streaming endpoints must use our strict shared framing instead. */
export class OpenAIWireStream<Item> extends Stream<Item> {
  static override fromSSEResponse<T>(response: Response, controller: AbortController): Stream<T> {
    return new Stream<T>(async function* () {
      if (!response.body) throw new IncompleteToolBatch()
      for await (const { data, name } of readSse(response.body, controller.signal)) {
        if (data === "[DONE]") return
        let chunk
        try { chunk = JSON.parse(data) } catch { throw new IncompleteToolBatch() }
        if (!chunk || typeof chunk !== "object" || Array.isArray(chunk) || chunk.error || name === "error") {
          throw new IncompleteToolBatch()
        }
        yield chunk as T
      }
    }, controller)
  }
}
