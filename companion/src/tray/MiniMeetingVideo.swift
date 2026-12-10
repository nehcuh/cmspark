import AppKit
import AVFoundation
import ScreenCaptureKit
import UniformTypeIdentifiers
import WebKit

enum MiniMeetingVideoSource: String {
  case monitor
  case window

  @available(macOS 14, *)
  var contentStyle: SCShareableContentStyle { self == .monitor ? .display : .window }

  @available(macOS 14, *)
  var pickerModes: SCContentSharingPickerMode { self == .monitor ? [.singleDisplay] : [.singleWindow] }
}

@available(macOS 14, *)
func miniMeetingVideoSource(for style: SCShareableContentStyle) -> MiniMeetingVideoSource? {
  switch style {
  case .display: return .monitor
  case .window: return .window
  default: return nil
  }
}

func miniMeetingRequestedSource(_ value: String?) -> MiniMeetingVideoSource? {
  MiniMeetingVideoSource(rawValue: value ?? "monitor")
}

func miniMeetingMessageKeys(name: String, action: String) -> (allowed: Set<String>, required: Set<String>)? {
  let base: Set<String> = ["action", "meeting", "capture"]
  switch (name, action) {
  case ("meetingFiles", "reveal"), ("meetingFiles", "save"):
    let keys = base.union(["ext"]); return (keys, keys)
  case ("meetingVideo", "choose"):
    return (base.union(["source"]), base)
  case ("meetingVideo", "start"), ("meetingVideo", "stop"):
    return (base, base)
  default: return nil
  }
}

// A confirmed replacement must leave the previous file intact if copying fails.
func miniMeetingSaveCopy(from source: URL, to destination: URL) throws {
  let files = FileManager.default
  if source.resolvingSymlinksInPath().standardizedFileURL == destination.resolvingSymlinksInPath().standardizedFileURL {
    return
  }
  let staging = try files.url(for: .itemReplacementDirectory, in: .userDomainMask,
                              appropriateFor: destination, create: true)
  defer { try? files.removeItem(at: staging) }
  let copy = staging.appendingPathComponent(source.lastPathComponent)
  try files.copyItem(at: source, to: copy)
  if files.fileExists(atPath: destination.path) {
    _ = try files.replaceItemAt(destination, withItemAt: copy)
  } else {
    try files.moveItem(at: copy, to: destination)
  }
}

/// Strict one-way projection from the meeting page: exactly {action:"recording", on:Bool},
/// only from the main frame of the loopback meeting page on the expected port. Returns the
/// requested recording flag, or nil when the message must be ignored without any effect.
func miniMeetingWindowRecording(_ body: Any?, samePage: Bool, mainFrame: Bool,
                                scheme: String, host: String, port: Int, path: String?,
                                expectedPort: Int?) -> Bool? {
  guard samePage, mainFrame, scheme == "http", host == "127.0.0.1",
        let expectedPort, port == expectedPort, path == "/",
        let fields = body as? [String: Any], Set(fields.keys) == ["action", "on"],
        let action = fields["action"] as? String, action == "recording",
        let on = fields["on"] as? NSNumber, CFGetTypeID(on) == CFBooleanGetTypeID() else { return nil }
  return on.boolValue
}

func miniMeetingWindowLevelForRecording(_ recording: Bool) -> NSWindow.Level {
  recording ? .floating : .normal
}

/// Stop must not wait forever for a ScreenCaptureKit delegate that never arrives.
let miniMeetingVideoStopTimeout: TimeInterval = 1.8

@available(macOS 15, *)
protocol MiniMeetingStopCapture: AnyObject {
  func stopCapture(completionHandler: @escaping (Error?) -> Void)
}

/// SCStream's completion is `@Sendable` and optional, so it cannot witness the protocol directly.
@available(macOS 15, *)
final class MiniMeetingStreamStop: MiniMeetingStopCapture {
  private let stream: SCStream
  init(_ stream: SCStream) { self.stream = stream }
  func stopCapture(completionHandler: @escaping (Error?) -> Void) {
    stream.stopCapture(completionHandler: completionHandler)
  }
}

/// While a meeting is recording, the Mini meeting window floats so the stop controls stay
/// reachable above a shared desktop. Stop/end project false; closing the window resets.
final class MiniMeetingWindowLevel: NSObject, WKScriptMessageHandler {
  weak var page: WKWebView?
  weak var window: NSWindow?
  var port: Int?

