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

    if #available(macOS 15, *) {
      precondition(miniMeetingVideoStopTimeout == 1.8)
      // stopCapture success finishes without waiting for the recording delegate,
      // and a second finish (watchdog or didFinish) must not reply twice.
      let quick = MiniMeetingVideo()
      let success = MiniMeetingSuccessStop()
      var quickReplies = 0
      let quickStarted = Date()
      quick.testingBeginStop(capture: "cap-success", standIn: success) { value, error in
        quickReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      precondition(pumpUntil({ quickReplies == 1 }, timeout: 1), "stopCapture success must finish without the delegate")
      precondition(Date().timeIntervalSince(quickStarted) < 1, "success path must not wait for the watchdog")
      precondition(quick.capture == nil, "capture cleared after the stand-in stop resolves")
      quick.testingFinish(nil)
      _ = pumpUntil({ false }, timeout: 2.1)
      precondition(quickReplies == 1, "watchdog and didFinish must not double-reply")

      // Delegate and stopCapture completion never arrive: the 1.8s watchdog still replies.
      let hung = MiniMeetingVideo()
      let silent = MiniMeetingSilentStop()
      var hungReplies = 0
      let hungStarted = Date()
      hung.testingBeginStop(capture: "cap-hung", standIn: silent) { value, error in
        hungReplies += 1
        precondition(value == nil && (error as? String)?.contains("视频停止超时") == true)
      }
      precondition(hung.capture == "cap-hung", "capture stays until stop finishes")
      precondition(pumpUntil({ hungReplies == 1 }, timeout: 2.6), "missing delegate must still reply")
      let elapsed = Date().timeIntervalSince(hungStarted)
      precondition(elapsed >= 1.5 && elapsed < 2.6, "watchdog reply was \(elapsed)s, want ~1.8s")
      precondition(hung.capture == nil, "watchdog clears capture")
      hung.testingFinish(nil)
      precondition(hungReplies == 1, "a late finish must not reply again")
      print("PASS Mini meeting video stop watchdog replies without a recording delegate")
    }
  }
}

@available(macOS 15, *)
final class MiniMeetingSilentStop: MiniMeetingStopCapture {
  func stopCapture(completionHandler: @escaping (Error?) -> Void) {}
}

@available(macOS 15, *)
final class MiniMeetingSuccessStop: MiniMeetingStopCapture {
  func stopCapture(completionHandler: @escaping (Error?) -> Void) {
    completionHandler(nil)
  }
}

func pumpUntil(_ condition: @escaping () -> Bool, timeout: TimeInterval) -> Bool {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline {
    if condition() { return true }
    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
  }
  return condition()
}
