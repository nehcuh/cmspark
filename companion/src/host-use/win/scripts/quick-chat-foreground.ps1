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

    static string SelectionRefusal(ulong selected) {
        var input = new LastInput { size = (uint)Marshal.SizeOf(typeof(LastInput)) };
        ulong now = GetTickCount64();
        if (now < selected) return "before-selection";
        if (now - selected > 10000) return "expired";
        if (!GetLastInputInfo(ref input)) return "input-unavailable";
        // LASTINPUTINFO uses the low 32 bits of the same uptime clock.
        return now - selected <= unchecked((uint)now - input.tick) ? null : "new-input";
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
    static long Saturate(long delta) { return delta > 99999 ? 99999 : delta < -99999 ? -99999 : delta; }
    static string Attempt(Process tray, Process browser, string exe, ulong selected, long spawnedAt, string startupTitle, out string stage, out long? startDelta) {
        stage = "identity";
        // The browser's creation time against the recorded spawn, once both clocks were read.
        startDelta = null;
        // Hold process handles during discovery and reject a PID reused before the helper started.
        if (tray.Handle == IntPtr.Zero || browser.Handle == IntPtr.Zero || tray.Id == browser.Id) return "process-handle";
        // The browser's kernel creation time can be later than the wall clock read in the
        // spawn callback (observed on a hosted runner), so the cutoff allows one second.
        // A genuinely reused identifier is still refused here, and the executable path plus
        // the exact quick-chat window identity below remain the operative proof of which
        // process owns the target window.
        DateTimeOffset trayStart = tray.StartTime.ToUniversalTime(), browserStart = browser.StartTime.ToUniversalTime();
        startDelta = Saturate(browserStart.ToUnixTimeMilliseconds() - spawnedAt);
        var cutoff = DateTimeOffset.FromUnixTimeMilliseconds(spawnedAt + 1000).UtcDateTime;
        if (trayStart >= cutoff || browserStart >= cutoff) return "process-start";
        if (!String.Equals(browser.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return "browser-executable";
        stage = "source";
        IntPtr source = GetForegroundWindow();
        if (source == IntPtr.Zero) return "no-source";
        if (!OwnedWindow(source, tray.Id, "SystrayClass")) return "source-identity";
        if (IsWindowVisible(source)) return "source-visible";
        stage = "wait";
        while (!tray.HasExited && !browser.HasExited) {
            string refusal = SelectionRefusal(selected);
            if (refusal != null) return refusal;
            if (GetForegroundWindow() != source) return "source-changed";
            IntPtr target = ReadyWindow(browser.Id, startupTitle);
            if (target == IntPtr.Zero) { Thread.Sleep(25); continue; }
            // systray forwards WM_SYSCOMMAND to DefWindowProc. SC_HOTKEY activates the HWND
            // in lParam, or its last active popup. Accept only the requested window itself.
            stage = "recheck";
            if (!QuickChat(target, browser.Id, startupTitle)) return "target-changed";
            if (GetLastActivePopup(target) != target) return "target-popup";
            if (!OwnedWindow(source, tray.Id, "SystrayClass")) return "source-identity";
            if (GetForegroundWindow() != source) return "source-changed";
            refusal = SelectionRefusal(selected);
            if (refusal != null) return refusal;
            UIntPtr result;
            stage = "send";
            IntPtr sent = SendMessageTimeout(source, 0x0112 /* WM_SYSCOMMAND */, new UIntPtr(0xf150) /* SC_HOTKEY */,
                target, 0x22 /* SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT */, 250, out result);
            return sent == IntPtr.Zero ? "send-zero" : "send-nonzero";
        }
        return "process-exited";
    }
    static void Receipt(string state) {
        try { Console.WriteLine("QC917 {0} {1}", GetTickCount64(), state); }
        catch (System.IO.IOException) { }
        catch (ObjectDisposedException) { }
    }
    public static void Handoff(Process tray, Process browser, string exe, ulong selected, long spawnedAt, string startupTitle, bool observe) {
        if (observe) Receipt("entry");
        string stage;
        long? startDelta;
        string outcome = Attempt(tray, browser, exe, selected, spawnedAt, startupTitle, out stage, out startDelta);
        // The receipt ends with what the two clocks said of the start, in milliseconds, signed
        // and saturated: the distance of a refusal near the cutoff is read from it, and not
        // inferred from a pulse of the machine.
        if (observe) Receipt(stage + " " + outcome + (startDelta.HasValue ? " d=" + startDelta.Value : ""));
    }
}
'@
$tray = $browser = $null
try {
  $tray = [Diagnostics.Process]::GetProcessById($TrayPid)
  $browser = [Diagnostics.Process]::GetProcessById($BrowserPid)
  $observe = $env:CMSPARK_QUICK_CHAT_WINDOWS_917 -ceq '1' -and $env:CMSPARK_917_HANDOFF_RECEIPT -ceq '1'
  [QuickChatForeground]::Handoff($tray, $browser, $BrowserExe, $SelectionTick, $SpawnedAtMs, $StartupTitle, $observe)
} finally {
  if ($browser) { $browser.Dispose() }
  if ($tray) { $tray.Dispose() }
}
