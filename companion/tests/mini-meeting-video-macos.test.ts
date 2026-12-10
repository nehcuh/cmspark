import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { promisify } from "node:util"

const run = promisify(execFile)

test("macOS Mini meeting source parser, picker modes and filter style contract", {
  skip: process.platform !== "darwin", timeout: 60_000,
}, async () => {
  const owned = await mkdtemp(path.join(os.tmpdir(), "cmspark-mini-meeting-source-"))
  try {
    const binary = path.join(owned, "meeting-source-test")
    await run("swiftc", ["src/tray/MiniMeetingVideo.swift", "tests/fixtures/mini-meeting-video-driver.swift",
      "-o", binary, "-framework", "AppKit", "-framework", "AVFoundation", "-framework", "WebKit", "-framework", "ScreenCaptureKit"],
    { timeout: 45_000 })
    const { stdout } = await run(binary, [], { timeout: 20_000 })
    assert.match(stdout, /PASS Mini meeting source preference, filter style and strict message keys/)
    assert.match(stdout, /PASS Mini exports the existing MP4 and preserves both files on failure/)
    assert.match(stdout, /PASS Mini meeting window recording projection, strict rejection and level restore/)
    assert.match(stdout, /PASS Mini meeting video stop keeps both confirmations, permanent errors and reopen ownership/)
    assert.match(stdout, /PASS Mini meeting video reports system stops, writer failures and fresh descriptors to the current page/)
  } finally {
    await rm(owned, { recursive: true, force: true })
  }
})
