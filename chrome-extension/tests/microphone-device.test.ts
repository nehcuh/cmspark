import test from "node:test"
import assert from "node:assert/strict"
import { MICROPHONE_DEVICE_KEY, classifyMicrophoneOpenError, microphoneSelection, openMicrophone } from "../src/sidepanel/voice/microphone-device"

test("macOS dictation follows the system input until the user chooses Chrome or a physical microphone", async () => {
  const originalChrome = (globalThis as any).chrome
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")!
  let selection: string | undefined
  let phoneConnected = true
  const opened: Array<string | undefined> = []
  ;(globalThis as any).chrome = { storage: { local: { get: async () =>
    selection === undefined ? {} : { [MICROPHONE_DEVICE_KEY]: selection } } } }
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    platform: "MacIntel",
    mediaDevices: { async getUserMedia({ audio }: { audio: MediaTrackConstraints }) {
      const device = (audio.deviceId as { exact?: string } | undefined)?.exact
      opened.push(device)
      if (device === "iphone" && !phoneConnected) throw new Error("OverconstrainedError")
      return { getTracks: () => [] }
    } },
  } })
  try {
    await openMicrophone()
    selection = ""
    await openMicrophone()
    selection = "iphone"
    await openMicrophone()
    phoneConnected = false
    const disconnected = await openMicrophone().then(() => null, (error: Error) => error.message)
    assert.equal(disconnected, "OverconstrainedError")
    selection = "default"
    await openMicrophone()
    assert.deepEqual(opened, ["default", undefined, "iphone", "iphone", "default"])
  } finally {
    ;(globalThis as any).chrome = originalChrome
    Object.defineProperty(globalThis, "navigator", originalNavigator)
  }
})

test("a disappeared device id is not reported as occupied or unauthorized", () => {
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "OverconstrainedError")), "microphone-missing")
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "NotFoundError")), "microphone-missing")
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "NotReadableError")), "microphone-busy")
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "TrackStartError")), "microphone-busy")
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "NotAllowedError")), "not-allowed")
  assert.equal(classifyMicrophoneOpenError(new DOMException("", "PermissionDeniedError")), "not-allowed")
  assert.equal(classifyMicrophoneOpenError(Object.assign(new Error("stopped"), { code: "aborted" })), "aborted")
  assert.equal(
    classifyMicrophoneOpenError(Object.assign(new Error("getUserMedia unavailable"), { code: "audio-capture" })),
    "audio-capture",
  )
  // The saved-id unit double throws Error, whose name is Error. Only the DOM name selects the device.
  assert.equal(classifyMicrophoneOpenError(new Error("OverconstrainedError")), "audio-capture")
})

test("an unset microphone on Windows and Linux retains Chrome's default", () => {
  for (const platform of ["Win32", "Linux x86_64"]) {
    assert.equal(microphoneSelection(undefined, platform), "")
    assert.equal(microphoneSelection("headset", platform), "headset")
  }
})
