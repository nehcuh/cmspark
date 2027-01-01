import { isTinyAsrModelId, type SttModelId } from "./local-stt-models"
import type { SpeechModelManifest } from "./speech-model-manifest"
import { createSpeechModelManifest } from "./speech-model-manifest"

export { WhisperManifestError, fileEntrySchema, modelEntrySchema } from "./speech-model-manifest"
export type { SpeechModelManifest as WhisperManifest, SpeechModelFile as WhisperManifestFile, SpeechModelEntry as WhisperManifestModel } from "./speech-model-manifest"

export const {
  candidates: whisperManifestCandidates,
  resolvePath: resolveWhisperManifestPath,
  parse: parseWhisperManifest,
  load: loadWhisperManifest,
  files: getWhisperModelFiles,
} = createSpeechModelManifest("whisper")

const tinyAsr = createSpeechModelManifest("tinyasr")

/** Model families share the download transaction, not the runtime or upstream pins. */
export function localSpeechFiles(id: SttModelId, manifest?: SpeechModelManifest) {
  return isTinyAsrModelId(id) ? tinyAsr.files(id, manifest) : getWhisperModelFiles(id, manifest)
}
