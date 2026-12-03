import { test } from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import type { AddressInfo } from "node:net"
import { createMeeting, deleteMeeting } from "../src/meeting/meeting-store"
import { MeetingWaveFile, listMeetingRecordings, readRecordingSlice, recordingDirectory, RECORDING_READ_BYTES } from "../src/meeting/meeting-recordings"
import { MeetingPcmQueue } from "../src/voice/meeting-pcm-queue"
import { MeetingVideoUpload } from "../src/summoner/meeting-video-upload"
import { serveMeetingRecordings } from "../src/summoner/meeting-recording-http"
import { finalizeWebmDuration } from "../src/summoner/webm-duration"
import { handleMeetingMessage } from "../src/meeting/meeting-handlers"

test("disk playback is available only to the current paired extension panel", async t => {
  const { id } = createMeeting({})
  t.after(() => { deleteMeeting(id) })
  const name = randomUUID() + ".webm", dir = recordingDirectory(id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), Buffer.alloc(128, 42))
  const list = { type: "meeting.recordings.list", v: 1, meeting_id: id }
  const read = { ...list, type: "meeting.recordings.read", name, size: 128, offset: 125, length: 3 }
  const panel = { origin: "chrome-extension://paired", surface: "panel", isCurrentSession: () => true }
  for (const msg of [list, read]) {
    for (const ctx of [{ ...panel, surface: "tray" }, { ...panel, origin: "https://example.com" },
      { ...panel, isCurrentSession: () => false }]) {
      assert.equal((await handleMeetingMessage(msg, ctx)).type, "meeting.error")
    }
  }
  assert.deepEqual((await handleMeetingMessage(list, panel)).recordings.map((r: any) => r.name), [name])
  assert.equal((await handleMeetingMessage(read, panel)).data, Buffer.alloc(3, 42).toString("base64"))
})

test("finishing a streaming Chromium WebM adds duration in place without shifting its frames", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-duration-"))
  // EBML, Segment and Info from a Chromium tab capture with microphone and tab audio.
  const prefix = Buffer.from(
    "1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102" +
    "1853806701ffffffffffffff1549a966992ad7b1830f42404d80864368726f6d655741864368726f6d65",
    "hex")
  const file = path.join(root, "stream.webm")
  const fd = fs.openSync(file, "w+")
  t.after(() => {
    fs.closeSync(fd)
    fs.rmSync(root, { recursive: true, force: true })
  })
  const tailOffset = 2 * 1024 * 1024
  const tail = Buffer.from("last encoded frame")
  fs.writeSync(fd, prefix, 0, prefix.length, 0)
  fs.writeSync(fd, tail, 0, tail.length, tailOffset)
  const length = fs.fstatSync(fd).size
  const elapsedMs = 10_799_999
  finalizeWebmDuration(file, length, elapsedMs)
  assert.equal(fs.fstatSync(fd).size, length)
  const header = Buffer.alloc(prefix.length)
  assert.equal(fs.readSync(fd, header, 0, header.length, 0), header.length)
  const scale = prefix.indexOf(Buffer.from("2ad7b1830f4240", "hex"))
  assert.deepEqual(header.subarray(0, scale), prefix.subarray(0, scale))
  assert.deepEqual(header.subarray(scale, scale + 3), Buffer.from("448984", "hex"))
  assert.equal(header.readFloatBE(scale + 3), elapsedMs)
  assert.deepEqual(header.subarray(scale + 7), prefix.subarray(scale + 7))
  const frame = Buffer.alloc(tail.length)
  assert.equal(fs.readSync(fd, frame, 0, frame.length, tailOffset), tail.length)
  assert.deepEqual(frame, tail)
})

