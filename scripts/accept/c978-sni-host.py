"""Isolated GTK3 StatusNotifierHost. The application exports all menu items and actions."""
import json
import os
from pathlib import Path

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GLib, Gtk

DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
iface = "org.kde.StatusNotifierWatcher"
props = "org.freedesktop.DBus.Properties"
root = Path(os.environ["FAKE_LLM_ROOT"])
state = {"item": None, "menu_path": None, "button": None, "row": None}
active_menu = None
menu_endpoint = None

class Watcher(dbus.service.Object):
    @dbus.service.method(iface, in_signature="s", out_signature="", sender_keyword="sender")
    def RegisterStatusNotifierItem(self, service, sender=None):
        service = str(service)
        dest, path = (str(sender), service) if service.startswith("/") else (service, "/StatusNotifierItem")
        self.registered = dest + path
        print("register", dest, path, flush=True)
        self.StatusNotifierItemRegistered(self.registered)
        # The native process completes registration before answering property reads.
        GLib.timeout_add(150, self.connect_menu, dest, path)

    def connect_menu(self, dest, path):
        global menu_endpoint
        try:
            item = bus.get_object(dest, path, introspect=False)
            data = item.GetAll("org.kde.StatusNotifierItem", dbus_interface=props, timeout=2)
            menu_path = str(data["Menu"])
            button.set_label(str(data.get("Title") or data.get("Id") or dest))
            menu_endpoint = dbus.Interface(bus.get_object(dest, menu_path, introspect=False), "com.canonical.dbusmenu")
            state.update(item=str(data.get("Id") or dest), menu_path=menu_path, owner=dest)
            print("menu bound", dest, menu_path, flush=True)
            return False
        except Exception as exc:
            print("menu binding", type(exc).__name__, str(exc)[:220], flush=True)
            return bus.name_has_owner(dest)

    @dbus.service.method(iface, in_signature="s", out_signature="")
    def RegisterStatusNotifierHost(self, service):
        pass

    @dbus.service.method(props, in_signature="ss", out_signature="v")
    def Get(self, interface, key):
        return self.GetAll(interface)[key]

    @dbus.service.method(props, in_signature="s", out_signature="a{sv}")
    def GetAll(self, interface):
        return {"RegisteredStatusNotifierItems": dbus.Array([self.registered] if getattr(self, "registered", None) else [], signature="s"),
                "IsStatusNotifierHostRegistered": dbus.Boolean(True), "ProtocolVersion": dbus.Int32(0)}

    @dbus.service.signal(iface, signature="s")
    def StatusNotifierItemRegistered(self, item):
        pass

def center(widget):
    if not widget or not widget.get_mapped() or not widget.get_window():
        return None
    top = widget.get_toplevel()
    offset = widget.translate_coordinates(top, 0, 0) if top != widget else (0, 0)
    if offset is None:
        return None
    origin = top.get_window().get_origin()
    return [origin[-2] + offset[0] + widget.get_allocated_width() // 2,
            origin[-1] + offset[1] + widget.get_allocated_height() // 2]

def labels(widget):
    if isinstance(widget, Gtk.Label):
        yield widget.get_text()
    if isinstance(widget, Gtk.Container):
        for child in widget.get_children():
            yield from labels(child)

def open_menu(button, event):
    global active_menu
    if not menu_endpoint or event.button != 1:
        return False
    endpoint = menu_endpoint
    layout = endpoint.GetLayout(0, 1, ["label", "enabled", "visible", "type"], signature="iias")[1]
    menu = Gtk.Menu()
    state["opened"] = state.get("opened", 0) + 1
    state["labels"] = []
    def activate(row, item_id, label):
        state["clicked_label"] = label
        endpoint.Event(dbus.Int32(item_id), "clicked", dbus.Int32(0, variant_level=1),
                       dbus.UInt32(Gtk.get_current_event_time()), signature="isvu")
    for item_id, item, _ in layout[2]:
        if not bool(item.get("visible", True)):
            continue
        label = str(item.get("label", ""))
        state["labels"].append(label)
        if item.get("type") == "separator":
            row = Gtk.SeparatorMenuItem()
        else:
            row = Gtk.MenuItem.new_with_label(label)
            row.set_sensitive(bool(item.get("enabled", True)))
            row.connect("activate", activate, int(item_id), label)
        menu.append(row)
    active_menu = menu
    menu.attach_to_widget(button, None)
    menu.show_all()
    menu.popup_at_widget(button, Gdk.Gravity.SOUTH_WEST, Gdk.Gravity.NORTH_WEST, event)
    return True

def sample():
    state["button"] = center(button)
    state["row"] = None
    if active_menu and active_menu.get_mapped():
        for item in active_menu.get_children():
            if any(label.replace("_", "").strip() == "快速对话" for label in labels(item)) and item.get_sensitive():
                state["row"] = center(item)
                break
    tmp = root / "sni.tmp"
    tmp.write_text(json.dumps(state, ensure_ascii=False))
    tmp.replace(root / "sni.json")
    return True

name = dbus.service.BusName(iface, bus)
watcher = Watcher(name, "/StatusNotifierWatcher")
window = Gtk.Window(title="Isolated native status area")
window.set_type_hint(Gdk.WindowTypeHint.DOCK)
window.set_decorated(False)
window.set_default_size(160, 32)
window.move(0, 0)
button = Gtk.Button()
button.set_label("Status area")
button.connect("button-press-event", open_menu)
window.add(button)
window.show_all()
GLib.timeout_add(80, sample)
Gtk.main()

