import AppKit
import ScreenCaptureKit
import WebKit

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
      // The first attempt confirms after its deadline while the retry is still pending.
      // An unconfirmed capture is never released, so this is the same stream: it settles
      // the retry instead of being dropped.
      controlled.complete(nil, at: 0)
      precondition(pumpUntil({ retryReplies == 1 && hung.capture == nil }, timeout: 1),
                   "a late confirmation of the same capture finishes its retry")
      precondition(!files.fileExists(atPath: hiddenMovie.path))
      precondition((try? Data(contentsOf: hungFolder.appendingPathComponent("cap-hung.mp4"))) == syntheticMovie,
                   "only a confirmed stop publishes the completed movie")
      controlled.complete(nil, at: 1)
      _ = pumpUntil({ false }, timeout: 0.05)
      hung.testingFinish(nil)
      precondition(retryReplies == 1 && hungReplies == 1, "the retry's own confirmation and a duplicate finish must not reply again")
      precondition(hung.capture == nil && hung.stoppedReply(capture: "cap-hung") == nil, "a published movie leaves no failure behind")

      // A stream confirmation after its deadline is still the truth, but only for the
      // stream: a retry waiting for it must not publish before the movie confirms, and
      // an error from that retry says nothing about a stream that already stopped.
      let lateStop = MiniMeetingControlledStop(), lateWriter = SCRecordingOutput()
      let lateFolder = folder.appendingPathComponent("late-movie", isDirectory: true)
      try files.createDirectory(at: lateFolder, withIntermediateDirectories: false)
      try syntheticMovie.write(to: lateFolder.appendingPathComponent(".cap-late-movie.mp4"))
      let publishedLate = lateFolder.appendingPathComponent("cap-late-movie.mp4")
      var lateReplies = 0, lateReason = "", lateRetryReplies = 0
      hung.testingBeginStop(capture: "cap-late-movie", standIn: lateStop, directory: lateFolder,
                            output: lateWriter, waitsForMovie: true) { value, error in
        lateReplies += 1; lateReason = error ?? ""
      }
      precondition(pumpUntil({ lateReplies == 1 }, timeout: 2.6) && lateReason.contains("视频停止超时"),
                   "the watchdog reports the stream unconfirmed")
      hung.stop { value, error in
        lateRetryReplies += 1
        precondition(value as? Bool == true && error == nil, "the retry succeeds only once the movie confirms")
      }
      precondition(lateStop.calls == 2, "the page's retry requests the same capture")
      lateStop.complete(nil, at: 0)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-late-movie" && lateRetryReplies == 0 && !files.fileExists(atPath: publishedLate.path),
                   "a late stream confirmation publishes nothing while the movie is pending")
      lateStop.complete(CocoaError(.fileWriteUnknown), at: 1)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-late-movie" && lateRetryReplies == 0,
                   "an error for a stream that already confirmed is not an unconfirmed stop")
      hung.recordingOutputDidFinishRecording(lateWriter)
      precondition(pumpUntil({ lateRetryReplies == 1 && hung.capture == nil }, timeout: 1),
                   "the movie confirmation publishes after both stream receipts")
      precondition(lateReplies == 1 && (try? Data(contentsOf: publishedLate)) == syntheticMovie)

      // Only the attempt that owns a reply may report the stop unconfirmed. An error
      // from an attempt that already timed out, arriving during its retry, is ignored.
      let staleStop = MiniMeetingControlledStop()
      var staleReplies = 0, staleReason = "", staleRetryReplies = 0
      hung.testingBeginStop(capture: "cap-stale-error", standIn: staleStop) { value, error in
        staleReplies += 1; staleReason = error ?? ""
      }
      precondition(pumpUntil({ staleReplies == 1 }, timeout: 2.6) && staleReason.contains("视频停止超时"),
                   "the watchdog reports the stream unconfirmed")
      hung.stop { value, error in
        staleRetryReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      precondition(staleStop.calls == 2)
      staleStop.complete(CocoaError(.fileWriteUnknown), at: 0)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-stale-error" && staleReplies == 1 && staleRetryReplies == 0,
                   "a timed-out attempt cannot fail the retry it no longer owns")
      staleStop.complete(nil, at: 1)
      precondition(pumpUntil({ staleRetryReplies == 1 && hung.capture == nil }, timeout: 1), "the retry's own confirmation settles it")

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
        precondition((value as? [String: Any])?["stopped"] as? Bool == true)
        precondition((value as? [String: Any])?["error"] as? String == "视频保存失败：synthetic writer failure")
        precondition(error == nil)
      }
      precondition(failedWriter.calls == 2)
      failedWriter.complete(nil, at: 1)
      precondition(pumpUntil({ writerReplies == 2 }, timeout: 1))
      precondition(hung.capture == nil && !files.fileExists(atPath: failedHidden.path),
                   "a failed movie is discarded only after the stream stops")
      precondition(!files.fileExists(atPath: failedFolder.appendingPathComponent("cap-writer-error.mp4").path))
      precondition(hung.stoppedReply(capture: "cap-writer-error")?["error"] as? String == "视频保存失败：synthetic writer failure",
                   "a late stop for a discarded movie must not become a successful no-op")
      precondition(hung.pendingReport()?["error"] == "视频保存失败：synthetic writer failure",
                   "a reopened page can still show the permanent write failure")

      // A movie callback alone is not stream confirmation. The owner remains and
      // requests the stream stop; only both acknowledgements publish the movie.
      let movieFirst = MiniMeetingControlledStop(), movieWriter = SCRecordingOutput()
      let movieFolder = folder.appendingPathComponent("movie-first", isDirectory: true)
      try files.createDirectory(at: movieFolder, withIntermediateDirectories: false)
      try syntheticMovie.write(to: movieFolder.appendingPathComponent(".cap-movie-first.mp4"))
      hung.testingBeginStop(capture: "cap-movie-first", standIn: movieFirst, directory: movieFolder,
                            output: movieWriter, startStop: false) { _, _ in
        preconditionFailure("movie-only completion must not reply")
      }
      hung.recordingOutputDidFinishRecording(movieWriter)
      _ = pumpUntil({ movieFirst.calls == 1 }, timeout: 1)
      precondition(hung.capture == "cap-movie-first" && movieFirst.calls == 1,
                   "movie completion keeps the stream owner and requests its stop")
      precondition(!files.fileExists(atPath: movieFolder.appendingPathComponent("cap-movie-first.mp4").path))
      movieFirst.complete(nil)
      precondition(pumpUntil({ hung.capture == nil }, timeout: 1), "both acknowledgements publish")
      precondition((try? Data(contentsOf: movieFolder.appendingPathComponent("cap-movie-first.mp4"))) == syntheticMovie)

      // The reverse order also waits: stream confirmation alone cannot publish.
      let streamFirst = MiniMeetingControlledStop(), streamWriter = SCRecordingOutput()
      let streamFolder = folder.appendingPathComponent("stream-first", isDirectory: true)
      try files.createDirectory(at: streamFolder, withIntermediateDirectories: false)
      try syntheticMovie.write(to: streamFolder.appendingPathComponent(".cap-stream-first.mp4"))
      var streamReplies = 0
      hung.testingBeginStop(capture: "cap-stream-first", standIn: streamFirst, directory: streamFolder,
                            output: streamWriter, waitsForMovie: true) { value, error in
        streamReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      streamFirst.complete(nil)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-stream-first" && streamReplies == 0,
                   "stream confirmation must wait for the movie")
      precondition((try? Data(contentsOf: streamFolder.appendingPathComponent(".cap-stream-first.mp4"))) == syntheticMovie)
      hung.recordingOutputDidFinishRecording(streamWriter)
      precondition(pumpUntil({ streamReplies == 1 && hung.capture == nil }, timeout: 1))
      precondition((try? Data(contentsOf: streamFolder.appendingPathComponent("cap-stream-first.mp4"))) == syntheticMovie)

      // Closing keeps the original recorder and capture available to the next page.
      let meetingFiles = MiniMeetingFiles(), closeStop = MiniMeetingControlledStop()
      let closeFolder = folder.appendingPathComponent("close-reopen", isDirectory: true)
      try files.createDirectory(at: closeFolder, withIntermediateDirectories: false)
      let oldOwner = MiniMeetingVideo()
      meetingFiles.video = oldOwner
      oldOwner.testingBeginStop(capture: "cap-close-reopen", standIn: closeStop, directory: closeFolder,
                                meeting: "mtg_fictional", startStop: false) { _, _ in }
      try syntheticMovie.write(to: closeFolder.appendingPathComponent(".cap-close-reopen.mp4"))
      meetingFiles.close()
      let reopened = WKWebViewConfiguration()
      meetingFiles.install(on: reopened)
      precondition(closeStop.calls == 1 && meetingFiles.video === oldOwner && oldOwner.capture == "cap-close-reopen",
                   "reopening must not replace an unconfirmed recorder")
      precondition(oldOwner.pendingReport()?["meeting"] == "mtg_fictional" &&
                   oldOwner.pendingReport()?["capture"] == "cap-close-reopen")
      let descriptor = "(window.__cmsparkMeetingVideoPending?.capture ?? 'none')+'|'+(window.__cmsparkMeetingVideoPending?.meeting ?? '')+" +
        "'|'+(window.__cmsparkMeetingVideoPending?.error ?? '')+'|'+(window.__cmsparkMeetingVideoPending?.stopped ?? '')"
      let reopenedPage = FictionalPage(configuration: reopened)
      precondition(reopenedPage.load("", answer: descriptor) == "cap-close-reopen|mtg_fictional||",
                   "the real document-start script restores the original capture")
      closeStop.complete(nil)
      precondition(pumpUntil({ oldOwner.capture == nil }, timeout: 1), "the original owner can finish after reopen")
      print("PASS Mini meeting video stop keeps both confirmations, permanent errors and reopen ownership")

      // ScreenCaptureKit's own delegate report is the stream acknowledgement. A later
      // stopCapture error says nothing about that stream; only the movie may be pending.
      let receipt = "window.receipts=[];window.miniMeetingVideoEnded=function(id,reason){window.receipts.push(id+'|'+reason)};"
      let received = "window.receipts.join(';')"
      let systemPage = FictionalPage()
      precondition(systemPage.load(receipt, answer: "'ready'") == "ready")
      let systemStop = MiniMeetingControlledStop(), systemWriter = SCRecordingOutput()
      let systemFolder = folder.appendingPathComponent("system-stop", isDirectory: true)
      try files.createDirectory(at: systemFolder, withIntermediateDirectories: false)
      let publishedSystem = systemFolder.appendingPathComponent("cap-system-stop.mp4")
      try syntheticMovie.write(to: systemFolder.appendingPathComponent(".cap-system-stop.mp4"))
      var systemReplies = 0
      hung.testingBeginStop(capture: "cap-system-stop", standIn: systemStop, directory: systemFolder,
                            output: systemWriter, startStop: false, waitsForMovie: true, page: systemPage.view) { _, _ in
        preconditionFailure("no page requested this stop")
      }
      hung.testingSystemStop(reason: "fictional system stop")
      precondition(pumpUntil({ systemStop.calls == 1 }, timeout: 1), "the system report requests the stream stop")
      precondition(systemPage.wait(received) == "cap-system-stop|fictional system stop", "the page hears the system's own reason")
      precondition(hung.capture == "cap-system-stop" && !files.fileExists(atPath: publishedSystem.path),
                   "a system stop alone publishes nothing")
      hung.stop { value, error in
        systemReplies += 1
        precondition(value as? Bool == true && error == nil)
      }
      systemStop.complete(CocoaError(.fileWriteUnknown), at: 0)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-system-stop" && systemReplies == 0,
                   "an error for a stream the system already stopped is not an unconfirmed stop; the movie is still pending")
      hung.recordingOutputDidFinishRecording(systemWriter)
      precondition(pumpUntil({ systemReplies == 1 && hung.capture == nil }, timeout: 1),
                   "the movie confirmation publishes after the system stop")
      precondition((try? Data(contentsOf: publishedSystem)) == syntheticMovie)

      // The movie's terminal state can arrive first, and the system delegate then confirms
      // the stream without any stopCapture completion. Both facts are known: the capture
      // must settle from that pair, not from a watchdog that asks the system again.
      let earlyMovie = MiniMeetingControlledStop(), earlyWriter = SCRecordingOutput()
      let earlyFolder = folder.appendingPathComponent("movie-then-system", isDirectory: true)
      try files.createDirectory(at: earlyFolder, withIntermediateDirectories: false)
      let earlyHidden = earlyFolder.appendingPathComponent(".cap-movie-then-system.mp4")
      try syntheticMovie.write(to: earlyHidden)
      var earlyReplies = 0
      hung.testingBeginStop(capture: "cap-movie-then-system", standIn: earlyMovie, directory: earlyFolder,
                            output: earlyWriter, waitsForMovie: true) { value, error in
        earlyReplies += 1
        precondition(value as? Bool == true && error == nil, "a finished movie plus a stopped stream publishes")
      }
      hung.recordingOutputDidFinishRecording(earlyWriter)
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-movie-then-system" && earlyReplies == 0 && earlyMovie.calls == 1,
                   "the movie alone keeps the owner while its stream stop is requested")
      hung.testingSystemStop(reason: "fictional system stop")
      precondition(pumpUntil({ earlyReplies == 1 && hung.capture == nil }, timeout: 1),
                   "the system's own stop settles an already finished movie before the 1.8s watchdog")
      precondition(earlyMovie.calls == 1, "no second stop request answers the same question")
      precondition(!files.fileExists(atPath: earlyHidden.path) &&
                   (try? Data(contentsOf: earlyFolder.appendingPathComponent("cap-movie-then-system.mp4"))) == syntheticMovie,
                   "the finished movie is published once")
      precondition(hung.pendingReport() == nil, "a published movie leaves no pending descriptor")

      // The same order with a failed writer is a permanent failure, not a pending stop.
      let earlyFailure = MiniMeetingControlledStop(), earlyFailedWriter = SCRecordingOutput()
      let earlyFailedFolder = folder.appendingPathComponent("writer-then-system", isDirectory: true)
      try files.createDirectory(at: earlyFailedFolder, withIntermediateDirectories: false)
      let earlyFailedHidden = earlyFailedFolder.appendingPathComponent(".cap-writer-then-system.mp4")
      try syntheticMovie.write(to: earlyFailedHidden)
      let earlyReason = "视频保存失败：" + CocoaError(.fileWriteUnknown).localizedDescription
      var earlyFailedReplies = 0
      hung.testingBeginStop(capture: "cap-writer-then-system", standIn: earlyFailure, directory: earlyFailedFolder,
                            output: earlyFailedWriter, waitsForMovie: true) { value, error in
        earlyFailedReplies += 1
        precondition((value as? [String: Any])?["stopped"] as? Bool == true)
        precondition((value as? [String: Any])?["error"] as? String == earlyReason)
        precondition(error == nil, "a confirmed stop with a discarded movie is a structured receipt")
      }
      hung.recordingOutput(earlyFailedWriter, didFailWithError: CocoaError(.fileWriteUnknown))
      _ = pumpUntil({ false }, timeout: 0.05)
      precondition(hung.capture == "cap-writer-then-system" && earlyFailedReplies == 0 &&
                   files.fileExists(atPath: earlyFailedHidden.path),
                   "a failed movie still waits for the stream acknowledgement")
      hung.testingSystemStop(reason: "fictional system stop")
      precondition(pumpUntil({ earlyFailedReplies == 1 && hung.capture == nil }, timeout: 1),
                   "the system's own stop settles the known writer failure without another completion")
      precondition(earlyFailure.calls == 1)
      precondition(!files.fileExists(atPath: earlyFailedHidden.path) &&
                   !files.fileExists(atPath: earlyFailedFolder.appendingPathComponent("cap-writer-then-system.mp4").path),
                   "the failed movie is discarded, never published")
      precondition(hung.stoppedReply(capture: "cap-writer-then-system")?["stopped"] as? Bool == true &&
                   hung.pendingReport()?["stopped"] == "true" && hung.pendingReport()?["error"] == earlyReason,
                   "a reopened page still sees the permanent write failure")

      // A writer failure during a recording reaches the page at once, without a waiter.
      // The hidden movie is discarded only after the stream confirms that it stopped.
      let writerPage = FictionalPage()
      precondition(writerPage.load(receipt, answer: "'ready'") == "ready")
      let midStop = MiniMeetingControlledStop(), midWriter = SCRecordingOutput()
      let midFolder = folder.appendingPathComponent("mid-writer", isDirectory: true)
      try files.createDirectory(at: midFolder, withIntermediateDirectories: false)
      let midHidden = midFolder.appendingPathComponent(".cap-mid-writer.mp4")
      try syntheticMovie.write(to: midHidden)
      let writerReason = "视频保存失败：" + CocoaError(.fileWriteVolumeReadOnly).localizedDescription
      hung.testingBeginStop(capture: "cap-mid-writer", standIn: midStop, directory: midFolder,
                            output: midWriter, startStop: false, page: writerPage.view) { _, _ in
        preconditionFailure("no page requested this stop")
      }
      hung.recordingOutput(midWriter, didFailWithError: CocoaError(.fileWriteVolumeReadOnly))
      precondition(pumpUntil({ midStop.calls == 1 }, timeout: 1), "a writer failure requests the stream stop")
      precondition(writerPage.wait(received) == "cap-mid-writer|" + writerReason, "the page learns of the failure without asking")
      precondition(hung.capture == "cap-mid-writer" && files.fileExists(atPath: midHidden.path),
                   "the stream may still run, so the movie is not discarded yet")
      precondition(hung.pendingReport()?["error"] == writerReason, "a page opened now shows the same failure")
      midStop.complete(nil)
      precondition(pumpUntil({ hung.capture == nil }, timeout: 1), "a confirmed stream stop ends the failed capture")
      precondition(!files.fileExists(atPath: midHidden.path) && !files.fileExists(atPath: midFolder.appendingPathComponent("cap-mid-writer.mp4").path),
                   "the failed movie is discarded, never published")
      precondition(hung.stoppedReply(capture: "cap-mid-writer")?["error"] as? String == writerReason,
                   "a late stop for the discarded movie does not report success")

      // The same WKWebView loads a new document after a capture stopped. The descriptor
      // describes the recorder when that document loads, never an earlier capture.
      let staleFiles = MiniMeetingFiles()
      let staleConfig = WKWebViewConfiguration()
      staleFiles.install(on: staleConfig)
      let stalePage = FictionalPage(configuration: staleConfig)
      staleFiles.page = stalePage.view
      precondition((staleFiles.video as? MiniMeetingVideo) != nil, "installing creates the recorder that outlives the page")
      let staleOwner = staleFiles.video as! MiniMeetingVideo
      let staleMovieStop = MiniMeetingSuccessStop()
      staleOwner.testingBeginStop(capture: "cap-stale-descriptor", standIn: staleMovieStop, startStop: false) { _, _ in }
      staleFiles.publishPending(to: staleConfig.userContentController)
      precondition(stalePage.load("", answer: descriptor) == "cap-stale-descriptor|||",
                   "an owned capture is described to the next document")
      staleFiles.close()
      precondition(pumpUntil({ staleOwner.capture == nil }, timeout: 1) && staleOwner.pendingReport() == nil,
                   "the confirmed stop releases the capture")
      precondition(stalePage.load("", answer: descriptor) == "cap-stale-descriptor|||",
                   "left alone, the earlier descriptor would restore a stopped capture")
      staleFiles.publishPending(to: staleConfig.userContentController)
      precondition(stalePage.load("", answer: descriptor) == "none|||", "the descriptor published for this load restores nothing")

      // A late receipt reaches the page that can act on it, not one that has closed.
      let closedPage = FictionalPage(), livePage = FictionalPage()
      precondition(closedPage.load(receipt, answer: "'ready'") == "ready" && livePage.load(receipt, answer: "'ready'") == "ready")
      let rebindStop = MiniMeetingControlledStop()
      staleOwner.testingBeginStop(capture: "cap-rebind", standIn: rebindStop, startStop: false) { _, _ in
        preconditionFailure("no page requested this stop")
      }
      staleFiles.page = closedPage.view
      staleFiles.close()
      precondition(rebindStop.calls == 1, "closing requests the stop of the owned capture")
      staleFiles.page = livePage.view
      rebindStop.complete(nil)
      precondition(pumpUntil({ staleOwner.capture == nil }, timeout: 1), "the stop requested at close finishes")
      precondition(livePage.wait(received) == "cap-rebind|" && closedPage.read(received) as? String ?? "missing" == "",
                   "the receipt goes to the current page only")
      // A closing page is detached first, so a later receipt reaches no dead document.
      let detachStop = MiniMeetingControlledStop()
      staleOwner.testingBeginStop(capture: "cap-detached", standIn: detachStop, startStop: false) { _, _ in
        preconditionFailure("no page requested this stop")
      }
      staleFiles.page = livePage.view
      staleFiles.page = nil
      staleFiles.close()
      precondition(detachStop.calls == 1)
      detachStop.complete(nil)
      precondition(pumpUntil({ staleOwner.capture == nil }, timeout: 1), "the detached stop finishes")
      _ = pumpUntil({ false }, timeout: 0.2)
      precondition(livePage.read(received) as? String == "cap-rebind|", "a closed page receives no receipt")
      print("PASS Mini meeting video reports system stops, writer failures and fresh descriptors to the current page")
    }
  }
}

