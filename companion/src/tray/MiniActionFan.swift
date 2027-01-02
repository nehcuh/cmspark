import AppKit

enum MiniAppearance {
  static let accent = NSColor(srgbRed: 76/255, green: 58/255, blue: 192/255, alpha: 1)
  static var primary: NSColor { NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast ? .selectedControlColor : accent }
  static var onPrimary: NSColor { NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast ? .selectedControlTextColor : .white }

  // The Swift tray also runs as a standalone executable. Keep this self-contained
  // SVG in the binary so the Mini doesn't need a bundle, file lookup or WebView.
  static func cat(smiling: Bool, opaque: Bool, badge: String = "") -> NSImage? {
    let eyes = smiling
      ? ##"<path d="M11.7 24Q14.4 19.4 17.1 24M28.9 24Q31.6 19.4 34.3 24" fill="none" stroke="#fffdf7" stroke-width="2.3" stroke-linecap="round"/>"##
      : ##"<ellipse cx="14.6" cy="23.4" rx="2.1" ry="3.1" fill="#fffdf7"/><ellipse cx="31.4" cy="23.4" rx="2.1" ry="3.1" fill="#fffdf7"/>"##
    let opacity = opaque ? "1" : smiling ? "0.96" : "0.82"
    let svg = ##"""
    <svg xmlns="http://www.w3.org/2000/svg" width="46" height="46" viewBox="0 0 46 46">
      <defs>
        <linearGradient id="fur" x1="0" y1="0" x2=".25" y2="1">
          <stop stop-color="#8271ed"/>
          <stop offset=".6" stop-color="#483897"/>
          <stop offset="1" stop-color="#282558"/>
        </linearGradient>
      </defs>
      <path d="M5.3 18.2C5 13 4.6 4.3 7.1 4.1Q9.4 3.7 17 10Q23 8.6 29 10Q36.5 3.7 39 4.1C41.4 4.3 41 13 40.7 18.2C47.5 31.3 39.6 39 23 39C6.4 39 -1.5 31.3 5.3 18.2Z"
            fill="url(#fur)" fill-opacity="\##(opacity)" stroke="#f7f3ff" stroke-width="1.55"/>
      <path d="M8.4 14.9Q7.5 9.8 8.5 8.2Q9.4 8.3 13.3 11.9ZM37.6 14.9Q38.5 9.8 37.5 8.2Q36.6 8.3 32.7 11.9Z" fill="#ffc2c4"/>
      <path d="M23 11.4Q23.5 15.5 27.5 16Q23.5 16.5 23 20.6Q22.5 16.5 18.5 16Q22.5 15.5 23 11.4" fill="#95ffdf"/>
      \##(eyes)
      <path d="M19.2 27.3Q20.6 30.4 23 27.5Q25.4 30.4 26.8 27.3" fill="none" stroke="#fffdf7" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
      <g fill="#ffb8c4" fill-opacity=".87">
        <ellipse cx="10.6" cy="28.2" rx="2.5" ry="1.3"/>
        <ellipse cx="35.4" cy="28.2" rx="2.5" ry="1.3"/>
      </g>
      <path d="M10 38.8C9.6 33.5 18.4 32 18.5 38.8C18.6 42.1 10.3 42.3 10 38.8ZM36 38.8C36.4 33.5 27.6 32 27.5 38.8C27.4 42.1 35.7 42.3 36 38.8Z"
            fill="#d9d2ff" stroke="#fffaf7" stroke-width="1.3"/>
      \##(badge)
    </svg>
    """##
    return NSImage(data: Data(svg.utf8))
  }
}

// A click opens the fan. Hover reveals the screenshot branch and a second click selects a leaf.
final class MiniActionFan: NSPanel {
  private let canvas: MiniFanView
  var onCancel: (() -> Void)?
  var onChoose: ((String) -> Void)?
  private var outside: Any?

  init(orb: NSWindow, screen: NSScreen) {
    let work = screen.visibleFrame
    let anchor = NSPoint(x: orb.frame.midX, y: orb.frame.midY)
    let sx: CGFloat = anchor.x < work.midX ? 1 : -1
    let sy: CGFloat = anchor.y < work.midY ? 1 : -1
    let far = NSPoint(x: anchor.x + sx * 284, y: anchor.y + sy * 205)
    let frame = NSRect(x: min(anchor.x, far.x) - 24, y: min(anchor.y, far.y) - 24,
                       width: abs(far.x - anchor.x) + 48, height: abs(far.y - anchor.y) + 48).intersection(work)
    canvas = MiniFanView(frame: NSRect(origin: .zero, size: frame.size),
                         anchor: NSPoint(x: anchor.x - frame.minX, y: anchor.y - frame.minY), sx: sx, sy: sy)
    super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    title = "CMspark Mini 操作"
    isOpaque = false
    backgroundColor = .clear
    hasShadow = false
    acceptsMouseMovedEvents = true
    hidesOnDeactivate = false
    isReleasedWhenClosed = false
    level = orb.level
    collectionBehavior = orb.collectionBehavior
    contentView = canvas
    canvas.clicked = { [weak self] hit in
      if hit == "shot" { return }
      if let hit { self?.onChoose?(hit) } else { self?.onCancel?() }
    }
    outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in self?.onCancel?() }
  }

  override func close() {
    if let outside { NSEvent.removeMonitor(outside); self.outside = nil }
    super.close()
  }

  override func resignKey() {
    super.resignKey()
    onCancel?()
  }

  override var canBecomeKey: Bool { true }

  override func sendEvent(_ event: NSEvent) {
    if event.type == .keyDown && event.keyCode == 53 { onCancel?(); return }
    super.sendEvent(event)
  }

}

final class MiniFanView: NSView {
  private struct Item {
    let id: String, label: String
    let center: NSPoint
    let origin: NSPoint
    let chip: NSRect
    let slice: NSBezierPath
    let child: Bool
  }
  private let anchor: NSPoint
  var clicked: ((String?) -> Void)?
  private var items: [Item] = []
  private var branchOpen = false
  private var hot: String?

  init(frame: NSRect, anchor: NSPoint, sx: CGFloat, sy: CGFloat) {
    self.anchor = anchor
    super.init(frame: frame)
    // Mirror the two levels into the open quadrant of the orb's display.
    func point(_ x: CGFloat, _ y: CGFloat, width: CGFloat = 108) -> NSPoint {
      let halfWidth = width / 2 + 2
      return NSPoint(x: max(halfWidth, min(frame.width - halfWidth, anchor.x + x * sx)),
                     y: max(19.5, min(frame.height - 19.5, anchor.y + y * sy)))
    }
    let shot = point(108, 64, width: 99)
    func add(_ id: String, _ label: String, _ center: NSPoint, width: CGFloat = 108, child: Bool = false) {
      let origin = child ? shot : anchor
      let angle = atan2(center.y - origin.y, center.x - origin.x) * 180 / .pi
      let inner: CGFloat = child ? 35 : 26
      let outer = hypot(center.x - origin.x, center.y - origin.y) + 12
      let spread: CGFloat = child ? 10 : 9
      let slice = NSBezierPath()
      slice.appendArc(withCenter: origin, radius: outer, startAngle: angle-spread, endAngle: angle+spread)
      slice.appendArc(withCenter: origin, radius: inner, startAngle: angle+spread, endAngle: angle-spread, clockwise: true)
      slice.close()
      let chip = NSRect(x: center.x-width/2, y: center.y-17.5, width: width, height: 35)
      items.append(Item(id: id, label: label, center: center, origin: origin, chip: chip, slice: slice, child: child))
    }
    add("chat", "快速对话", point(113, 7, width: 105), width: 105)
    add("shot", sx > 0 ? "截图  ›" : "‹  截图", shot, width: 99)
    add("search", "资料搜索", point(72, 125, width: 113), width: 113)
    add("translate", "快速翻译", point(58, 164), width: 108)
    add("meeting", "会议记录", point(44, 203, width: 116), width: 116)
    add("todo", "抽取待办", point(244, 203), child: true)
    add("ask", "询问图片", point(244, 164), child: true)
    add("translate_image", "截图翻译", point(244, 125), child: true)
    add("ocr", "识别文字", point(244, 86), child: true)
    add("capture", "仅截图", point(244, 47), child: true)
    add("delay", "延时截图", point(244, 8), child: true)
  }

  required init?(coder: NSCoder) { fatalError("MiniFanView is created programmatically") }

  private var visibleItems: [Item] { items.filter { !$0.child || branchOpen } }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func mouseMoved(with event: NSEvent) { _ = aim(at: convert(event.locationInWindow, from: nil)) }
  override func mouseDown(with event: NSEvent) { _ = aim(at: convert(event.locationInWindow, from: nil)) }
  override func mouseUp(with event: NSEvent) { clicked?(aim(at: convert(event.locationInWindow, from: nil))) }

  private func aim(at p: NSPoint) -> String? {
    let center = hypot(p.x-anchor.x, p.y-anchor.y) <= 25
    let visible = visibleItems.reversed()
    let hit = center ? nil : visible.first { $0.chip.contains(p) } ?? visible.first { $0.slice.contains(p) }
    let showChildren = hit?.id == "shot" || (branchOpen && !center && (hit == nil || hit?.child == true))
    if hit?.id != hot || showChildren != branchOpen {
      hot = hit?.id
      branchOpen = showChildren
      needsDisplay = true
    }
    return hot
  }

  override func draw(_ dirtyRect: NSRect) {
    let highContrast = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    // The fan is in front of the launcher. Start the stems beyond its face.
    NSGraphicsContext.saveGraphicsState()
    let stems = NSBezierPath(rect: bounds)
    stems.appendOval(in: NSRect(x: anchor.x - 22, y: anchor.y - 22, width: 44, height: 44))
    stems.windingRule = .evenOdd
    stems.addClip()
    for item in visibleItems {
      let origin = item.origin
      let stem = NSBezierPath()
      stem.move(to: origin)
      stem.curve(to: item.center, controlPoint1: origin,
                 controlPoint2: NSPoint(x: origin.x + (item.center.x-origin.x)*0.28, y: origin.y + (item.center.y-origin.y)*0.62))
      (highContrast ? NSColor.labelColor : NSColor(srgbRed: 0.52, green: 0.51, blue: 0.65, alpha: 1)).setStroke()
      stem.lineWidth = 1.4
      stem.stroke()
    }
    NSGraphicsContext.restoreGraphicsState()
    for item in visibleItems {
      let selected = item.id == hot || (item.id == "shot" && branchOpen)
      let chip = NSBezierPath(roundedRect: item.chip, xRadius: 13, yRadius: 13)
      let colors: [String: (CGFloat,CGFloat,CGFloat)] = ["chat":(230,228,255),"shot":(236,230,255),
         "search":(227,237,255),"meeting":(242,228,248)]
      let tint = colors[item.id] ?? (248,246,255)
      let surface = highContrast ? NSColor.windowBackgroundColor : NSColor(srgbRed:tint.0/255,green:tint.1/255,blue:tint.2/255,alpha:1)
      (selected ? MiniAppearance.primary : surface).setFill()
      chip.fill()
      (selected ? MiniAppearance.primary : (highContrast ? NSColor.labelColor : NSColor(srgbRed:0.65,green:0.64,blue:0.78,alpha:1))).setStroke()
      chip.lineWidth = selected ? 2 : 1
      chip.stroke()
      let style: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: 13, weight: .medium),
        .foregroundColor: selected ? MiniAppearance.onPrimary : (highContrast ? NSColor.labelColor : NSColor(srgbRed:0.13,green:0.11,blue:0.21,alpha:1))
      ]
      let label = item.label as NSString
      let size = label.size(withAttributes: style)
      label.draw(at: NSPoint(x: item.center.x-size.width/2, y: item.center.y-size.height/2), withAttributes: style)
    }
  }
}

// For a timed capture, ask only for coordinates. The tray reads the pixels later,
// after these nonactivating windows are gone and the user can operate their app.
final class MiniRegionSelection {
  private var panels: [NSPanel] = []

  func show(seconds: Int, completion: @escaping (String?) -> Void) {
    let primaryTop = NSScreen.screens.first?.frame.maxY ?? 0
    for screen in NSScreen.screens {
      let panel = RegionPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
                              backing: .buffered, defer: false)
      panel.title = "CMspark Mini 选区"
      panel.level = .screenSaver
      panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
      panel.isOpaque = false
      panel.backgroundColor = .clear
      panel.isReleasedWhenClosed = false
      let view = RegionView(frame: NSRect(origin: .zero, size: screen.frame.size))
      view.seconds = seconds
      view.finish = { rect in
        let box = rect.map { panel.convertToScreen($0).integral }
        completion(box.map { "\(Int($0.minX)),\(Int(primaryTop - $0.maxY)),\(Int($0.width)),\(Int($0.height))" })
      }
      panel.contentView = view
      panel.makeFirstResponder(view)
      panels.append(panel)
      panel.orderFrontRegardless()
    }
    let active = panels.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? panels.first
    active?.makeKey()
    NSCursor.crosshair.set()
  }

  func close() {
    for panel in panels {
      (panel.contentView as? RegionView)?.finish = nil
      panel.close()
    }
    panels.removeAll()
    NSCursor.arrow.set()
  }

  private final class RegionPanel: NSPanel {
    override var canBecomeKey: Bool { true }

    // The delay menu can finish tracking after the picker becomes visible.
    // During that handoff NSPanel can drop Esc before it reaches the first responder.
    override func sendEvent(_ event: NSEvent) {
      if event.type == .keyDown && event.keyCode == 53 {
        contentView?.cancelOperation(nil)
        return
      }
      super.sendEvent(event)
    }
  }
  private final class RegionView: NSView {
    var seconds = 0
    var finish: ((NSRect?) -> Void)?
    private var start: NSPoint?
    private var selection = NSRect.zero
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
    // The tray is a background agent; cursor rects alone do not switch the pointer
    // while the app is inactive. A tracking area forces the crosshair on hover so the
    // delayed capture feels like the system's immediate region picker.
    override func updateTrackingAreas() {
      super.updateTrackingAreas()
      if let old = trackingArea { removeTrackingArea(old) }
      let area = NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect], owner: self, userInfo: nil)
      addTrackingArea(area)
      trackingArea = area
    }
    override func mouseEntered(with event: NSEvent) { NSCursor.crosshair.set() }
    override func mouseExited(with event: NSEvent) { NSCursor.arrow.set() }
    private var trackingArea: NSTrackingArea?
    override func cancelOperation(_ sender: Any?) { finish?(nil) }
    override func rightMouseDown(with event: NSEvent) { finish?(nil) }
    override func mouseDown(with event: NSEvent) { start = convert(event.locationInWindow, from: nil) }
    override func mouseDragged(with event: NSEvent) {
      guard let start else { return }
      let p = convert(event.locationInWindow, from: nil)
      selection = NSRect(x: min(start.x,p.x), y: min(start.y,p.y),
                         width: abs(start.x-p.x), height: abs(start.y-p.y)).intersection(bounds)
      needsDisplay = true
    }
    override func mouseUp(with event: NSEvent) {
      mouseDragged(with: event)
      if selection.width >= 2 && selection.height >= 2 { finish?(selection) }
      start = nil
    }
    override func draw(_ dirty: NSRect) {
      NSColor.black.withAlphaComponent(0.18).setFill()
      bounds.fill()
      if !selection.isEmpty {
        NSColor.white.setStroke()
        NSBezierPath(rect: selection).stroke()
      }
      let label = "框选后 \(seconds) 秒截图 · Esc 取消" as NSString
      label.draw(at: NSPoint(x: 24, y: bounds.maxY - 64), withAttributes: [
        .font: NSFont.systemFont(ofSize: 16, weight: .medium), .foregroundColor: NSColor.white,
        .backgroundColor: NSColor.black.withAlphaComponent(0.72)])
    }
  }
}
