param([int]$TrayPid, [int]$BrowserPid, [long]$BrowserWindow)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:CMSPARK_QUICK_CHAT_WINDOWS_917 -ne '1') { throw 'owned CI required' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OwnedWitness {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint mode);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
  [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();
  public static void SelectOwnWindow(IntPtr hwnd, uint pid, int x, int y) {
    uint owner;
    if (GetWindowThreadProcessId(hwnd,out owner)==0 || owner != pid) throw new Exception("unowned witness");
    var point=new Point{x=x,y=y};
    if (GetAncestor(WindowFromPoint(point),2)!=hwnd || !SetCursorPos(x,y) || GetAncestor(WindowFromPoint(point),2)!=hwnd)
      throw new Exception("witness hit refused");
    mouse_event(2,0,0,0,UIntPtr.Zero); mouse_event(4,0,0,0,UIntPtr.Zero);
  }
}
'@
$expected = [IntPtr]::new($BrowserWindow)
[uint32]$actual = 0
if (![OwnedWitness]::GetWindowThreadProcessId($expected, [ref]$actual) -or $actual -ne $BrowserPid) { throw 'wrong browser HWND' }
if ($TrayPid -le 0 -or $TrayPid -eq $PID -or $BrowserPid -eq $PID) { throw 'fixture identities overlap' }
$browserExe = [Diagnostics.Process]::GetProcessById($BrowserPid).MainModule.FileName
$form = [Windows.Forms.Form]::new()
try {
  $form.Text = 'CMspark owned focus witness'
  $form.StartPosition = 'Manual'
  $screen = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $form.SetBounds($screen.Right - 215, $screen.Top + 115, 200, 100)
  $form.TopMost = $true
  $form.Show()
  [Windows.Forms.Application]::DoEvents()
  $point = $form.PointToScreen([Drawing.Point]::new(30,30))
  [OwnedWitness]::SelectOwnWindow($form.Handle, $PID, $point.X, $point.Y)
  [Windows.Forms.Application]::DoEvents()
  $before = [OwnedWitness]::GetForegroundWindow()
  if ($before -ne $form.Handle) { throw 'witness did not receive its click' }
  # Even with a fresh selection time and the correct still-live browser and tray PIDs, this
  # handoff from the previous application must leave the newly selected witness in front.
  & (Resolve-Path 'dist/host-scripts-win/quick-chat-foreground.ps1') $TrayPid $BrowserPid $browserExe ([OwnedWitness]::GetTickCount64()) ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
  [Windows.Forms.Application]::DoEvents()
  $after = [OwnedWitness]::GetForegroundWindow()
  if ($after -ne $before -or $after -eq $expected) { throw 'another application lost foreground' }
  [pscustomobject]@{browserPid=$BrowserPid;browserHwnd=$BrowserWindow;trayPid=$TrayPid;witnessPid=$PID;before=$before.ToInt64();after=$after.ToInt64()} | ConvertTo-Json -Compress
} finally { $form.Close(); $form.Dispose() }
