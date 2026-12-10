"""GTK desktop Mini. The tray owns visibility preferences and action dispatch."""
import json
import math
import os
from pathlib import Path
import sys

try:
    import cairo
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, GLib, Gtk
except (ImportError, ValueError):
    sys.exit("Linux Mini 需要 GTK 3 和系统 Python 的 PyGObject、Cairo 组件。")

SIZE = 48
# X11 places the orb this far inside the workarea. Wayland cannot move a
# toplevel, so the overlay uses the same insets as anchors.
EDGE_X = 30
EDGE_Y = 72
CAPTURES = {
    "todo": "抽取待办",
    "ask": "询问图片",
    "translate_image": "截图翻译",
    "ocr": "OCR 识别",
    "capture": "仅截图",
}


def enable_wayland_overlay(window):
    """Keep the restored orb clickable without taking the keyboard.

    Sway focuses a newly mapped xdg_toplevel. The orb is hidden during the
    portal and crop, then shown again after Chrome opens the result. A native
    Wayland popup can take that focus back; an XWayland popup cannot, so the
    document never receives the keyboard. A layer-shell overlay with keyboard
    mode none is still a pointer target and is not the seat focus.
    """
    display = window.get_display()
    if display is None or "X11" in display.__gtype__.name:
        return False
    try:
        gi.require_version("GtkLayerShell", "0.1")
        from gi.repository import GtkLayerShell
    except (ImportError, ValueError):
        print("Linux Mini: GtkLayerShell 不可用，Wayland 浮球恢复时可能抢走截图窗口焦点。", file=sys.stderr, flush=True)
        return False
    if not GtkLayerShell.is_supported():
        print("Linux Mini: 当前合成器不支持 layer-shell，Wayland 浮球恢复时可能抢走截图窗口焦点。", file=sys.stderr, flush=True)
        return False
    GtkLayerShell.init_for_window(window)
    GtkLayerShell.set_layer(window, GtkLayerShell.Layer.OVERLAY)
    GtkLayerShell.set_namespace(window, "cmspark-mini")
    GtkLayerShell.set_exclusive_zone(window, 0)
    mode = getattr(getattr(GtkLayerShell, "KeyboardMode", None), "NONE", None)
    if mode is not None and hasattr(GtkLayerShell, "set_keyboard_mode"):
        GtkLayerShell.set_keyboard_mode(window, mode)
    else:
        GtkLayerShell.set_keyboard_interactivity(window, False)
    GtkLayerShell.set_anchor(window, GtkLayerShell.Edge.RIGHT, True)
    GtkLayerShell.set_anchor(window, GtkLayerShell.Edge.BOTTOM, True)
    GtkLayerShell.set_margin(window, GtkLayerShell.Edge.RIGHT, EDGE_X)
    GtkLayerShell.set_margin(window, GtkLayerShell.Edge.BOTTOM, EDGE_Y)
    return True


