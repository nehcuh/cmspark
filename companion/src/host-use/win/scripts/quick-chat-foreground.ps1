param(
  [Parameter(Mandatory)][int]$TrayPid,
  [Parameter(Mandatory)][int]$BrowserPid,
  [Parameter(Mandatory)][string]$BrowserExe,
  [Parameter(Mandatory)][UInt64]$SelectionTick,
  [Parameter(Mandatory)][long]$SpawnedAtMs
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
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput input);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint mode);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint source, uint target, bool attach);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);

    static string sample = ""; static bool SelectionCurrent(ulong selected) {
        var input = new LastInput { size = (uint)Marshal.SizeOf(typeof(LastInput)) };
        ulong now = GetTickCount64();
        if (now < selected || now - selected > 10000 || !GetLastInputInfo(ref input)) return false;
        // LASTINPUTINFO uses the low 32 bits of the same uptime clock.
        sample = "age=" + (now-selected) + " idle=" + unchecked((uint)now-input.tick); return now - selected <= unchecked((uint)now - input.tick);
    }
    static bool OwnedWindow(IntPtr hwnd, int owner, string className) {
        uint actual;
        if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out actual) == 0 || actual != owner) return false;
        var text = new StringBuilder(64);
        return GetClassName(hwnd, text, text.Capacity) > 0 && text.ToString() == className;
    }
    static bool QuickChat(IntPtr hwnd, int pid) {
        if (!OwnedWindow(hwnd, pid, "Chrome_WidgetWin_1") || !IsWindowVisible(hwnd) ||
            GetAncestor(hwnd, 3 /* GA_ROOTOWNER */) != hwnd) return false;
        var text = new StringBuilder(128);
        return GetWindowText(hwnd, text, text.Capacity) > 0 && text.ToString() == "CMspark \u5feb\u901f\u5bf9\u8bdd";
    }
    static IntPtr lastObserved; static IntPtr ReadyWindow(int pid) {
        IntPtr found = IntPtr.Zero;
        bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (OwnedWindow(hwnd, pid, "Chrome_WidgetWin_1") && IsWindowVisible(hwnd) && lastObserved != hwnd) { lastObserved = hwnd; var caption = new StringBuilder(128); GetWindowText(hwnd, caption, 128); Console.WriteLine("candidate=" + hwnd + " root=" + GetAncestor(hwnd,3) + " titleMatch=" + (caption.ToString()=="CMspark \u5feb\u901f\u5bf9\u8bdd") + " titleLength=" + caption.Length); } if (!QuickChat(hwnd, pid)) return true;
            if (found != IntPtr.Zero) return false;
            found = hwnd;
            return true;
        }, IntPtr.Zero);
        return complete ? found : IntPtr.Zero;
    }
    public static void Handoff(Process tray, Process browser, string exe, ulong selected, long spawnedAt) {
        // Hold process handles during discovery and reject a PID reused before the helper started.
        if (tray.Handle == IntPtr.Zero || browser.Handle == IntPtr.Zero || tray.Id == browser.Id) return;
        Console.WriteLine("processes tray=" + tray.Id + " browser=" + browser.Id + " selected=" + selected + " tick=" + GetTickCount64() + " spawned=" + spawnedAt + " exeMatch=" + String.Equals(browser.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)); var cutoff = DateTimeOffset.FromUnixTimeMilliseconds(spawnedAt + 1).UtcDateTime;
        Console.WriteLine("cutoffs tray=" + (tray.StartTime.ToUniversalTime() >= cutoff) + " browser=" + (browser.StartTime.ToUniversalTime() >= cutoff)); if (tray.StartTime.ToUniversalTime() >= cutoff || browser.StartTime.ToUniversalTime() >= cutoff ||
            !String.Equals(browser.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return;
        IntPtr source = GetForegroundWindow();
        Console.WriteLine("source hwnd=" + source + " classMatch=" + OwnedWindow(source, tray.Id, "SystrayClass") + " visible=" + IsWindowVisible(source)); if (!OwnedWindow(source, tray.Id, "SystrayClass") || IsWindowVisible(source)) return;
        while (!tray.HasExited && !browser.HasExited && SelectionCurrent(selected) && GetForegroundWindow() == source) {
            IntPtr target = ReadyWindow(browser.Id);
            if (target == IntPtr.Zero) { Thread.Sleep(25); continue; }
            uint owner;
            uint trayThread = GetWindowThreadProcessId(source, out owner);
            uint helperThread = GetCurrentThreadId();
            // Share only the menu owner's input queue, while it still holds this selection's foreground.
            Console.WriteLine("target=" + target + " trayThread=" + trayThread + " helperThread=" + helperThread + " " + sample); if (owner != tray.Id || trayThread == 0 || GetForegroundWindow() != source ||
                !SelectionCurrent(selected) || !AttachThreadInput(helperThread, trayThread, true)) return;
            try {
                if (GetForegroundWindow() == source && QuickChat(target, browser.Id) && SelectionCurrent(selected))
                    Console.WriteLine("activated=" + SetForegroundWindow(target) + " fg=" + GetForegroundWindow());
            } finally {
                Console.WriteLine("detached=" + AttachThreadInput(helperThread, trayThread, false) + " fg=" + GetForegroundWindow());
            }
            return;
        }
        Console.WriteLine("loop exit trayExited=" + tray.HasExited + " browserExited=" + browser.HasExited + " fg=" + GetForegroundWindow() + " tick=" + GetTickCount64() + " " + sample);
    }
}
'@
$tray = $browser = $null
try {
  $tray = [Diagnostics.Process]::GetProcessById($TrayPid)
  $browser = [Diagnostics.Process]::GetProcessById($BrowserPid)
  [QuickChatForeground]::Handoff($tray, $browser, $BrowserExe, $SelectionTick, $SpawnedAtMs)
} finally {
  if ($browser) { $browser.Dispose() }
  if ($tray) { $tray.Dispose() }
}
