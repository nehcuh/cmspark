"use strict"

// One inference owns one WASM instance. This thread receives a private copy of
// the PCM and exits after the last word. Only the bundled runtime is executable.
const { parentPort, workerData } = require("node:worker_threads")
const { closeSync, openSync, fstatSync, readSync, constants } = require("node:fs")
const { join, basename } = require("node:path")
const { createHash } = require("node:crypto")
const { gunzipSync } = require("node:zlib")

function verified(dir, pin, ceiling) {
  if (!pin || !pin.size || pin.size > ceiling || basename(pin.name) !== pin.name) throw Error()
  const fd = openSync(join(dir, pin.name), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size !== pin.size) throw Error()
    const bytes = Buffer.alloc(pin.size)
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!count) throw Error()
      offset += count
    }
    if (createHash("sha256").update(bytes).digest("hex") !== pin.sha256) throw Error()
    return bytes
  } finally {
    closeSync(fd)
  }
}

function recognize({ wasm, dir, files, lang, pcm }) {
  const runtime = new WebAssembly.Module(verified(__dirname, wasm, 2 ** 20))
  const x = new WebAssembly.Instance(runtime, { env: { now: () => performance.now() / 1000 } }).exports
  const alloc = bytes => {
    const ptr = x.tinyasr_alloc(bytes.length)
    if (!ptr) throw Error()
    Buffer.from(x.memory.buffer).set(bytes, ptr)
    return [ptr, bytes.length]
  }
  function model(file, ceiling) {
    return alloc(gunzipSync(verified(dir, file, ceiling), { maxOutputLength: ceiling }))
  }
  const asr = model(files.find(f => f.name.endsWith(".tzf.gz")), 64 * 2 ** 20)
  const vad = model(files.find(f => f.name === "silero_vad.onnx.gz"), 4 * 2 ** 20)
  const err = x.tinyasr_alloc(512)
  const models = x.tinyasr_load(...asr, ...vad, err, 512)
  x.tinyasr_dealloc(...asr)
  x.tinyasr_dealloc(...vad)
  if (!models) throw Error()
  const code = alloc(Buffer.from(lang + "\0"))
  const file = x.tinyasr_file_new(models, code[0], 1, err, 512)
  x.tinyasr_dealloc(...code)
  x.tinyasr_dealloc(err, 512)
  if (!file) throw Error()
  const chunk = 80_000
  const samples = x.tinyasr_alloc(chunk * 4)
  const input = Buffer.from(pcm)
  let text = ""
  function drain() {
    for (let ptr; (ptr = x.tinyasr_file_next(file));) {
      const memory = Buffer.from(x.memory.buffer)
      const end = memory.indexOf(0, ptr)
      if (end < ptr || end - ptr > 2 ** 20) throw Error()
      for (const word of JSON.parse(memory.toString("utf8", ptr, end))) {
        if (typeof word.text !== "string") throw Error()
        if (text && !word.join) text += " "
        text += word.text
      }
    }
  }
  try {
    for (let offset = 0; offset < input.length; offset += chunk * 2) {
      const count = Math.min(chunk, (input.length - offset) / 2)
      // A WASM call may grow and replace the underlying buffer.
      const floats = new Float32Array(x.memory.buffer, samples, count)
      for (let i = 0; i < count; ++i) floats[i] = input.readInt16LE(offset + i * 2) / 32768
      x.tinyasr_file_push(file, samples, count)
      drain()
    }
    x.tinyasr_file_finish(file)
    drain()
    return text.trim()
  } finally {
    x.tinyasr_dealloc(samples, chunk * 4)
    x.tinyasr_file_free(file)
    x.tinyasr_free(models)
  }
}

try {
  parentPort.postMessage({ text: recognize(workerData) })
} catch {
  // No file names, audio, tokens or native decoder errors across the boundary.
  parentPort.postMessage({ error: true })
}
