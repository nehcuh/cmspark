import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// Temporary non-product acceptance driver for issue #918. It only addresses the
// packaged tray PID supplied by the isolated runner and one fictional target window.
private struct Refusal: Error, CustomStringConvertible {
  let description: String
}

private struct OwnedWindow {
  let number: Int
  let title: String
  let frame: CGRect
}

private func emit(id: String = "", phase: String, fields: [String: Any] = [:]) {
  var value: [String: Any] = ["phase": phase]
  if !id.isEmpty { value["id"] = id }
  for (key, item) in fields { value[key] = item }
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  FileHandle.standardOutput.write(Data("MINI918 ".utf8))
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

private func pause(_ seconds: Double) {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
}

private func until(_ description: String, timeout: Double = 10, _ body: () -> Bool) throws {
  let deadline = Date(timeIntervalSinceNow: timeout)
  while Date() < deadline {
    if body() { return }
    pause(0.03)
  }
  throw Refusal(description: description)
}

private func windows(pid: pid_t) -> [OwnedWindow] {
  let raw = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return raw.compactMap { row in
    guard (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
          (row[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue != false,
          let bounds = row[kCGWindowBounds as String] as? [String: Any],
          let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
    return OwnedWindow(number: (row[kCGWindowNumber as String] as? NSNumber)?.intValue ?? 0,
                       title: row[kCGWindowName as String] as? String ?? "", frame: frame)
  }
}

private func named(_ title: String, pid: pid_t) -> OwnedWindow? {
  windows(pid: pid).first { $0.title == title }
}

private func frameFields(_ frame: CGRect) -> [String: Any] {
  ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
}

private func axValue(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
  return value
}

private func axString(_ element: AXUIElement, _ attribute: String) -> String {
  axValue(element, attribute) as? String ?? ""
}

private let axChildrenAttribute = "AXChildren"
private let axRoleAttribute = "AXRole"
private let axTitleAttribute = "AXTitle"
private let axSubroleAttribute = "AXSubrole"
private let axDescriptionAttribute = "AXDescription"
private let axHelpAttribute = "AXHelp"
private let axLabelAttribute = "AXLabel"
private let axExtrasMenuBarAttribute = "AXExtrasMenuBar"
private let axMenuBarAttribute = "AXMenuBar"

private func axChildren(_ element: AXUIElement) -> [AXUIElement] {
  axValue(element, axChildrenAttribute) as? [AXUIElement] ?? []
}

private func axRole(_ element: AXUIElement) -> String { axString(element, axRoleAttribute) }
private func axTitle(_ element: AXUIElement) -> String { axString(element, axTitleAttribute) }

private func axPress(_ element: AXUIElement) throws {
  let result = AXUIElementPerformAction(element, "AXPress" as CFString)
  guard result == .success else { throw Refusal(description: "AXPress failed: \(result.rawValue)") }
}

private func walkAX(_ root: AXUIElement, depth: Int = 0, visit: (AXUIElement, Int) -> Void) {
  guard depth <= 9 else { return }
  visit(root, depth)
  for child in axChildren(root).prefix(160) { walkAX(child, depth: depth + 1, visit: visit) }
}

@main
private enum MiniReleaseDriver {
  static let app = NSApplication.shared
  static var trayPid: pid_t = 0
  static var trayApp: AXUIElement!
  static var browserApp: AXUIElement?
  static var draggedFrame: CGRect?
  static var target: NSWindow?
  static var commandSerial = 0

  static func statusItem() throws -> AXUIElement {
    var candidates: [AXUIElement] = []
    let roots = [trayApp!] + [axExtrasMenuBarAttribute, axMenuBarAttribute].compactMap { attribute -> AXUIElement? in
      guard let value = axValue(trayApp, attribute) else { return nil }
      return (value as! AXUIElement)
    }
    for root in roots {
      walkAX(root) { element, _ in
        let role = axRole(element)
        guard role == "AXMenuBarItem" || axString(element, axSubroleAttribute) == "AXMenuExtra" else { return }
        let text = [axTitleAttribute, axDescriptionAttribute, axHelpAttribute, axLabelAttribute]
          .map { axString(element, $0) }.joined(separator: " ")
        if text.contains("CMspark") { candidates.append(element) }
      }
    }
    if candidates.isEmpty {
      for root in roots {
        walkAX(root) { element, _ in if axRole(element) == "AXMenuBarItem" { candidates.append(element) } }
      }
    }
    guard let first = candidates.first, candidates.allSatisfy({ CFEqual($0, first) }) else {
      throw Refusal(description: "owned tray status item count=\(candidates.count)")
    }
    return first
  }

  static func debugAX() {
    let roots = [trayApp!] + [axExtrasMenuBarAttribute, axMenuBarAttribute].compactMap { attribute -> AXUIElement? in
      guard let value = axValue(trayApp, attribute) else { return nil }
      return (value as! AXUIElement)
    }
    var rows: [[String: Any]] = []
    for root in roots {
      walkAX(root) { element, depth in
        guard rows.count < 180 else { return }
        rows.append(["depth": depth, "role": axRole(element), "subrole": axString(element, axSubroleAttribute),
                     "title": axTitle(element), "description": axString(element, axDescriptionAttribute),
                     "help": axString(element, axHelpAttribute)])
      }
    }
    emit(phase: "ax-tree", fields: ["rows": rows])
  }

  static func menuItem(_ title: String) -> AXUIElement? {
    var found: AXUIElement?
    walkAX(trayApp) { element, _ in
      if found == nil, axRole(element) == "AXMenuItem", axTitle(element) == title { found = element }
    }
    return found
  }

  static func trayMenuItem(_ title: String) throws -> AXUIElement {
    let item = try statusItem()
    do {
      try axPress(item)
    } catch {
      _ = AXUIElementPerformAction(item, "AXShowMenu" as CFString)
    }
    // NSMenu items can remain in the AX tree while the menu is closed. Give the
    // real status menu a tracking turn before pressing the item.
    pause(0.35)
    do {
      try until("tray menu item did not appear: \(title)", timeout: 2) { menuItem(title) != nil }
    } catch {
      _ = AXUIElementPerformAction(item, "AXShowMenu" as CFString)
      pause(0.35)
      try until("tray menu item did not appear after AXShowMenu: \(title)") { menuItem(title) != nil }
    }
    return menuItem(title)!
  }

  static func trayAction(_ title: String) throws {
    let status = try statusItem()
    let item = try trayMenuItem(title)
    do {
      try axPress(item)
    } catch {
      _ = AXUIElementPerformAction(status, "AXShowMenu" as CFString)
      pause(0.35)
      guard let reopened = menuItem(title) else { throw Refusal(description: "menu item absent after AXShowMenu: \(title)") }
      try axPress(reopened)
    }
    pause(0.2)
  }

  static func orb() throws -> OwnedWindow {
    guard let value = named("CMspark Mini", pid: trayPid) else { throw Refusal(description: "owned orb is absent") }
    return value
  }

  static func fan() -> OwnedWindow? { named("CMspark Mini 操作", pid: trayPid) }

  static func mouse(_ type: CGEventType, _ point: CGPoint, pid: pid_t? = nil) {
    let event = CGEvent(mouseEventSource: CGEventSource(stateID: .combinedSessionState), mouseType: type,
                        mouseCursorPosition: point, mouseButton: .left)!
    // Callers verify the target window belongs to pid before using its geometry.
    // The dedicated hosted GUI has no live user desktop, so route real HID input
    // through WindowServer rather than relying on postToPid's process queue.
    _ = pid
    event.post(tap: .cghidEventTap)
  }

  static func click(_ point: CGPoint, pid: pid_t? = nil) {
    mouse(.mouseMoved, point, pid: pid)
    pause(0.06)
    mouse(.leftMouseDown, point, pid: pid)
    pause(0.07)
    mouse(.leftMouseUp, point, pid: pid)
    pause(0.15)
  }

  static func openFan() throws {
    for attempt in 1...4 {
      let current = try orb()
      click(CGPoint(x: current.frame.midX, y: current.frame.midY), pid: trayPid)
      if fan() != nil { return }
      emit(phase: "fan-retry", fields: ["attempt": attempt])
      pause(0.5)
    }
    throw Refusal(description: "owned fan did not open")
  }

  static func fanPoint(_ x: CGFloat, _ y: CGFloat) throws -> CGPoint {
    let current = try orb()
    guard let open = fan() else { throw Refusal(description: "fan closed before target selection") }
    guard let primary = NSScreen.screens.first else { throw Refusal(description: "no owned screen geometry") }
    let cocoa = CGPoint(x: current.frame.midX, y: primary.frame.maxY - current.frame.midY)
    let screen = NSScreen.screens.first { $0.frame.contains(cocoa) } ?? primary
    let sx: CGFloat = cocoa.x < screen.visibleFrame.midX ? 1 : -1
    let sy: CGFloat = cocoa.y < screen.visibleFrame.midY ? 1 : -1
    let point = CGPoint(x: current.frame.midX + sx * x, y: current.frame.midY - sy * y)
    guard open.frame.insetBy(dx: -2, dy: -2).contains(point) else {
      throw Refusal(description: "fan target escaped owned window: \(NSStringFromPoint(point)) fan=\(NSStringFromRect(open.frame))")
    }
    return point
  }

  static func choose(_ x: CGFloat, _ y: CGFloat) throws {
    let point = try fanPoint(x, y)
    click(point, pid: trayPid)
  }

  static func keyEscape(pid: pid_t? = nil) {
    let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .combinedSessionState), virtualKey: 53, keyDown: true)!
    if let pid { event.postToPid(pid) } else { event.post(tap: .cghidEventTap) }
    pause(0.05)
    let up = CGEvent(keyboardEventSource: CGEventSource(stateID: .combinedSessionState), virtualKey: 53, keyDown: false)!
    if let pid { up.postToPid(pid) } else { up.post(tap: .cghidEventTap) }
  }

  static func commandW() {
    let source = CGEventSource(stateID: .combinedSessionState)
    let down = CGEvent(keyboardEventSource: source, virtualKey: 13, keyDown: true)!
    down.flags = .maskCommand
    down.post(tap: .cghidEventTap)
    let up = CGEvent(keyboardEventSource: source, virtualKey: 13, keyDown: false)!
    up.flags = .maskCommand
    up.post(tap: .cghidEventTap)
  }

  static func closeNative(_ title: String) throws {
    guard named(title, pid: trayPid) != nil else { throw Refusal(description: "native window already absent: \(title)") }
    commandW()
    try until("native window survived Command-W: \(title)", timeout: 8) { named(title, pid: trayPid) == nil }
  }

  static func closeNativeWithButton(_ title: String) throws {
    var window: AXUIElement?
    walkAX(trayApp) { element, _ in
      if window == nil, axRole(element) == "AXWindow", axTitle(element) == title { window = element }
    }
    guard let window else { throw Refusal(description: "native AX window absent: \(title)") }
    var closeButtons: [AXUIElement] = []
    walkAX(window) { element, _ in
      if axRole(element) == "AXButton", axString(element, axSubroleAttribute) == "AXCloseButton" { closeButtons.append(element) }
    }
    guard closeButtons.count == 1 else { throw Refusal(description: "native close button count=\(closeButtons.count): \(title)") }
    try axPress(closeButtons[0])
    try until("native window survived close button: \(title)", timeout: 8) { named(title, pid: trayPid) == nil }
  }

  static func makeTarget() throws -> CGRect {
    if target == nil {
      guard let primary = NSScreen.screens.first else { throw Refusal(description: "target has no screen") }
      let frame = NSRect(x: 160, y: primary.frame.maxY - 420, width: 480, height: 260)
      let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.title = "CMspark Owned Synthetic 918"
      window.backgroundColor = NSColor(deviceRed: 32.0 / 255.0, green: 192.0 / 255.0, blue: 96.0 / 255.0, alpha: 1)
      window.level = .floating
      window.isReleasedWhenClosed = false
      let label = NSTextField(wrappingLabelWithString: "OWNED MINI 918\n虚构靶窗 / SYNTHETIC ONLY\nNo online data")
      label.font = .systemFont(ofSize: 25, weight: .semibold)
      label.alignment = .center
      label.frame = NSRect(x: 20, y: 55, width: 440, height: 170)
      window.contentView = NSView(frame: NSRect(origin: .zero, size: frame.size))
      window.contentView?.addSubview(label)
      window.orderFrontRegardless()
      target = window
      pause(0.4)
    }
    guard let target, let primary = NSScreen.screens.first else { throw Refusal(description: "target unavailable") }
    return CGRect(x: target.frame.minX, y: primary.frame.maxY - target.frame.maxY,
                  width: target.frame.width, height: target.frame.height)
  }

  static func capture(cancel: Bool) throws {
    guard CGPreflightScreenCaptureAccess() else { throw Refusal(description: "screen capture was not pre-authorized") }
    let targetFrame = try makeTarget()
    try openFan()
    try choose(108, 64)
    guard fan() != nil else { throw Refusal(description: "screenshot branch closed before leaf selection") }
    try choose(244, 203)
    pause(0.8)
    if cancel {
      keyEscape()
      try until("orb did not return after screenshot cancellation") { named("CMspark Mini", pid: trayPid) != nil }
      emit(phase: "screenshot-cancelled", fields: ["target": frameFields(targetFrame)])
      return
    }
    let start = CGPoint(x: targetFrame.minX + 35, y: targetFrame.minY + 40)
    let end = CGPoint(x: targetFrame.minX + 425, y: targetFrame.minY + 205)
    mouse(.mouseMoved, start)
    pause(0.25)
    mouse(.leftMouseDown, start)
    pause(0.25)
    // The system selection UI needs a continuous drag trajectory, not one distant jump.
    for step in 1...12 {
      let progress = CGFloat(step) / 12.0
      let point = CGPoint(x: start.x + (end.x - start.x) * progress,
                          y: start.y + (end.y - start.y) * progress)
      mouse(.leftMouseDragged, point)
      pause(0.06)
    }
    pause(0.25)
    mouse(.leftMouseUp, end)
    emit(phase: "screenshot-dragged", fields: ["target": frameFields(targetFrame),
      "selection": ["x": start.x, "y": start.y, "width": end.x - start.x, "height": end.y - start.y]])
  }

  static func dragOrb() throws {
    let before = try orb().frame
    let start = CGPoint(x: before.midX, y: before.midY)
    let end = CGPoint(x: start.x - 90, y: start.y - 60)
    mouse(.mouseMoved, start, pid: trayPid)
    mouse(.leftMouseDown, start, pid: trayPid)
    pause(0.1)
    mouse(.leftMouseDragged, end, pid: trayPid)
    pause(0.1)
    mouse(.leftMouseUp, end, pid: trayPid)
    pause(0.4)
    let after = try orb().frame
    guard abs(after.minX - before.minX) >= 60, abs(after.minY - before.minY) >= 40 else {
      throw Refusal(description: "orb did not move: before=\(NSStringFromRect(before)) after=\(NSStringFromRect(after))")
    }
    draggedFrame = after
    emit(phase: "orb-dragged", fields: ["before": frameFields(before), "after": frameFields(after)])
  }

  static func perform(_ id: String, _ command: String) throws {
    switch command {
    case "debug":
      debugAX()
      emit(id: id, phase: "done", fields: ["command": command])
    case "enable":
      guard named("CMspark Mini", pid: trayPid) == nil else { throw Refusal(description: "orb was not initially hidden") }
      try trayAction("显示 Mini 桌面小球")
      try until("tray enable did not show orb") { named("CMspark Mini", pid: trayPid) != nil }
      emit(id: id, phase: "done", fields: ["command": command, "orb": frameFields(try orb().frame)])
    case "chat":
      try openFan(); try choose(113, 7)
      try until("quick chat did not open") { named("CMspark快速对话", pid: trayPid) != nil }
      let window = named("CMspark快速对话", pid: trayPid)!
      emit(id: id, phase: "done", fields: ["command": command, "window": frameFields(window.frame)])
    case "chat-close":
      try closeNative("CMspark快速对话")
      emit(id: id, phase: "done", fields: ["command": command, "closed": true])
    case "meeting":
      try openFan(); try choose(44, 203)
      try until("meeting did not open") { named("CMspark · 会议记录", pid: trayPid) != nil }
      let window = named("CMspark · 会议记录", pid: trayPid)!
      emit(id: id, phase: "done", fields: ["command": command, "window": frameFields(window.frame)])
    case "meeting-close":
      try closeNativeWithButton("CMspark · 会议记录")
      emit(id: id, phase: "done", fields: ["command": command, "closed": true])
    case "search":
      try openFan(); try choose(72, 125)
      emit(id: id, phase: "done", fields: ["command": command, "clicked": true])
    case "todo-cancel":
      try capture(cancel: true)
      emit(id: id, phase: "done", fields: ["command": command, "cancelled": true])
    case "todo":
      try capture(cancel: false)
      emit(id: id, phase: "done", fields: ["command": command, "dragged": true])
    case "browser-dialogs":
      guard let browserApp else { throw Refusal(description: "isolated browser PID was not supplied") }
      var rows: [[String: String]] = []
      let needles = ["local network", "本地网络", "allow", "deny", "block", "允许", "阻止", "不允许"]
      walkAX(browserApp) { element, _ in
        let role = axRole(element)
        let values = [axTitle(element), axString(element, axDescriptionAttribute),
          axString(element, "AXValue"), axString(element, axHelpAttribute)]
        let text = values.filter { !$0.isEmpty }.joined(separator: " / ")
        let lower = text.lowercased()
        guard needles.contains(where: { lower.contains($0) }) else { return }
        rows.append(["role": role, "text": text])
      }
      emit(id: id, phase: "done", fields: ["command": command, "prompts": rows])
    case "capture-state":
      emit(id: id, phase: "done", fields: ["command": command, "orbVisible": named("CMspark Mini", pid: trayPid) != nil])
    case "capture-cancel":
      keyEscape()
      try until("orb did not return after incomplete capture cleanup") { named("CMspark Mini", pid: trayPid) != nil }
      emit(id: id, phase: "done", fields: ["command": command, "cancelled": true])
    case "cancel":
      try openFan(); keyEscape(pid: trayPid)
      try until("Escape did not dismiss fan") { fan() == nil }
      emit(id: id, phase: "done", fields: ["command": command, "orbVisible": named("CMspark Mini", pid: trayPid) != nil])
    case "drag":
      try dragOrb()
      emit(id: id, phase: "done", fields: ["command": command, "frame": frameFields(draggedFrame!)])
    case "hide":
      try trayAction("显示 Mini 桌面小球")
      try until("tray hide left orb visible") { named("CMspark Mini", pid: trayPid) == nil }
      emit(id: id, phase: "done", fields: ["command": command, "hidden": true])
    case "show":
      try trayAction("显示 Mini 桌面小球")
      try until("tray show did not restore orb") { named("CMspark Mini", pid: trayPid) != nil }
      let current = try orb().frame
      if let draggedFrame {
        guard abs(current.minX - draggedFrame.minX) < 2, abs(current.minY - draggedFrame.minY) < 2 else {
          throw Refusal(description: "hide/show changed saved position")
        }
      }
      emit(id: id, phase: "done", fields: ["command": command, "frame": frameFields(current)])
    case "restore":
      let current = try orb().frame
      emit(id: id, phase: "done", fields: ["command": command, "frame": frameFields(current)])
    case "quit":
      try trayAction("退出（停止服务）")
      emit(id: id, phase: "done", fields: ["command": command, "selected": true])
    default:
      throw Refusal(description: "unknown command: \(command)")
    }
  }

  static func main() {
    do {
      app.setActivationPolicy(.accessory)
      app.finishLaunching()
      guard (CommandLine.arguments.count == 2 || CommandLine.arguments.count == 3), let pid = Int32(CommandLine.arguments[1]) else {
        throw Refusal(description: "usage: driver <packaged-tray-pid> [isolated-browser-pid]")
      }
      trayPid = pid
      trayApp = AXUIElementCreateApplication(pid)
      if CommandLine.arguments.count == 3, let browserPid = Int32(CommandLine.arguments[2]) {
        browserApp = AXUIElementCreateApplication(browserPid)
      }
      emit(phase: "ready", fields: ["pid": pid, "axTrusted": AXIsProcessTrusted(),
        "screenCapture": CGPreflightScreenCaptureAccess(), "browserBound": browserApp != nil])
      guard AXIsProcessTrusted() else { throw Refusal(description: "driver lacks pre-existing accessibility trust") }
      while let line = readLine(strippingNewline: true) {
        let parts = line.split(separator: " ", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { continue }
        let id = parts[0], command = parts[1]
        do { try perform(id, command) }
        catch {
          emit(id: id, phase: "error", fields: ["command": command, "error": String(describing: error)])
          debugAX()
          exit(2)
        }
      }
    } catch {
      emit(phase: "fatal", fields: ["error": String(describing: error)])
      exit(2)
    }
  }
}
