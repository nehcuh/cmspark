/**
 * Path B — wrap raw pcm_s16le as minimal WAV for whisper-cli (-f expects container).
 */

/** Build a minimal WAV (PCM s16le) container around raw PCM. */
export function writePcmWavHeader(header: Buffer, dataSize: number, sampleRate = 16_000, channels = 1): void {
  header.write("RIFF", 0); header.writeUInt32LE(36 + dataSize, 4); header.write("WAVE", 8)
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22); header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(dataSize, 40)
}

export function wrapPcmS16leAsWav(
  pcm: Buffer,
  sampleRate = 16_000,
  channels = 1,
): Buffer {
  const dataSize = pcm.length
  const header = Buffer.alloc(44)
  header.write("RIFF", 0)
  header.writeUInt32LE(36 + dataSize, 4)
  header.write("WAVE", 8)
  header.write("fmt ", 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write("data", 36)
  header.writeUInt32LE(dataSize, 40)
  return Buffer.concat([header, pcm])
}

/** Ensure whisper-cli gets a WAV file body (raw pcm_s16le is wrapped). */
export function audioBodyForWhisper(
  audio: Buffer,
  format: "pcm_s16le" | "wav",
): { body: Buffer; fileName: "audio.wav" } {
  if (format === "wav") {
    return { body: audio, fileName: "audio.wav" }
  }
  return { body: wrapPcmS16leAsWav(audio), fileName: "audio.wav" }
}

/** Return only mono 16 kHz PCM16 samples. Walk RIFF chunks including metadata
 * and word padding. Never treat an unsupported WAV as raw audio. */
export function pcmSamples(audio: Buffer, format: "pcm_s16le" | "wav"): Buffer | undefined {
  if (format === "pcm_s16le") return audio.length && !(audio.length % 2) ? audio : undefined
  if (audio.length < 44 || audio.toString("latin1", 0, 4) !== "RIFF" ||
      audio.readUInt32LE(4) + 8 !== audio.length || audio.toString("latin1", 8, 12) !== "WAVE") return
  let knownFormat = false
  let samples: Buffer | undefined
  for (let pos = 12; pos < audio.length;) {
    if (audio.length - pos < 8) return
    const name = audio.toString("latin1", pos, pos + 4)
    const size = audio.readUInt32LE(pos + 4)
    pos += 8
    if (pos + size + (size & 1) > audio.length) return
    if (name === "fmt ") {
      if (knownFormat || size < 16 || audio.readUInt16LE(pos) !== 1 || audio.readUInt16LE(pos + 2) !== 1 ||
          audio.readUInt32LE(pos + 4) !== 16_000 || audio.readUInt32LE(pos + 8) !== 32_000 ||
          audio.readUInt16LE(pos + 12) !== 2 || audio.readUInt16LE(pos + 14) !== 16) return
      knownFormat = true
    } else if (name === "data") {
      if (samples || !knownFormat || !size || size % 2) return
      samples = audio.subarray(pos, pos + size)
    }
    pos += size + (size & 1)
  }
  return samples
}
