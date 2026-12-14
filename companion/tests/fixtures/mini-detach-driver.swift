import AppKit
import WebKit

// Runs only in a fresh hosted macOS login session. JavaScript observes the real
// page and seeds a draft/selection. Quartz delivers both halves of each key.
@main
struct MiniDetachDriver {
  static func main() {
    guard ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted",
          ProcessInfo.processInfo.environment["CMSPARK_MINI_DETACH_DESKTOP"] == "1" else { exit(2) }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = TrayDelegate()
    delegate.setup()
    startStdinReader(delegate: delegate)
    Task { @MainActor in
      do {
        try await exercise()
        jsonLine(["phase": "complete"])
        exit(0)
      } catch {
        FileHandle.standardError.write(Data("Mini acceptance: \(error)\n".utf8))
        exit(1)
      }
    }
    jsonLine(["type": "ready"])
    app.run()
  }

  struct Refusal: Error, CustomStringConvertible { let description: String }

  @MainActor static func until(_ description: String, for seconds: TimeInterval = 6, _ condition: () async throws -> Bool) async throws {
    let limit = Date().addingTimeInterval(seconds)
    while Date() < limit {
      if try await condition() { return }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    throw Refusal(description: description)
  }

  @MainActor static func exercise() async throws {
    let app = NSApplication.shared, me = NSRunningApplication.current
    func named(_ title: String) -> NSWindow? { app.windows.first { $0.title == title && $0.isVisible } }
    try await until("Mini not displayed") { named("CMspark Mini") != nil }
    let orb = named("CMspark Mini")!
    func mouse(_ type: NSEvent.EventType) {
      let event = NSEvent.mouseEvent(with: type, location: NSPoint(x: 23, y: 23), modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: orb.windowNumber, context: nil,
        eventNumber: 0, clickCount: 1, pressure: 1)!
      app.sendEvent(event)
    }
    // The desktop reports a screen-parameter change shortly after a window is minimized,
    // detached or closed and after each app switch. The orb drops a gesture that is in
    // progress when such a report arrives (on every tree under comparison), so a press only
    // starts once the reports have been quiet. A report inside the hold is named here
    // instead of being read as a conversation that failed to come back.
    final class ScreenReports: NSObject {
      var times: [Date] = []
      @objc func reported(_ note: Notification) {
        times.append(Date())
        if times.count > 16 { times.removeFirst(times.count - 16) }
      }
    }
    let reports = ScreenReports()
    NotificationCenter.default.addObserver(reports, selector: #selector(ScreenReports.reported(_:)),
                                           name: NSApplication.didChangeScreenParametersNotification, object: nil)
    func waits(for seconds: TimeInterval, _ condition: () -> Bool) async throws -> Bool {
      let limit = Date().addingTimeInterval(seconds)
      while Date() < limit {
        if condition() { return true }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      return condition()
    }
    // `opens` names what a hold is expected to produce. It tells a hold the orb dropped
    // over a screen parameter report from one that was serviced, without which the caller
    // would read the dropped gesture as a conversation that failed to come back.
    func press(hold: Bool = false, opens: (() -> Bool)? = nil, detached: Bool = false) async throws {
      for attempt in 1...4 {
        let limit = Date().addingTimeInterval(6)
        while Date().timeIntervalSince(reports.times.last ?? .distantPast) < 0.8 {
          guard Date() < limit else { throw Refusal(description: "screen parameter reports did not become quiet") }
          try await Task.sleep(nanoseconds: 50_000_000)
        }
        if hold, named("CMspark Mini 操作") != nil {
          // The previous hold ended before the orb's timer fired and left the fan open.
          mouse(.leftMouseDown); mouse(.leftMouseUp)
          try await until("the fan left by a short press did not dismiss") { named("CMspark Mini 操作") == nil }
        }
        let start = Date()
        mouse(.leftMouseDown)
        var reported = false
        if hold {
          try await Task.sleep(nanoseconds: UInt64(550 + 250 * (attempt - 1)) * 1_000_000)
          let during = reports.times.filter { $0 >= start }
          reported = !during.isEmpty
          // Only a report before the hold timer's 450 ms deadline can cancel the gesture;
          // a later one is usually caused by the conversation the long press just opened.
          if !detached, let first = during.first, first <= start.addingTimeInterval(0.45) {
            // The gesture was cancelled before any action existed. Release and press again
            // once the reports are quiet instead of reporting a lost conversation.
            mouse(.leftMouseUp)
            jsonLine(["phase": "screen parameter report cancelled the long press at +\(Int(first.timeIntervalSince(start) * 1000)) ms (attempt \(attempt))"])
            guard attempt < 4 else { throw Refusal(description: "screen parameter reports kept cancelling the long press") }
            continue
          }
          if let first = during.first, first > start.addingTimeInterval(0.45) {
            jsonLine(["phase": "screen parameter report late in the long press at +\(Int(first.timeIntervalSince(start) * 1000)) ms"])
          }
        }
        mouse(.leftMouseUp)
        if hold, named("CMspark Mini 操作") != nil {
          // The release reached the orb before its 450 ms timer had been serviced, so this
          // was a short press and no chat action exists. Press again, holding longer.
          jsonLine(["phase": "the orb took the long press as a short one (attempt \(attempt))"])
          guard attempt < 4 else { throw Refusal(description: "the orb took every long press as a short one") }
          continue
        }
        if detached {
          // The detached chat is already key, so visibility proves nothing.
          // mouseUp has retired any pending timer. This marker follows every
          // click from the hold on the same flushed stdout stream.
          let receipt = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
            .appendingPathComponent("detached-hold-\(attempt)")
          jsonLine(["detachedHold": attempt])
          guard try await waits(for: 2, { FileManager.default.fileExists(atPath: receipt.path) }) else {
            throw Refusal(description: "missing detached hold receipt")
          }
          let count = try String(contentsOf: receipt, encoding: .utf8)
          if count == "3" { return }
          guard count == "2", reported, attempt < 4 else {
            throw Refusal(description: "unexpected detached chat action count \(count)")
          }
          jsonLine(["phase": "screen change cancelled the detached hold before dispatch (attempt \(attempt))"])
          continue
        }
        if hold, reported, let opens {
          // The orb drops a gesture when a report reaches it before its 450 ms timer has
          // been serviced; the report can still be timestamped after that deadline, so a
          // late report alone proves nothing. Nothing at all appearing does, so that hold
          // is pressed again once the reports are quiet. A hold that produced any window
          // is never pressed again: what came back is then the caller's to judge.
          let opened = try await waits(for: 2, opens)
          if !opened {
            jsonLine(["phase": "the long press opened nothing over a screen parameter report (attempt \(attempt))"])
            guard attempt < 4 else { return }
            continue
          }
        }
        return
      }
    }
    guard let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first else {
      throw Refusal(description: "Finder unavailable")
    }
    func activate(_ application: NSRunningApplication) async throws {
      application.activate(options: [.activateIgnoringOtherApps])
      try await until("frontmost PID did not switch") {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier
      }
    }
    try await activate(me)
    try await press()
    try await until("temporary fan missing") { named("CMspark Mini 操作")?.isKeyWindow == true }
    try await activate(finder)
    try await until("temporary fan did not dismiss") { named("CMspark Mini 操作") == nil }
    jsonLine(["phase": "temporary fan dismissed on switch"])

    try await press(hold: true)
    try await until("Mini long press did not open WKWebView") { named("CMspark快速对话")?.isKeyWindow == true }
    let window = named("CMspark快速对话")!
    guard let web = window.contentView as? WKWebView else { throw Refusal(description: "unexpected host") }
    func js(_ expression: String) async throws -> String {
      let value = try await web.evaluateJavaScript("""
        (() => {
          const text = document.getElementById('text'), log = document.getElementById('log');
          const stopGo = document.getElementById('stopGo');
          return String(\(expression));
        })()
        """)
      return value as? String ?? ""
    }
    func key(_ code: CGKeyCode, _ flags: CGEventFlags = [], to target: NSWindow? = nil) throws {
      let target = target ?? window
      guard target.isKeyWindow, NSWorkspace.shared.frontmostApplication?.processIdentifier == me.processIdentifier else {
        throw Refusal(description: "key would not reach active chat")
      }
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
        event.flags = flags
        event.postToPid(me.processIdentifier)
      }
    }
    func showPairing() async throws -> NSWindow {
      pairingController.show(secret: "fictional-pairing-value", paired: true)
      try await until("pairing did not take focus") { named("🔑 CMspark 配对码")?.isKeyWindow == true }
      return named("🔑 CMspark 配对码")!
    }
    func seed(_ value: String) async throws {
      let literal = String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
      _ = try await js("(text.focus(), text.value=\(literal), text.dispatchEvent(new Event('input',{bubbles:true})))")
    }
    if ProcessInfo.processInfo.environment["CMSPARK_MINI_RECOVERY"] == "1" {
      func view(_ target: NSWindow) throws -> WKWebView {
        guard let web = target.contentView as? WKWebView else { throw Refusal(description: "unexpected recovery host") }
        return web
      }
      func evaluate(_ web: WKWebView, _ expression: String) async throws -> String {
        let value = try await web.evaluateJavaScript("""
          (() => {
            const text = document.getElementById('text'), log = document.getElementById('log');
            return String(\(expression));
          })()
          """)
        return value as? String ?? ""
      }
      func health(_ web: WKWebView) async throws -> Int {
        let status = try await web.callAsyncJavaScript(
          "return (await fetch('/api/health',{credentials:'include',cache:'no-store'})).status", arguments: [:], in: nil, contentWorld: .page)
        return (status as? NSNumber)?.intValue ?? 0
      }
      func signal(_ name: String) -> Bool {
        FileManager.default.fileExists(atPath: path + "/" + name)
      }
      func openChat() async throws -> NSWindow {
        try await press(hold: true)
        try await until("recovery chat did not open") { named("CMspark快速对话")?.isKeyWindow == true }
        return named("CMspark快速对话")!
      }
      let path = ProcessInfo.processInfo.environment["CMSPARK_MINI_RECOVERY_DIR"] ?? ""
      guard !path.isEmpty else { throw Refusal(description: "recovery signal directory unavailable") }

      // The long press above opened this window while nothing listened on its port. The
      // service stays down until that navigation has ended without a document.
      let failed = window, failedPage = web
      try await until("first navigation did not stop") { !failedPage.isLoading }
      guard try await evaluate(failedPage, "!!document.getElementById('text')") != "true" else {
        throw Refusal(description: "first navigation loaded a document without the service")
      }
      jsonLine(["phase": "first navigation failed without a document"])
      jsonLine(["request": "recover-first-load"])
      try await until("first-load service recovery unavailable") { signal("first-load-recovered") }
      _ = try await openChat()
      // Pressing again while the recovery navigation runs, or right after it, must not
      // fetch the document a second time.
      let recovered = try await openChat()
      try await until("first-load recovery did not restore the document") {
        try await evaluate(try view(recovered),
          "document.readyState==='complete' && document.activeElement===text && log.textContent.includes('Fictional history')") == "true"
      }
      guard recovered === failed, try view(recovered) === failedPage else {
        throw Refusal(description: "first-load recovery replaced the native window or webview")
      }
      jsonLine(["phase": "first-load recovery restored the document on the same port"])

      try await seed("before-restart")
      try key(36, .maskShift)
      try await until("recovery queue receipt missing") {
        try await evaluate(failedPage, "document.getElementById('status').textContent") == "已排队"
      }
      jsonLine(["phase": "recovery stream"])
      try await until("recovery stream missing") {
        try await evaluate(failedPage, "log.textContent.includes('Fictional stream')") == "true"
      }
      try await seed("unsent-restart")
      _ = try await evaluate(failedPage, "window.recoveryMark='healthy-document',''")
      let healthy = try await openChat()
      let healthyState = try await evaluate(try view(healthy), """
        JSON.stringify([window.recoveryMark,text.value,document.getElementById('status').textContent,
          log.textContent.includes('Fictional stream'),!document.getElementById('stopGo').hidden])
        """)
      guard healthy === failed, healthyState == "[\"healthy-document\",\"unsent-restart\",\"已排队\",true,true]" else {
        throw Refusal(description: "healthy re-invoke changed the document: " + healthyState)
      }
      jsonLine(["phase": "healthy re-invoke preserved draft stream and queue"])

      jsonLine(["request": "restart-service"])
      try await until("same-port service restart unavailable") { signal("service-restarted") }
      let stale = try await health(failedPage)
      guard stale == 403 else {
        throw Refusal(description: "service restart kept the previous session: http=\(stale)")
      }
      let restarted = try await openChat()
      let restartedPage = try view(restarted)
      do {
        try await until("same-port restart did not replace the stale document") {
          try await evaluate(restartedPage,
            "document.readyState==='complete' && !(window.recoveryMark||'') && log.textContent.includes('Fictional history')") == "true"
        }
      } catch {
        let marker = try await evaluate(restartedPage, "window.recoveryMark||''")
        throw Refusal(description: "stale document after restart: marker=\(marker) http=\(try await health(restartedPage))")
      }
      let status = try await health(restartedPage)
      guard restarted === failed, restartedPage === failedPage, status == 200 else {
        throw Refusal(description: "restart recovery did not use the original authenticated document")
      }
      jsonLine(["phase": "same-port restart recovered the original authentication flow"])

      // One queue action, activated twice in the same tick: the second activation must find
      // the submission already in flight and submit nothing.
      _ = try await evaluate(restartedPage, """
        (() => {
          const queue = document.getElementById('queue');
          text.focus(); text.value='restart-once'; text.dispatchEvent(new Event('input',{bubbles:true}));
          queue.click(); queue.click(); return '';
        })()
        """)
      try await until("restart queue receipt missing") {
        try await evaluate(restartedPage, "document.getElementById('status').textContent") == "已排队"
      }
      try await Task.sleep(nanoseconds: 1_200_000_000)
      jsonLine(["request": "confirm-restart-queue"])
      try await until("restart queue was not confirmed at the backend") { signal("queue-confirmed") }
      jsonLine(["phase": "one restart queue action reached the backend once"])

      let sibling = try await showPairing()
      guard let close = failed.standardWindowButton(.closeButton) else { throw Refusal(description: "recovery close unavailable") }
      close.performClick(nil)
      try await until("recovery close failed or closed its sibling") {
        !failed.isVisible && sibling.isKeyWindow && app.activationPolicy() == .regular
      }
      sibling.performClose(nil)
      try await until("recovery sibling did not restore the tray") {
        !sibling.isVisible && app.activationPolicy() == .accessory
      }
      jsonLine(["phase": "recovery red close preserved sibling and tray"])
      return
    }
    try await until("fictional thread not selected") {
      try await js("!!text && document.activeElement === text && log.textContent.includes('Fictional history')") == "true"
    }
    try await seed("queue")
    try key(36, .maskShift)
    try await until("queue receipt missing") { try await js("document.getElementById('status').textContent") == "已排队" }
    jsonLine(["phase": "stream"])
    try await until("stream missing") { try await js("log.textContent.includes('Fictional stream')") == "true" }
    try await seed("前旧后")
    try await activate(finder)
    try await Task.sleep(nanoseconds: 3_000_000_000)
    guard app.activationPolicy() == .accessory, !window.isKeyWindow else { throw Refusal(description: "temporary chat did not lose focus") }
    jsonLine(["phase": window.isVisible ? "temporary chat visible behind Finder, accessory" : "temporary chat hidden, accessory"])
    try await activate(me)
    try await until("temporary chat did not regain focus") { window.isKeyWindow }
    _ = try await js("(window.inputEvents=0,text.addEventListener('input',()=>window.inputEvents++),text.setSelectionRange(1,2))")
    let board = NSPasteboard.general
    defer { board.clearContents() }
    func pasteAtCaret(_ offset: Int, contents: String, expected: String, phase: String) async throws {
      _ = try await js("text.setSelectionRange(\(offset),\(offset))")
      let atCaret = try await js("""
        document.activeElement===text && text.selectionStart===\(offset) && text.selectionEnd===\(offset) &&
        text.selectionStart>0 && text.selectionEnd<text.value.length
        """)
      guard atCaret == "true",
            let before = Int(try await js("window.inputEvents")) else { throw Refusal(description: "\(phase) caret not in draft") }
      board.clearContents()
      board.setString(contents, forType: .string)
      try key(9, .maskCommand)
      try await until("\(phase) paste did not insert at the caret exactly once") {
        let value = try await js("text.value")
        let events = try await js("window.inputEvents")
        return value == expected && events == String(before + 1)
      }
      jsonLine(["phase": "\(phase) caret paste passed"])
    }
    board.clearContents()
    board.setString("测试\n草稿", forType: .string)
    try key(9, .maskCommand)
    var pastePassed = true
    do {
      try await until("temporary paste did not replace selection once") {
        try await js("text.value==='前测试\\n草稿后' && window.inputEvents===1") == "true"
      }
    } catch { pastePassed = false }
    jsonLine(["phase": pastePassed ? "temporary paste passed" : "temporary paste failed"])
    let temporaryDraft = "前临时\n插入测试\n草稿后"
    if pastePassed {
      try await pasteAtCaret(1, contents: "临时\n插入", expected: temporaryDraft, phase: "temporary")
    }
    let draftBeforeReinvoke = try await js("text.value")
    try key(46, .maskCommand)
    try await until("temporary minimize failed") { window.isMiniaturized }
    try await press(hold: true)
    try await until("temporary re-invoke did not restore the conversation") {
      guard window.isKeyWindow && !window.isMiniaturized else { return false }
      return try await js("document.readyState==='complete' && document.activeElement===text && log.textContent.includes('Fictional history')") == "true"
    }
    guard try await js("text.value") == draftBeforeReinvoke else {
      throw Refusal(description: "temporary re-invoke reloaded the unsent draft")
    }
    guard try await js("log.textContent.includes('Fictional stream') && document.getElementById('status').textContent==='已排队'") == "true" else {
      throw Refusal(description: "temporary re-invoke reloaded the stream or queue")
    }
    jsonLine(["phase": "temporary re-invoke preserved draft, stream and queue"])
    let detachedAction = window.titlebarAccessoryViewControllers.compactMap { $0.view as? NSButton }
      .first { $0.title == "分离为独立窗口" }
    guard let button = detachedAction, !button.keyEquivalent.isEmpty else { throw Refusal(description: "detach action unavailable") }
    try key(2, [.maskCommand, .maskShift])
    try await until("detachment did not enter app switcher") { app.activationPolicy() == .regular }
    // A second activation (including a queued click) must be idempotent.
    button.performClick(nil)
    guard window.level == .normal, window.contentView === web else { throw Refusal(description: "detachment replaced window or page") }
    try await press(hold: true, detached: true)
    guard window.isKeyWindow, window.contentView === web else {
      throw Refusal(description: "detached re-invocation lost the original conversation")
    }
    try await activate(finder)
    jsonLine(["phase": "away"])
    try await Task.sleep(nanoseconds: 3_000_000_000)
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == finder.processIdentifier,
          window.isVisible, !window.isKeyWindow else { throw Refusal(description: "detached window failed switch-away") }
    try await activate(me)
    try await until("chat did not regain focus") { window.isKeyWindow }
    try await until("lost stream, history or queue during switch") {
      try await js("log.textContent.includes('Fictional history') && log.textContent.includes('continued') && document.getElementById('status').textContent==='已排队'") == "true"
    }
    guard pastePassed, try await js("text.value") == temporaryDraft else { throw Refusal(description: "draft not retained") }
    try key(0, .maskCommand)
    try await until("select all") { try await js("text.selectionStart===0 && text.selectionEnd===text.value.length") == "true" }
    try key(8, .maskCommand)
    try await until("copy selection") { board.string(forType: .string) == temporaryDraft }
    board.clearContents(); board.setString("中\n文", forType: .string)
    _ = try await js("text.setSelectionRange(1,text.value.length-1)")
    try key(9, .maskCommand)
    try await until("detached paste did not replace selection once") {
      try await js("text.value==='前中\\n文后' && window.inputEvents===3") == "true"
    }
    jsonLine(["phase": "detached selection paste passed"])
    let detachedDraft = "前中\n文独立\n插入后"
    try await pasteAtCaret(4, contents: "独立\n插入", expected: detachedDraft, phase: "detached")
    let pairing = try await showPairing()
    pairing.performClose(nil)
    try await until("closing pairing demoted detached chat") { app.activationPolicy() == .regular && window.isKeyWindow }
    try key(46, .maskCommand)
    try await until("ordinary minimize failed") { window.isMiniaturized }
    window.deminiaturize(nil)
    try await until("restore failed") { window.isVisible && !window.isMiniaturized }
    jsonLine(["phase": "deliver"])
    try await until("queued delivery not received") {
      let delivered = try await js("document.getElementById('status').textContent==='已发送' && stopGo.hidden")
      let draft = try await js("text.value")
      return delivered == "true" && draft == detachedDraft
    }
    try await seed("继续")
    try key(36)
    try await until("continuation not received") { try await js("text.value===''") == "true" }
    let remaining = try await showPairing()
    window.performClose(nil)
    try await until("closing chat demoted pairing") { !window.isVisible && remaining.isKeyWindow && app.activationPolicy() == .regular }
    remaining.performClose(nil)
    try await until("last window did not release Dock presence") { !remaining.isVisible && app.activationPolicy() == .accessory }
    jsonLine(["phase": "both pairing and detached chat close orders passed"])

    // A close is read from three places: AppKit reports willClose, the window says whether
    // it is ordered in, and the WindowServer says whether anything is drawn. They disagree
    // briefly around every close, so a conversation is gone only once all three agree.
    final class Closes {
      var count = 0
      @objc func note(_ notification: Notification) { count += 1 }
    }
    func closes(of target: NSWindow) -> Closes {
      let counter = Closes()
      NotificationCenter.default.addObserver(counter, selector: #selector(Closes.note(_:)),
                                             name: NSWindow.willCloseNotification, object: target)
      return counter
    }
    func onScreen(_ target: NSWindow) -> Bool {
      let own = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(target.windowNumber)) as? [[String: Any]]
      let entry = own?.first { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == me.processIdentifier }
      return (entry?[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    }
    func hydrated(_ target: NSWindow) async throws -> WKWebView {
      guard let page = target.contentView as? WKWebView else { throw Refusal(description: "unexpected conversation host") }
      try await until("reopened conversation did not load the thread") {
        let value = try await page.evaluateJavaScript("""
          String(document.readyState==='complete' && document.activeElement===document.getElementById('text') &&
            document.getElementById('log').textContent.includes('Fictional history'))
          """)
        return value as? String == "true"
      }
      return page
    }
    var closedWindows: [NSWindow] = [], closedPages: [WKWebView] = []
    func facts(_ target: NSWindow, _ own: Closes, _ sibling: NSWindow, _ siblingOwn: Closes, _ orbOwn: Closes) -> String {
      let visible = app.windows.filter { $0.title == "CMspark快速对话" && $0.isVisible }.count
      return "closes=\(own.count) visible=\(target.isVisible) onScreen=\(onScreen(target)) key=\(target.isKeyWindow) " +
        "main=\(target.isMainWindow) minimized=\(target.isMiniaturized) visibleConversations=\(visible) " +
        "pairingVisible=\(sibling.isVisible) pairingKey=\(sibling.isKeyWindow) pairingCloses=\(siblingOwn.count) " +
        "orbVisible=\(orb.isVisible) orbCloses=\(orbOwn.count) policy=\(app.activationPolicy().rawValue) window=\(target.windowNumber)"
    }
    // One Command-W reaches the conversation while it is the key window, shortly after the
    // product brought it forward, with the pairing window open beside it. The conversation
    // must close exactly once, leave the WindowServer within the observation period and
    // stay away, while the pairing window and the orb stay open.
    func commandW(_ target: NSWindow, beside sibling: NSWindow, _ phase: String) async throws {
      let own = closes(of: target)
      let siblingOwn = closes(of: sibling), orbOwn = closes(of: orb)
      defer { [own, siblingOwn, orbOwn].forEach { NotificationCenter.default.removeObserver($0) } }
      func gone() -> Bool { own.count == 1 && !target.isVisible && !target.isMiniaturized && !onScreen(target) }
      func settled() -> Bool {
        gone() && !target.isKeyWindow && !target.isMainWindow && named("CMspark快速对话") == nil &&
          sibling.isVisible && sibling.isKeyWindow && siblingOwn.count == 0 &&
          orb.isVisible && orbOwn.count == 0 && app.activationPolicy() == .regular
      }
      guard target.isKeyWindow, !sibling.isKeyWindow else {
        throw Refusal(description: "\(phase) conversation is not the key window beside the pairing window")
      }
      try key(13, .maskCommand, to: target)
      try await until("\(phase) Command-W did not close the conversation once and for all", for: 7, gone)
      try await Task.sleep(nanoseconds: 2_050_000_000)
      guard settled() else {
        throw Refusal(description: "\(phase) conversation came back or closed a sibling after Command-W: " +
          facts(target, own, sibling, siblingOwn, orbOwn))
      }
      jsonLine(["phase": "\(phase) conversation closed once from Command-W and left the WindowServer",
                "window": target.windowNumber, "closed": own.count])
      // The window manager answers a restore request through these calls on the window it
      // names, also when that window was closed while the answer was on its way. Whether
      // such an answer met the Command-W above depends on the desktop, so each call is made
      // once more on the released conversation: it must stay closed.
      target.makeKeyAndOrderFront(nil)
      target.orderFront(nil)
      target.orderFrontRegardless()
      target.makeKey()
      target.makeMain()
      try await Task.sleep(nanoseconds: 500_000_000)
      guard settled() else {
        throw Refusal(description: "\(phase) released conversation came back when a late restore was replayed: " +
          facts(target, own, sibling, siblingOwn, orbOwn))
      }
      jsonLine(["phase": "\(phase) released conversation ignored a late restore"])
      sibling.performClose(nil)
      try await until("\(phase) pairing close did not restore the tray") {
        !sibling.isVisible && app.activationPolicy() == .accessory
      }
    }
    // The next long press must bring one new conversation with a new web view, not one of
    // those that were closed.
    func reopened(_ phase: String) async throws -> (NSWindow, WKWebView) {
      try await press(hold: true, opens: { named("CMspark快速对话") != nil })
      try await until("\(phase) conversation did not reopen") { named("CMspark快速对话")?.isKeyWindow == true }
      let fresh = named("CMspark快速对话")!
      let page = try await hydrated(fresh)
      let visible = app.windows.filter { $0.title == "CMspark快速对话" && $0.isVisible }
      let sameWindow = closedWindows.contains { $0 === fresh }, samePage = closedPages.contains { $0 === page }
      guard visible.count == 1, visible[0] === fresh, !sameWindow, !samePage else {
        throw Refusal(description: "\(phase) long press did not replace the closed conversation: visible=\(visible.count) " +
          "closedWindowAgain=\(sameWindow) closedPageAgain=\(samePage) " +
          "window=\(fresh.windowNumber) closed=\(closedWindows.map(\.windowNumber))")
      }
      jsonLine(["phase": "\(phase) long press opened one new conversation with a new web view",
                "window": fresh.windowNumber, "closed": closedWindows.map(\.windowNumber)])
      return (fresh, page)
    }

    // Detached again. The detach brings the conversation forward; the pairing window takes
    // the focus and the conversation takes it back, then Command-W arrives.
    let (detachedAgain, detachedAgainPage) = try await reopened("detached Command-W")
    try key(2, [.maskCommand, .maskShift], to: detachedAgain)
    try await until("second detachment did not take effect") {
      detachedAgain.titlebarAccessoryViewControllers.isEmpty && app.activationPolicy() == .regular
    }
    let detachedPeer = try await showPairing()
    detachedAgain.makeKeyAndOrderFront(nil)
    try await until("detached conversation did not take focus back from the pairing window") {
      detachedAgain.isKeyWindow && !detachedPeer.isKeyWindow
    }
    try await commandW(detachedAgain, beside: detachedPeer, "detached")
    closedWindows.append(detachedAgain)
    closedPages.append(detachedAgainPage)

    // The original conversation. The pairing window takes the focus, a long press on the
    // same service brings the conversation forward again, then Command-W arrives.
    let (originalAgain, originalAgainPage) = try await reopened("original Command-W")
    let originalPeer = try await showPairing()
    try await press(hold: true, opens: { originalAgain.isKeyWindow })
    try await until("the long press did not bring the open conversation forward") {
      originalAgain.isKeyWindow && !originalPeer.isKeyWindow
    }
    try await commandW(originalAgain, beside: originalPeer, "original")
    closedWindows.append(originalAgain)
    closedPages.append(originalAgainPage)

    let original = try await reopened("original red close").0
    let originalSibling = try await showPairing()
    guard let close = original.standardWindowButton(.closeButton) else { throw Refusal(description: "original red close unavailable") }
    close.performClick(nil)
    try await until("original red close failed or closed its sibling") {
      !original.isVisible && originalSibling.isKeyWindow && app.activationPolicy() == .regular
    }
    originalSibling.performClose(nil)
    try await until("original sibling close did not restore the tray") {
      !originalSibling.isVisible && app.activationPolicy() == .accessory
    }
    jsonLine(["phase": "original red close preserved sibling and tray"])
  }
}
