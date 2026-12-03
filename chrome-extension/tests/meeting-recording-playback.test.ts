import assert from "node:assert/strict"
import test from "node:test"
import { createRecordingReader, recordingResponse } from "../src/background/meeting-recording-playback"

const url = "https://example.test/meeting-recording?meeting=mtg_test&file=recording.wav&size=1000000"
test("meeting media serves a suffix and rejects unsatisfiable ranges before reading", async () => {
  const slices: number[][] = []
  const read = async (f: Record<string, any>) => {
    slices.push([f.offset, f.length])
    return { data: btoa("\x01".repeat(f.length)) }
  }
  const response = await recordingResponse(new Request(url, { headers: { Range: "bytes=-3" } }), read)
  assert.equal(response.status, 206)
  assert.equal(response.headers.get("Content-Range"), "bytes 999997-999999/1000000")
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 1, 1])
  for (const range of ["bytes=1000000-", "bytes=2-1", "bytes=0-1,4-5", "bytes=-0"]) {
    assert.equal((await recordingResponse(new Request(url, { headers: { Range: range } }), read)).status, 416)
  }
  assert.deepEqual(slices, [[999997, 0], [999997, 3]])
})

test("cancelling a meeting player releases its only pending bounded slice and consumes late replies privately", async () => {
  const sent: Record<string, any>[] = []
  const reader = createRecordingReader(frame => { sent.push(frame); return true })
  const read = reader.open()
  const response = recordingResponse(new Request(url), read)
  const metadata = sent[0]
  assert.equal(metadata.length, 0)
  reader.receive({ ...metadata, type: "meeting.recordings.read_result", data: "" })
  const body = (await response).body!
  assert.equal(sent.length, 2)
  assert.equal(sent[1].length, 256 * 1024)
  await body.cancel()
  assert.equal(reader.receive({ ...sent[1], type: "meeting.recordings.read_result", data: "late" }), true)
  assert.equal(sent.length, 2)

  const next = recordingResponse(new Request(url), read)
  reader.disconnect()
  assert.equal((await next).status, 404)
  assert.equal(reader.receive({ ...sent[2], type: "meeting.recordings.read_result", data: "" }), true)
  assert.equal((await recordingResponse(new Request(url), read)).status, 404)
  assert.equal(sent.length, 3)
})
