import AppKit
import WebKit

@main struct Review {
  struct Reject: Error, CustomStringConvertible { let description: String; init(_ s: String) {description = s} }
  static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = TrayDelegate()
    delegate.setup()
    startStdinReader(delegate: delegate)
    Task { @MainActor in
      do { try await exercise(delegate); jsonLine(["review":"complete"]); exit(0) }
      catch { jsonLine(["failure":String(describing:error)]); exit(1) }
    }
    jsonLine(["type":"ready"])
    app.run()
  }
  @MainActor static func exercise(_ delegate: TrayDelegate) async throws {
    let app = NSApplication.shared, release = ProcessInfo.processInfo.environment["REVIEW_KIND"] == "release"
    func delay(_ ms: Int) async throws { try await Task.sleep(nanoseconds:UInt64(ms)*1_000_000) }
    func until(_ reason: String, _ condition: () async throws -> Bool) async throws {
      let end = Date().addingTimeInterval(7)
      while Date() < end {
        if (try? await condition()) == true { return }
        try await delay(35)
      }
      throw Reject(reason)
    }
    func expect(_ condition: Bool, _ why: String) throws { if !condition { throw Reject(why) } }
    func named(_ n: String) -> NSWindow? { app.windows.first { $0.title == n && $0.isVisible } }
    func chat() -> NSWindow? { named("CMspark快速对话") }
    func page(_ w: NSWindow) throws -> WKWebView {
      guard let v = w.contentView as? WKWebView else { throw Reject("missing WKWebView") }; return v
    }
    func js(_ v: WKWebView, _ script: String) async throws -> String {
      let value = try await v.evaluateJavaScript(script); if let s = value as? String { return s }; if let n = value as? NSNumber { return n.stringValue }; return ""
    }
    func marker(_ v: WKWebView) async throws -> String { try await js(v,"String(window.reviewMark || '')") }
    func ready(_ v: WKWebView) async throws {
      try await until("fictional conversation not hydrated") {
        let hydrated = try await js(v,"document.readyState==='complete' && !!document.getElementById('log')?.textContent.includes('Review history')")
        return !v.isLoading && hydrated == "1"
      }
    }
    try await until("missing orb") { named("CMspark Mini") != nil }
    let orb = named("CMspark Mini")!
    func mouse(_ t: NSEvent.EventType) throws {
      guard let e = NSEvent.mouseEvent(with:t, location:NSPoint(x:23,y:23), modifierFlags:[], timestamp:ProcessInfo.processInfo.systemUptime, windowNumber:orb.windowNumber, context:nil,eventNumber:0,clickCount:1,pressure:1) else {throw Reject("no test event")}
      app.sendEvent(e)
    }
    func press(_ long: Bool) async throws {
      try mouse(.leftMouseDown); if long { try await delay(550) }; try mouse(.leftMouseUp)
      try await delay(180)
    }
    func open() async throws -> NSWindow {
      try await press(true); try await until("no chat") { chat() != nil }; return chat()!
    }
    func key(_ w: NSWindow, _ ch: String, _ code: UInt16) throws -> Bool {
      guard w.isKeyWindow, let ev = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:.command,timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:w.windowNumber,context:nil,characters:ch,charactersIgnoringModifiers:ch,isARepeat:false,keyCode:code) else {throw Reject("test window is not key for "+ch)}
      return w.performKeyEquivalent(with:ev)
    }
    func button(_ w: NSWindow, _ t: NSWindow.ButtonType) throws {
      guard let b = w.standardWindowButton(t), b.isEnabled else {throw Reject("missing standard window control")}; b.performClick(nil)
    }
    func detach(_ w: NSWindow) throws {
      guard let b = w.titlebarAccessoryViewControllers.compactMap({$0.view as? NSButton}).first(where:{$0.title == "分离为独立窗口"}) else {throw Reject("missing detach control")}
      b.performClick(nil)
    }
    func pair() async throws -> NSWindow {
      pairingController.show(secret:"fictional-review-value",paired:true)
      try await until("pair did not show") { named("🔑 CMspark 配对码") != nil }; return named("🔑 CMspark 配对码")!
    }
    final class Count: NSObject {
      var n = 0
      @objc func close(_ notification: Notification) { n += 1 }
    }
    func watch(_ w: NSWindow) -> Count {
      let count = Count()
      NotificationCenter.default.addObserver(count,selector:#selector(Count.close(_:)),name:NSWindow.willCloseNotification,object:w)
      return count
    }
    func receipt(_ label: String,_ facts: [String:Any] = [:]) { var v = facts; v["review"] = label; jsonLine(v) }
    if ProcessInfo.processInfo.environment["REVIEW_SCENARIO"] == "slow-close" {
      for held in [false,true] {
        let old = try await open(), v = try page(old), oldClose = watch(old)
        try await ready(v)
        let peer = try await pair(), peerClose = watch(peer)
        _ = try await js(v,"window.addEventListener('pagehide',()=>{let end=performance.now()+1250;while(performance.now()<end){}},{once:true});'armed'")
        try button(old,.closeButton)
        try await press(held)
        let pending = oldClose.n == 0
        try await until("old chat did not finish closing"){oldClose.n==1}
        try await delay(2050)
        try expect(peer.isVisible && peerClose.n == 0 && orb.isVisible,"pending close affected peer")
        if held {
          guard let fresh = chat() else { throw Reject("intentional open during closing did not arrive") }
          let freshView = try page(fresh); try await ready(freshView)
          try expect(fresh !== old && freshView !== v,"pending reopen reused closed page")
          let opens = app.windows.filter{$0.isVisible && $0.title == "CMspark快速对话"}.count
          try expect(opens == 1 && pending,"long press not delivered within close or extra chat appeared")
          receipt("long press while pagehide pending: exactly one fresh chat survived watchdog",["oldWillClose":oldClose.n,"otherWillClose":peerClose.n,"newWindow":true,"pendingAtMouseUp":pending,"visibleChats":opens])
          try button(fresh,.closeButton)
        } else {
          try expect(pending && chat()==nil,"short press reopened or arrived after close")
          receipt("short press during pagehide left chat truly closed",["oldWillClose":oldClose.n,"otherWillClose":peerClose.n,"visibleChats":0,"pendingAtMouseUp":pending])
          if named("CMspark Mini 操作") != nil {try await press(false)}
        }
        peer.performClose(nil); try await until("pair did not close"){peerClose.n == 1}
      }
      return
    }
    if ProcessInfo.processInfo.environment["REVIEW_SCENARIO"] == "release-key" {
      let old = try await open(), v = try page(old), oldClose = watch(old)
      try await ready(v)
      old.makeKeyAndOrderFront(nil); try await until("old-release not key"){old.isKeyWindow}
      let claimed = try key(old,"w",13)
      try await delay(2100)
      receipt("v1.16.2 window Cmd-W equivalent",["claimed":claimed,"willClose":oldClose.n,"visible":old.isVisible,"mainMenu":app.mainMenu != nil])
      if old.isVisible {try button(old,.closeButton)}
      return
    }
    if ProcessInfo.processInfo.environment["REVIEW_SCENARIO"] == "first-load" {
      let failed = try await open(), v = try page(failed)
      try await delay(900)
      let initiallyReady = (try? await js(v,"!!document.getElementById('text')")) == "1"
      try expect(!v.isLoading && !initiallyReady,"first load did not fail")
      let count = watch(failed)
      receipt("first navigation completed without input",["input":initiallyReady,"urlNil":v.url==nil,"loading":v.isLoading])
      jsonLine(["request":"restore-service"])
      let signal = URL(fileURLWithPath:ProcessInfo.processInfo.environment["REVIEW_ROTATED"]!)
      try await until("listener not restored"){FileManager.default.fileExists(atPath:signal.path)}
      let retry = try await open()
      try await ready(v)
      let hasInput = try await js(v,"!!document.getElementById('text') && !document.getElementById('text').disabled") == "1"
      try expect(hasInput && retry === failed && (try page(retry)) === v && count.n == 0,"ordinary long press did not recover first navigation in place")
      receipt("ordinary Mini long press recovered input in place",["sameWindow":retry === failed,"sameWebView":(try page(retry)) === v,"enabledInput":hasInput,"willClose":count.n])
      jsonLine(["request":"explicit"]); try await until("explicit navigation not committed") { try await js(v,"location.search") == "?thread=review-B" }; try await ready(v)
      receipt("explicit recent thread recovered the failed navigation",["active":v.url?.query == "thread=review-B"])
      try button(failed,.closeButton)
      return
    }
    if ProcessInfo.processInfo.environment["REVIEW_SCENARIO"] == "matrix" {
      var w = try await open(), v = try page(w)
      try await ready(v)
    for mode in (release ? ["original-red"] : ["detached-red","original-red","original-command","detached-command"]) {
      var outcome = mode
      if mode.hasPrefix("detached") && !w.titlebarAccessoryViewControllers.isEmpty { try detach(w) }
      let sibling = try await pair(), sw = watch(sibling), cw = watch(w)
      _ = try await js(v,"window.reviewMark='before-close'")
      w.makeKeyAndOrderFront(nil)
      if mode.hasSuffix("command") {
        if ProcessInfo.processInfo.environment["REVIEW_BUNDLED"] == "1" {
          if #available(macOS 14.0, *) { app.activate() } else { app.activate(ignoringOtherApps:true) }
          w.makeKeyAndOrderFront(nil)
          w.makeKey()
          receipt("bundled test process requested its own window activation",["active":app.isActive,"key":w.isKeyWindow,"keyable":w.canBecomeKey,"sheet":w.attachedSheet != nil])
        }
        do { try await until("chat did not take key"){w.isKeyWindow} } catch {
          receipt(mode+" key unavailable",["isKey":w.isKeyWindow,"isVisible":w.isVisible,"targetClose":cw.n,"siblingClose":sw.n,"policy":app.activationPolicy().rawValue])
          outcome = mode.replacingOccurrences(of:"command", with:"performClose-only")
        }
        if w.isKeyWindow {
          receipt(mode+" verified key before targeted command",["isKey":w.isKeyWindow])
          try expect(try key(w,"w",13),"Cmd-W rejected")
        } else {
          // Exercise only the downstream close action. Never label this as a delivered shortcut.
          outcome = mode.replacingOccurrences(of:"command", with:"performClose-only")
          w.performClose(nil)
        }
      } else {try button(w,.closeButton)}
      do { try await until("missing true close or sibling lost"){cw.n == 1 && !w.isVisible && !w.isMiniaturized && sibling.isVisible && sw.n == 0 && orb.isVisible} } catch {
        receipt("close diagnostics",["mode":mode,"cWillClose":cw.n,"sWillClose":sw.n,"cVisible":w.isVisible,"cMini":w.isMiniaturized,"sVisible":sibling.isVisible,"sKey":sibling.isKeyWindow,"cKey":w.isKeyWindow,"orb":orb.isVisible]); throw error
      }
      try await delay(850)
      try expect(chat() == nil,"chat reopened spontaneously")
      let next = try await open(), nextPage = try page(next)
      try await ready(nextPage)
      let newMarker = try await marker(nextPage)
      try expect(next !== w && nextPage !== v && newMarker == "" && sibling.isVisible && sw.n == 0,"close → reopen retained old page or harmed sibling")
      receipt(outcome+" true close and deliberate Mini reopen",["closeCount":cw.n,"siblingCloseCount":sw.n,"newWindow":next !== w,"newWebView":nextPage !== v,"newDocument":true])
      sibling.performClose(nil); try await until("sibling close affected chat"){sw.n == 1 && next.isVisible && orb.isVisible}
      w = next; v = nextPage
    }
      try button(w,.closeButton)
      return
    }
    try await press(false)
    try await until("short press did not open fan") { named("CMspark Mini 操作") != nil }
    try expect(chat() == nil,"short press unexpectedly opened chat")
    try await press(false)
    try await until("second press did not dismiss fan") { named("CMspark Mini 操作") == nil }
    receipt("short press opened and dismissed fan, zero chat windows")
    var w = try await open(), v = try page(w)
    try await ready(v)
    let initial = ProcessInfo.processInfo.environment["REVIEW_KIND"] ?? "head"
    let hadDetach = w.titlebarAccessoryViewControllers.contains { ($0.view as? NSButton)?.title == "分离为独立窗口" }
    receipt("Mini long press opened fictional conversation",["detachControl":hadDetach,"kind":initial])
    _ = try await js(v,"(()=>{let t=document.getElementById('text');t.value='queue';t.dispatchEvent(new Event('input',{bubbles:true}));t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));return 1})()")
    try await until("queue receipt missing") {try await js(v,"document.getElementById('status').textContent") == "已排队" }
    jsonLine(["request":"stream"])
    try await until("stream missing") {try await js(v,"document.getElementById('log').textContent.includes('Review stream')") == "1"}
    _ = try await js(v,"(()=>{let t=document.getElementById('text');t.value='Review draft';t.dispatchEvent(new Event('input',{bubbles:true}));window.reviewMark='document-1';return 1})()")
    let first = watch(w)
    receipt("healthy original before ordinary hold",["isKey":w.isKeyWindow,"isVisible":w.isVisible,"isMiniaturized":w.isMiniaturized])
    let same = try await open()
    try await ready(v)
    try expect(same === w && (try page(same)) === v && !w.isMiniaturized && first.n == 0,"replaced or failed to restore original window")
    let before = try await marker(v)
    let state = try await js(v,"JSON.stringify([document.getElementById('text').value,document.getElementById('status').textContent,document.getElementById('log').textContent.includes('Review stream'),!document.getElementById('stopGo').hidden])")
    receipt("original healthy ordinary long press",["sameWindow":true,"sameWebView":true,"marker":before,"state":state,"willClose":first.n])
    if initial == "head" {
      try expect(before == "document-1" && state == "[\"Review draft\",\"已排队\",true,true]","head lost original state")
    }
    if initial != "release" {
      let oldClose = watch(w)
      _ = try await js(v,"(()=>{let t=document.getElementById('text');t.value='Unsent before restart';t.dispatchEvent(new Event('input',{bubbles:true}));window.reviewMark='old-service';return 1})()")
      let priorPort = v.url!.port!
      jsonLine(["request":"rotate"])
      let signal = URL(fileURLWithPath:ProcessInfo.processInfo.environment["REVIEW_ROTATED"]!)
      try await until("same-port service restart unavailable"){FileManager.default.fileExists(atPath:signal.path)}
      let denied = try await v.callAsyncJavaScript("return (await fetch('/api/threads')).status",arguments:[:],in:nil,contentWorld:.page)
      let oldDraft = try await js(v,"document.getElementById('text').value")
      try expect((denied as? NSNumber)?.intValue == 403 && oldDraft == "Unsent before restart","stale control")
      receipt("old document before ordinary long press",["http":403,"draft":oldDraft])
      let again = try await open()
      try await until("stale document not replaced"){ try await marker(v) == "" }
      try await ready(v)
      let status = try await v.callAsyncJavaScript("return (await fetch('/api/threads')).status",arguments:[:],in:nil,contentWorld:.page)
      let draft = try await js(v,"document.getElementById('text').value")
      try expect((status as? NSNumber)?.intValue == 200 && again === w && (try page(again)) === v && v.url?.port == priorPort && oldClose.n == 0,"restart recovery")
      receipt("same-port authentication recovered by ordinary long press",["http":200,"sameWindow":true,"sameWebView":true,"willClose":oldClose.n,"unsentDraftAfterReload":draft,"marker":try await marker(v)])
      _ = try await js(v,"(()=>{let t=document.getElementById('text');t.value='fictional retry payload';t.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('queue').click();return 1})()")
      try await until("no real enqueue receipt"){try await js(v,"document.getElementById('status').textContent") == "已排队"}
      receipt("one queue click in recovered document",["status":try await js(v,"document.getElementById('status').textContent")])
      _ = try await js(v,"window.reviewMark='recovered-page'")
      let still = try await open()
      let postMark = try await marker(v)
      try expect(still === w && postMark == "recovered-page","healthy followup reloaded after acceptance")
      try await delay(1200)
      receipt("ordinary post-queue hold; no replay",["sameWebView":(try page(still)) === v,"marker":postMark])
      _ = try await js(v,"window.reviewMark='before-explicit-recover'")
      jsonLine(["request":"explicit"])
      try await until("could not recover via explicit open"){ let dest = try await js(v,"location.search+'|'+(window.reviewMark||'')"); return dest == "?thread=review-B|" }
      try await ready(v)
      let status2 = try await v.callAsyncJavaScript("return (await fetch('/api/threads')).status",arguments:[:],in:nil,contentWorld:.page)
      try expect((status2 as? NSNumber)?.intValue == 200,"explicit recovery did not restore API")
      receipt("explicit reopen after service restart",["http":String(describing:status2)])
    }
    try button(w,.closeButton)
  }
}
