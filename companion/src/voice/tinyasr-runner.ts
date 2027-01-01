import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import path from "node:path"
import { Worker } from "node:worker_threads"
import { getAssetsDir } from "../paths"
import { isTinyAsrModelId, tinyAsrLanguage, type TinyAsrModelId } from "./local-stt-models"
import { pcmSamples } from "./pcm-wav"
import { STT_MAX_SESSION_BYTES } from "./session-caps"
import { localSpeechFiles } from "./whisper-manifest"

const WASM = {
  name: "tinyasr.wasm",
  size: 885977,
  sha256: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7",
}

export function tinyAsrRuntimeReady(dir = path.join(getAssetsDir(), "tinyasr")): boolean {
  try {
    const file = path.join(dir, WASM.name)
    const stat = lstatSync(file)
    return lstatSync(path.join(dir, "worker.cjs")).isFile() && stat.isFile() && stat.size === WASM.size &&
      createHash("sha256").update(readFileSync(file)).digest("hex") === WASM.sha256
  } catch { return false }
}

export class TinyAsrError extends Error {
  constructor(readonly code: "aborted" | "infer_timeout" | "invalid_format" | "infer_failed" | "model_language_mismatch", message: string) {
    super(message)
    this.name = "TinyAsrError"
  }
}

/** The worker owns its buffers and decoder. Await its exit even on abort so a
 * meeting cannot build up a queue of abandoned model instances. */
export async function runTinyAsr(opts: {
  root: string
  modelId: TinyAsrModelId
  audio: Buffer
  format: "pcm_s16le" | "wav"
  language?: string
  timeoutMs: number
  signal: AbortSignal
}): Promise<{ text: string; ms: number }> {
  const { modelId, audio, format, signal } = opts
  const aborted = () => new TinyAsrError("aborted", "听写已取消")
  if (signal.aborted) throw aborted()
  const lang = isTinyAsrModelId(modelId) && tinyAsrLanguage(modelId, opts.language)
  if (!lang) throw new TinyAsrError("model_language_mismatch", "请使用与听写语言相符的 TinyASR 语言包")
  const samples = audio.length <= STT_MAX_SESSION_BYTES && pcmSamples(audio, format)
  if (!samples) throw new TinyAsrError("invalid_format", "TinyASR 需要 16 kHz 单声道 PCM16 音频")
  const start = performance.now()
  // Do not transfer the caller's pooled buffer. A partial uses a snapshot of a live session.
  const pcm = Uint8Array.from(samples).buffer
  const failed = () => new TinyAsrError("infer_failed", "TinyASR 识别失败，请检查语言包和本地运行组件")
  let worker: Worker
  try {
    worker = new Worker(path.join(getAssetsDir(), "tinyasr", "worker.cjs"), {
      workerData: { wasm: WASM, dir: path.resolve(opts.root, modelId), files: localSpeechFiles(modelId), lang, pcm },
      execArgv: [],
      transferList: [pcm],
    })
  } catch {
    throw failed()
  }
  return new Promise((resolve, reject) => {
    let error: TinyAsrError | undefined
    let text: string | undefined
    function stop(reason: TinyAsrError) {
      if (error) return
      error = reason
      void worker.terminate()
    }
    const abort = () => stop(aborted())
    const timer = setTimeout(() => stop(new TinyAsrError("infer_timeout", "TinyASR 识别超时")), opts.timeoutMs)
    signal.addEventListener("abort", abort, { once: true })
    worker.once("message", data => { if (typeof data?.text === "string") text = data.text })
    worker.once("error", () => { error ??= failed() })
    worker.once("exit", status => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      if (error || status || text === undefined) reject(error ?? failed())
      else resolve({ text, ms: Math.round(performance.now() - start) })
    })
  })
}
