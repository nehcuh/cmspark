import test from "node:test"
import assert from "node:assert/strict"
import { MICROPHONE_DEVICE_KEY, microphoneSelection, openMicrophone } from "../src/sidepanel/voice/microphone-device"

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

test("an unset microphone on Windows and Linux retains Chrome's default", () => {
  for (const platform of ["Win32", "Linux x86_64"]) {
    assert.equal(microphoneSelection(undefined, platform), "")
    assert.equal(microphoneSelection("headset", platform), "headset")
  }
})