/// A real WKWebView that loads fictional static documents only.
final class FictionalPage {
  let view: WKWebView
  private var document = 0

  init(configuration: WKWebViewConfiguration = WKWebViewConfiguration()) {
    view = WKWebView(frame: .zero, configuration: configuration)
  }

  /// Loads a fresh document and returns the script's answer from that document.
  func load(_ script: String, answer: String) -> String {
    document += 1
    let mark = "document-\(document)"
    view.loadHTMLString("<html><body data-doc=\"\(mark)\"><script>" + script + "</script></body></html>", baseURL: nil)
    let probe = "document.body.getAttribute('data-doc')=='" + mark + "' ? String(" + answer + ") : ''"
    let deadline = Date().addingTimeInterval(5)
    while Date() < deadline {
      if let text = read(probe) as? String, !text.isEmpty { return text }
      RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
    preconditionFailure("the fictional page did not load")
  }

  /// Waits until an asynchronous script such as a native receipt has an answer.
  func wait(_ script: String) -> String {
    let deadline = Date().addingTimeInterval(5)
    while Date() < deadline {
      if let text = read(script) as? String, !text.isEmpty { return text }
      RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
    return read(script) as? String ?? ""
  }

  /// Evaluates in the current document, which may still be loading or absent.
  func read(_ script: String) -> Any? {
    var result: Any?, settled = false
    view.evaluateJavaScript(script) { value, _ in result = value; settled = true }
    let deadline = Date().addingTimeInterval(5)
    while !settled && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    return result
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
