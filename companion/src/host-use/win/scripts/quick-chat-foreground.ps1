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
    static bool QuickChat(IntPtr hwnd, int pid) {
        if (!OwnedWindow(hwnd, pid, "Chrome_WidgetWin_1") || !IsWindowVisible(hwnd) ||
            GetAncestor(hwnd, 3 /* GA_ROOTOWNER */) != hwnd) return false;
        var text = new StringBuilder(128);
        return GetWindowText(hwnd, text, text.Capacity) > 0 && text.ToString() == "CMspark \u5feb\u901f\u5bf9\u8bdd";
    }
    [StructLayout(LayoutKind.Sequential, Pack=4)] struct Key { public Guid fmt; public uint pid; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Store {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint i, out Key key);
        [PreserveSig] int GetValue(ref Key key, IntPtr value);
    }
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, out Store store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(IntPtr value);
    static string Pkey(IntPtr hwnd, uint prop) {
        var iid = typeof(Store).GUID; Store store;
        if (SHGetPropertyStoreForWindow(hwnd,ref iid,out store)!=0 || store==null) return "no-store";
        var value=Marshal.AllocCoTaskMem(32);
        try {
            for(int j=0;j<32;j++) Marshal.WriteByte(value,j,0);
            var key=new Key { fmt=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid=prop };
            if (store.GetValue(ref key,value)!=0 || Marshal.ReadInt16(value)!=31) return "empty";
            return Marshal.PtrToStringUni(Marshal.ReadIntPtr(value,8));
        } finally { PropVariantClear(value); Marshal.FreeCoTaskMem(value); Marshal.ReleaseComObject(store); }
    }
    static string lastTitle;
    static long selection;
    static IntPtr ReadyWindow(int pid) {
        IntPtr found = IntPtr.Zero;
        bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (OwnedWindow(hwnd, pid, "Chrome_WidgetWin_1") && IsWindowVisible(hwnd) && GetAncestor(hwnd, 3) == hwnd) {
                var title = new StringBuilder(128); GetWindowText(hwnd, title, 128);
                if (title.ToString() != lastTitle) { lastTitle=title.ToString(); Console.WriteLine("FG_STAGE candidate age=" + ((long)GetTickCount64()-selection) + " hwnd=" + hwnd + " name=" + lastTitle + " appid=" + Pkey(hwnd,5) + " relaunch=" + Pkey(hwnd,2)); Console.Out.Flush(); }
            }
            if (!QuickChat(hwnd, pid)) return true;
            if (found != IntPtr.Zero) return false;
            found = hwnd;
            return true;
        }, IntPtr.Zero);
        return complete ? found : IntPtr.Zero;
    }
    public static void Handoff(Process tray, Process browser, string exe, ulong selected, long spawnedAt) {
        selection=(long)selected; Console.WriteLine("FG_STAGE compiled age=" + ((long)GetTickCount64()-selection)); Console.Out.Flush();
        // Hold process handles during discovery and reject a PID reused before the helper started.
        if (tray.Handle == IntPtr.Zero || browser.Handle == IntPtr.Zero || tray.Id == browser.Id) return;
        var cutoff = DateTimeOffset.FromUnixTimeMilliseconds(spawnedAt + 1).UtcDateTime;
        if (tray.StartTime.ToUniversalTime() >= cutoff || browser.StartTime.ToUniversalTime() >= cutoff ||
            !String.Equals(browser.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return;
        IntPtr source = GetForegroundWindow();
        if (!OwnedWindow(source, tray.Id, "SystrayClass") || IsWindowVisible(source)) return;
        while (!tray.HasExited && !browser.HasExited && SelectionCurrent(selected) && GetForegroundWindow() == source) {
            IntPtr target = ReadyWindow(browser.Id);
            if (target == IntPtr.Zero) { Thread.Sleep(25); continue; }
            // systray forwards WM_SYSCOMMAND to DefWindowProc. SC_HOTKEY activates the HWND
            // in lParam, or its last active popup. Accept only the requested window itself.
            if (QuickChat(target, browser.Id) && GetLastActivePopup(target) == target &&
                OwnedWindow(source, tray.Id, "SystrayClass") && GetForegroundWindow() == source && SelectionCurrent(selected)) {
                Console.WriteLine("FG_STAGE activate age=" + ((long)GetTickCount64()-selection)); Console.Out.Flush(); UIntPtr result;
                SendMessageTimeout(source, 0x0112 /* WM_SYSCOMMAND */, new UIntPtr(0xf150) /* SC_HOTKEY */,
                    target, 0x22 /* SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT */, 250, out result);
            }
            return;
        }
        Console.WriteLine("FG_STAGE abandoned age=" + ((long)GetTickCount64()-selection)); Console.Out.Flush();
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
