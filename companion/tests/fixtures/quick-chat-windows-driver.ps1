param(
  [Parameter(Mandatory)][ValidateSet('open','measure','quit','close','screenshot')][string]$Action,
  [string]$Profile = '',
  [string]$ExcludeProfile = '',
  [int]$TrayPid = 0,
  [string]$OutputFile = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class QuickChat917Native {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct IconIdentifier {
    public int Size; public IntPtr Window; public int Id; public Guid Guid;
  }
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate bool EnumWindowsCallback(IntPtr window, IntPtr parameter);
  [DllImport("shell32.dll")] public static extern int Shell_NotifyIconGetRect(ref IconIdentifier identifier, out Rect rect);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int maximum);
  public static IntPtr[] OwnedTrayWindows(uint owner) {
    var windows = new List<IntPtr>();
    EnumWindows((window, parameter) => {
      uint pid; GetWindowThreadProcessId(window, out pid);
      var name = new StringBuilder(64);
      if (pid == owner && GetClassName(window, name, name.Capacity) > 0 && name.ToString() == "SystrayClass") windows.Add(window);
      return true;
    }, IntPtr.Zero);
    return windows.ToArray();
  }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string windowName);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
}
'@
$lease = [Threading.Mutex]::new($false, 'Local\CMsparkQuickChat917Fixture')
try { $acquired = $lease.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
if (-not $acquired) { throw 'Another quick chat acceptance is using the desktop.' }
$script:foreground = [IntPtr]::Zero
$script:quickWindow = $null

function Poll([scriptblock]$Probe, [string]$Stage) {
  $stop = [Diagnostics.Stopwatch]::StartNew()
  do {
    $value = & $Probe
    if ($value) { return $value }
    Start-Sleep -Milliseconds 80
  } while ($stop.ElapsedMilliseconds -lt 15000)
  throw "Quick chat did not reach $Stage"
}
function Invoke-Control($Element) {
  $pattern = $Element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
  if ($pattern) { $pattern.Invoke(); return }
  $legacy = $Element.GetCurrentPattern([Windows.Automation.LegacyIAccessiblePattern]::Pattern)
  if ($legacy) { $legacy.DoDefaultAction(); return }
  throw 'The owned notification-area control is not invocable.'
}
function Click-At($Element, [bool]$Right) {
  $bounds = $Element.Current.BoundingRectangle
  if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'Notification-area bounds are unavailable.' }
  if (-not [QuickChat917Native]::SetCursorPos([int]($bounds.Left + $bounds.Width / 2), [int]($bounds.Top + $bounds.Height / 2))) { throw 'Could not position the pointer over the owned tray icon.' }
  $down = if ($Right) { 0x10 } else { 0x02 }
  $up = if ($Right) { 0x20 } else { 0x04 }
  [QuickChat917Native]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  [QuickChat917Native]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
}
function Open-Tray {
  if ($TrayPid -le 0) { throw 'The owned tray process ID is required.' }
  $taskbar = [QuickChat917Native]::FindWindow('Shell_TrayWnd', $null)
  if ($taskbar -ne [IntPtr]::Zero) {
    $condition = [Windows.Automation.AndCondition]::new(
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')
    )
    $overflow = [Windows.Automation.AutomationElement]::FromHandle($taskbar).FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if ($overflow) { Click-At $overflow $false }
  }
  $native = @(Get-CimInstance Win32_Process -Filter "Name='tray_windows_release.exe'" | Where-Object { $_.ParentProcessId -eq $TrayPid })
  if ($native.Count -ne 1) { throw "Expected one owned systray2 process; actual=$($native.Count)" }
  $windows = @([QuickChat917Native]::OwnedTrayWindows([uint32]$native[0].ProcessId))
  if ($windows.Count -ne 1) { throw "Expected one owned SystrayClass window; actual=$($windows.Count)" }
  $identifier = [QuickChat917Native+IconIdentifier]::new()
  $identifier.Size = [Runtime.InteropServices.Marshal]::SizeOf([type][QuickChat917Native+IconIdentifier])
  $identifier.Window = $windows[0]
  $identifier.Id = 100
  $identifier.Guid = [Guid]::Empty
  $rect = [QuickChat917Native+Rect]::new()
  $result = [QuickChat917Native]::Shell_NotifyIconGetRect([ref]$identifier, [ref]$rect)
  if ($result -ne 0) { throw ('Shell_NotifyIconGetRect returned 0x{0:X8}' -f $result) }
  if (-not [QuickChat917Native]::IsWindow($windows[0])) { throw 'The owned tray window changed before the icon click.' }
  if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { throw 'The owned notification icon rectangle is empty.' }
  $script:iconRectText = "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)"
  if (-not [QuickChat917Native]::SetCursorPos([int](($rect.Left + $rect.Right) / 2), [int](($rect.Top + $rect.Bottom) / 2))) { throw 'Could not position the pointer over the owned tray icon.' }
  [QuickChat917Native]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero)
  [QuickChat917Native]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero)
}
function Menu-Item([string]$Name) {
  try { return Poll {
    $handle = [QuickChat917Native]::FindWindow('#32768', $null)
    if ($handle -eq [IntPtr]::Zero) { return $null }
    $items = [Windows.Automation.AutomationElement]::FromHandle($handle).FindAll(
      [Windows.Automation.TreeScope]::Descendants,
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::MenuItem)
    )
    $visible = @($items | Where-Object { -not $_.Current.IsOffscreen -and $_.Current.IsEnabled })
    $script:menuItemCount = $visible.Count
    $script:firstMenuName = if ($visible.Count -gt 0) { $visible[0].Current.Name } else { '' }
    if ($Name -ceq '快速对话') {
      if ($visible.Count -gt 0 -and $visible[0].Current.Name -ceq $Name) { $visible[0] }
    } else {
      $matches = @($visible | Where-Object { $_.Current.Name -ceq $Name })
      if ($matches.Count -eq 1) { $matches[0] }
    }
  } "the $Name menu item" } catch {
    throw "Native menu lookup failed for $Name; iconRect=$script:iconRectText menuCount=$script:menuItemCount first=$script:firstMenuName; $($_.Exception.Message)"
  }
}
function Quick-Window {
  $expected = if ($Profile) { @{} } else { $null }
  $excluded = @{}
  if ($Profile -or $ExcludeProfile) {
    $processes = Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'"
    foreach ($process in $processes) {
      if (-not $process.CommandLine) { continue }
      if ($Profile -and $process.CommandLine.Contains('--user-data-dir=' + $Profile)) {
        $expected[[int]$process.ProcessId] = $true
      }
      if ($ExcludeProfile -and $process.CommandLine.Contains('--user-data-dir=' + $ExcludeProfile)) {
        $excluded[[int]$process.ProcessId] = $true
      }
    }
    if ($expected -and $expected.Count -eq 0) { return $null }
  }
  $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll(
    [Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition
  )
  $matches = @($windows | Where-Object {
    ($_.Current.Name -ceq 'CMspark 快速对话' -or $_.Current.Name.StartsWith('CMspark 快速对话 -')) -and
    (-not $expected -or $expected.ContainsKey($_.Current.ProcessId)) -and
    (-not $excluded.ContainsKey($_.Current.ProcessId))
  })
  if ($matches.Count -gt 1) { throw 'More than one owned quick-chat window is visible.' }
  if ($matches.Count -ne 1) { return $null }
  $window = $matches[0]
  $script:quickWindow = $window
  $script:foreground = [QuickChat917Native]::GetForegroundWindow()
  $bounds = $window.Current.BoundingRectangle
  $address = @()
  if (-not $Profile) {
    $edits = $window.FindAll(
      [Windows.Automation.TreeScope]::Descendants,
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
    )
    $address = @($edits | ForEach-Object {
      $pattern = $_.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
      if ($pattern -and $pattern.Current.Value -match '^http://127\.0\.0\.1:\d+/$') { $pattern.Current.Value }
    })
    if ($address.Count -ne 1) { return $null }
  }
  return [pscustomobject]@{
    title = $window.Current.Name
    foreground = $script:foreground -eq [IntPtr]$window.Current.NativeWindowHandle
    width = [Math]::Round($bounds.Width)
    height = [Math]::Round($bounds.Height)
    address = if ($address.Count -eq 1) { $address[0] } else { '' }
  }
}

try {
  if ($Action -eq 'screenshot') {
    if (-not $OutputFile) { throw 'A screenshot output path is required.' }
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size, [Drawing.CopyPixelOperation]::SourceCopy)
      $bitmap.Save($OutputFile, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  } elseif ($Action -eq 'measure') {
    $result = Poll { Quick-Window } 'an owned quick-chat browser window'
    $result | ConvertTo-Json -Compress
  } elseif ($Action -eq 'close') {
    $null = Poll { Quick-Window } 'the quick-chat browser window to close'
    $script:quickWindow.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close()
  } else {
    Open-Tray
    $name = if ($Action -eq 'open') { '快速对话' } else { '退出（停止服务）' }
    $item = Menu-Item $name
    $actual = $item.Current.Name
    Invoke-Control $item
    [pscustomobject]@{ menuItem = $actual; invoked = $true; iconRect = $script:iconRectText; gesture = 'left-up' } | ConvertTo-Json -Compress
  }
} finally {
  $lease.ReleaseMutex()
  $lease.Dispose()
}
