import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createMeeting, listMeetings, MAX_MEETINGS } from "../src/meeting/meeting-store"
import { notifyMeetingCapEvictions, openMeetingSession } from "../src/meeting/meeting-handlers"

test("cap eviction notice is a no-op without ids or a broadcast", () => {
  const seen: unknown[] = []
  notifyMeetingCapEvictions(data => seen.push(data), [])
  notifyMeetingCapEvictions(undefined, ["mtg_unused"])
  assert.deepEqual(seen, [])
})

test("creating past the meeting cap broadcasts each evicted id as meeting.deleted", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-mtg-cap-notice-"))
  try {
    const ids: string[] = []
    for (let i = 0; i < MAX_MEETINGS; i++) ids.push(createMeeting({ title: `cap-${i}`, dataDir }).id)
    const seen: { type?: string; id?: string; reason?: string }[] = []
    const created = openMeetingSession({ broadcast: data => seen.push(data as { type?: string; id?: string; reason?: string }) }, { title: "overflow", dataDir })
    assert.equal(seen.length, 2)
    assert.deepEqual(seen[1], { type: "meeting.list_changed", v: 1 })
    assert.equal(seen[0].type, "meeting.deleted")
    assert.equal(seen[0].reason, "cap")
    assert.ok(ids.includes(seen[0].id || ""), "the broadcast id is one the cap deleted")
    assert.notEqual(seen[0].id, created.id)
    assert.equal(listMeetings(dataDir).some(row => row.id === seen[0].id), false)
    assert.equal(listMeetings(dataDir).length, MAX_MEETINGS)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
