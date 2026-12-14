import AppKit
import Foundation

@main
enum MiniNativeTest {
  static func main() {
    func phase(_ name: String) {
      FileHandle.standardOutput.write(Data("MINI_DRIVER \(name)\n".utf8))
    }
    phase("launch")
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    app.finishLaunching()
    let delegate = TrayDelegate()
    let menu = buildMenu(target: delegate, action: #selector(TrayDelegate.menuAction(_:)))
    let toggle = menu.item(withTitle: "显示 Mini 桌面浮窗")!
    precondition(toggle.state == .off)
    menu.performActionForItem(at: menu.index(of: toggle))
    func visible(_ value: Bool) { handleCommand("mini", json: ["visible": value], delegate: delegate) }
    visible(true)
    let panel = app.windows.first { $0.title == "CMspark Mini" } as! NSPanel
    let button = panel.contentView as! NSButton
    if CommandLine.arguments.contains("--restored-position") {
      phase("restore-visible")
      precondition(panel.isVisible)
      delegate.shutdown()
      phase("shutdown-complete")
      return
    }
    precondition(panel.isVisible && panel.level == .floating && panel.collectionBehavior.contains(.canJoinAllSpaces))
    precondition(panel.styleMask.contains(.nonactivatingPanel))
    // Exercise AppKit's actual decoded image and composed control, including the
    // click target outside the ears. A solid tile, vanished asset or status mark
    // must not pass even if the surrounding window still accepts a click.
    func rendered(_ view: NSView) -> NSBitmapImageRep {
      view.layoutSubtreeIfNeeded()
      view.displayIfNeeded()
      let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
      view.cacheDisplay(in: view.bounds, to: rep)
      return rep
    }
    func hover(_ inside: Bool) {
      let event = NSEvent.enterExitEvent(with: inside ? .mouseEntered : .mouseExited,
        location: NSPoint(x: 23, y: 23), modifierFlags: [], timestamp: 0, windowNumber: panel.windowNumber,
        context: nil, eventNumber: 0, trackingNumber: 0, userData: nil)!
      if inside { button.mouseEntered(with: event) } else { button.mouseExited(with: event) }
    }
    hover(false)
    let idle = button.image!
    precondition(button.bounds.size == NSSize(width: 46, height: 46) && idle.size == button.bounds.size)
    let face = rendered(button)
    func alpha(_ x: Int, _ y: Int) -> CGFloat {
      face.colorAt(x: x * face.pixelsWide / 46, y: y * face.pixelsHigh / 46)!.alphaComponent
    }
    precondition(alpha(8, 10) > 0.7 && alpha(38, 10) > 0.7)
    precondition(alpha(23, 4) > 0 && alpha(23, 4) < 0.05)
    let workspace = NSWorkspace.shared
    let opaque = workspace.accessibilityDisplayShouldIncreaseContrast || workspace.accessibilityDisplayShouldReduceTransparency
    precondition(opaque ? alpha(10, 23) > 0.98 : (0.7...0.9).contains(alpha(10, 23)))
    hover(true)
    let smile = button.image!
    precondition(smile.tiffRepresentation != idle.tiffRepresentation)
    hover(false)
    precondition(button.image === idle)
    precondition(buildMenu(target: delegate, action: #selector(TrayDelegate.menuAction(_:))).item(withTitle: toggle.title)?.state == .on)
    func event(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) -> NSEvent {
      NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: y), modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil,
        eventNumber: 0, clickCount: 1, pressure: 1)!
    }
    func fan() -> NSWindow? { app.windows.first { $0.title == "CMspark Mini 操作" && $0.isVisible } }
    func clickOrb() -> NSWindow {
      app.sendEvent(event(.leftMouseDown, 23, 23))
      app.sendEvent(event(.leftMouseUp, 23, 23))
      guard let open = fan() else { fatalError("Click did not open menu") }
      return open
    }
    func keyEscape(_ window: NSWindow) {
      window.sendEvent(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
        isARepeat: false, keyCode: 53)!)
    }
    phase("click-escape")
    let open = clickOrb()
    precondition(button.image === smile)
    let fanPixels = rendered(open.contentView!)
    let localCenter = open.convertPoint(fromScreen: NSPoint(x: panel.frame.midX, y: panel.frame.midY))
    let ix = Int(localCenter.x * CGFloat(fanPixels.pixelsWide) / open.frame.width)
    let iy = Int((open.frame.height - localCenter.y) * CGFloat(fanPixels.pixelsHigh) / open.frame.height)
    for dx in -5...5 {
      for dy in -5...5 {
        precondition(fanPixels.colorAt(x: ix + dx, y: iy + dy)!.alphaComponent < 0.05, "Menu covers the Mini face")
      }
    }
    keyEscape(open)
    precondition(button.image === idle)
    phase("long-press")
    app.sendEvent(event(.leftMouseDown, 23, 23))
    RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.55))
    precondition(fan() == nil)
    app.sendEvent(event(.leftMouseUp, 23, 23))
    precondition(fan() == nil)
    phase("drag")
    let before = panel.frame.origin
    app.sendEvent(event(.leftMouseDown, 22, 22))
    app.sendEvent(event(.leftMouseDragged, -24, 42))
    app.sendEvent(event(.leftMouseUp, 22, 22))
    let after = panel.frame.origin
    precondition(after != before && fan() == nil)
    phase("show-saved-position")
    visible(false); precondition(!panel.isVisible)
    visible(true); precondition(hypot(after.x-panel.frame.minX, after.y-panel.frame.minY) < 2)
    let sx: CGFloat = panel.frame.midX < panel.screen!.visibleFrame.midX ? 1 : -1
    let sy: CGFloat = panel.frame.midY < panel.screen!.visibleFrame.midY ? 1 : -1
    func click(_ window: NSWindow, _ x: CGFloat, _ y: CGFloat) {
      let point = window.convertPoint(fromScreen: NSPoint(x:panel.frame.midX+x*sx, y:panel.frame.midY+y*sy))
      for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
        window.sendEvent(NSEvent.mouseEvent(with:type, location:point, modifierFlags:[], timestamp:0,
          windowNumber:window.windowNumber, context:nil, eventNumber:0, clickCount:1, pressure:1)!)
      }
    }
    for (x,y,capture,stage) in [(244,203,true,"fan-todo"),(113,7,false,"fan-chat"),
      (72,125,false,"fan-search"),(58,164,false,"fan-translate"),(44,203,false,"fan-meeting"),
      (244,164,true,"fan-ask"),(244,125,true,"fan-translate-image"),(244,86,true,"fan-ocr"),
      (244,47,true,"fan-capture")] {
      phase(stage)
      let open = clickOrb()
      if capture { click(open,108,64); precondition(open.isVisible) }
      click(open,CGFloat(x),CGFloat(y))
      precondition(!open.isVisible && panel.isVisible != capture)
      visible(true)
    }
    phase("fan-center")
    let returned = clickOrb()
    click(returned,0,0)
    precondition(!returned.isVisible && panel.isVisible)
    precondition(panel.frame.origin == after)

    // Use AppKit's menu tracking hook. The OS menu is populated by the real button.
    var action: String? = "chat"
    var visits = 0
    var delayed = false
    let tracking = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification,
      object: nil, queue: nil) { notification in
        guard let menu = notification.object as? NSMenu else { return }
        if delayed, menu.items.first?.title == "框选后 3 秒" {
          let actions = menu.items[0].submenu!
          let timer = Timer(timeInterval: 0.04, repeats: false) { _ in
            menu.cancelTracking()
            actions.performActionForItem(at: actions.items.firstIndex { $0.representedObject as? String == "capture:3" }!)
          }
          RunLoop.main.add(timer, forMode: .common)
          return
        }
        guard menu.items.first?.representedObject as? String == "chat" else { return }
        precondition(Set(menu.items.compactMap { $0.representedObject as? String }) ==
                     Set(["chat", "search", "translate", "meeting", "todo", "ask", "translate_image", "ocr", "capture"]))
        visits += 1
        let timer = Timer(timeInterval: 0.04, repeats: false) { _ in
          menu.cancelTracking()
          if let action, let index = menu.items.firstIndex(where: { $0.representedObject as? String == action }) {
            menu.performActionForItem(at: index)
          }
        }
        RunLoop.main.add(timer, forMode: .common)
      }
    let timeout = Timer(timeInterval: 5, repeats: false) { _ in fatalError("Mini menu tracking timed out") }
    RunLoop.main.add(timeout, forMode: .common)
    phase("menu-select")
    button.rightMouseDown(with: event(.rightMouseDown, 22, 22))
    action = nil
    phase("menu-cancel")
    button.rightMouseDown(with: event(.rightMouseDown, 22, 22))
    precondition(visits == 2 && panel.isVisible)
    delayed = true
    func openPicker() -> NSWindow {
      let open = clickOrb()
      click(open,108,64)
      click(open,244,8)
      guard let picker = app.windows.first(where: { $0.isVisible && $0.title == "CMspark Mini 选区" }) else { fatalError("missing delayed region picker") }
      precondition(!panel.isVisible && !open.isVisible)
      return picker
    }
    phase("picker-cancel")
    let cancelledPicker = openPicker()
    // Exercise the menu handoff without waiting for the panel to become key.
    precondition(cancelledPicker.firstResponder === cancelledPicker.contentView)
    keyEscape(cancelledPicker)
    precondition(!app.windows.contains { $0.isVisible && $0.title == "CMspark Mini 选区" },
                 "Esc left a delayed capture picker visible")
    precondition(panel.isVisible, "Esc did not restore Mini")
    phase("picker-select")
    let picker = openPicker()
    phase("picker-drag")
    let v = picker.contentView!
    for (type,p) in [(NSEvent.EventType.leftMouseDown, NSPoint(x: 32,y: 32)),(.leftMouseDragged,NSPoint(x: 83,y: 67)),(.leftMouseUp,NSPoint(x: 83,y: 67))] {
      let e = NSEvent.mouseEvent(with:type,location:p,modifierFlags:[],timestamp:0,windowNumber:picker.windowNumber,
        context:nil,eventNumber:0,clickCount:1,pressure:1)!
      if type == .leftMouseDown { v.mouseDown(with:e) } else if type == .leftMouseUp { v.mouseUp(with:e) } else { v.mouseDragged(with:e) }
    }
    precondition(!picker.isVisible && !panel.isVisible)
    visible(true)
    phase("shutdown")
    NotificationCenter.default.removeObserver(tracking)
    timeout.invalidate()
    delegate.shutdown()
    precondition(!panel.isVisible)
    phase("shutdown-complete")
    print("PASS macOS Mini click, drag/restore, long press, native menu actions, cancel and quit")
  }
}
