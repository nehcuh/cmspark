import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import { randomUUID } from "node:crypto"
import { DATA_DIR } from "../src/config"
import { beginMeetingCapture, createMeeting, deleteMeeting, loadMeeting } from "../src/meeting/meeting-store"
import { recordingDirectory } from "../src/meeting/meeting-recordings"
import { acceptMeetingVideo } from "../src/summoner/meeting-video-upload"

test("extension video upload writes the bytes into the meeting directory", () => {
  const meeting = createMeeting({ title: "桌面会议" })
  const capture = randomUUID()
  try {
    assert.ok(beginMeetingCapture(meeting.id, capture, 0))
    const open = acceptMeetingVideo({ type: "meeting.video.open", id: meeting.id, capture_id: capture }, loadMeeting)
    assert.equal(open.type, "meeting.video.opened")
    const payload = Buffer.from("webm-bytes")
    const appended = acceptMeetingVideo({
      type: "meeting.video.append", id: meeting.id, capture_id: capture, offset: 0, data: payload.toString("base64"),
    }, loadMeeting)
    assert.equal("offset" in appended && appended.offset, payload.length)
    const done = acceptMeetingVideo({
      type: "meeting.video.finish", id: meeting.id, capture_id: capture, offset: payload.length, elapsed_ms: 3000,
    }, loadMeeting)
    assert.equal(done.type, "meeting.video.finished")
    const saved = path.join(recordingDirectory(meeting.id, DATA_DIR), `${capture}.webm`)
    assert.equal(fs.readFileSync(saved).toString(), "webm-bytes")
    const stranger = acceptMeetingVideo({ type: "meeting.video.open", id: meeting.id, capture_id: randomUUID() }, loadMeeting)
    assert.equal("code" in stranger && stranger.code, "stale_capture")
  } finally { deleteMeeting(meeting.id) }
})
