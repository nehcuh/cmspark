import { isContentRiskError, isContextOverflowError } from "../overflow"
import { isCancelFailure, isTimeoutFailure, isTransientLlmTransportError } from "../transport-error"

/** SDK errors may contain reflected credentials, user input and HTTP headers.
 * Classify locally, then discard the entire original error, including its cause. */
export function modelWireError(error: unknown): Error {
  const e = error as { message?: unknown; status?: unknown; code?: unknown }
  const status = typeof e?.status === "number" && Number.isInteger(e.status) && e.status >= 400 && e.status <= 599
    ? e.status : undefined
  const text = typeof e?.message === "string" ? e.message : ""
  if (isCancelFailure(error)) return Object.assign(new Error("Request cancelled"), { name: "AbortError" })
  if (!status && isTimeoutFailure(error)) return Object.assign(new Error("Request timed out."), { name: "TimeoutError" })
  if (!status && isTransientLlmTransportError(text)) {
    return new Error(/premature close/i.test(text) ? "Premature close" : "Connection error.")
  }
  let category = "Model request failed"
  if (status && [400, 415, 422].includes(status) && imageUnsupported(text)) category = "Unsupported image input"
  else if (status === 400 && isContentRiskError("400 " + text)) category = "content_filter"
  else if ((!status || status === 400 || status === 422) && (isContextOverflowError(text) || e?.code === "context_length_exceeded")) category = "context_length_exceeded"
  else if (status === 400 && /\btool(?:s|_calls?|_use|_result)?\b/i.test(text)) category = "Invalid tool request"
  else if (e?.code === "request_too_large") return Object.assign(new Error("Request too large"), { code: "request_too_large" })
  return Object.assign(new Error(status ? `HTTP ${status}: ${category}` : category), { status })
}

export function imageUnsupported(error: string): boolean {
  return /(?:image|vision|multimodal).{0,80}(?:not support|unsupported|does not support|only text)|(?:not support|unsupported).{0,80}(?:image|vision|multimodal)/i.test(error)
}

export async function wireResult<T>(request: PromiseLike<T>): Promise<T> {
  try { return await request } catch (error) { throw modelWireError(error) }
}

export async function* wireEvents<T>(stream: AsyncIterable<T>): AsyncGenerator<T> {
  try { yield* stream } catch (error) {
    if (error instanceof IncompleteToolBatch) throw error
    throw modelWireError(error)
  }
}

export class IncompleteToolBatch extends Error {
  constructor() {
    super("模型未确认工具调用完整结束，本轮未执行这批操作。")
  }
}
