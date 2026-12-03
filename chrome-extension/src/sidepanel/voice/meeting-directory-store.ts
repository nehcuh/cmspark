import type { ScreenRecording } from "./workbench-recording-store"

type Request = (message: Record<string, unknown>, timeoutMs?: number) => Promise<any>
const block = 1024 * 1024

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** Writes the meeting WebM into the companion meeting directory. Nothing stays only in the browser. */
export function meetingDirectoryStore(request: Request, meetingId: string, captureId: string) {
  let bytes = 0
  async function send(message: Record<string, unknown>) {
    const reply = await request({ ...message, id: meetingId, capture_id: captureId }, 20_000)
    if (reply?.type === "meeting.error" || reply?.type === "error") throw new Error(reply.error || reply.code || "视频写入失败")
    return reply
  }
  return {
    async save(row: ScreenRecording): Promise<undefined> {
      if (row.state === "open") { bytes = 0; await send({ type: "meeting.video.open" }); return undefined }
      await send({ type: "meeting.video.finish", offset: bytes, elapsed_ms: row.elapsedMs, partial: row.state !== "complete" })
      return undefined
    },
    async append(row: ScreenRecording, blob: Blob, elapsedMs: number) {
      const data = new Uint8Array(await blob.arrayBuffer())
      for (let pos = 0; pos < data.length; pos += block) {
        const slice = data.subarray(pos, pos + block)
        await send({ type: "meeting.video.append", offset: bytes, data: bytesToBase64(slice) })
        bytes += slice.length
      }
      return { ...row, bytes, chunks: row.chunks + 1, elapsedMs }
    },
    async remove(_id?: string) { await send({ type: "meeting.video.discard" }).catch(() => undefined) },
  }
}