test("meeting history serves the exact ordered WAV prefix and only completed video files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-recording-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { id } = createMeeting({ dataDir: root })
  const capture = randomUUID(), wav = new MeetingWaveFile(id, capture, root)
  const queue = new MeetingPcmQueue(undefined, undefined, pcm => wav.append(pcm))
  const [a, b] = queue.reserve(), first = Buffer.alloc(a.max_frames * 2, 12), last = Buffer.from([34, 56])
  queue.append(b.credit_id, b.sample_offset, 1, last)
  assert.equal(listMeetingRecordings(id, root).length, 0)
  queue.append(a.credit_id, a.sample_offset, a.max_frames, first)
  queue.append(a.credit_id, a.sample_offset, a.max_frames, first)
  wav.close()
  const dir = recordingDirectory(id, root)
  fs.writeFileSync(path.join(dir, "." + capture + ".mp4"), Buffer.alloc(256))
  assert.deepEqual(listMeetingRecordings(id, root).map(f => f.name), [capture + ".wav"])
  const server = createServer((req, res) => serveMeetingRecordings(req, res, new Map(new URL(req.url!, "http://localhost").searchParams), root))
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/?meeting=" + id
  const url = base + "&file=" + capture + ".wav"
  const file = Buffer.from(await (await fetch(url)).arrayBuffer())
  assert.equal(file.readUInt32LE(40), first.length + last.length)
  assert.deepEqual(file.subarray(44), Buffer.concat([first, last]))
  const seek = await fetch(url, { headers: { Range: "bytes=-2" } })
  assert.equal(seek.status, 206)
  assert.deepEqual(Buffer.from(await seek.arrayBuffer()), last)
  const tail = { v: 1, meeting_id: id, name: capture + ".wav", size: file.length, offset: file.length - 2, length: 2 }
  assert.deepEqual(Buffer.from(readRecordingSlice(tail, root), "base64"), last)
  assert.equal(readRecordingSlice({ ...tail, offset: 0, length: 0 }, root), "")
  for (const refused of [
    { ...tail, offset: file.length - 1 }, { ...tail, size: file.length + 1 },
    { ...tail, name: "../meta.json" }, { ...tail, meeting_id: "../" + id },
    { ...tail, name: "." + capture + ".mp4" }, { ...tail, offset: 0, length: RECORDING_READ_BYTES + 1 },
  ]) assert.throws(() => readRecordingSlice(refused, root))
  const download = await fetch(url + "&download=1", { method: "HEAD" })
  assert.match(download.headers.get("content-disposition")!, /attachment/)
  assert.equal(download.headers.get("content-type"), "audio/wav")
  assert.equal((await fetch(url, { headers: { Range: "bytes=99999-" } })).status, 416)
  assert.equal((await fetch(base + "&file=../meta.json")).status, 404)
  assert.equal((await fetch(base + "&file=." + capture + ".mp4")).status, 404)
  fs.renameSync(path.join(dir, "." + capture + ".mp4"), path.join(dir, capture + ".mp4"))
  assert.equal((await fetch(base + "&file=" + capture + ".mp4", { method: "HEAD" })).headers.get("content-type"), "video/mp4")
  assert.equal(deleteMeeting(id, root), true)
  assert.throws(() => readRecordingSlice(tail, root))
  assert.equal((await fetch(url)).status, 404)
})

test("video blocks belong to their capture and interrupted files retain the acknowledged prefix", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mini-video-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { id } = createMeeting({ dataDir: root })
  const capture = randomUUID(), upload = new MeetingVideoUpload(root)
  const server = createServer((req, res) => {
    const params = new URL(req.url!, "http://localhost").searchParams
    void upload.handle(req, res, new Map(params), { meetingId: id, captureId: capture })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => server.close())
  const url = new URL("http://127.0.0.1:" + (server.address() as AddressInfo).port)
  async function post(action: string, offset = 0, body?: string, captureId = capture) {
    url.search = new URLSearchParams({ meeting: id, capture: captureId, action, offset: String(offset) }).toString()
    return (await fetch(url, { method: "POST", body })).status
  }
  assert.equal(await post("open", 0, undefined, randomUUID()), 409)
  assert.equal(await post("open"), 200)
  const first = "video data".repeat(16)
  assert.equal(await post("append", 0, first), 200)
  assert.equal(await post("append", 0, first), 409)
  assert.equal(await post("finish", 9), 409)
  assert.deepEqual(listMeetingRecordings(id, root), [])
  upload.close()
  assert.equal(await post("append", first.length, "late"), 409)
  const name = capture + ".partial.webm"
  assert.equal(listMeetingRecordings(id, root)[0].name, name)
  assert.equal(fs.readFileSync(path.join(recordingDirectory(id, root), name), "utf8"), first)
})
