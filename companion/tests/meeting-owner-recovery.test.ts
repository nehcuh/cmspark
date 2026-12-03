import "./meeting-test-data-dir"
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { beginMeetingCapture, checkpointMeetingCapture, createMeeting, loadMeeting, reconcileStaleRecordings, saveMeeting } from "../src/meeting/meeting-store"

test("a foreground grant query leaves an ongoing capture for its server", t => {
  const profile = mkdtempSync(path.join(tmpdir(), "cmspark-meeting-owner-"))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const { id } = createMeeting({ dataDir: profile })
  const capture = beginMeetingCapture(id, "capture-owned", 0, profile, "local")
  assert.equal(capture?.status, "recording")
  const query = spawnSync(process.execPath, [require.resolve("../src/index"), "outbound-grant", "list"], {
    env: { ...process.env, CMSPARK_DATA_DIR: profile }, encoding: "utf8", timeout: 30_000, windowsHide: true,
  })
  assert.equal(query.error, undefined)
  assert.equal(query.status, 0, query.stderr)
  assert.deepEqual(loadMeeting(id, profile)?.capture_summary, capture?.capture_summary)
  assert.equal(loadMeeting(id, profile)?.status, "recording")

  assert.deepEqual(reconcileStaleRecordings(profile).demoted, [id])
  assert.equal(loadMeeting(id, profile)?.capture_summary?.outcome, "interrupted")
  assert.equal(loadMeeting(id, profile)?.capture_summary?.reason, "network_unknown")
  assert.equal(loadMeeting(id, profile)?.capture_summary?.known_unprocessed_end, null)
  assert.deepEqual(reconcileStaleRecordings(profile).demoted, [])
})

test("reconcile keeps an existing stop reason and the known unprocessed end", t => {
  const profile = mkdtempSync(path.join(tmpdir(), "cmspark-meeting-reason-"))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const meeting = createMeeting({ dataDir: profile })
  const started = beginMeetingCapture(meeting.id, "capture-owned", 0, profile, "local")!
  const full = loadMeeting(meeting.id, profile)!
  full.capture_summary = { ...started.capture_summary!, server_received_end: 1280, known_unprocessed_end: 1280, reason: "user_stop" }
  saveMeeting(full, profile)
  assert.deepEqual(reconcileStaleRecordings(profile).demoted, [meeting.id])
  const saved = loadMeeting(meeting.id, profile)?.capture_summary
  assert.equal(saved?.reason, "user_stop")
  assert.equal(saved?.known_unprocessed_end, 1280)
  assert.equal(saved?.outcome, "interrupted")
  assert.notEqual(saved?.reason, "network_unknown")
})

test("saveMeeting writes transcript and original before meta, and minutes last", t => {
  const profile = mkdtempSync(path.join(tmpdir(), "cmspark-meeting-order-"))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const meeting = createMeeting({ dataDir: profile })
  meeting.transcript = [{ text: "已存", source: "stt" }]
  meeting.original_transcript = [{ text: "原稿", source: "stt" }]
  meeting.minutes = { raw_md: "纪要", generated_at: "2026-12-03T00:00:00.000Z" }
  const order: string[] = []
  const fsMutable = require("node:fs") as typeof import("node:fs")
  const rename = fsMutable.renameSync
  fsMutable.renameSync = ((from: string, to: string) => {
    order.push(path.basename(to))
    rename(from, to)
  }) as typeof fsMutable.renameSync
  try { saveMeeting(meeting, profile) }
  finally { fsMutable.renameSync = rename }
  const interesting = order.filter(name => ["transcript.json", "original-transcript.json", "meta.json", "minutes.json", "minutes.md"].includes(name))
  assert.deepEqual(interesting, ["transcript.json", "original-transcript.json", "meta.json", "minutes.json", "minutes.md"])
})

test("checkpoint keeps an existing stop reason and stores a later code separately", t => {
  const profile = mkdtempSync(path.join(tmpdir(), "cmspark-meeting-checkpoint-"))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const meeting = createMeeting({ dataDir: profile })
  const captureId = "capture-owned"
  const started = beginMeetingCapture(meeting.id, captureId, 0, profile, "local")!
  const base = {
    type: "meeting.capture.status" as const, v: 1 as const, queue_contract: 1 as const,
    meeting_id: meeting.id, capture_id: captureId, capture_epoch: started.capture_epoch!,
    phase: "draining" as const, input_open: false, server_received_end: 640, processed_end: 0, committed_end: 0,
    saved_text_segments: 0, resident_seconds: 0, sealed_segments: 0, inflight_segment: null,
    high_water: false, eta_seconds: null, stop_reason: "user_stop" as const,
    completion: { outcome: null, prefix_complete: false }, credits: [],
  }
  checkpointMeetingCapture(base, profile)
  assert.equal(loadMeeting(meeting.id, profile)?.capture_summary?.reason, "user_stop")
  checkpointMeetingCapture({ ...base, phase: "failed", code: "capture_flush_timeout", completion: { outcome: "limited", prefix_complete: true } }, profile)
  const saved = loadMeeting(meeting.id, profile)?.capture_summary
  assert.equal(saved?.reason, "user_stop")
  assert.equal(saved?.code, "capture_flush_timeout")
  assert.equal(saved?.known_unprocessed_end, 640)
})
