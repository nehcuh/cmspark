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

  static func main() throws {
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
    for action in ["reveal", "save"] {
      let files = miniMeetingMessageKeys(name: "meetingFiles", action: action)!
      precondition(files.required == base.union(["ext"]))
      precondition(files.allowed == files.required)
    }
    precondition(miniMeetingMessageKeys(name: "meetingVideo", action: "unknown") == nil)
    precondition(miniMeetingMessageKeys(name: "other", action: "choose") == nil)
    print("PASS Mini meeting source preference, filter style and strict message keys")

    let files = FileManager.default
    let folder = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? files.removeItem(at: folder) }
    let source = folder.appendingPathComponent("recording.mp4"), saved = folder.appendingPathComponent("export.mp4")
    let sample = Data("original recording".utf8)
    try sample.write(to: source)
    try miniMeetingSaveCopy(from: source, to: saved)
    precondition((try? Data(contentsOf: saved)) == sample)
    try Data("old export".utf8).write(to: saved)
    try miniMeetingSaveCopy(from: source, to: saved)
    try miniMeetingSaveCopy(from: source, to: source)
    precondition((try? Data(contentsOf: source)) == sample && (try? Data(contentsOf: saved)) == sample)
    do {
      try miniMeetingSaveCopy(from: folder.appendingPathComponent("missing.mp4"), to: saved)
      preconditionFailure("missing input must fail")
    } catch {
      precondition((try? Data(contentsOf: saved)) == sample)
    }
    print("PASS Mini exports the existing MP4 and preserves both files on failure")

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

      // Delegate and stopCapture completion never arrive: the watchdog replies, but the
      // owned capture must remain retryable until the system confirms that it stopped.
      let hung = MiniMeetingVideo()
      let controlled = MiniMeetingControlledStop()
      let hungFolder = folder.appendingPathComponent("hung", isDirectory: true)
      try files.createDirectory(at: hungFolder, withIntermediateDirectories: false)
      let hiddenMovie = hungFolder.appendingPathComponent(".cap-hung.mp4")
      let syntheticMovie = Data("synthetic unfinished movie".utf8)
      try syntheticMovie.write(to: hiddenMovie)
      var hungReplies = 0
      let hungStarted = Date()
      hung.testingBeginStop(capture: "cap-hung", standIn: controlled, directory: hungFolder) { value, error in
        hungReplies += 1
        precondition(value == nil && (error as? String)?.contains("视频停止超时") == true)
      }
      precondition(hung.capture == "cap-hung", "capture stays until stop finishes")
      precondition(controlled.calls == 1, "the normal stop acquires exactly one stop call")
      precondition(pumpUntil({ hungReplies == 1 }, timeout: 2.6), "missing delegate must still reply")
      let elapsed = Date().timeIntervalSince(hungStarted)
      precondition(elapsed >= 1.5 && elapsed < 2.6, "watchdog reply was \(elapsed)s, want ~1.8s")
      precondition(hung.capture == "cap-hung", "a timeout must not forget a capture that may still run")
      precondition((try? Data(contentsOf: hiddenMovie)) == syntheticMovie,
                   "a timeout must not delete a movie whose writer may still run")

      var retryReplies = 0
      hung.stop { value, error in
        retryReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      precondition(controlled.calls == 2, "repeating stop must retry the unfinished system stop")
      controlled.complete(nil, at: 0)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(retryReplies == 0 && hung.capture == "cap-hung",
                   "a late callback from the timed-out attempt cannot finish its retry")
      controlled.complete(nil, at: 1)
      precondition(pumpUntil({ retryReplies == 1 }, timeout: 1), "confirmed retry must reply")
      precondition(hung.capture == nil, "confirmed stop releases the capture")
      precondition(!files.fileExists(atPath: hiddenMovie.path))
      precondition((try? Data(contentsOf: hungFolder.appendingPathComponent("cap-hung.mp4"))) == syntheticMovie,
                   "only a confirmed stop publishes the completed movie")
      hung.testingFinish(nil)
      precondition(hungReplies == 1 && retryReplies == 1, "late callbacks must not double-reply")

      let restarted = MiniMeetingControlledStop()
      var restartReplies = 0
      hung.testingBeginStop(capture: "cap-restarted", standIn: restarted) { value, error in
        restartReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      precondition(restarted.calls == 1, "a new capture can start after confirmed cleanup")
      restarted.complete(nil)
      precondition(pumpUntil({ restartReplies == 1 }, timeout: 1), "new capture stop must finish")
      precondition(hung.capture == nil)

      let failedStop = MiniMeetingControlledStop()
      var failedReplies = 0
      hung.testingBeginStop(capture: "cap-stop-error", standIn: failedStop) { value, error in
        failedReplies += 1
        precondition(value == nil && (error as? String)?.contains("视频停止未确认") == true)
      }
      failedStop.complete(CocoaError(.fileWriteUnknown))
      precondition(pumpUntil({ failedReplies == 1 }, timeout: 1))
      precondition(hung.capture == "cap-stop-error", "a stop error cannot release a live capture")
      var failedRetryReplies = 0
      hung.stop { value, error in
        failedRetryReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      precondition(failedStop.calls == 2)
      failedStop.complete(nil, at: 1)
      precondition(pumpUntil({ failedRetryReplies == 1 }, timeout: 1))
      precondition(hung.capture == nil)

      let failedWriter = MiniMeetingControlledStop()
      let failedFolder = folder.appendingPathComponent("failed-writer", isDirectory: true)
      try files.createDirectory(at: failedFolder, withIntermediateDirectories: false)
      let failedHidden = failedFolder.appendingPathComponent(".cap-writer-error.mp4")
      try syntheticMovie.write(to: failedHidden)
      var writerReplies = 0
      hung.testingBeginStop(capture: "cap-writer-error", standIn: failedWriter, directory: failedFolder,
                            recordingFailure: "synthetic writer failure") { value, error in
        writerReplies += 1
        precondition(value == nil && (error as? String)?.contains("视频停止未确认") == true)
      }
      failedWriter.complete(CocoaError(.fileWriteUnknown), at: 0)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-writer-error" && files.fileExists(atPath: failedHidden.path),
                   "writer failure still needs a confirmed stream stop")
      hung.stop { value, error in
        writerReplies += 1
        precondition(value == nil && (error as? String)?.contains("视频保存失败：synthetic writer failure") == true)
      }
      precondition(failedWriter.calls == 2)
      failedWriter.complete(nil, at: 1)
      precondition(pumpUntil({ writerReplies == 2 }, timeout: 1))
      precondition(hung.capture == nil && !files.fileExists(atPath: failedHidden.path),
                   "a failed movie is discarded only after the stream stops")
      precondition(!files.fileExists(atPath: failedFolder.appendingPathComponent("cap-writer-error.mp4").path))
      print("PASS Mini meeting video stop watchdog keeps ownership, retries and restarts after confirmation")
    }
  }
}

@available(macOS 15, *)
final class MiniMeetingControlledStop: MiniMeetingStopCapture {
  private(set) var calls = 0
  private var completions = [(Error?) -> Void]()

  func stopCapture(completionHandler: @escaping (Error?) -> Void) {
    calls += 1
    completions.append(completionHandler)
  }

  func complete(_ error: Error?, at index: Int? = nil) {
    let selected = index ?? completions.count - 1
    precondition(completions.indices.contains(selected))
    completions[selected](error)
  }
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
