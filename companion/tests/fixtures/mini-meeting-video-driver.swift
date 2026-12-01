import AppKit
import ScreenCaptureKit

@main
enum MiniMeetingVideoContractTest {
  static func windowRecording(_ body: Any?, samePage: Bool = true, mainFrame: Bool = true,
                              scheme: String = "http", host: String = "127.0.0.1", port: Int = 23580,
                              path: String? = "/", expectedPort: Int? = 23580) -> Bool? {
    miniMeetingWindowRecording(body, samePage: samePage, mainFrame: mainFrame, scheme: scheme,
                               host: host, port: port, path: path, expectedPort: expectedPort)
  }

  static func main() {
    precondition(MiniMeetingVideoSource(rawValue: "monitor") == .monitor)
    precondition(MiniMeetingVideoSource(rawValue: "window") == .window)
    precondition(MiniMeetingVideoSource(rawValue: "browser") == nil)
    precondition(MiniMeetingVideoSource(rawValue: "application") == nil)
    precondition(miniMeetingRequestedSource(nil) == .monitor)
    precondition(miniMeetingRequestedSource("window") == .window)
    precondition(miniMeetingRequestedSource("browser") == nil)

    if #available(macOS 14, *) {
      precondition(MiniMeetingVideoSource.monitor.pickerModes == [.singleDisplay])
      precondition(MiniMeetingVideoSource.window.pickerModes == [.singleWindow])
      precondition(MiniMeetingVideoSource.monitor.contentStyle == .display)
      precondition(MiniMeetingVideoSource.window.contentStyle == .window)
      precondition(miniMeetingVideoSource(for: .display) == .monitor)
      precondition(miniMeetingVideoSource(for: .window) == .window)
      precondition(miniMeetingVideoSource(for: .application) == nil)
      precondition(miniMeetingVideoSource(for: .none) == nil)
    }

    let base: Set<String> = ["action", "meeting", "capture"]
    let choose = miniMeetingMessageKeys(name: "meetingVideo", action: "choose")!
    precondition(choose.required == base)
    precondition(choose.allowed == base.union(["source"]))
    precondition(base.isSubset(of: choose.allowed))
    precondition(!choose.required.contains("source"), "an omitted source takes the native monitor default")

    for action in ["start", "stop"] {
      let contract = miniMeetingMessageKeys(name: "meetingVideo", action: action)!
      precondition(contract.allowed == base && contract.required == base)
      precondition(!contract.allowed.contains("source"))
    }
    let reveal = miniMeetingMessageKeys(name: "meetingFiles", action: "reveal")!
    precondition(reveal.required == base.union(["ext"]))
    precondition(reveal.allowed == reveal.required)
    precondition(miniMeetingMessageKeys(name: "meetingVideo", action: "unknown") == nil)
    precondition(miniMeetingMessageKeys(name: "other", action: "choose") == nil)
    print("PASS Mini meeting source preference, filter style and strict message keys")

    // meetingWindow projection: exactly {action:"recording", on:Bool} from the loopback main frame.
    precondition(windowRecording(["action": "recording", "on": true]) == true)
    precondition(windowRecording(["action": "recording", "on": false]) == false)
    precondition(windowRecording(["action": "recording", "on": NSNumber(value: 1)]) == nil, "numeric 1 is not a boolean")
    precondition(windowRecording(["action": "recording", "on": NSNumber(value: 0)]) == nil, "numeric 0 is not a boolean")
    precondition(windowRecording(["action": "recording", "on": "true"]) == nil)
    precondition(windowRecording(["action": "recording"]) == nil)
    precondition(windowRecording(["on": true]) == nil)
    precondition(windowRecording(["action": "recording", "on": true, "meeting": "mtg_12345678"]) == nil, "no extra keys")
    precondition(windowRecording(["action": "choose", "on": true]) == nil)
    precondition(windowRecording(["action": "recording", "on": true], samePage: false) == nil)
    precondition(windowRecording(["action": "recording", "on": true], mainFrame: false) == nil)
    precondition(windowRecording(["action": "recording", "on": true], scheme: "https") == nil)
    precondition(windowRecording(["action": "recording", "on": true], host: "localhost") == nil)
    precondition(windowRecording(["action": "recording", "on": true], host: "192.168.1.2") == nil)
    precondition(windowRecording(["action": "recording", "on": true], port: 23581) == nil)
    precondition(windowRecording(["action": "recording", "on": true], path: "/other") == nil)
    precondition(windowRecording(["action": "recording", "on": true], path: nil) == nil)
    precondition(windowRecording(["action": "recording", "on": true], expectedPort: nil) == nil)
    precondition(windowRecording("recording") == nil)
    precondition(windowRecording(nil) == nil)
    precondition(miniMeetingWindowLevelForRecording(true) == .floating)
    precondition(miniMeetingWindowLevelForRecording(false) == .normal)

    // The handler applies valid projections and ignores invalid ones; close resets to normal.
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let projection = MiniMeetingWindowLevel()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 200),
                          styleMask: [.titled], backing: .buffered, defer: false)
    projection.window = window
    precondition(window.level == .normal)
    projection.project(true)
    precondition(window.level == .floating, "recording floats above the shared desktop")
    projection.project(nil)
    precondition(window.level == .floating, "rejected messages never change the level")
    projection.project(false)
    precondition(window.level == .normal, "stop/end restores the normal level")
    projection.project(true)
    projection.reset()
    precondition(window.level == .normal, "closing the window restores the normal level")
    window.close()
    print("PASS Mini meeting window recording projection, strict rejection and level restore")
  }
}