  func install(on config: WKWebViewConfiguration) {
    config.userContentController.add(self, contentWorld: .page, name: "meetingWindow")
  }

  func reset() { window?.level = .normal }

  func project(_ recording: Bool?) {
    guard let recording else { return }
    window?.level = miniMeetingWindowLevelForRecording(recording)
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    let origin = message.frameInfo.securityOrigin
    project(miniMeetingWindowRecording(message.body, samePage: message.webView === page,
      mainFrame: message.frameInfo.isMainFrame, scheme: origin.protocol, host: origin.host,
      port: origin.port, path: page?.url?.path, expectedPort: port))
  }
}

// The page supplies meeting and capture identifiers. All file locations are derived here.
final class MiniMeetingFiles: NSObject, WKScriptMessageHandlerWithReply {
  weak var page: WKWebView? {
    // A late native receipt must reach the page that can act on it, not a closed one.
    didSet { if #available(macOS 15, *) { (video as? MiniMeetingVideo)?.page = page } }
  }
  var port: Int?
  var video: AnyObject?

  func install(on config: WKWebViewConfiguration) {
    let controller = config.userContentController
    controller.addScriptMessageHandler(self, contentWorld: .page, name: "meetingFiles")
    if #available(macOS 15, *) {
      // The recorder, not the WKWebView, owns an unconfirmed capture. Reopening the
      // Mini window must keep that owner and expose its original stop request.
      if video == nil { video = MiniMeetingVideo() }
      controller.addScriptMessageHandler(self, contentWorld: .page, name: "meetingVideo")
      publishPending(to: controller)
    }
  }

  /// The document-start descriptor must describe the recorder when a document loads.
  /// One left from an earlier load would restore a capture that has since stopped.
  /// This controller carries no other user script.
  func publishPending(to controller: WKUserContentController) {
    controller.removeAllUserScripts()
    guard #available(macOS 15, *), let pending = (video as? MiniMeetingVideo)?.pendingReport(),
          let data = try? JSONSerialization.data(withJSONObject: pending),
          let json = String(data: data, encoding: .utf8) else { return }
    let source = "window.__cmsparkMeetingVideoPending=" + json + ";"
    controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  func close() {
    if #available(macOS 15, *) { (video as? MiniMeetingVideo)?.stop(nil) }
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                             replyHandler: @escaping (Any?, String?) -> Void) {
    let origin = message.frameInfo.securityOrigin
    guard let page, message.webView === page, message.frameInfo.isMainFrame,
          origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port, page.url?.path == "/",
          let body = message.body as? [String: String], let action = body["action"],
          let id = body["meeting"], id.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9_-]{7,63}$"#, options: .regularExpression) != nil,
          let capture = body["capture"], UUID(uuidString: capture) != nil else {
      replyHandler(nil, "无效的会议请求"); return
    }
    let keys = Set(body.keys)
    guard let contract = miniMeetingMessageKeys(name: message.name, action: action),
          keys.isSubset(of: contract.allowed), contract.required.isSubset(of: keys) else {
      replyHandler(nil, "无效的会议请求参数"); return
    }
    let home = FileManager.default.homeDirectoryForCurrentUser
    let root = ProcessInfo.processInfo.environment["CMSPARK_DATA_DIR"].map { URL(fileURLWithPath: $0) }
      ?? home.appendingPathComponent(".cmspark-agent")
    let meeting = root.appendingPathComponent("meetings").appendingPathComponent(id)
    let directory = meeting.appendingPathComponent("recordings")
    if message.name == "meetingFiles", let ext = body["ext"], ["wav", "mp4"].contains(ext) {
      let file = root.resolvingSymlinksInPath().appendingPathComponent("meetings")
        .appendingPathComponent(id).appendingPathComponent("recordings").appendingPathComponent(capture + "." + ext)
      guard file.resolvingSymlinksInPath().standardizedFileURL == file.standardizedFileURL,
            (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
        replyHandler(nil, "录制文件不存在"); return
      }
      if action == "reveal" {
        NSWorkspace.shared.activateFileViewerSelecting([file]); replyHandler(true, nil); return
      }
      guard action == "save", ext == "mp4", let window = page.window else {
        replyHandler(nil, "无法导出此录制文件"); return
      }
      let panel = NSSavePanel()
      panel.allowedContentTypes = [.mpeg4Movie]
      panel.nameFieldStringValue = file.lastPathComponent
      panel.beginSheetModal(for: window) { response in
        guard response == .OK, let destination = panel.url else { replyHandler(false, nil); return }
        DispatchQueue.global(qos: .userInitiated).async {
          do {
            try miniMeetingSaveCopy(from: file, to: destination)
            DispatchQueue.main.async { replyHandler(true, nil) }
          } catch {
            DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
          }
        }
      }
      return
    }
    if #available(macOS 15, *), message.name == "meetingVideo", let recorder = video as? MiniMeetingVideo {
      switch action {
      case "choose":
        guard let source = miniMeetingRequestedSource(body["source"]) else {
          replyHandler(nil, "不支持的会议画面来源"); return
        }
        recorder.choose(capture, meeting: body["meeting"] ?? "", source: source, page: page, reply: replyHandler); return
      case "stop":
        if recorder.capture == capture {
          recorder.page = page
          recorder.stop(replyHandler); return
        }
        if let failure = recorder.stoppedReply(capture: capture) {
          // A confirmed stream stop and a discarded movie are not a successful no-op.
          replyHandler(failure, nil); return
        }
        replyHandler(true, nil); return
      case "start":
        let meta = try? Data(contentsOf: meeting.appendingPathComponent("meta.json"))
        let json = meta.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        guard json?["status"] as? String == "recording",
              (json?["capture_summary"] as? [String: Any])?["last_capture_id"] as? String == capture else {
          replyHandler(nil, "当前会议录制已变更"); return
        }
        recorder.page = page
        recorder.start(capture, directory: directory, reply: replyHandler); return
      default: break
      }
    }
    replyHandler(nil, "不支持此录制操作")
  }
}