class MiniOrb:
    def __init__(self, position_file, icon):
        self.position_file = position_file
        self.window = Gtk.Window(title="CMspark Mini")
        self.window.set_name("cmspark-mini")
        self.window.set_role("cmspark-mini")
        self.window.set_decorated(False)
        self.window.set_resizable(False)
        self.window.set_skip_taskbar_hint(True)
        self.window.set_skip_pager_hint(True)
        self.window.set_focus_on_map(False)
        self.x11 = "X11" in self.window.get_display().__gtype__.name
        self.wayland_overlay = False if self.x11 else enable_wayland_overlay(self.window)
        if not self.wayland_overlay:
            self.window.set_keep_above(True)
            self.window.stick()
            self.window.set_type_hint(Gdk.WindowTypeHint.UTILITY)
        self.window.get_accessible().set_name("CMspark Mini")
        screen = self.window.get_screen()
        visual = screen.get_rgba_visual()
        if visual:
            self.window.set_visual(visual)
        self.button = Gtk.Button()
        self.button.set_name("mini-orb")
        if self.wayland_overlay:
            self.button.set_can_focus(False)
        self.button.set_size_request(SIZE, SIZE)
        self.button.get_accessible().set_name("CMspark Mini 操作菜单")
        self.margin_right = EDGE_X
        self.margin_bottom = EDGE_Y
        self.overlay_drag = None
        self.overlay_expanded = False
        self.ignore_click = False
        self.home = (0, 0)
        self.drag_point = None
        # X11 moves with the window manager. The overlay covers the output while
        # the button is held, then keeps the new spot as margins. A Wayland
        # toplevel can still be dragged, but the compositor picks the spot after
        # a remap. The hint matches the modes that actually follow the pointer.
        self.button.set_tooltip_text("单击或右键打开操作 · 长按快速对话 · 拖动移动")
        if os.path.exists(icon):
            self.window.set_icon_from_file(icon)
        mark = Gtk.DrawingArea()
        mark.set_size_request(26, 26)
        mark.connect("draw", self.draw_mark)
        self.button.add(mark)
        self.window.set_app_paintable(True)
        self.fixed = Gtk.Fixed()
        self.catcher = Gtk.DrawingArea()
        self.catcher.set_name("mini-catcher")
        self.catcher.connect("draw", lambda *_args: True)
        self.fixed.put(self.catcher, 0, 0)
        self.fixed.put(self.button, 0, 0)
        self.window.add(self.fixed)
        style = Gtk.CssProvider()
        high_contrast = "highcontrast" in (Gtk.Settings.get_default().get_property("gtk-theme-name") or "").lower()
        style.load_from_data(b"""
            #cmspark-mini, #mini-catcher { background: transparent; }
        """ if high_contrast else b"""
            #cmspark-mini, #mini-catcher { background: transparent; }
            #mini-orb { border-radius: 16px 22px 17px 22px; padding: 4px; border: 1px solid #6556c7; color: white;
                background: #4c3ac0; box-shadow: none; }
            #mini-orb:hover, #mini-orb:focus { border: 2px solid #e6dfff; }
        """)
        Gtk.StyleContext.add_provider_for_screen(screen, style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self.menu = Gtk.Menu()
        self.add_item(self.menu, "快速对话", "chat")
        capture = Gtk.MenuItem.new_with_label("截图")
        sub = Gtk.Menu()
        for action, label in CAPTURES.items():
            self.add_item(sub, label, action)
        delayed = Gtk.MenuItem.new_with_label("延时截图")
        times = Gtk.Menu()
        delayed.set_submenu(times)
        sub.append(delayed)
        wayland = not self.x11
        for seconds in (3, 5, 10):
            label = f"{seconds} 秒后调出系统截屏" if wayland else f"框选后 {seconds} 秒"
            item = Gtk.MenuItem.new_with_label(label)
            actions = Gtk.Menu()
            item.set_submenu(actions)
            times.append(item)
            for action, title in CAPTURES.items():
                self.add_item(actions, title, f"{action}:{seconds}")
        capture.set_submenu(sub)
        self.menu.append(capture)
        self.menu.append(Gtk.SeparatorMenuItem())
        self.add_item(self.menu, "快速翻译", "translate")
        self.add_item(self.menu, "资料搜索", "search")
        self.add_item(self.menu, "会议记录", "meeting")
        self.menu.attach_to_widget(self.button, None)
        self.menu.show_all()
        self.start = None
        self.hold_timer = 0
        self.save_timer = 0
        self.position = None
        self.buffer = b""
        self.restore()
        self.button.add_events(Gdk.EventMask.POINTER_MOTION_MASK | Gdk.EventMask.BUTTON_PRESS_MASK |
                               Gdk.EventMask.BUTTON_RELEASE_MASK)
        self.button.connect("button-press-event", self.press)
        self.button.connect("button-release-event", self.release)
        self.button.connect("motion-notify-event", self.motion)
        self.button.connect("clicked", self.clicked)
        self.button.connect("popup-menu", lambda *_: self.popup())
        self.window.connect("map-event", self.mapped)
        self.window.connect("configure-event", self.configured)
        self.window.connect("destroy", lambda *_: Gtk.main_quit())
        GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT,
                          GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.command)

    @staticmethod
    def draw_mark(widget, cr):
        size = min(widget.get_allocated_width(), widget.get_allocated_height(), 26)
        cr.translate((widget.get_allocated_width() - size) / 2, (widget.get_allocated_height() - size) / 2)
        cr.scale(size / 24, size / 24)
        Gdk.cairo_set_source_rgba(cr, widget.get_style_context().get_color(widget.get_state_flags()))
        cr.set_line_width(2.3)
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        for x, y in ((5, 5), (5, 19), (20, 12)):
            cr.move_to(12, 12); cr.line_to(x, y); cr.stroke()
            cr.arc(x, y, 2.3, 0, 2 * math.pi); cr.fill()
        cr.move_to(12, 7.5); cr.line_to(16.5, 12); cr.line_to(12, 16.5); cr.line_to(7.5, 12)
        cr.close_path(); cr.fill()
        return False

    def add_item(self, menu, label, action):
        item = Gtk.MenuItem.new_with_label(label)
        item.connect("activate", lambda *_: self.emit_action(action))
        menu.append(item)

    def emit_action(self, action):
        self.cancel_press()
        if action.partition(":")[0] in CAPTURES:
            self.hide()
            self.window.get_display().sync()
        print("action:" + action, flush=True)

    def clicked(self, *_args):
        if self.ignore_click:
            self.ignore_click = False
            return
        self.popup()

    def popup(self, event=None):
        self.cancel_press()
        self.menu.popup_at_widget(self.button, Gdk.Gravity.NORTH_WEST, Gdk.Gravity.SOUTH_WEST, event)
        return True

    def cancel_press(self):
        self.start = None
        if self.hold_timer:
            GLib.source_remove(self.hold_timer)
            self.hold_timer = 0

    def press(self, _button, event):
        if event.button == 3:
            return self.popup(event)
        if event.button != 1:
            return False
        self.cancel_press()
        self.start = (event.x_root, event.y_root)

        def hold():
            self.hold_timer = 0
            self.collapse_overlay(None)
            self.emit_action("chat")
            return False

        self.hold_timer = GLib.timeout_add(450, hold)
        return True

    def motion(self, _button, event):
        if self.overlay_drag:
            self.track_overlay(event)
            return True
        if not self.start or not event.state & Gdk.ModifierType.BUTTON1_MASK:
            return False
        x, y = self.start
        if max(abs(event.x_root - x), abs(event.y_root - y)) < 5:
            return True
        self.cancel_press()
        self.ignore_click = True
        if self.wayland_overlay:
            # Grow only after the pointer actually moves. Resizing on the click
            # itself makes the following popup miss its xdg parent and leave a grab.
            self.expand_overlay()
            if self.overlay_expanded:
                self.overlay_drag = (x, y, *self.home)
                self.track_overlay(event)
            return True
        self.window.begin_move_drag(1, int(event.x_root), int(event.y_root), event.time)
        return True

    def release(self, _button, event):
        if event.button != 1:
            return False
        self.ignore_click = True
        if self.overlay_expanded:
            # A drag ends on the restored orb. The menu waits for the next click,
            # after the layer surface has its final size.
            self.collapse_overlay(self.drag_point if self.overlay_drag is not None else None)
            self.cancel_press()
            return True
        if self.start:
            self.popup(event)
        return True

    def overlay_geometry(self):
        display = self.window.get_display()
        if display is None:
            return None
        monitor = None
        gdk_window = self.window.get_window()
        if gdk_window is not None:
            monitor = display.get_monitor_at_window(gdk_window)
        if monitor is None:
            monitor = display.get_primary_monitor() or display.get_monitor(0)
        return None if monitor is None else monitor.get_geometry()

    def set_overlay_margins(self, right, bottom):
        from gi.repository import GtkLayerShell
        area = self.overlay_geometry()
        if area is not None:
            right = max(0, min(int(round(right)), max(0, area.width - SIZE)))
            bottom = max(0, min(int(round(bottom)), max(0, area.height - SIZE)))
        else:
            right, bottom = max(0, int(round(right))), max(0, int(round(bottom)))
        self.margin_right = right
        self.margin_bottom = bottom
        GtkLayerShell.set_margin(self.window, GtkLayerShell.Edge.RIGHT, right)
        GtkLayerShell.set_margin(self.window, GtkLayerShell.Edge.BOTTOM, bottom)

    def expand_overlay(self):
        if self.overlay_expanded:
            return
        area = self.overlay_geometry()
        if area is None:
            return
        from gi.repository import GtkLayerShell
        bx = area.x + area.width - SIZE - self.margin_right
        by = area.y + area.height - SIZE - self.margin_bottom
        self.home = (bx, by)
        self.catcher.set_size_request(area.width, area.height)
        for edge in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.LEFT,
                     GtkLayerShell.Edge.RIGHT, GtkLayerShell.Edge.BOTTOM):
            GtkLayerShell.set_anchor(self.window, edge, True)
            GtkLayerShell.set_margin(self.window, edge, 0)
        self.fixed.move(self.button, bx - area.x, by - area.y)
        self.catcher.show()
        self.overlay_expanded = True

    def track_overlay(self, event):
        origin_x, origin_y, origin_button_x, origin_button_y = self.overlay_drag
        area = self.overlay_geometry()
        x = origin_button_x + (event.x_root - origin_x)
        y = origin_button_y + (event.y_root - origin_y)
        if area is not None:
            x = max(area.x, min(x, area.x + area.width - SIZE))
            y = max(area.y, min(y, area.y + area.height - SIZE))
            self.fixed.move(self.button, int(round(x - area.x)), int(round(y - area.y)))
        self.drag_point = (x, y)

    def collapse_overlay(self, point):
        if not self.overlay_expanded:
            return
        from gi.repository import GtkLayerShell
        area = self.overlay_geometry()
        self.menu.popdown()
        self.overlay_expanded = False
        self.overlay_drag = None
        self.catcher.hide()
        self.catcher.set_size_request(1, 1)
        GtkLayerShell.set_anchor(self.window, GtkLayerShell.Edge.TOP, False)
        GtkLayerShell.set_anchor(self.window, GtkLayerShell.Edge.LEFT, False)
        self.fixed.move(self.button, 0, 0)
        if point is None or area is None:
            self.set_overlay_margins(self.margin_right, self.margin_bottom)
            return
        x = max(area.x, min(point[0], area.x + area.width - SIZE))
        y = max(area.y, min(point[1], area.y + area.height - SIZE))
        self.set_overlay_margins(area.x + area.width - SIZE - x, area.y + area.height - SIZE - y)
        self.position = (int(round(x)), int(round(y)))
        self.save()

    def restore_overlay(self):
        area = self.overlay_geometry()
        right, bottom = EDGE_X, EDGE_Y
        if area is not None:
            x = area.x + area.width - SIZE - EDGE_X
            y = area.y + area.height - SIZE - EDGE_Y
            try:
                saved = json.loads(self.position_file.read_text())
                x, y = int(saved["x"]), int(saved["y"])
            except (OSError, ValueError, KeyError, TypeError, OverflowError):
                pass
            x = max(area.x, min(x, area.x + area.width - SIZE))
            y = max(area.y, min(y, area.y + area.height - SIZE))
            right = area.x + area.width - SIZE - x
            bottom = area.y + area.height - SIZE - y
        self.set_overlay_margins(right, bottom)

    def restore(self):
        if self.wayland_overlay:
            self.restore_overlay()
            return
        if not self.x11:
            return
        display = self.window.get_display()
        monitor = display.get_primary_monitor() or display.get_monitor(0)
        if not monitor:
            return
        area = monitor.get_workarea()
        x, y = area.x + area.width - SIZE - 30, area.y + area.height - SIZE - 72
        try:
            saved = json.loads(self.position_file.read_text())
            x, y = int(saved["x"]), int(saved["y"])
            area = display.get_monitor_at_point(x + SIZE // 2, y + SIZE // 2).get_workarea()
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            pass
        self.window.move(max(area.x, min(x, area.x + area.width - SIZE)),
                         max(area.y, min(y, area.y + area.height - SIZE)))

    def configured(self, _window, _event):
        if self.x11 and self.window.get_mapped():
            self.position = tuple(self.window.get_position())
            if self.save_timer:
                GLib.source_remove(self.save_timer)
            self.save_timer = GLib.timeout_add(180, self.save)
        return False

    def save(self):
        self.save_timer = 0
        if self.position:
            x, y = self.position
            try:
                self.position_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                staging = self.position_file.with_suffix(".tmp")
                staging.write_text(json.dumps({"x": x, "y": y}))
                staging.replace(self.position_file)
            except OSError:
                pass
        return False

    def mapped(self, _window, _event):
        if self.x11 and not self.window.get_screen().is_composited():
            # Noncompositing X11 window managers show transparent corners as black.
            size = self.window.get_allocated_width()
            surface = cairo.ImageSurface(cairo.FORMAT_A1, size, size)
            pen = cairo.Context(surface)
            pen.arc(size / 2, size / 2, size / 2, 0, math.tau)
            pen.fill()
            self.window.shape_combine_region(Gdk.cairo_region_create_from_surface(surface))
        print("shown", flush=True)
        return False

    def present(self):
        # show_all would map the fullscreen catcher and shove the orb off-screen.
        self.button.show_all()
        self.fixed.show()
        self.catcher.hide()
        if self.window.get_mapped():
            print("shown", flush=True)
        else:
            self.window.show()

    def hide(self):
        self.collapse_overlay(self.drag_point if self.overlay_drag else None)
        self.cancel_press()
        self.menu.popdown()
        self.window.hide()

    def command(self, fd, condition):
        chunk = os.read(fd, 4096) if condition & GLib.IO_IN else b""
        if not chunk:
            Gtk.main_quit()
            return False
        self.buffer += chunk
        while b"\n" in self.buffer:
            cmd, _, self.buffer = self.buffer.partition(b"\n")
            if cmd == b"show":
                self.present()
            elif cmd == b"hide":
                self.hide()
            elif cmd == b"quit":
                Gtk.main_quit()
                return False
        return True


if __name__ == "__main__":
    if not Gtk.init_check()[0]:
        sys.exit("无法连接 Linux 图形桌面，请在桌面登录后从托盘打开 Mini。")
    orb = MiniOrb(Path(sys.argv[1]), sys.argv[2])
    Gtk.main()
    orb.save()
