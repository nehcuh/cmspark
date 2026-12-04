import * as fs from "node:fs"
import * as path from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import type { IncomingMessage, ServerResponse } from "node:http"
import { finalizeWebmDuration } from "./webm-duration"
import { recordingDirectory } from "../meeting/meeting-recordings"
import { isCaptureId } from "../voice/meeting-pcm-contract"

type Owner = { meetingId: string; captureId: string }
type Video = Owner & { file: string; bytes: number }
const maxBlock = 2 * 1024 * 1024
export const MEETING_VIDEO_MAX_BYTES = 1024 * 1024 * 1024

export class MeetingVideoRejected extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

/** Local browser recording. Publish the final name only after the recorder has flushed its last blob. */
export class MeetingVideoUpload {
  private videos = new Map<string, Video>()
  private monitor?: ChildProcess
  constructor(private root?: string) {}

  private key(meeting: string, capture: string): string {
    return `${meeting}:${capture}`
  }

  stopMonitor() {
    this.monitor?.kill()
    this.monitor = undefined
  }

  close() {
    this.stopMonitor()
    for (const video of Array.from(this.videos.values())) {
      try { this.finish(video, true) }
      catch (error) {
        // Meeting deletion can race with the last page closing.
        this.videos.delete(this.key(video.meetingId, video.captureId))
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[Mini] 未能完成本地视频文件")
      }
    }
  }

  /** One active capture per meeting; different meetings/windows stay isolated. */
  begin(meeting: string, capture: string) {
    if (!isCaptureId(capture)) throw new MeetingVideoRejected("无效的会议录制", 400)
    const k = this.key(meeting, capture)
    if (this.videos.has(k)) throw new MeetingVideoRejected("视频已开始写入", 409)
    for (const existing of Array.from(this.videos.values())) {
      if (existing.meetingId === meeting) this.finish(existing, true)
    }
    const directory = recordingDirectory(meeting, this.root)
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = path.join(directory, "." + capture + ".webm")
    fs.closeSync(fs.openSync(file, "wx", 0o600))
    this.videos.set(k, { meetingId: meeting, captureId: capture, file, bytes: 0 })
  }

  append(meeting: string, capture: string, offset: number, data: Buffer) {
    const video = this.owned(meeting, capture)
    if (data.length > maxBlock) throw new MeetingVideoRejected("视频分块太大", 413)
    if (!data.length || video.bytes !== offset) throw new MeetingVideoRejected("视频分块顺序已变更", 409)
    if (video.bytes + data.length > MEETING_VIDEO_MAX_BYTES) throw new MeetingVideoRejected("会议视频超过 1GB", 413)
    fs.appendFileSync(video.file, data)
    video.bytes += data.length
  }

  complete(meeting: string, capture: string, offset: number, elapsedMs: number, partial: boolean) {
    const video = this.owned(meeting, capture)
    if (!partial && video.bytes !== offset) throw new MeetingVideoRejected("视频长度尚未确认", 409)
    if (!partial && video.bytes) finalizeWebmDuration(video.file, video.bytes, elapsedMs)
    this.finish(video, partial)
  }

  drop(meeting: string, capture: string) {
    this.finish(this.owned(meeting, capture), true)
  }

  private owned(meeting: string, capture: string): Video {
    const video = this.videos.get(this.key(meeting, capture))
    if (!video) {
      throw new MeetingVideoRejected("视频写入会话已结束", 409)
    }
    return video
  }

  private finish(video: Video, partial: boolean) {
    if (video.bytes) fs.renameSync(video.file, path.join(path.dirname(video.file),
      video.captureId + (partial ? ".partial.webm" : ".webm")))
    else fs.rmSync(video.file, { force: true })
    this.videos.delete(this.key(video.meetingId, video.captureId))
  }