@available(macOS 15, *)
final class MiniMeetingVideo: NSObject, SCContentSharingPickerObserver, SCRecordingOutputDelegate, SCStreamDelegate, SCStreamOutput {
  typealias Reply = (Any?, String?) -> Void
  private(set) var capture: String?
  fileprivate weak var page: WKWebView?
  private var selection: SCContentFilter?
  private var requestedSource: MiniMeetingVideoSource?
  private var pickerReply: Reply?
  private var startReply: Reply?
  private var stopReplies = [Reply]()
  private var stream: SCStream?
  private var output: SCRecordingOutput?
  private var file: URL?
  private var temporary: URL?
  private var recordingFailure: String?
  private var stopping = false
  private var stopWatchdog: DispatchWorkItem?
  private var stopStandIn: MiniMeetingStopCapture?
  private var activeStop: MiniMeetingStopCapture?
  private var stopAttempt = 0
  private var streamStopped = false
  private var fileFinished = false
  private var requiresMovieConfirmation = false
  fileprivate var failedReport: (id: String, reason: String)?
  private var meeting: String?
  private var samples = Data()
  private let picker = SCContentSharingPicker.shared

  func stoppedReply(capture id: String) -> [String: Any]? {
    guard let failedReport, failedReport.id == id else { return nil }
    return ["stopped": true, "error": failedReport.reason]
  }

  func pendingReport() -> [String: String]? {
    if let id = capture {
      var report = ["capture": id]
      if let meeting { report["meeting"] = meeting }
      if let recordingFailure { report["error"] = "视频保存失败：" + recordingFailure }
      return report
    }
    guard let failedReport else { return nil }
    var report = ["capture": failedReport.id, "error": failedReport.reason, "stopped": "true"]
    if let meeting { report["meeting"] = meeting }
    return report
  }

  func choose(_ id: String, meeting: String, source: MiniMeetingVideoSource, page: WKWebView, reply: @escaping Reply) {
    guard capture == nil else { reply(nil, "另一场视频正在录制或保存"); return }
    failedReport = nil
    capture = id; self.meeting = meeting; requestedSource = source; selection = nil; self.page = page; pickerReply = reply
    recordingFailure = nil; streamStopped = false; fileFinished = false
    var config = SCContentSharingPickerConfiguration()
    config.allowedPickerModes = source.pickerModes
    config.allowsChangingSelectedContent = false
    picker.defaultConfiguration = config
    picker.add(self); picker.isActive = true; picker.present(using: source.contentStyle)
  }

