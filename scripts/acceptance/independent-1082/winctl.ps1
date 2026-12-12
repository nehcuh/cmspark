# Independent non-author acceptance for PR #1082 (#723): window facts and
# z-order/placement nudges for windows this driver owns and for the product's
# own cockpit window (brought in front, made topmost and back; never moved by
# a foreign handle, never resized by a style or a scale factor).
# Output: one JSON line on stdout. C# 5 only (Windows PowerShell 5.1 host).
# Titles never leave this script: only the product's own cockpit-title token
# is reduced to a boolean.
param(
  [string]$Action = 'list',
  [long]$Hwnd = 0,
  [long]$Below = 0,
  [long]$Above = 0,
  [switch]$KeepTopmost,
  [switch]$On,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$W = 0,
  [int]$H = 0
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
namespace Ind1082 {
  public class WinRow {
    public long hwnd; public uint pid; public string exe; public string cls;
    public int x, y, w, h, z; public bool topmost, iconic, cockpitTitle;
  }
  // How a window was brought in front of a reference window, read back from
  // the z order rather than from the call's own return value.
  public class RaiseOutcome {
    // hwnd_top: HWND_TOP was enough; topmost_kept: made topmost and left so;
    // topmost_toggle: made topmost and then not topmost again; none: neither put it in front.
    public string method = "none";
    public bool above, foregroundUnchanged, topmost, call1, call2, call3;
    public int zWindow = -1, zReference = -1;
  }
  public static class Win {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
    // GetDpiForMonitor is exported by shcore.dll (Windows 8.1+), not user32.dll.
    [DllImport("shcore.dll")] static extern uint GetDpiForMonitor(IntPtr hmon, int type, out uint dx, out uint dy);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr dc, int index);

    public static bool PhysicalContext() { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2; }
    public static bool EnterPerMonitorV2() {
      try { return SetProcessDpiAwarenessContext(new IntPtr(-4)) && PhysicalContext(); } catch (Exception) { return false; }
    }
    public static int[] Screen() { return new int[] { GetSystemMetrics(0), GetSystemMetrics(1) }; }
    // The primary monitor's effective DPI (the Settings app's scale), as a
    // per-monitor-v2 process reads it; 0 when the session does not offer it.
    public static uint Dpi() {
      uint x, y; POINT p = new POINT(); p.X = 0; p.Y = 0;
      IntPtr mon = MonitorFromPoint(p, 1);
      if (mon == IntPtr.Zero) return 0;
      uint rc;
      try { rc = GetDpiForMonitor(mon, 0, out x, out y); } catch (Exception) { return 0; }
      return rc == 0 ? x : 0;
    }
    // Two independent readings of the same value: the desktop window's DPI and
    // the screen device context's logical pixels per inch. 0 when unavailable.
    public static int[] OtherDpi() {
      int[] r = new int[] { 0, 0 };
      try { uint w = GetDpiForWindow(GetDesktopWindow()); if (w > 0) r[0] = (int)w; } catch (Exception) { }
      try {
        IntPtr dc = GetDC(IntPtr.Zero);
        if (dc != IntPtr.Zero) { r[1] = GetDeviceCaps(dc, 88); ReleaseDC(IntPtr.Zero, dc); }
      } catch (Exception) { }
      return r;
    }
    static string ExeOf(uint pid) {
      try { return Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { return ""; }
    }
    static WinRow Row(IntPtr h, int z) {
      WinRow r = new WinRow(); RECT rc;
      r.hwnd = h.ToInt64(); r.z = z;
      uint pid; GetWindowThreadProcessId(h, out pid); r.pid = pid; r.exe = ExeOf(pid);
      StringBuilder c = new StringBuilder(258); GetClassName(h, c, c.Capacity); r.cls = c.ToString();
      if (GetWindowRect(h, out rc)) { r.x = rc.Left; r.y = rc.Top; r.w = rc.Right - rc.Left; r.h = rc.Bottom - rc.Top; }
      r.topmost = (GetWindowLongPtr(h, -20).ToInt64() & 0x8) != 0; // WS_EX_TOPMOST
      r.iconic = IsIconic(h);
      int n = GetWindowTextLength(h);
      if (n > 0 && n < 512) {
        StringBuilder t = new StringBuilder(n + 1); GetWindowText(h, t, t.Capacity);
        string title = t.ToString();
        const string marker = "CMspark Confirmation Cockpit [723]";
        // The product's own capture-refusal token; only the boolean leaves here.
        r.cockpitTitle = title == marker || title.StartsWith(marker + " - ", StringComparison.Ordinal);
      }
      return r;
    }
    // EnumWindows yields top-level windows from the top of the Z order.
    public static WinRow[] List() {
      List<WinRow> rows = new List<WinRow>(); int z = 0;
      EnumWindows(delegate(IntPtr h, IntPtr l) {
        int at = z++;
        if (h != IntPtr.Zero && IsWindowVisible(h) && !IsIconic(h)) rows.Add(Row(h, at));
        return true;
      }, IntPtr.Zero);
      return rows.ToArray();
    }
    public static int Count() { int n = 0; EnumWindows(delegate(IntPtr h, IntPtr l) { n++; return true; }, IntPtr.Zero); return n; }
    public static WinRow One(long hwnd) {
      if (hwnd == 0 || !IsWindow(new IntPtr(hwnd))) return null;
      return Row(new IntPtr(hwnd), -1);
    }
    public static long ForegroundHwnd() { return GetForegroundWindow().ToInt64(); }
    // Position of one window in the z order (EnumWindows yields top-level
    // windows from the top), and whether it carries WS_EX_TOPMOST.
    static int ZOf(long hwnd, out bool topmost) {
      int found = -1, z = 0; bool top = false;
      EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (h.ToInt64() == hwnd) { found = z; top = (GetWindowLongPtr(h, -20).ToInt64() & 0x8) != 0; }
        z++;
        return found < 0;
      }, IntPtr.Zero);
      topmost = top;
      return found;
    }
    // Bring a window in front of a reference window without activating it, and
    // read the z order back. First HWND_TOP alone. When another process's
    // foreground window stays in front of it, the window is made topmost and,
    // unless it is to stay so, not topmost again: both changes work from
    // another process and leave the foreground window alone.
    public static RaiseOutcome Raise(long hwnd, long reference, bool keepTopmost) {
      RaiseOutcome o = new RaiseOutcome();
      IntPtr h = new IntPtr(hwnd);
      IntPtr fgBefore = GetForegroundWindow();
      bool topWindow, topReference;
      o.call1 = SetWindowPos(h, IntPtr.Zero, 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
      System.Threading.Thread.Sleep(200);
      o.zWindow = ZOf(hwnd, out topWindow); o.zReference = reference != 0 ? ZOf(reference, out topReference) : -1;
      o.topmost = topWindow;
      if (o.zWindow >= 0 && (o.zReference < 0 || o.zWindow < o.zReference)) { o.method = "hwnd_top"; }
      else {
        o.call2 = SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
        if (!keepTopmost) o.call3 = SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
        o.method = keepTopmost ? "topmost_kept" : "topmost_toggle";
        System.Threading.Thread.Sleep(200);
        o.zWindow = ZOf(hwnd, out topWindow); o.zReference = reference != 0 ? ZOf(reference, out topReference) : -1;
        o.topmost = topWindow;
      }
      o.above = o.zWindow >= 0 && (o.zReference < 0 || o.zWindow < o.zReference);
      o.foregroundUnchanged = GetForegroundWindow() == fgBefore;
      return o;
    }
    // WS_EX_TOPMOST on or off, read back from the window's own extended style.
    public static bool Topmost(long hwnd, bool on) {
      IntPtr h = new IntPtr(hwnd);
      SetWindowPos(h, new IntPtr(on ? -1 : -2), 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
      bool topmost;
      ZOf(hwnd, out topmost);
      return topmost;
    }
    public static bool Move(long hwnd, int x, int y, int w, int h) {
      return SetWindowPos(new IntPtr(hwnd), IntPtr.Zero, x, y, w, h, 0x10 | 0x4);
    }
  }
}
'@

function RowOf($r) {
  if ($null -eq $r) { return $null }
  return @{ hwnd = $r.hwnd; pid = $r.pid; exe = $r.exe; cls = $r.cls; x = $r.x; y = $r.y; w = $r.w; h = $r.h; z = $r.z; topmost = [bool]$r.topmost; iconic = [bool]$r.iconic; cockpitTitle = [bool]$r.cockpitTitle }
}

try {
  $perMonitor = [Ind1082.Win]::EnterPerMonitorV2()
  $result = $null
  switch ($Action) {
    'list' {
      $rows = @()
      foreach ($r in [Ind1082.Win]::List()) { $rows += ,(RowOf $r) }
      $result = @{ rows = $rows; topLevel = [Ind1082.Win]::Count(); foreground = [Ind1082.Win]::ForegroundHwnd() }
    }
    'one' { $result = @{ row = (RowOf ([Ind1082.Win]::One($Hwnd))) } }
    'raise' {
      # Above is the reference window (the target); without it only the z position is read.
      $r = [Ind1082.Win]::Raise($Hwnd, $Above, $KeepTopmost.IsPresent)
      $result = @{ raise = @{ method = [string]$r.method; above = [bool]$r.above; topmost = [bool]$r.topmost; foregroundUnchanged = [bool]$r.foregroundUnchanged; zWindow = $r.zWindow; zReference = $r.zReference; call1 = [bool]$r.call1; call2 = [bool]$r.call2; call3 = [bool]$r.call3 } }
    }
    'topmost' { $result = @{ topmost = [bool]([Ind1082.Win]::Topmost($Hwnd, $On.IsPresent)) } }
    'move' { $result = @{ moved = [bool]([Ind1082.Win]::Move($Hwnd, $X, $Y, $W, $H)) } }
    default { $result = @{ error = 'unknown action' } }
  }
  $other = [Ind1082.Win]::OtherDpi()
  [ordered]@{ perMonitorV2 = [bool]$perMonitor; psVersion = [string]$PSVersionTable.PSVersion; dpi = [Ind1082.Win]::Dpi(); desktopWindowDpi = $other[0]; deviceCapsDpi = $other[1]; screen = @([Ind1082.Win]::Screen()); result = $result } | ConvertTo-Json -Depth 5 -Compress
} catch {
  # The driver reads this line; the raw error text can name paths.
  $message = [string]$_.Exception.Message -replace '[A-Za-z]:\\[^\s"'']+', '[path]'
  $message = $message -replace '\s+', ' '
  if ($message.Length -gt 240) { $message = $message.Substring(0, 240) }
  [ordered]@{ error = 'SCRIPT_FAILED'; kind = [string]$_.Exception.GetType().FullName; id = [string]$_.FullyQualifiedErrorId; line = [string]$_.InvocationInfo.ScriptLineNumber; message = $message; psVersion = [string]$PSVersionTable.PSVersion } | ConvertTo-Json -Compress
  exit 1
}
