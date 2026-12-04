import test from "node:test"
import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { randomUUID } from "node:crypto"
import { MeetingVideoUpload, acceptMeetingVideo } from "../src/summoner/meeting-video-upload"
import { listMeetingRecordings, recordingDirectory } from "../src/meeting/meeting-recordings"
import { createMeeting } from "../src/meeting/meeting-store"
import { resolveMeetingId } from "../src/meeting/meeting-paths"

function repoPath(...parts: string[]): string {
  const cwd = process.cwd()
  const direct = path.join(cwd, ...parts)
  if (fs.existsSync(direct)) return direct
  return path.join(cwd, "..", ...parts)
}

test("G-021: MeetingVideoUpload isolates concurrent uploads across different meetings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cmspark-074-"))
  try {
    const m1 = createMeeting({ title: "会议一", dataDir: root })
    const m2 = createMeeting({ title: "会议二", dataDir: root })
    const cap1 = randomUUID()
    const cap2 = randomUUID()
    const upload = new MeetingVideoUpload(root)

    const part1a = "meeting-one-a-".repeat(12)
    const part1b = "meeting-one-b-".repeat(12)
    const part2 = "meeting-two-x-".repeat(12)

    upload.begin(m1.id, cap1)
    upload.append(m1.id, cap1, 0, Buffer.from(part1a))

    // Starting upload for meeting 2 must NOT truncate or finish meeting 1!
    upload.begin(m2.id, cap2)
    upload.append(m2.id, cap2, 0, Buffer.from(part2))
    upload.append(m1.id, cap1, part1a.length, Buffer.from(part1b))

    upload.complete(m1.id, cap1, part1a.length + part1b.length, 1000, false)
    upload.complete(m2.id, cap2, part2.length, 1000, false)

    assert.equal(listMeetingRecordings(m1.id, root)[0].name, `${cap1}.webm`)
    assert.equal(listMeetingRecordings(m2.id, root)[0].name, `${cap2}.webm`)
    assert.equal(fs.readFileSync(path.join(recordingDirectory(m1.id, root), `${cap1}.webm`), "utf8"), part1a + part1b)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("G-021: acceptMeetingVideo returns both message and error fields on failure", () => {
  const res = acceptMeetingVideo(
    { type: "meeting.video.open", id: "mtg_missing123", capture_id: randomUUID() },
    () => null,
  )
  assert.equal(res.type, "meeting.error")
  assert.equal((res as any).message, "这场会议没有这次录制")
  assert.equal((res as any).error, "这场会议没有这次录制")
})

test("Batch 074: resolveMeetingId single authoritative implementation ignores tray ids", () => {
  assert.equal(resolveMeetingId({ id: "tray-12", meeting_id: "mtg_valid_1234" }), "mtg_valid_1234")
  assert.equal(resolveMeetingId({ id: "tray-12" }), "")
  assert.equal(resolveMeetingId({ id: "../escape" }), "")
})

function validateBatch074Architecture(
  workflowSrc: string,
  knowledgeExportSrc: string,
  visualReviewSrc: string,
  runtimeChannelSrc: string,
  panelContinuousSrc: string,
): string[] {
  const errs: string[] = []
  const releaseIdx = workflowSrc.indexOf("async function releaseServerRecording")
  const releaseBlock = releaseIdx >= 0 ? workflowSrc.slice(releaseIdx, releaseIdx + 360) : ""
  if (!releaseBlock.includes("/api/stt/abort") || !releaseBlock.includes("queue_contract:1")) {
    errs.push("G-020: releaseServerRecording must send /api/stt/abort with queue_contract:1 before /api/meeting/end")
  }
  if (/function resolveExportMeetingId/.test(knowledgeExportSrc)) {
    errs.push("Duplicate resolveExportMeetingId must not exist; import resolveMeetingId from meeting-paths")
  }
  if (/export function MinutesWithFrameLinks/.test(visualReviewSrc)) {
    errs.push("Dead export MinutesWithFrameLinks must stay deleted")
  }
  if (!runtimeChannelSrc.includes("disconnectGraceMs") || !panelContinuousSrc.includes("disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS")) {
    errs.push("G-019: continuous capture channel must honor MEETING_DISCONNECT_FINALIZE_MS grace")
  }
  return errs
}

test("Batch 074 Architecture Guard + Deletion Test negative checks", () => {
  const workflowSrc = fs.readFileSync(repoPath("companion/src/summoner/meeting-workflow.ts"), "utf8")
  const exportSrc = fs.readFileSync(repoPath("companion/src/meeting/meeting-knowledge-export.ts"), "utf8")
  const visualSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/components/MeetingVisualReview.tsx"), "utf8")
  const chanSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/voice/meeting-runtime-channel.ts"), "utf8")
  const contSrc = fs.readFileSync(repoPath("chrome-extension/src/sidepanel/voice/meeting-panel-continuous.ts"), "utf8")

  assert.deepEqual(validateBatch074Architecture(workflowSrc, exportSrc, visualSrc, chanSrc, contSrc), [])
  // Intentional violations must be rejected
  assert.ok(validateBatch074Architecture(workflowSrc.replaceAll("/api/stt/abort", "/api/noop"), exportSrc, visualSrc, chanSrc, contSrc).length > 0)
  assert.ok(validateBatch074Architecture(workflowSrc, exportSrc + "\nfunction resolveExportMeetingId(){}\n", visualSrc, chanSrc, contSrc).length > 0)
  assert.ok(validateBatch074Architecture(workflowSrc, exportSrc, visualSrc + "\nexport function MinutesWithFrameLinks(){}\n", chanSrc, contSrc).length > 0)
  assert.ok(validateBatch074Architecture(workflowSrc, exportSrc, visualSrc, chanSrc, contSrc.replace("disconnectGraceMs: MEETING_DISCONNECT_FINALIZE_MS", "")).length > 0)
})