  private func validFilter(_ filter: SCContentFilter, for source: MiniMeetingVideoSource) -> Bool {
    let rect = filter.contentRect
    return miniMeetingVideoSource(for: filter.style) == source && filter.pointPixelScale.isFinite && filter.pointPixelScale > 0 &&
      rect.width.isFinite && rect.height.isFinite && rect.width > 0 && rect.height > 0
  }

  private func endPicker(_ filter: SCContentFilter?, _ error: String?, surface: MiniMeetingVideoSource? = nil) {
    guard let reply = pickerReply else { return }
    picker.remove(self); pickerReply = nil
    if let filter, let surface, surface == requestedSource, validFilter(filter, for: surface) {
      selection = filter
      reply(["ok": true, "surface": surface.rawValue], nil)
      return
    }
    selection = nil; capture = nil; requestedSource = nil; picker.isActive = false
    reply(nil, error ?? "系统未返回有效的会议画面")
  }

  func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
    DispatchQueue.main.async { self.endPicker(nil, "已取消选择会议画面") }
  }
  func contentSharingPickerStartDidFailWithError(_ error: Error) {
    DispatchQueue.main.async { self.endPicker(nil, "无法打开系统录屏选择器：" + error.localizedDescription) }
  }
  func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
    DispatchQueue.main.async {
      guard let requested = self.requestedSource, let actual = miniMeetingVideoSource(for: filter.style),
            actual == requested, self.validFilter(filter, for: requested) else {
        self.endPicker(nil, "系统返回的会议画面与所选来源不一致，请重新选择"); return
      }
      self.endPicker(filter, nil, surface: actual)
    }
  }

  func start(_ id: String, directory: URL, reply: @escaping Reply) {
    guard capture == id, let filter = selection, let requestedSource,
          validFilter(filter, for: requestedSource), stream == nil else { reply(nil, "请重新选择会议画面"); return }
    selection = nil; startReply = reply
    do {
      let fm = FileManager.default
      try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let dest = directory.appendingPathComponent(id + ".mp4")
      let temp = directory.appendingPathComponent("." + id + ".mp4")
      guard !fm.fileExists(atPath: dest.path), !fm.fileExists(atPath: temp.path) else {
        throw CocoaError(.fileWriteFileExists)
      }
      file = dest; temporary = temp
      let config = SCStreamConfiguration()
      let rect = filter.contentRect
      let scale = min(CGFloat(filter.pointPixelScale), 1920 / max(1, rect.width, rect.height))
      config.width = max(2, Int(rect.width * scale) / 2 * 2)
      config.height = max(2, Int(rect.height * scale) / 2 * 2)
      config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
      config.capturesAudio = true; config.captureMicrophone = true; config.excludesCurrentProcessAudio = true
      config.sampleRate = 48000; config.channelCount = 1
      let movie = SCRecordingOutputConfiguration()
      movie.outputURL = temp; movie.outputFileType = .mp4; movie.videoCodecType = .h264
      let recorder = SCRecordingOutput(configuration: movie, delegate: self)
      let source = SCStream(filter: filter, configuration: config, delegate: self)
      stream = source; output = recorder
      streamStopped = false; fileFinished = false
      try source.addRecordingOutput(recorder)
      try source.addStreamOutput(self, type: .audio, sampleHandlerQueue: .main)
      source.startCapture { error in
        if let error { DispatchQueue.main.async { if self.stream === source { self.finish(error.localizedDescription) } } }
      }
    } catch { finish(error.localizedDescription) }
  }

  // ScreenCaptureKit provides mono float PCM at the configured rate. Deliver it to the
  // transcription mix in small batches. The MP4 receives sound directly from SCStream.
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard stream === self.stream, type == .audio, !stopping, let id = capture,
          let desc = sample.formatDescription?.audioStreamBasicDescription,
          desc.mChannelsPerFrame == 1, desc.mBitsPerChannel == 32, desc.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          let block = sample.dataBuffer else { return }
    let size = CMBlockBufferGetDataLength(block)
    guard size > 0 else { return }
    var data = Data(count: size)
    let rc = data.withUnsafeMutableBytes { CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: size, destination: $0.baseAddress!) }
    guard rc == noErr else { return }
    samples.append(data)
    guard samples.count >= Int(desc.mSampleRate * 0.08) * 4 else { return }
    page?.callAsyncJavaScript("window.miniMeetingSystemAudio?.(id, data, rate)", arguments:
      ["id": id, "data": samples.base64EncodedString(), "rate": desc.mSampleRate], in: nil, in: .page, completionHandler: nil)
    samples.removeAll(keepingCapacity: true)
  }

  func stop(_ reply: Reply?) {
    if let reply { stopReplies.append(reply) }
    if stopping { return }
    stopping = true
    let source: MiniMeetingStopCapture?
    if let stopStandIn {
      source = stopStandIn
    } else if let stream {
      source = MiniMeetingStreamStop(stream)
    } else {
      source = nil
    }
    guard let source else { finish(nil); return }
    let id = capture
    activeStop = source
    stopAttempt += 1
    let attempt = stopAttempt
    // A reply deadline is not proof that ScreenCaptureKit stopped. Keep the stream,
    // output and hidden movie owned so a repeated stop can retry the same capture.
    armStopWatchdog(miniMeetingVideoStopTimeout)
    source.stopCapture { [weak self] error in
      DispatchQueue.main.async {
        guard let self, let id, self.capture == id else { return }
        if let error, !self.streamStopped {
          // Only the attempt that owns the reply may report it unconfirmed. An error
          // from an attempt that already timed out says nothing about this stream.
          guard self.activeStop === source, self.stopAttempt == attempt else { return }
          self.stopFailed("视频停止未确认：" + error.localizedDescription); return
        }
        // ScreenCaptureKit confirmed this stream stopped, whichever attempt asked and
        // however late: an unconfirmed capture is never released, so it is the same stream.
        // This acknowledges the stream only. The movie may still be finalizing.
        self.streamStopped = true
        if self.recordingFailure != nil || (self.stopStandIn != nil && !self.requiresMovieConfirmation) { self.finish(self.recordingFailure); return }
        if self.fileFinished { self.finish(nil) }
      }
    }
  }

  private func stopFailed(_ reason: String) {
    stopWatchdog?.cancel()
    stopWatchdog = nil
    activeStop = nil
    stopping = false
    let replies = stopReplies
    stopReplies.removeAll()
    for reply in replies { reply(nil, reason) }
  }

  private func armStopWatchdog(_ delay: Double) {
    let watchdog = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.stopFailed(self.streamStopped ? "视频文件尚未确认完成；请再次结束录制或关闭会议窗口" :
        "视频停止超时；系统尚未确认停止，请再次结束录制或关闭会议窗口")
    }
    stopWatchdog?.cancel()
    stopWatchdog = watchdog
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: watchdog)
  }

  /// Test seam: stop against a stand-in that never delivers SCStream delegates.
  func testingBeginStop(capture id: String, standIn: MiniMeetingStopCapture, directory: URL? = nil,
                        recordingFailure: String? = nil, meeting: String? = nil,
                        output: SCRecordingOutput? = nil, startStop: Bool = true,
                        waitsForMovie: Bool = false, page: WKWebView? = nil,
                        reply: @escaping Reply) {
    capture = id
    stopStandIn = standIn
    self.recordingFailure = recordingFailure
    self.meeting = meeting
    self.output = output
    self.page = page
    requiresMovieConfirmation = waitsForMovie
    failedReport = nil
    streamStopped = false; fileFinished = false
    if let directory {
      file = directory.appendingPathComponent(id + ".mp4")
      temporary = directory.appendingPathComponent("." + id + ".mp4")
    }
    if startStop { stop(reply) }
  }

  func testingFinish(_ failure: String?) { finish(failure) }

  /// Test seam: the stream delegate reports a stop with an error.
  func testingSystemStop(reason: String) { systemStopped(id: capture ?? "", reason: reason) }

  func recordingOutputDidStartRecording(_ recordingOutput: SCRecordingOutput) {
    DispatchQueue.main.async {
      guard self.output === recordingOutput else { return }
      self.startReply?(true, nil); self.startReply = nil
    }
  }
  func recordingOutputDidFinishRecording(_ recordingOutput: SCRecordingOutput) {
    DispatchQueue.main.async {
      guard self.output === recordingOutput else { return }
      // The delegate confirms the movie, not SCStream.stopCapture. Publish only
      // after both acknowledgements; an early movie callback keeps the owner.
      self.fileFinished = true
      if self.streamStopped { self.finish(nil); return }
      if !self.stopping {
        self.page?.callAsyncJavaScript("window.miniMeetingVideoEnded?.(id, reason)", arguments:
          ["id": self.capture ?? "", "reason": "录制文件已提前结束"], in: nil, in: .page, completionHandler: nil)
        self.stop(nil)
      }
    }
  }
  func recordingOutput(_ recordingOutput: SCRecordingOutput, didFailWithError error: Error) {
    DispatchQueue.main.async {
      guard self.output === recordingOutput else { return }
      // The writer has failed, but its stream may still capture. Make the permanent
      // error visible now; discard the movie only after the stream confirms stopping.
      self.recordingFailure = error.localizedDescription
      self.page?.callAsyncJavaScript("window.miniMeetingVideoEnded?.(id, reason)", arguments:
        ["id": self.capture ?? "", "reason": "视频保存失败：" + error.localizedDescription], in: nil, in: .page, completionHandler: nil)
      self.stop(nil)
      // The stream had already confirmed stopping, so the failed movie is final.
      if self.streamStopped { self.finish(self.recordingFailure) }
    }
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    DispatchQueue.main.async {
      guard self.stream === stream, let id = self.capture else { return }
      self.systemStopped(id: id, reason: error.localizedDescription)
    }
  }

  /// ScreenCaptureKit itself reported this stream stopped, with or without a stop request.
  /// That is its stream acknowledgement: only the movie may still be pending.
  fileprivate func systemStopped(id: String, reason: String) {
    streamStopped = true
    page?.callAsyncJavaScript("window.miniMeetingVideoEnded?.(id, reason)", arguments:
      ["id": id, "reason": reason], in: nil, in: .page, completionHandler: nil)
    // The movie's terminal state may already be known: its callback requested this stop,
    // so stop(nil) below would return at once and nothing would settle again. This delegate
    // is the stream's own acknowledgement, so both facts are now known — do not wait for a
    // stopCapture completion to answer the same question, or for the watchdog.
    if fileFinished || recordingFailure != nil { finish(recordingFailure); return }
    stop(nil)
  }

  private func finish(_ failure: String?) {
    // Movie completion, stream confirmation and the watchdog can all land. Only
    // the first valid pair settles a capture; later entries cannot reply again.
    if stream == nil && capture == nil && stopStandIn == nil {
      stopWatchdog?.cancel()
      stopWatchdog = nil
      activeStop = nil
      stopping = false
      return
    }
    stopWatchdog?.cancel()
    stopWatchdog = nil
    activeStop = nil
    let replies = stopReplies
    stopReplies.removeAll()
    let pendingStart = startReply
    startReply = nil
    let endedId = capture
    // A capture that was running may have no waiter left: its page learned the outcome
    // from nobody. The stand-in stands for a running stream in contract tests.
    let hadCapture = stream != nil || stopStandIn != nil
    let wasStopping = stopping
    capture = nil
    stream = nil
    output = nil
    stopStandIn = nil
    stopping = false
    var error = failure ?? recordingFailure
    if error == nil, let temporary, let file {
      do { try FileManager.default.moveItem(at: temporary, to: file) }
      catch let cause { error = cause.localizedDescription }
    }
    if error != nil, let temporary { try? FileManager.default.removeItem(at: temporary) }
    let reason = error.map { "视频保存失败：" + $0 }
    if let endedId, let reason { failedReport = (endedId, reason) }
    // A reply carries the outcome to its caller. Without a waiter the page needs the
    // receipt: after a watchdog, a window close, or a writer failure it may not have seen.
    if let endedId, hadCapture, replies.isEmpty {
      let pageReason = reason ?? (wasStopping ? "" : "所选会议画面已停止共享")
      page?.callAsyncJavaScript("window.miniMeetingVideoEnded?.(id, reason)", arguments:
        ["id": endedId, "reason": pageReason], in: nil, in: .page, completionHandler: nil)
    }
    endPicker(nil, "已取消选择会议画面")
    pendingStart?(nil, reason ?? "视频录制已停止")
    for reply in replies {
      if let reason, wasStopping && streamStopped { reply(["stopped": true, "error": reason], nil) }
      else { reply(reason == nil ? true : nil, reason) }
    }
    picker.isActive = false
    selection = nil; requestedSource = nil; temporary = nil; file = nil; recordingFailure = nil
    streamStopped = false; fileFinished = false; requiresMovieConfirmation = false
    samples.removeAll()
  }
}