  async handle(req: IncomingMessage, res: ServerResponse, query: Map<string, string>, owner: Owner | null) {
    const meeting = query.get("meeting"), capture = query.get("capture"), action = query.get("action")
    const reply = (code: number, body: object) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      res.end(JSON.stringify(body))
    }
    if (!meeting || !isCaptureId(capture)) { reply(400, { error: "无效的会议录制" }); return }
    try {
      if (action === "open" || action === "monitor") {
        if (owner?.meetingId !== meeting || owner.captureId !== capture) { reply(409, { error: "会议录制已结束" }); return }
        if (action === "monitor") {
          if (process.platform !== "linux" || this.monitor) { reply(409, { error: "系统声音不可用或正被录制" }); return }
          // PulseAudio's default output monitor also works with PipeWire's Pulse server.
          const child = spawn("/usr/bin/parec", ["--raw", "--device=@DEFAULT_MONITOR@", "--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=60"], { stdio: ["ignore", "pipe", "ignore"] })
          this.monitor = child
          const failed = () => {
            if (!res.headersSent) reply(503, { error: "无法读取电脑声音，请检查声音输出和 pulseaudio-utils，或改为共享带声音的浏览器标签页" })
            else res.end()
          }
          res.on("close", () => { child.kill(); if (this.monitor === child) this.monitor = undefined })
          child.on("error", failed)
          child.on("close", () => { if (!res.writableEnded) failed() })
          child.stdout.once("readable", () => {
            if (res.destroyed || res.headersSent || !child.stdout.readableLength) return
            res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" })
            child.stdout.pipe(res)
          })
          return
        }
        this.begin(meeting, capture!)
      } else if (action === "append") {
        const chunks: Buffer[] = []
        let length = 0
        for await (const chunk of req) {
          length += chunk.length
          if (length > maxBlock) { reply(413, { error: "视频分块太大" }); return }
          chunks.push(chunk)
        }
        this.append(meeting, capture!, Number(query.get("offset")), Buffer.concat(chunks, length))
      } else if (action === "finish" || action === "partial") {
        this.complete(meeting, capture!, Number(query.get("offset")), Number(query.get("elapsed_ms")), action === "partial")
      } else if (action === "discard") this.drop(meeting, capture!)
      else { reply(400, { error: "无效的视频操作" }); return }
      reply(200, { ok: true })
    } catch (error) {
      if (error instanceof MeetingVideoRejected) { reply(error.status, { error: error.message }); return }
      reply(500, { error: "无法保存视频，请检查磁盘空间和会议目录" })
    }
  }
}

export const meetingVideoUpload = new MeetingVideoUpload()

export function meetingOwnsCapture(meeting: { capture_ids?: string[]; capture_summary?: { last_capture_id?: string } } | null, capture: string): boolean {
  if (!meeting) return false
  return (meeting.capture_ids ?? []).includes(capture) || meeting.capture_summary?.last_capture_id === capture
}

/** Extension workbench upload. The capture id must already belong to the meeting. */
export function acceptMeetingVideo(msg: { type?: string; id?: string; meeting_id?: string; capture_id?: string; offset?: number; elapsed_ms?: number; partial?: boolean; data?: string }, load: (id: string) => { capture_ids?: string[]; capture_summary?: { last_capture_id?: string } } | null) {
  const id = typeof msg.id === "string" && msg.id ? msg.id : typeof msg.meeting_id === "string" ? msg.meeting_id : ""
  const capture = typeof msg.capture_id === "string" ? msg.capture_id : ""
  const fail = (code: string, message: string) => ({ type: "meeting.error", v: 1, code, message, error: message, id })
  if (!meetingOwnsCapture(load(id), capture)) return fail("stale_capture", "这场会议没有这次录制")
  try {
    if (msg.type === "meeting.video.open") {
      meetingVideoUpload.begin(id, capture)
      return { type: "meeting.video.opened", v: 1, id, capture_id: capture }
    }
    if (msg.type === "meeting.video.append") {
      const data = Buffer.from(msg.data || "", "base64")
      meetingVideoUpload.append(id, capture, Number(msg.offset), data)
      return { type: "meeting.video.appended", v: 1, id, capture_id: capture, offset: Number(msg.offset) + data.length }
    }
    if (msg.type === "meeting.video.finish") {
      meetingVideoUpload.complete(id, capture, Number(msg.offset), Number(msg.elapsed_ms), msg.partial === true)
      return { type: "meeting.video.finished", v: 1, id, capture_id: capture, partial: msg.partial === true }
    }
    if (msg.type === "meeting.video.discard") {
      meetingVideoUpload.drop(id, capture)
      return { type: "meeting.video.discarded", v: 1, id, capture_id: capture }
    }
    return fail("invalid_video", "无效的视频操作")
  } catch (error) {
    if (error instanceof MeetingVideoRejected) return fail(error.status === 413 ? "video_too_large" : "video_sequence", error.message)
    return fail("save_failed", "无法保存视频，请检查磁盘空间和会议目录")
  }
}
