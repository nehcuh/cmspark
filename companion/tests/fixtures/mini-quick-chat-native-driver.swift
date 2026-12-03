// Behavior driver for the real MiniQuickChatWindow class extracted verbatim from
// src/tray/Tray.swift. The test concatenates: imports + class source + this file
// into one main.swift, so this same-file extension can probe private state.
// Usage: driver <port>  (a loopback HTTP server must serve a page whose pagehide
// handler blocks forever, simulating a wedged WKWebView content process).

extension MiniQuickChatWindow {
  var probeWindow: NSWindow? { window }
  var probePage: WKWebView? { page }
  var probeAddress: URL? { address }
  var probeClosing: Bool { closing }
  var probePendingOpen: Bool { pendingOpen != nil }

  func probeAllowed(_ url: String?, address: String?) -> Bool {
    Self.allowed(url.flatMap { URL(string: $0) }, address: address.flatMap { URL(string: $0) })
  }

  func probeRequestClose() { requestClose() }

  func probeApplyResize(_ mode: String) { resize(mode) }

  func probeProcessCrash() {
    guard let page else { return }
    webViewWebContentProcessDidTerminate(page)
  }
}

func pump(until condition: () -> Bool, timeout: TimeInterval) -> Bool {
  let deadline = Date().addingTimeInterval(timeout)
  while Date() < deadline {
    if condition() { return true }
    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }
  return condition()
}

guard CommandLine.arguments.count >= 2, let port = Int(CommandLine.arguments[1]) else {
  fatalError("usage: mini-quick-chat-native-driver <port>")
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private let win = MiniQuickChatWindow()
private let base = "http://127.0.0.1:\(port)/"

// L2: userinfo URLs must never pass the navigation gate.
precondition(win.probeAllowed(base, address: base))
precondition(win.probeAllowed(base + "?thread=t1", address: base))
for bad in ["http://user:pass@127.0.0.1:\(port)/",
            "http://user@127.0.0.1:\(port)/",
            "http://:pass@127.0.0.1:\(port)/",
            "http://user:pass@127.0.0.1:\(port)/?thread=t1"] {
  precondition(!win.probeAllowed(bad, address: base), "userinfo must be rejected: \(bad)")
}
print("PASS userinfo-rejected")

// The page asks the native window to grow; window.resizeTo is ignored by WKWebView.
win.show(port: port, threadId: nil)
precondition(pump(until: { win.probeWindow != nil }, timeout: 5))
let compact = win.probeWindow!.frame.size
precondition(compact.width == MiniQuickChatWindow.compactSize.width, "window opens compact, got \(compact)")
let compactHeight = compact.height
win.probeApplyResize("expanded")
win.probeApplyResize("compact")
precondition(pump(until: { abs(win.probeWindow!.frame.width - MiniQuickChatWindow.compactSize.width) < 1 }, timeout: 3),
             "compact resize did not land, frame=\(win.probeWindow!.frame.size) compactHeight=\(compactHeight)")
win.probeApplyResize("nonsense")
precondition(abs(win.probeWindow!.frame.width - MiniQuickChatWindow.compactSize.width) < 1, "unknown mode must not resize")
win.probeRequestClose()
precondition(pump(until: { win.probeWindow == nil }, timeout: 5))
print("PASS resize")


// M1: a pagehide evaluation that never returns must not wedge the window forever.
win.show(port: port, threadId: nil)
precondition(win.probeWindow != nil)
precondition(pump(until: { win.probePage?.url != nil && win.probePage?.isLoading == false }, timeout: 10),
             "hang page must finish loading")
let started = Date()
win.probeRequestClose()
precondition(win.probeClosing)
win.probeRequestClose() // idempotent while a close is in flight
precondition(win.probeWindow != nil, "teardown waits for pagehide or the watchdog")
precondition(pump(until: { win.probeWindow == nil }, timeout: 5), "watchdog must tear down")
let elapsed = Date().timeIntervalSince(started)
precondition(elapsed >= 1.4 && elapsed < 3.5, "watchdog timing out of range: \(elapsed)")
precondition(!win.probeClosing)
win.probeProcessCrash() // page already gone: safe no-op
print("PASS hang-watchdog")

// L1: an open arriving mid-close is queued, then replayed after teardown.
win.show(port: port, threadId: "first")
precondition(pump(until: { win.probePage?.url?.query == "thread=first" && win.probePage?.isLoading == false },
                  timeout: 10), "first thread must load")
win.probeRequestClose()
precondition(win.probeClosing)
win.show(port: port, threadId: "second")
precondition(win.probePendingOpen, "open during close must queue, not drop")
precondition(win.probeClosing && win.probeWindow != nil)
precondition(pump(until: { !win.probeClosing && win.probeWindow != nil && win.probeAddress?.query == "thread=second" },
                  timeout: 5), "queued open must replay after finishClose")
precondition(!win.probePendingOpen)
precondition(pump(until: { win.probePage?.url?.query == "thread=second" && win.probePage?.isLoading == false },
                  timeout: 10), "replayed thread must load")
print("PASS reopen-while-closing")

// M1 crash interplay: process death resolves the close immediately and replays the
// queue; the stale watchdog and JS callback must not touch the reopened window.
win.probeRequestClose()
precondition(win.probeClosing)
win.show(port: port, threadId: "third")
win.probeProcessCrash()
precondition(!win.probeClosing && win.probeWindow != nil && win.probeAddress?.query == "thread=third",
             "crash path must finish close and replay the queued open")
let reopened = win.probeWindow
_ = pump(until: { false }, timeout: 2.5) // let the stale watchdog + JS callback land
precondition(win.probeWindow === reopened, "stale watchdog must not close the reopened window")
precondition(!win.probeClosing && !win.probePendingOpen)
print("PASS crash-fallback-replays-pending")

// Cleanup: close the reopened window (its pagehide may or may not run; both paths end).
win.probeRequestClose()
precondition(pump(until: { win.probeWindow == nil && !win.probeClosing }, timeout: 5), "final close must converge")
print("PASS mini-quick-chat-native behavior")
exit(0)
