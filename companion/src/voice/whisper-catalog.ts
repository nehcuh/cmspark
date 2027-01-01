// Whisper-only metadata and the existing local model storage layout.
import path from "node:path"
import type { WhisperModelId, SttModelId } from "./local-stt-models"

export { WHISPER_MODEL_IDS, isWhisperModelId, type WhisperModelId } from "./local-stt-models"

/** UI primary recommendation (SoT); S3 may later swap to turbo via one-line change. */
export const RECOMMENDED_WHISPER_MODEL: WhisperModelId = "medium"

/** Directory basename for a model under the whisper models root (no path seps). */
export function whisperModelDirName(id: SttModelId): string {
  return id
}

export const WHISPER_MODEL_UI: Record<
  WhisperModelId,
  { label: string; approxDiskGB: number; approxRamGB: number; notes: string }
> = {
  small: { label: "small", approxDiskGB: 0.5, approxRamGB: 1, notes: "轻量试水" },
  medium: {
    label: "medium（推荐）",
    approxDiskGB: 1.5,
    approxRamGB: 2.5,
    notes: "中文短指令默认推荐",
  },
  "large-v3-turbo": {
    label: "large-v3-turbo",
    // Full f16 ggml-large-v3-turbo.bin ≈ 1.62 GiB (not a Q5 quant).
    approxDiskGB: 1.6,
    approxRamGB: 2,
    // Final-only progressive path; may take tens of seconds–minutes on CPU
    notes: "大模型蒸馏档 · 仅终稿（无实时出字）· 可能较慢/占内存",
  },
}

/** Local speech model directory (legacy name): `<dataDir>/models/whisper`. */
export function defaultWhisperModelsRoot(dataDir: string): string {
  return path.join(dataDir, "models", "whisper")
}
