param(
  [Parameter(Mandatory)][int]$TrayPid,
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExe,
  [Parameter(Mandatory)][UInt64]$SelectionTick,
  [Parameter(Mandatory)][long]$SpawnedAtMs,
  [ValidateSet('127.0.0.1_/', '127.0.0.1_/summoner', 'localhost_/', 'localhost_/summoner')][string]$StartupTitle
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class QuickChatForeground {
    delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public uint size, tick; }
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput input);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint mode);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr hwnd, uint message, UIntPtr command, IntPtr target, uint flags, uint timeout, out UIntPtr result);

    static bool SelectionCurrent(ulong selected) {
        var input = new LastInput { size = (uint)Marshal.SizeOf(typeof(LastInput)) };
        ulong now = GetTickCount64();
        if (now < selected || now - selected > 10000 || !GetLastInputInfo(ref input)) return false;
        // LASTINPUTINFO uses the low 32 bits of the same uptime clock.
        return now - selected <= unchecked((uint)now - input.tick);
    }
    static bool OwnedWindow(IntPtr hwnd, int owner, string className) {
        uint actual;
        if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out actual) == 0 || actual != owner) return false;
        var text = new StringBuilder(64);
        return GetClassName(hwnd, text, text.Capacity) > 0 && text.ToString() == className;
    }
    static bool QuickChat(IntPtr hwnd, int pid, string startupTitle) {
        if (!OwnedWindow(hwnd, pid, "Chrome_WidgetWin_1") || !IsWindowVisible(hwnd) ||
            GetAncestor(hwnd, 3 /* GA_ROOTOWNER */) != hwnd) return false;
        var text = new StringBuilder(128);
        if (GetWindowText(hwnd, text, text.Capacity) <= 0) return false;
        string title = text.ToString();
        return title == startupTitle || title == "CMspark \u5feb\u901f\u5bf9\u8bdd";
    }
    static IntPtr ReadyWindow(int pid, string startupTitle) {
        IntPtr found = IntPtr.Zero;
        bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (!QuickChat(hwnd, pid, startupTitle)) return true;
            if (found != IntPtr.Zero) return false;
            found = hwnd;
            return true;
        }, IntPtr.Zero);
        return complete ? found : IntPtr.Zero;
    }
    public static void Handoff(Process tray, Process browser, string exe, ulong selected, long spawnedAt, string startupTitle) {
        // Hold process handles during discovery and reject a PID reused before the helper started.
        if (tray.Handle == IntPtr.Zero || browser.Handle == IntPtr.Zero || tray.Id == browser.Id) return;
        var cutoff = DateTimeOffset.FromUnixTimeMilliseconds(spawnedAt + 1).UtcDateTime;
        if (tray.StartTime.ToUniversalTime() >= cutoff || browser.StartTime.ToUniversalTime() >= cutoff ||
            !String.Equals(browser.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return;
        IntPtr source = GetForegroundWindow();
        if (!OwnedWindow(source, tray.Id, "SystrayClass") || IsWindowVisible(source)) return;
        while (!tray.HasExited && !browser.HasExited && SelectionCurrent(selected) && GetForegroundWindow() == source) {
            IntPtr target = ReadyWindow(browser.Id, startupTitle);
            if (target == IntPtr.Zero) { Thread.Sleep(25); continue; }
            // systray forwards WM_SYSCOMMAND to DefWindowProc. SC_HOTKEY activates the HWND
            // in lParam, or its last active popup. Accept only the requested window itself.
            if (QuickChat(target, browser.Id, startupTitle) && GetLastActivePopup(target) == target &&
                OwnedWindow(source, tray.Id, "SystrayClass") && GetForegroundWindow() == source && SelectionCurrent(selected)) {
                UIntPtr result;
                SendMessageTimeout(source, 0x0112 /* WM_SYSCOMMAND */, new UIntPtr(0xf150) /* SC_HOTKEY */,
                    target, 0x22 /* SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT */, 250, out result);
            }
            return;
        }
    }
}
'@
$tray = $browser = $null
try {
  $tray = [Diagnostics.Process]::GetProcessById($TrayPid)
  $browser = [Diagnostics.Process]::GetProcessById($BrowserPid)
  [QuickChatForeground]::Handoff($tray, $browser, $BrowserExe, $SelectionTick, $SpawnedAtMs, $StartupTitle)
} finally {
  if ($browser) { $browser.Dispose() }
  if ($tray) { $tray.Dispose() }
}
