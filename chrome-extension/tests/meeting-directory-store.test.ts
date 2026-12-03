import test from "node:test"
import assert from "node:assert/strict"
import { meetingDirectoryStore } from "../src/sidepanel/voice/meeting-directory-store"

test("directory store sends the video in order and does not keep a browser copy", async () => {
  const sent: any[] = []
  const store = meetingDirectoryStore(async message => {
    sent.push(message)
    if (message.type === "meeting.video.append") {
      return { type: "meeting.video.appended", offset: Number(message.offset) + atob(String(message.data)).length }
    }
    return { type: "meeting.video.opened" }
  }, "mtg_abc", "11111111-1111-4111-8111-111111111111")
  await store.save({ id: "row", started: 0, mime: "video/webm", chunks: 0, bytes: 0, elapsedMs: 0, state: "open", detail: "" })
  const next = await store.append({ id: "row", started: 0, mime: "video/webm", chunks: 0, bytes: 0, elapsedMs: 0, state: "open", detail: "" }, new Blob(["hello"]), 1000)
  assert.equal(next.bytes, 5)
  await store.save({ ...next, state: "complete", detail: "" })
  assert.deepEqual(sent.map(item => item.type), ["meeting.video.open", "meeting.video.append", "meeting.video.finish"])
  assert.equal(sent[1].offset, 0)
  assert.equal(atob(sent[1].data), "hello")
  assert.equal(sent[2].offset, 5)
  assert.equal(sent[2].partial, false)
})
