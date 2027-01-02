param(
  [Parameter(Mandatory)][ValidateSet('open','measure','watch','quit','close','screenshot','process','selftest','census')][string]$Action,
  [ValidateSet('left','right')][string]$Gesture = 'left',
  [string]$Profile = '',
  [string]$ExcludeProfile = '',
  [int]$TrayPid = 0,
  [int]$OwnerPid = 0,
  [string]$OutputFile = '',
  [string]$EventLog = '',
  [string]$IconPng = '',
  [string]$ExpectedAddress = '',
  [long]$ExpectedHwnd = 0,
  [UInt64]$ForegroundDeadlineTick = 0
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
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct IconIdentifier {
    public int Size; public IntPtr Window; public int Id; public Guid Guid;
  }
  [StructLayout(LayoutKind.Sequential)] public struct CursorInfo {
    public int Size,Flags; public IntPtr Cursor; public Point Position;
  }
  public sealed class WindowRow {
    public IntPtr Handle; public uint ProcessId; public string ClassName; public bool Visible; public string Text; public bool TextRead; public Rect Bounds;
  }
  public sealed class MenuItemRow {
    public int Index, Id; public string Text; public bool Enabled; public Rect Bounds;
  }
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate bool EnumWindowsCallback(IntPtr window, IntPtr parameter);
  [DllImport("shell32.dll")] public static extern int Shell_NotifyIconGetRect(ref IconIdentifier identifier, out Rect rect);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int maximum);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out IntPtr result);
  static string WindowText(IntPtr window) {
    var text = new StringBuilder(256);
    IntPtr result;
    return SendMessageTimeout(window, 0x000D, (IntPtr)text.Capacity, text, 0x0003, 50, out result) == IntPtr.Zero ? null : text.ToString();
  }
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32.dll")] static extern int GetMenuItemID(IntPtr menu, int position);
  [DllImport("user32.dll")] static extern uint GetMenuState(IntPtr menu, uint item, uint flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetMenuString(IntPtr menu, uint item, StringBuilder text, int maximum, uint flags);
  [DllImport("user32.dll")] static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, uint item, ref Rect rect);
  public static MenuItemRow[] NativeMenuItems(IntPtr window, out string error) {
    error = null;
    IntPtr result;
    var accepted = SendMessageTimeout(window, 0x01E1, IntPtr.Zero, IntPtr.Zero, 0x0003, 50, out result);
    if (accepted == IntPtr.Zero) { error = "MN_GETHMENU_FAILED"; return new MenuItemRow[0]; }
    var menu = result;
    if (menu == IntPtr.Zero) { error = "MN_GETHMENU_ZERO"; return new MenuItemRow[0]; }
    var count = GetMenuItemCount(menu);
    if (count < 0) { error = "GETMENUITEMCOUNT_FAILED"; return new MenuItemRow[0]; }
    if (count == 0) { error = "EMPTY_NATIVE_MENU"; return new MenuItemRow[0]; }
    var items = new List<MenuItemRow>();
    for (var index = 0; index < count && index < 64; index++) {
      var text = new StringBuilder(256);
      GetMenuString(menu, (uint)index, text, text.Capacity, 0x400);
      var bounds = new Rect();
      if (!GetMenuItemRect(window, menu, (uint)index, ref bounds)) error = "ITEM_RECT_UNAVAILABLE";
      var state = GetMenuState(menu, (uint)index, 0x400);
      items.Add(new MenuItemRow { Index=index, Id=GetMenuItemID(menu,index), Text=text.ToString(), Enabled=(state & 3) == 0, Bounds=bounds });
    }
    return items.ToArray();
  }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CursorInfo info);
  [DllImport("user32.dll")] static extern bool DrawIcon(IntPtr dc, int x, int y, IntPtr cursor);
  public static WindowRow[] WindowCensus(string className) {
    var rows = new List<WindowRow>();
    EnumWindows((window, parameter) => {
      var name = new StringBuilder(64);
      if (GetClassName(window, name, name.Capacity) == 0) return true;
      if (!String.IsNullOrEmpty(className) && name.ToString() != className) return true;
      uint pid; GetWindowThreadProcessId(window, out pid);
      var text = WindowText(window);
      var bounds = new Rect(); GetWindowRect(window, out bounds);
      rows.Add(new WindowRow { Handle=window, ProcessId=pid, ClassName=name.ToString(), Visible=IsWindowVisible(window), Text=text, TextRead=text != null, Bounds=bounds });
      return true;
    }, IntPtr.Zero);
    return rows.ToArray();
  }
  public static IntPtr[] OwnedTrayWindows(uint owner) {
    var windows = new List<IntPtr>();
    foreach (var row in WindowCensus("SystrayClass")) if (row.ProcessId == owner) windows.Add(row.Handle);
    return windows.ToArray();
  }
  public static IntPtr HitRoot(int x, int y) { return GetAncestor(WindowFromPoint(new Point { X=x, Y=y }), 2); }
  public static uint OwnerPid(IntPtr window) { uint pid; GetWindowThreadProcessId(window, out pid); return pid; }
  public static string ClassOf(IntPtr window) { var name = new StringBuilder(64); GetClassName(window, name, name.Capacity); return name.ToString(); }
  public static Point CursorPosition() { Point point; if(!GetCursorPos(out point)) throw new InvalidOperationException("GetCursorPos failed"); return point; }
  public static bool ReadCursor(ref CursorInfo info) { return GetCursorInfo(ref info); }
  public static bool PaintCursor(IntPtr dc, int x, int y, IntPtr cursor) { return DrawIcon(dc, x, y, cursor); }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string windowName);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
}
'@
$lease = [Threading.Mutex]::new($false, 'Local\CMsparkQuickChat917Fixture')
try { $acquired = $lease.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
if (-not $acquired) { throw 'Another quick chat acceptance is using the desktop.' }
$script:foreground = [IntPtr]::Zero
$script:quickWindow = $null
$script:selftestHit = $null
$script:nativePid = 0
$script:nativeWindow = [IntPtr]::Zero
$script:iconRectText = ''
$script:menuCandidates = @()
$script:events = [Collections.Generic.List[object]]::new()
$script:lastIdentityKey = ''
$script:identityChangedAt = [DateTime]::MinValue
$script:identityChangedDuringMenu = $false
$script:menuIdentityRebound = $false
$script:lastAfterClickIdentity = ''
$script:lastMenuJson = ''
$script:lastIconProbeKey = ''
$script:lastBrowserProbeKey = ''
$script:watchSamples = [Collections.Generic.List[object]]::new()
$script:watchIncomplete = $false

function Record-Event([string]$Kind, [hashtable]$Fields = @{}) {
  $entry = [ordered]@{ kind = $Kind; at = [DateTime]::UtcNow.ToString('o'); pid = $script:nativePid; hwnd = $script:nativeWindow.ToInt64() }
  foreach ($key in $Fields.Keys) { $entry[$key] = $Fields[$key] }
  $script:events.Add([pscustomobject]$entry)
  if ($EventLog) {
    [IO.File]::AppendAllText($EventLog, ([pscustomobject]$entry | ConvertTo-Json -Depth 6 -Compress) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
  }
}
function Poll([scriptblock]$Probe, [string]$Stage, $Clock = $null, [int]$DeadlineMs = 15000) {
  if ($null -eq $Clock) { $Clock = [Diagnostics.Stopwatch]::StartNew() }
  while ($Clock.ElapsedMilliseconds -lt $DeadlineMs) {
    $value = & $Probe
    if ($Clock.ElapsedMilliseconds -ge $DeadlineMs) { throw "Quick chat did not reach $Stage" }
    if ($value) { return $value }
    Start-Sleep -Milliseconds 80
  }
  throw "Quick chat did not reach $Stage"
}
function Capture-Desktop([string]$Path) {
  if (-not $Path) { return }
  Add-Type -AssemblyName System.Windows.Forms,System.Drawing
  $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $dc = [IntPtr]::Zero
  try {
    $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size, [Drawing.CopyPixelOperation]::SourceCopy)
    $cursor = [QuickChat917Native+CursorInfo]::new()
    $cursor.Size = [Runtime.InteropServices.Marshal]::SizeOf([type][QuickChat917Native+CursorInfo])
    if ([QuickChat917Native]::ReadCursor([ref]$cursor) -and ($cursor.Flags -band 1) -ne 0) {
      $dc = $graphics.GetHdc()
      try {
        $null = [QuickChat917Native]::PaintCursor($dc, $cursor.Position.X - $bounds.Left, $cursor.Position.Y - $bounds.Top, $cursor.Cursor)
      } finally {
        $graphics.ReleaseHdc($dc)
        $dc = [IntPtr]::Zero
      }
    }
    $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
  } finally {
    if ($dc -ne [IntPtr]::Zero) { $graphics.ReleaseHdc($dc) }
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}
function Send-Mouse([bool]$Right, [bool]$Down) {
  $flag = if ($Right -and $Down) { 0x08 } elseif ($Right) { 0x10 } elseif ($Down) { 0x02 } else { 0x04 }
  [QuickChat917Native]::mouse_event($flag, 0, 0, 0, [UIntPtr]::Zero)
  if (-not $Down) { $script:lastMouseUpTick = [QuickChat917Native]::GetTickCount64() }
  $cursor = [QuickChat917Native]::CursorPosition()
  Record-Event 'mouse' @{ button = if ($Right) { 'right' } else { 'left' }; phase = if ($Down) { 'down' } else { 'up' }; flag = $flag; hex = ('0x{0:X2}' -f $flag); x = $cursor.X; y = $cursor.Y; tick = if ($Down) { 0 } else { $script:lastMouseUpTick } }
}
function Send-Click([int]$X, [int]$Y, [bool]$Right, $Clock = $null, [int]$DeadlineMs = 0) {
  if (-not [QuickChat917Native]::SetCursorPos($X, $Y)) { throw 'Could not position the pointer over the owned control.' }
  Record-Event 'pointer' @{ x = $X; y = $Y }
  if ($Clock -and $DeadlineMs -gt 0 -and $Clock.ElapsedMilliseconds -ge $DeadlineMs) { throw 'Quick chat did not reach the menu press' }
  try {
    Send-Mouse $Right $true
  } finally {
    Send-Mouse $Right $false
  }
}
function Click-At($Element, [bool]$Right) {
  $bounds = $Element.Current.BoundingRectangle
  if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'Notification-area bounds are unavailable.' }
  Send-Click ([int]($bounds.Left + $bounds.Width / 2)) ([int]($bounds.Top + $bounds.Height / 2)) $Right
}
function Native-Identity {
  $native = @(Get-CimInstance Win32_Process -Filter "Name='tray_windows_release.exe'" | Where-Object { $_.ParentProcessId -eq $TrayPid })
  $candidates = @($native | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; parentPid = $_.ParentProcessId } })
  if ($native.Count -ne 1) { return [pscustomobject]@{ ready = $false; reason = "native-process-count=$($native.Count)"; pid = 0; hwnd = [IntPtr]::Zero; candidates = $candidates } }
  $nativeProcessId = [int]$native[0].ProcessId
  $windows = @([QuickChat917Native]::OwnedTrayWindows([uint32]$nativeProcessId))
  if ($windows.Count -ne 1) { return [pscustomobject]@{ ready = $false; reason = "systray-window-count=$($windows.Count)"; pid = $nativeProcessId; hwnd = [IntPtr]::Zero; candidates = $candidates } }
  return [pscustomobject]@{ ready = $true; reason = ''; pid = $nativeProcessId; hwnd = $windows[0]; candidates = $candidates }
}
function Wait-StableIdentity($Clock = $null, [int]$DeadlineMs = 15000) {
  return Poll {
    $identity = Native-Identity
    $key = if ($identity.ready) { "$($identity.pid):$($identity.hwnd.ToInt64())" } else { $identity.reason }
    if ($script:lastIdentityKey -ne $key) {
      $script:lastIdentityKey = $key
      $script:identityChangedAt = [DateTime]::UtcNow
      Record-Event 'identity' @{ nativePid = $identity.pid; nativeHwnd = $identity.hwnd.ToInt64(); reason = $identity.reason; nativeCandidates = $identity.candidates }
    }
    $seconds = ([DateTime]::UtcNow - $script:identityChangedAt).TotalSeconds
    if (-not $identity.ready -or $seconds -lt 2) { return $false }
    $script:nativePid = $identity.pid
    $script:nativeWindow = $identity.hwnd
    Record-Event 'identity-stable' @{ seconds = [Math]::Round($seconds, 3) }
    return $identity
  } 'a stable tray identity for two seconds' $Clock $DeadlineMs
}
function Overflow-Control {
  $taskbar = [QuickChat917Native]::FindWindow('Shell_TrayWnd', $null)
  if ($taskbar -eq [IntPtr]::Zero) { return $null }
  $condition = [Windows.Automation.AndCondition]::new(
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')
  )
  return [Windows.Automation.AutomationElement]::FromHandle($taskbar).FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}
function Tooltip-Proof([IntPtr]$Scope = [IntPtr]::Zero, [int]$X = 0, [int]$Y = 0) {
  $names = @('CMspark — 运行中', 'CMspark — 已停止', 'CMspark — 状态未知')
  if ($Scope -ne [IntPtr]::Zero) {
    try {
      $conditions = @($names | ForEach-Object { [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $_) })
      $children = [Windows.Automation.AutomationElement]::FromHandle($Scope).FindAll(
        [Windows.Automation.TreeScope]::Descendants, [Windows.Automation.OrCondition]::new([Windows.Automation.Condition[]]$conditions)
      )
      $result = @()
      foreach ($child in $children) {
        $bounds = $child.Current.BoundingRectangle
        if ($child.Current.IsOffscreen -or $bounds.IsEmpty) { continue }
        if ($X -lt $bounds.Left -or $X -ge $bounds.Right -or $Y -lt $bounds.Top -or $Y -ge $bounds.Bottom) { continue }
        $process = Get-Process -Id $child.Current.ProcessId -ErrorAction SilentlyContinue
        if (-not $process -or $process.ProcessName -cne 'explorer') { continue }
        $result += [pscustomobject]@{ text = $child.Current.Name; type = $child.Current.ControlType.ProgrammaticName; className = $child.Current.ClassName; bounds = $bounds.ToString() }
      }
      return $result
    } catch { return @([pscustomobject]@{ text = ''; type = 'UIA_UNAVAILABLE'; className = ''; bounds = '' }) }
  }
  $result = @()
  foreach ($row in [QuickChat917Native]::WindowCensus($null)) {
    if (-not $row.Visible -or -not $row.TextRead -or $names -notcontains $row.Text) { continue }
    $process = Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue
    if (-not $process -or $process.ProcessName -cne 'explorer') { continue }
    $result += [pscustomobject]@{ text = $row.Text; type = 'Win32Window'; className = $row.ClassName; handle = $row.Handle.ToInt64() }
  }
  return $result
}
function Icon-Pixels([QuickChat917Native+Rect]$Rect) {
  if (-not $IconPng) { return 0 }
  Add-Type -AssemblyName System.Drawing
  $reference = [Drawing.Bitmap]::new($IconPng)
  $bitmap = [Drawing.Bitmap]::new($Rect.Right - $Rect.Left, $Rect.Bottom - $Rect.Top)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($Rect.Left, $Rect.Top, 0, 0, $bitmap.Size, [Drawing.CopyPixelOperation]::SourceCopy)
    # Use the solid running badge. Mini's gradient center has a different
    # value in each ICO size. The reference is the shipped 32px PNG.
    if ($reference.Width -ne 32 -or $reference.Height -ne 32) { return 0 }
    $color = $reference.GetPixel(25, 25)
    if ($color.A -ne 255) { return 0 }
    $count = 0
    for ($y = 0; $y -lt $bitmap.Height; $y++) {
      for ($x = 0; $x -lt $bitmap.Width; $x++) {
        if ($bitmap.GetPixel($x, $y).ToArgb() -eq $color.ToArgb()) { $count++ }
      }
    }
    return $count
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
    $reference.Dispose()
  }
}
function Icon-Result([bool]$Visible, [bool]$NeedsOverflow, [string]$Reason, [string]$Rect = '', [int]$X = 0, [int]$Y = 0, [int]$HitPid = 0, [string]$HitClass = '', [string]$HitName = '', [array]$Tooltips = @(), [int]$MatchingPixels = 0) {
  $script:lastIconProbe = [pscustomobject]@{
    visible = $Visible; needsOverflow = $NeedsOverflow; reason = $Reason; rect = $Rect; x = $X; y = $Y
    hitPid = $HitPid; hitClass = $HitClass; hitName = $HitName; tooltips = $Tooltips; matchingPixels = $MatchingPixels
  }
  $key = "$Visible|$NeedsOverflow|$Reason|$Rect|$($Tooltips.text -join ',')"
  if ($script:lastIconProbeKey -ne $key) {
    $script:lastIconProbeKey = $key
    Record-Event 'icon-probe' @{ probe = $script:lastIconProbe }
  }
  return $script:lastIconProbe
}
function Icon-Probe($Identity) {
  if (-not $Identity.ready) { return Icon-Result $false $false $Identity.reason }
  $identifier = [QuickChat917Native+IconIdentifier]::new()
  $identifier.Size = [Runtime.InteropServices.Marshal]::SizeOf([type][QuickChat917Native+IconIdentifier])
  $identifier.Window = $Identity.hwnd
  $identifier.Id = 100
  $identifier.Guid = [Guid]::Empty
  $rect = [QuickChat917Native+Rect]::new()
  $result = [QuickChat917Native]::Shell_NotifyIconGetRect([ref]$identifier, [ref]$rect)
  if ($result -ne 0) {
    $legacy = [QuickChat917Native]::FindWindow('NotifyIconOverflowWindow', $null)
    $xaml = [QuickChat917Native]::FindWindow('TopLevelWindowForOverflowXamlIsland', $null)
    $open = ($legacy -ne [IntPtr]::Zero -and [QuickChat917Native]::IsWindowVisible($legacy)) -or ($xaml -ne [IntPtr]::Zero -and [QuickChat917Native]::IsWindowVisible($xaml))
    return Icon-Result $false (-not $open) ('0x{0:X8}' -f $result)
  }
  if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { return Icon-Result $false $false 'empty-rect' }
  $x = [int](($rect.Left + $rect.Right) / 2)
  $y = [int](($rect.Top + $rect.Bottom) / 2)
  if (-not [QuickChat917Native]::SetCursorPos($x, $y)) { return Icon-Result $false $false 'cursor-position-refused' }
  $hit = [QuickChat917Native]::HitRoot($x, $y)
  $hitPid = if ($hit -eq [IntPtr]::Zero) { 0 } else { [QuickChat917Native]::OwnerPid($hit) }
  $class = if ($hit -eq [IntPtr]::Zero) { '' } else { [QuickChat917Native]::ClassOf($hit) }
  $process = if ($hitPid) { Get-Process -Id $hitPid -ErrorAction SilentlyContinue } else { $null }
  $name = ''
  $offscreen = $false
  if ($hit -ne [IntPtr]::Zero) {
    try {
      $element = [Windows.Automation.AutomationElement]::FromHandle($hit)
      $name = $element.Current.Name
      $offscreen = $element.Current.IsOffscreen
    } catch { $name = '' }
  }
  $hitVisible = $hit -ne [IntPtr]::Zero -and [QuickChat917Native]::IsWindowVisible($hit) -and -not $offscreen -and $process -and $process.ProcessName -ceq 'explorer'
  if (-not $hitVisible) { return Icon-Result $false $false 'icon-not-under-explorer-hit' "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)" $x $y $hitPid $class $name }
  $overflow = Overflow-Control
  if ($overflow -and -not $overflow.Current.IsOffscreen) {
    $bounds = $overflow.Current.BoundingRectangle
    if ($x -ge $bounds.Left -and $x -lt $bounds.Right -and $y -ge $bounds.Top -and $y -lt $bounds.Bottom) {
      return Icon-Result $false $true 'overflow-chevron' "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)" $x $y $hitPid $class $name
    }
  }
  $scoped = @(Tooltip-Proof $hit $x $y)
  $cmSpark = @($scoped | Where-Object { $_.text.StartsWith('CMspark') })
  if ($cmSpark.Count -eq 1) {
    return Icon-Result $true $false '' "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)" $x $y $hitPid $class $name $scoped
  }
  $tooltips = @(Tooltip-Proof)
  $cmSpark = @($tooltips | Where-Object { $_.text.StartsWith('CMspark') })
  if ($cmSpark.Count -eq 1) {
    return Icon-Result $true $false '' "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)" $x $y $hitPid $class $name $tooltips
  }
  $pixels = Icon-Pixels $rect
  return Icon-Result ($pixels -ge 8) $false 'tooltip-not-visible' "$($rect.Left),$($rect.Top),$($rect.Right),$($rect.Bottom)" $x $y $hitPid $class $name (@($scoped) + @($tooltips)) $pixels
}
function Menu-Census {
  $current = Native-Identity
  if ($script:nativePid -gt 0) {
    $changed = -not $current.ready -or $current.pid -ne $script:nativePid -or $current.hwnd -ne $script:nativeWindow
    $key = if ($current.ready) { "$($current.pid):$($current.hwnd.ToInt64())" } else { $current.reason }
    if ($changed -and $script:lastAfterClickIdentity -ne $key) {
      $script:lastAfterClickIdentity = $key
      $script:identityChangedDuringMenu = $true
      Record-Event 'identity-after-click' @{ current = $current; clickedPid = $script:nativePid; clickedHwnd = $script:nativeWindow.ToInt64() }
    }
  }
  $rows = @([QuickChat917Native]::WindowCensus('#32768')) + @([QuickChat917Native]::WindowCensus('SystrayClass'))
  $result = @()
  foreach ($row in $rows) {
    $nativeItems = @()
    $nativeError = ''
    if ($row.ClassName -ceq '#32768' -and $row.Visible) {
      $nativeItems = @([QuickChat917Native]::NativeMenuItems($row.Handle, [ref]$nativeError))
    }
    $items = @($nativeItems | Where-Object { $_.Enabled } | ForEach-Object { $_.Text })
    $result += [pscustomobject]@{
      handle = $row.Handle.ToInt64(); pid = $row.ProcessId; className = $row.ClassName; visible = $row.Visible
      owned = $row.ProcessId -eq $script:nativePid; items = $items; nativeItems = $nativeItems; nativeError = $nativeError
    }
  }
  $script:menuCandidates = $result
  $json = ConvertTo-Json -InputObject $result -Depth 5 -Compress
  if ($script:lastMenuJson -ne $json) { Record-Event 'menus' @{ candidates = $result; count = $result.Count }
    $script:lastMenuJson = $json }
  return $result
}
function Menu-Item([string]$Name, $Clock = $null, [int]$DeadlineMs = 15000) {
  try {
    if ($null -eq $Clock) { $Clock = [Diagnostics.Stopwatch]::StartNew() }
    $found = Poll {
      if ($script:identityChangedDuringMenu) {
        if ($script:menuIdentityRebound) {
          Record-Event 'menu-inconclusive' @{ reason = 'TRAY_REBUILT_DURING_MENU'; candidates = $script:menuCandidates }
          throw 'TRAY_REBUILT_DURING_MENU'
        }
        $script:menuIdentityRebound = $true
        $stable = Wait-StableIdentity $Clock $DeadlineMs
        Record-Event 'identity-rebound' @{ stable = $stable }
        $script:nativePid = $stable.pid
        $script:nativeWindow = $stable.hwnd
        $script:identityChangedDuringMenu = $false
      }
      $census = @(Menu-Census)
      if ($script:identityChangedDuringMenu) { return $false }
      foreach ($candidate in $census) {
        if ($candidate.className -cne '#32768' -or -not $candidate.owned -or -not $candidate.visible) { continue }
        $matches = @($candidate.nativeItems | Where-Object { $_.Enabled -and $_.Text -ceq $Name })
        if ($matches.Count -ne 1) { continue }
        if ($Name -ceq '快速对话' -and ($candidate.items.Count -eq 0 -or $candidate.items[0] -cne $Name)) { continue }
        $native = $matches[0]
        $bounds = $native.Bounds
        if ($bounds.Right -le $bounds.Left -or $bounds.Bottom -le $bounds.Top) {
          Record-Event 'menu-target-unusable' @{ name = $Name; native = $native }
          continue
        }
        $x = [int](($bounds.Left + $bounds.Right) / 2)
        $y = [int](($bounds.Top + $bounds.Bottom) / 2)
        if ($Clock.ElapsedMilliseconds -ge $DeadlineMs) { throw "Quick chat did not reach the $Name menu item" }
        Record-Event 'menu-target' @{ name = $Name; handle = $candidate.handle; items = $candidate.items; itemIndex = $native.Index; x = $x; y = $y }
        return [pscustomobject]@{ x = $x; y = $y; native = $native; candidate = $candidate }
      }
      return $false
    } "the $Name menu item" $Clock $DeadlineMs
    return $found
  } catch {
    Record-Event 'menu-timeout' @{ name = $Name; candidates = $script:menuCandidates }
    $reason = $_.Exception.Message
    if ($script:menuIdentityRebound -and $reason -notmatch 'TRAY_REBUILT_DURING_MENU') { $reason += '; TRAY_REBUILT_DURING_MENU' }
    throw "Native menu lookup failed for $Name; iconRect=$script:iconRectText; $reason"
  }
}
function Assert-MenuItemHit($Item) {
  $handle = if ($script:selftestHit) { [IntPtr]$script:selftestHit.handle } else { [QuickChat917Native]::HitRoot($Item.x, $Item.y) }
  $hitPid = if ($script:selftestHit) { $script:selftestHit.pid } elseif ($handle -eq [IntPtr]::Zero) { 0 } else { [QuickChat917Native]::OwnerPid($handle) }
  $className = if ($script:selftestHit) { $script:selftestHit.className } elseif ($handle -eq [IntPtr]::Zero) { '' } else { [QuickChat917Native]::ClassOf($handle) }
  $visible = if ($script:selftestHit) { $script:selftestHit.visible } else { [QuickChat917Native]::IsWindowVisible($handle) }
  $evidence = @{ x = $Item.x; y = $Item.y; expectedHandle = $Item.candidate.handle; expectedPid = $Item.candidate.pid; actualHandle = $handle.ToInt64(); actualPid = $hitPid; className = $className; visible = $visible }
  if ($handle -ne [IntPtr]$Item.candidate.handle -or $hitPid -ne $Item.candidate.pid -or $hitPid -ne $script:nativePid -or $className -cne '#32768' -or -not $visible) {
    Record-Event 'menu-hit-rejected' $evidence
    throw 'The quick-chat menu item is occluded or no longer belongs to the selected tray.'
  }
  Record-Event 'menu-hit' $evidence
}

function Invoke-MenuSelection([string]$Name, $Clock = $null, [int]$DeadlineMs = 15000) {
  if ($null -eq $Clock) { $Clock = [Diagnostics.Stopwatch]::StartNew() }
  $item = Menu-Item $Name $Clock $DeadlineMs
  $actual = $item.native.Text
  $menuFile = $OutputFile -replace '-immediate\.png$', '-menu.png'
  Capture-Desktop $menuFile
  $freshItem = Menu-Item $actual $Clock $DeadlineMs
  if ($freshItem.candidate.handle -ne $item.candidate.handle -or $freshItem.native.Index -ne $item.native.Index -or $freshItem.native.Id -ne $item.native.Id -or $freshItem.x -ne $item.x -or $freshItem.y -ne $item.y) {
    Record-Event 'menu-target-changed' @{ name = $actual; before = $item; current = $freshItem }
    throw 'The owned menu target changed after the desktop capture.'
  }
  Assert-MenuItemHit $freshItem
  if ($Clock.ElapsedMilliseconds -ge $DeadlineMs) { throw "Quick chat did not reach the $Name menu click" }
  Record-Event 'menu-click' @{ name = $actual; x = $freshItem.x; y = $freshItem.y; file = [IO.Path]::GetFileName($menuFile) }
  Send-Click $freshItem.x $freshItem.y $false $Clock $DeadlineMs
  $script:menuSelectionTick = $script:lastMouseUpTick
  return [pscustomobject]@{
    menuItem = $actual; invoked = $true; iconRect = $script:iconRectText; iconX = $script:iconX; iconY = $script:iconY; gesture = $Gesture
    menuSelectionTick = $script:menuSelectionTick
    events = @($script:events); menuCandidates = @($script:menuCandidates)
  }
}

function Invoke-Control($Element) {
  $pattern = $Element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
  if ($pattern) { $pattern.Invoke(); return }
  $legacy = $Element.GetCurrentPattern([Windows.Automation.LegacyIAccessiblePattern]::Pattern)
  if ($legacy) { $legacy.DoDefaultAction(); return }
  throw 'The owned notification-area control is not invocable.'
}
function Open-Tray {
  if ($TrayPid -le 0) { throw 'The owned tray process ID is required.' }
  $null = Wait-StableIdentity
  $probe = Poll {
    $candidate = Icon-Probe (Native-Identity)
    if ($candidate.visible -or $candidate.needsOverflow) { return $candidate }
    return $false
  } 'a visible owned icon or a closed overflow button'
  Record-Event 'icon-probe' @{ probe = $probe }
  if (-not $probe.visible) {
    $taskbar = [QuickChat917Native]::FindWindow('Shell_TrayWnd', $null)
    if ($taskbar -eq [IntPtr]::Zero) { throw 'The Windows taskbar is unavailable.' }
    $condition = [Windows.Automation.AndCondition]::new(
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')
    )
    $overflow = [Windows.Automation.AutomationElement]::FromHandle($taskbar).FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if (-not $overflow) { throw 'The notification overflow control is unavailable.' }
    Record-Event 'overflow-required' @{ visible = $probe.visible }
    Click-At $overflow $false
    $null = Poll {
      $candidate = Icon-Probe (Native-Identity)
      if ($candidate.visible) { return $candidate }
      return $false
    } 'a visible owned notification icon'
  }
  $stable = Wait-StableIdentity
  $probe = Poll {
    $candidate = Icon-Probe $stable
    if ($candidate.visible) { return $candidate }
    return $false
  } 'a visible owned icon after tray stabilization'
  Record-Event 'icon-stable' @{ probe = $probe }
  $before = Native-Identity
  if (-not $before.ready -or $before.pid -ne $stable.pid -or $before.hwnd -ne $stable.hwnd) {
    Record-Event 'identity-changed-before-click' @{ before = $before; stable = $stable }
    throw 'The owned tray identity changed before the click.'
  }
  $script:iconRectText = $probe.rect
  $beforeFile = $OutputFile -replace '-immediate\.png$', '-before.png'
  Capture-Desktop $beforeFile
  $currentIdentity = Native-Identity
  $fresh = Icon-Probe $currentIdentity
  if (-not $fresh.visible) {
    $pendingFile = $beforeFile -replace '-before\.png$', '-pending.png'
    Copy-Item -LiteralPath $beforeFile -Destination $pendingFile
    Record-Event 'icon-target-pending' @{ before = $probe; current = $fresh; identity = $currentIdentity; file = [IO.Path]::GetFileName($pendingFile) }
    $stable = Wait-StableIdentity
    $probe = Poll {
      $candidate = Icon-Probe $stable
      if ($candidate.visible) { return $candidate }
      return $false
    } 'a visible owned icon after tray reconstruction'
    Record-Event 'icon-stable' @{ probe = $probe }
    $before = Native-Identity
    if (-not $before.ready -or $before.pid -ne $stable.pid -or $before.hwnd -ne $stable.hwnd) {
      Record-Event 'identity-changed-before-click' @{ before = $before; stable = $stable }
      throw 'The owned tray identity changed before the click.'
    }
    $script:iconRectText = $probe.rect
    Capture-Desktop $beforeFile
    $currentIdentity = Native-Identity
    $fresh = Icon-Probe $currentIdentity
  }
  if (-not $fresh.visible -or $fresh.rect -ne $probe.rect -or $fresh.x -ne $probe.x -or $fresh.y -ne $probe.y -or $fresh.hitPid -ne $probe.hitPid -or $fresh.hitClass -cne $probe.hitClass) {
    Record-Event 'icon-target-changed' @{ before = $probe; current = $fresh; identity = $currentIdentity }
    throw 'The owned icon target changed after the desktop capture.'
  }
  $script:iconX = $fresh.x
  $script:iconY = $fresh.y
  Record-Event 'icon-click' @{ gesture = $Gesture; rect = $fresh.rect; hitPid = $fresh.hitPid; hitClass = $fresh.hitClass; hitName = $fresh.hitName; matchingPixels = $fresh.matchingPixels; before = [IO.Path]::GetFileName($beforeFile) }
  Send-Click $fresh.x $fresh.y ($Gesture -eq 'right')
  Capture-Desktop $OutputFile
  Record-Event 'immediate' @{ file = [IO.Path]::GetFileName($OutputFile); candidates = (Menu-Census) }
}
function Browser-Edits($Window) {
  return $Window.FindAll(
    [Windows.Automation.TreeScope]::Descendants,
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
  )
}
function Select-LoopbackAddress($Edits, [string]$ExpectedAddress) {
  $expectedUri = if ($ExpectedAddress) { [Uri]$ExpectedAddress } else { $null }
  $displayAddress = if ($expectedUri -and $expectedUri.Scheme -eq 'http' -and $expectedUri.Host -eq '127.0.0.1' -and $expectedUri.AbsolutePath -eq '/' -and -not $expectedUri.Query) {
    "$($expectedUri.Host):$($expectedUri.Port)"
  } else { '' }
  $addressBarValues = @($Edits | Where-Object {
    $_.Current.AutomationId -ceq 'view_1017' -and $_.Current.Name -ceq 'Address and search bar' -and $_.Current.ClassName -ceq 'OmniboxViewViews'
  } | ForEach-Object {
    $pattern = $_.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    if ($pattern) { $pattern.Current.Value }
  })
  $accepted = @($addressBarValues | ForEach-Object {
    $value = $_
    if ($ExpectedAddress -and ($value -ceq $ExpectedAddress -or $value -ceq $ExpectedAddress.TrimEnd('/'))) { $ExpectedAddress }
    elseif ($displayAddress -and ($value -ceq $displayAddress -or $value -ceq ($displayAddress + '/'))) { $ExpectedAddress }
  })
  $candidates = @($addressBarValues | Where-Object { $_ -match '^(?:https?://)?(?:127\.0\.0\.1|localhost)(?::\d+)?(?:/|$)' })
  return [pscustomobject]@{ accepted = $accepted; candidates = $candidates }
}

function Assert-ForegroundDeadline([UInt64]$SampleTick) {
  if ($ForegroundDeadlineTick -gt 0 -and $SampleTick -gt $ForegroundDeadlineTick) {
    Record-Event 'foreground-deadline' @{ sampleTick = $SampleTick; deadlineTick = $ForegroundDeadlineTick }
    throw 'The foreground sample exceeded the menu selection deadline.'
  }
}

function Quick-WindowCandidates($Windows, $Expected, $Excluded, [long]$RequiredHwnd, [bool]$Watch) {
  $eligible = @($Windows | Where-Object {
    $_.ClassName -ceq 'Chrome_WidgetWin_1' -and $_.Visible -and $_.TextRead -and
    (-not $RequiredHwnd -or $_.Handle.ToInt64() -eq $RequiredHwnd) -and
    (-not $Expected -or $Expected.ContainsKey([int]$_.ProcessId)) -and
    (-not $Excluded.ContainsKey([int]$_.ProcessId))
  })
  return [pscustomobject]@{
    final = @($eligible | Where-Object { $_.Text -ceq 'CMspark 快速对话' -or $_.Text.StartsWith('CMspark 快速对话 -') })
    startup = @(if ($Watch -and $Expected) { $eligible | Where-Object { $_.Text -ceq '127.0.0.1_/' } })
  }
}

function Watch-Identity($Rows) {
  # Multiple matches cannot identify one window. Keep only the count in that case.
  return [ordered]@{
    count = $Rows.Count
    hwnd = if ($Rows.Count -eq 1) { $Rows[0].Handle.ToInt64() } else { 0 }
    pid = if ($Rows.Count -eq 1) { [int]$Rows[0].ProcessId } else { 0 }
  }
}

function Test-WatchCandidates {
  function Row([int]$Handle, [int]$Owner, [string]$Title, [bool]$Visible = $true) {
    [pscustomobject]@{ Handle = [IntPtr]$Handle; ProcessId = $Owner; Text = $Title; TextRead = $true; Visible = $Visible; ClassName = 'Chrome_WidgetWin_1' }
  }
  $windows = @((Row 100 7 '127.0.0.1_/'), (Row 101 8 'CMspark 快速对话'), (Row 102 7 'CMspark 快速对话' $false), (Row 103 7 '127.0.0.1_/wrong'))
  $owned = @{ 7 = $true }
  $before = Quick-WindowCandidates $windows $owned @{} 0 $true
  $startup = Watch-Identity $before.startup
  if ($before.final.Count -ne 0 -or $startup.count -ne 1 -or $startup.hwnd -ne 100 -or $startup.pid -ne 7) {
    throw 'An owned startup caption must be observable without satisfying the final-title gate.'
  }
  $windows[0].Text = 'CMspark 快速对话'
  $after = Quick-WindowCandidates $windows $owned @{} 100 $true
  $final = Watch-Identity $after.final
  if ($after.startup.Count -ne 0 -or $final.count -ne 1 -or $final.hwnd -ne 100 -or $final.pid -ne 7) {
    throw 'The final caption must still identify the same owned window.'
  }
  $ambiguous = Watch-Identity @($windows[0], $windows[1])
  if ($ambiguous.count -ne 2 -or $ambiguous.hwnd -ne 0 -or $ambiguous.pid -ne 0) {
    throw 'Multiple candidates must not manufacture a unique identity.'
  }
}

function Quick-Window {
  Assert-ForegroundDeadline ([QuickChat917Native]::GetTickCount64())
  $expected = if ($OwnerPid -gt 0) { @{ $OwnerPid = $true } } elseif ($Profile) { @{} } else { $null }
  $excluded = @{}
  if ($OwnerPid -eq 0 -and ($Profile -or $ExcludeProfile)) {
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
    if ($expected -and $expected.Count -eq 0) {
      if ($script:lastBrowserProbeKey -ne 'no-owned-browser-process') {
        $script:lastBrowserProbeKey = 'no-owned-browser-process'
        Record-Event 'browser-window-probe' @{ reason = 'no-owned-browser-process'; expectedPids = @(); profile = $Profile }
      }
      return $null
    }
  }
  $nativeWindows = @([QuickChat917Native]::WindowCensus($null))
  $watch = $Action -eq 'watch'
  $candidates = Quick-WindowCandidates $nativeWindows $expected $excluded $ExpectedHwnd $watch
  $matches = $candidates.final
  if ($matches.Count -eq 1) {
    $native = $matches[0]
    $window = [Windows.Automation.AutomationElement]::FromHandle($native.Handle)
    $script:quickWindow = $window
  }
  if ($matches.Count -eq 1 -or $watch) {
    $script:foreground = [QuickChat917Native]::GetForegroundWindow()
    if ($watch) {
      try { $foregroundPid = [QuickChat917Native]::OwnerPid($script:foreground) }
      catch { $foregroundPid = 0; $script:watchIncomplete = $true }
    }
    $foregroundSampleTick = [QuickChat917Native]::GetTickCount64()
    if ($watch) {
      try {
        if ($script:watchSamples.Count -lt 128) {
          $script:watchSamples.Add([ordered]@{
            sampleTick = $foregroundSampleTick; deadlineTick = $ForegroundDeadlineTick
            foregroundHwnd = $script:foreground.ToInt64(); foregroundPid = $foregroundPid
            startup = Watch-Identity $candidates.startup; final = Watch-Identity $matches
          })
        } else { $script:watchIncomplete = $true }
      } catch { $script:watchIncomplete = $true }
    }
  }
  if ($matches.Count -gt 1) { throw 'More than one owned quick-chat window is visible.' }
  if ($matches.Count -ne 1) {
    $expectedPids = if ($expected) { @($expected.Keys) } else { @() }
    $candidateWindows = if ($expected) {
      @($nativeWindows | Where-Object { $expected.ContainsKey([int]$_.ProcessId) } | ForEach-Object {
        [pscustomobject]@{ title = $_.Text; pid = $_.ProcessId; className = $_.ClassName; visible = $_.Visible; bounds = $_.Bounds }
      })
    } else {
      @($nativeWindows | Where-Object { $_.ClassName -ceq 'Chrome_WidgetWin_1' } | ForEach-Object {
        [pscustomobject]@{ title = $_.Text; pid = $_.ProcessId; className = $_.ClassName; visible = $_.Visible; bounds = $_.Bounds }
      })
    }
    $key = "$($expectedPids -join ',')|$($candidateWindows.title -join ',')|$($matches.Count)"
    if ($script:lastBrowserProbeKey -ne $key) {
      $script:lastBrowserProbeKey = $key
      Record-Event 'browser-window-probe' @{ reason = 'window-not-matched'; expectedPids = $expectedPids; candidateWindows = $candidateWindows; matches = $matches.Count }
    }
    return $null
  }
  Assert-ForegroundDeadline $foregroundSampleTick
  $bounds = $native.Bounds
  $address = @()
  if (-not $Profile) {
    $edits = @(Browser-Edits $window)
    $selectedAddress = Select-LoopbackAddress $edits $ExpectedAddress
    $address = @($selectedAddress.accepted)
    if ($address.Count -ne 1) {
      $loopbackValues = @($selectedAddress.candidates)
      $controlMetadata = @($edits | Where-Object { $_.Current.Name -match 'address|search|地址|搜索' -or $_.Current.AutomationId } | ForEach-Object {
        [pscustomobject]@{ name = $_.Current.Name; automationId = $_.Current.AutomationId; className = $_.Current.ClassName }
      })
      $key = "$($native.ProcessId)|$($native.Text)|$($address.Count)|$($loopbackValues -join ',')"
      if ($script:lastBrowserProbeKey -ne $key) {
        $script:lastBrowserProbeKey = $key
        Record-Event 'browser-address-probe' @{ title = $native.Text; pid = $native.ProcessId; hwnd = $native.Handle.ToInt64(); addressCount = $address.Count; values = $loopbackValues; controls = $controlMetadata }
      }
      return $null
    }
  }
  $handle = $native.Handle
  $foregroundRow = $nativeWindows | Where-Object { $_.Handle -eq $script:foreground } | Select-Object -First 1
  $foregroundWindow = if ($foregroundRow) {
    [pscustomobject]@{ hwnd = $foregroundRow.Handle.ToInt64(); pid = $foregroundRow.ProcessId; title = $foregroundRow.Text; className = $foregroundRow.ClassName; visible = $foregroundRow.Visible }
  } else {
    [pscustomobject]@{ hwnd = $script:foreground.ToInt64(); pid = 0; title = ''; className = ''; visible = $false }
  }
  $result = [pscustomobject]@{
    title = $native.Text
    hwnd = $handle.ToInt64()
    pid = $native.ProcessId
    visible = $native.Visible
    foreground = $script:foreground -eq $handle
    foregroundWindow = $foregroundWindow
    foregroundSampleTick = $foregroundSampleTick
    foregroundDeadlineTick = $ForegroundDeadlineTick
    width = [Math]::Round($bounds.Right - $bounds.Left)
    height = [Math]::Round($bounds.Bottom - $bounds.Top)
    address = if ($address.Count -eq 1) { $address[0] } else { '' }
    addressSource = if ($address.Count -eq 1) { 'OmniboxViewViews/view_1017' } else { '' }
  }
  Record-Event 'browser-window-measure' @{ result = $result }
  return $result
}

# The accessible name of a tab is its page title. Edge also appends a line of its own to it:
# the last enumeration of a stage that never saw the pair showed " - Memory usage - 34.9 MB"
# after the bound original's title and " - Memory usage - 21.3 MB" after the witness's (run
# 48971313731, right job 150622564913). When the browser adds the line is not established: at
# the start of that stage, under a second earlier, the original's name was its title alone. A
# name is the page's when it is the title or the title followed by that line; anything else is
# another page.
function Test-TabTitle([string]$Name, [string]$Title) {
  if ($Name -ceq $Title) { return $true }
  return [regex]::IsMatch($Name, '^' + [regex]::Escape($Title) + ' - Memory usage - \d+(?:,\d{3})*(?:\.\d+)? (?:B|KB|MB|GB)$', [Text.RegularExpressions.RegexOptions]::CultureInvariant)
}
# What a ledger says of a tab's accessible name: which of the two names this stage works with it
# is, with or without the browser's line, and how long the name is. The name itself, which is
# whatever pages the browser has open, stays on the machine.
function Get-TabNameShape([string]$Name) {
  if ($Name -ceq 'CMspark 快速对话') { return 'page' }
  if ($Name -ceq 'about:blank') { return 'blank' }
  if (Test-TabTitle $Name 'CMspark 快速对话') { return 'page+line' }
  if (Test-TabTitle $Name 'about:blank') { return 'blank+line' }
  return 'other'
}
function Get-TabNameRecord($Tab) {
  # One read of the name, for both of its facts.
  $name = [string]$Tab.Current.Name
  return [pscustomobject]@{ shape = (Get-TabNameShape $name); length = [Math]::Min(4096, $name.Length) }
}
function Quick-Tab([string]$Name) {
  $tabs = $script:quickWindow.FindAll(
    [Windows.Automation.TreeScope]::Descendants,
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
  )
  return @($tabs | Where-Object { Test-TabTitle $_.Current.Name $Name })
}
function All-Quick-Tabs {
  return @($script:quickWindow.FindAll(
    [Windows.Automation.TreeScope]::Descendants,
    [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)
  ))
}
function Tab-Identity($Tab) {
  $id = $Tab.GetRuntimeId()
  if (-not $id -or $id.Count -eq 0) { throw 'The browser tab has no UIA runtime identity.' }
  return ($id -join ',')
}
function Cleanup-TabPair($Tabs, [string]$TargetId) {
  $target = $witness = $null
  foreach ($tab in $Tabs) {
    $name = $tab.Current.Name
    if (Test-TabTitle $name 'CMspark 快速对话') {
      if ($target -or (Tab-Identity $tab) -cne $TargetId) { throw 'The original quick-chat tab is ambiguous or was replaced.' }
      $target = $tab
    } elseif (Test-TabTitle $name 'about:blank') {
      if ($witness) { throw 'The blank witness tab is ambiguous.' }
      $witness = $tab
    }
  }
  if ($target -and $witness) { return [pscustomobject]@{ target = $target; witness = $witness } }
  return $false
}
function Record-Quick-Tabs {
  Record-Event 'browser-tab-candidates' @{ tabs = @(All-Quick-Tabs | ForEach-Object {
    $record = Get-TabNameRecord $_
    [pscustomobject]@{ shape = $record.shape; length = $record.length; offscreen = $_.Current.IsOffscreen; bounds = $_.Current.BoundingRectangle.ToString() }
  }) }
}
function Select-Quick-Tab($Tab) {
  $bounds = $Tab.Current.BoundingRectangle
  if ($bounds.IsEmpty -or $bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'The quick-chat tab has no usable bounds.' }
  Send-Click ([int]($bounds.Left + $bounds.Width / 2)) ([int]($bounds.Top + $bounds.Height / 2)) $false
  if ([QuickChat917Native]::GetForegroundWindow() -ne [IntPtr]$script:quickWindow.Current.NativeWindowHandle) {
    throw 'The system browser did not reach the foreground for tab cleanup.'
  }
}
function Send-BrowserKeyInput([string]$Keys) { [Windows.Forms.SendKeys]::SendWait($Keys) }
function Send-BrowserKeys([string]$Keys, [scriptblock]$AllowClose) {
  if ($Keys -ceq '^w' -and (-not $AllowClose -or -not (& $AllowClose))) {
    throw 'Refusing to close a changed or expired browser tab.'
  }
  if ([QuickChat917Native]::GetForegroundWindow() -ne [IntPtr]$script:quickWindow.Current.NativeWindowHandle) {
    throw 'Refusing to send browser cleanup keys to another foreground window.'
  }
  Send-BrowserKeyInput $Keys
  Record-Event 'browser-keys' @{ keySequence = $Keys }
}
function Cleanup-Selection($Target, [string]$TargetId, $Witness, [string]$WitnessId) {
  $handle = [IntPtr]$script:quickWindowHwnd
  if ([QuickChat917Native]::GetForegroundWindow() -ne $handle) { return 'other-foreground' }
  if ([QuickChat917Native]::OwnerPid($handle) -ne $script:quickWindowPid) { return 'other-owner' }
  $address = Select-LoopbackAddress @(Browser-Edits $script:quickWindow) $ExpectedAddress
  if ($address.accepted.Count -ne 1) { return 'address-unconfirmed' }
  # Recheck membership in the original window. Keep using the live elements
  # bound before the click for selection; never adopt a replacement by name.
  $present = @(All-Quick-Tabs | ForEach-Object { Tab-Identity $_ })
  if ($TargetId -ceq $WitnessId -or @($present -ceq $TargetId).Count -ne 1 -or @($present -ceq $WitnessId).Count -ne 1 -or
      (Tab-Identity $Target) -cne $TargetId -or (Tab-Identity $Witness) -cne $WitnessId) { return 'tab-pair-changed' }
  if (-not (Test-TabTitle $Witness.Current.Name 'about:blank')) { return 'witness-changed' }
  # Reading a UIA name can yield to the browser. Sample it before the final
  # selection checks so a switch during that read cannot authorize Ctrl+W.
  $nameChanged = -not (Test-TabTitle $Target.Current.Name 'CMspark 快速对话')
  $witnessSelection = $Witness.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
  if ($witnessSelection.Current.IsSelected -ne $false) { return 'witness-selection-unconfirmed' }
  $selection = $Target.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
  if (-not $selection.Current.IsSelected) { return 'tab-unselected' }
  if ($nameChanged) { return 'ready-name-changed' }
  return 'ready'
}
function Close-Quick-Tab {
  $originalWindow = Poll { Quick-Window } 'the quick-chat browser tab to close'
  $script:quickWindowPid = $originalWindow.pid
  $script:quickWindowHwnd = $originalWindow.hwnd
  Add-Type -AssemblyName System.Windows.Forms
  Record-Quick-Tabs
  $target = @(Quick-Tab 'CMspark 快速对话')
  if ($target.Count -ne 1) { throw 'The exact quick-chat tab could not be identified.' }
  $targetId = Tab-Identity $target[0]
  Select-Quick-Tab $target[0]
  $initialCount = @(All-Quick-Tabs).Count
  Send-BrowserKeys '^t'
  $null = Poll { if (@(All-Quick-Tabs).Count -eq $initialCount + 1) { return $true } return $false } 'a witness tab'
  Send-BrowserKeys '^l'
  Send-BrowserKeys 'about:blank'
  Send-BrowserKeys '{ENTER}'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  # Counted beside the stage's own probe for the failure record below. The loop, its interval
  # and its deadline are the stage's and are not read here.
  $pairStats = @{ probes = 0; slowestMs = 0; refused = $false }
  $pairProbe = [Diagnostics.Stopwatch]::new()
  try {
    $pair = Poll {
      $pairStats.probes++
      $pairProbe.Restart()
      try { Cleanup-TabPair @(All-Quick-Tabs) $targetId } catch { $pairStats.refused = $true; throw }
      $pairProbe.Stop()
      if ($pairProbe.ElapsedMilliseconds -gt $pairStats.slowestMs) { $pairStats.slowestMs = $pairProbe.ElapsedMilliseconds }
    } 'the original tab and blank witness in one enumeration' $clock
  } catch {
    # Keep what the last enumeration showed when the stage ended without the pair and its last
    # enumeration did not refuse one: of each tab which name it is and how long that name is,
    # whether it is the bound original, the elapsed time, and how many enumerations ran and how
    # long the slowest one took. A refusal is reported by its own message. Nothing else changes.
    if (-not $pairStats.refused) {
      try {
        Record-Event 'browser-tab-pair-unreached' @{ elapsedMs = $clock.ElapsedMilliseconds; probes = $pairStats.probes; slowestMs = $pairStats.slowestMs; tabs = @(All-Quick-Tabs | ForEach-Object {
          $record = Get-TabNameRecord $_
          [pscustomobject]@{ shape = $record.shape; length = $record.length; offscreen = $_.Current.IsOffscreen; bounds = $_.Current.BoundingRectangle.ToString(); original = (Tab-Identity $_) -ceq $targetId }
        }) }
      } catch { [Console]::Error.WriteLine('BROWSER_TAB_PAIR_TRACE_FAILED') }
    }
    throw
  }
  $witnessId = Tab-Identity $pair.witness
  # Whether the names the pair was accepted with carried the browser's own line.
  Record-Event 'browser-witness' @{ pid = $script:quickWindowPid; hwnd = $script:quickWindowHwnd; witnessShape = (Get-TabNameShape $pair.witness.Current.Name)
    targetDecorated = ($pair.target.Current.Name -cne 'CMspark 快速对话'); witnessDecorated = ($pair.witness.Current.Name -cne 'about:blank') }
  Select-Quick-Tab $pair.target
  # Edge adds the tab count to the top-level caption. The bound tab and omnibox
  # identify the selected page inside the already measured window.
  $firstObserved = @{}
  $selectedTarget = {
    $state = Cleanup-Selection $target[0] $targetId $pair.witness $witnessId
    if (-not $firstObserved.ContainsKey($state)) { $firstObserved[$state] = [QuickChat917Native]::GetTickCount64() }
    return $state -cin 'ready','ready-name-changed'
  }
  try {
    $null = Poll $selectedTarget 'the selected original tab at its exact address before closing' $clock
    Send-BrowserKeys '^w' { (& $selectedTarget) -and $clock.ElapsedMilliseconds -lt 15000 }
  } finally {
    try { Record-Event 'browser-close-selection' @{ firstObserved = $firstObserved; pid = $script:quickWindowPid; hwnd = $script:quickWindowHwnd } }
    catch { [Console]::Error.WriteLine('BROWSER_CLOSE_SELECTION_TRACE_FAILED') }
  }
  $null = Poll {
    $tabs = @(All-Quick-Tabs)
    $witness = @($tabs | Where-Object { Test-TabTitle $_.Current.Name 'about:blank' })
    return $tabs.Count -eq $initialCount -and $witness.Count -eq 1 -and (Tab-Identity $witness[0]) -ceq $witnessId -and
      -not @($tabs | Where-Object { (Tab-Identity $_) -ceq $targetId -or (Test-TabTitle $_.Current.Name 'CMspark 快速对话') }).Count
  } 'the target tab to close while preserving the witness'
  if (-not [QuickChat917Native]::IsWindow($script:quickWindowHwnd) -or -not [QuickChat917Native]::IsWindowVisible($script:quickWindowHwnd)) {
    throw 'The witness browser window did not remain visible.'
  }
  $null = Get-Process -Id $script:quickWindowPid -ErrorAction Stop
  return [pscustomobject]@{ targetClosed = $true; witnessPid = $script:quickWindowPid; witnessHwnd = $script:quickWindowHwnd; witnessTitle = 'about:blank'; witnessAlive = $true }
}

try {
  if ($Action -eq 'selftest') {
    function Write-SelftestPhase([string]$Name) { [Console]::Error.WriteLine("SELFTEST_PHASE $Name") }
    Write-SelftestPhase 'startup'
    function Native-Identity {
      return $script:selftestIdentity
    }
    function Menu-Census {
      $script:selftestLookups++
      if ($script:selftestLookups -gt 1 -and $script:selftestDelay -gt 0) { Start-Sleep -Milliseconds $script:selftestDelay }
      if ($script:selftestCensusFlipAt -gt 0 -and $script:selftestLookups -eq $script:selftestCensusFlipAt) {
        $script:identityChangedDuringMenu = $true
        $script:selftestIdentity = [pscustomobject]@{ ready = $true; reason = ''; pid = 43; hwnd = [IntPtr]43; candidates = @() }
      }
      $bounds = [QuickChat917Native+Rect]::new()
      $bounds.Left = 10; $bounds.Top = 10; $bounds.Right = 110; $bounds.Bottom = 32
      $native = [pscustomobject]@{ Index = 0; Id = 1; Text = '快速对话'; Enabled = $true; Bounds = $bounds }
      return [pscustomobject]@{ handle = 99; pid = 42; className = '#32768'; visible = $true; owned = ($script:nativePid -eq 42); items = @('快速对话'); nativeItems = @($native); nativeError = '' }
    }
    function Capture-Desktop([string]$Path) {}
    $script:selftestRealSendClick = ${function:Send-Click}
    function Send-Click([int]$X, [int]$Y, [bool]$Right) { $script:selftestClicks++ }
    function New-Test-Edit([string]$Id, [string]$Value, [string]$Name = '', [string]$ClassName = '') {
      $edit = [pscustomobject]@{ Current = [pscustomobject]@{ AutomationId = $Id; Value = $Value; Name = $Name; ClassName = $ClassName } }
      $edit | Add-Member -MemberType ScriptMethod -Name GetCurrentPattern -Value {
        param($Pattern)
        return [pscustomobject]@{ Current = [pscustomobject]@{ Value = $this.Current.Value } }
      }
      return $edit
    }
    $script:nativePid = 41
    $script:nativeWindow = [IntPtr]41
    $script:lastIdentityKey = '42:42'
    $script:identityChangedAt = [DateTime]::UtcNow.AddSeconds(-3)
    $script:identityChangedDuringMenu = $true
    $script:selftestIdentity = [pscustomobject]@{ ready = $true; reason = ''; pid = 42; hwnd = [IntPtr]42; candidates = @() }
    $script:selftestCensusFlipAt = 0
    $script:selftestDelay = 0
    $script:selftestLookups = 0
    $script:selftestClicks = 0
    $script:selftestHit = [pscustomobject]@{ handle = 99; pid = 42; className = '#32768'; visible = $true }
    $before = Invoke-MenuSelection '快速对话' ([Diagnostics.Stopwatch]::StartNew()) 1000
    if (-not $before -or $script:selftestClicks -ne 1) { throw 'The pre-deadline control did not click its valid target exactly once.' }
    Write-SelftestPhase 'control-before-deadline'

    $script:events.Clear()
    $script:identityChangedAt = [DateTime]::UtcNow.AddSeconds(-3)
    $script:identityChangedDuringMenu = $true
    $script:menuIdentityRebound = $false
    $script:selftestDelay = 600
    $script:selftestLookups = 0
    $script:selftestClicks = 0
    $late = $null
    $lateError = ''
    try { $late = Invoke-MenuSelection '快速对话' ([Diagnostics.Stopwatch]::StartNew()) 400 }
    catch { $lateError = $_.Exception.Message }
    if ($late -or $script:selftestClicks -ne 0 -or $lateError -notmatch 'Quick chat did not reach') {
      throw "The post-deadline control clicked a target or failed for another reason: $lateError"
    }
    Write-SelftestPhase 'control-after-deadline'
    $script:events.Clear()
    $script:identityChangedAt = [DateTime]::UtcNow.AddSeconds(-3)
    $script:identityChangedDuringMenu = $true
    $script:menuIdentityRebound = $false
    $script:selftestDelay = 0
    $script:selftestLookups = 0
    $script:selftestClicks = 0
    $script:selftestHit = [pscustomobject]@{ handle = 100; pid = 42; className = '#32768'; visible = $true }
    $occluded = $null
    $occludedError = ''
    try { $occluded = Invoke-MenuSelection '快速对话' ([Diagnostics.Stopwatch]::StartNew()) 1000 }
    catch { $occludedError = $_.Exception.Message }
    if ($occluded -or $script:selftestClicks -ne 0 -or $occludedError -notmatch 'occluded') {
      throw "The occlusion control clicked a target or failed for another reason: $occludedError"
    }
    Write-SelftestPhase 'control-occlusion'
    $script:events.Clear()
    $script:nativePid = 42
    $script:nativeWindow = [IntPtr]42
    $script:lastIdentityKey = '43:43'
    $script:identityChangedAt = [DateTime]::UtcNow.AddSeconds(-3)
    $script:identityChangedDuringMenu = $false
    $script:menuIdentityRebound = $false
    $script:selftestIdentity = [pscustomobject]@{ ready = $true; reason = ''; pid = 42; hwnd = [IntPtr]42; candidates = @() }
    $script:selftestCensusFlipAt = 2
    $script:selftestDelay = 0
    $script:selftestLookups = 0
    $script:selftestClicks = 0
    $script:selftestHit = [pscustomobject]@{ handle = 99; pid = 42; className = '#32768'; visible = $true }
    $censusFlip = $null
    $censusFlipError = ''
    try { $censusFlip = Invoke-MenuSelection '快速对话' ([Diagnostics.Stopwatch]::StartNew()) 400 }
    catch { $censusFlipError = $_.Exception.Message }
    if ($censusFlip -or $script:selftestClicks -ne 0 -or $censusFlipError -notmatch 'Quick chat did not reach') {
      throw "The census-identity control clicked a stale target or failed for another reason: $censusFlipError"
    }
    Write-SelftestPhase 'control-census-identity'
    ${function:Send-Click} = $script:selftestRealSendClick
    function Send-Mouse([bool]$Right, [bool]$Down) {
      if ($Down) { $script:selftestDowns++ } else { $script:selftestUps++ }
    }
    $pressPoint = [QuickChat917Native]::CursorPosition()
    $script:selftestDowns = 0
    $script:selftestUps = 0
    Send-Click $pressPoint.X $pressPoint.Y $false ([Diagnostics.Stopwatch]::StartNew()) 200
    $pairedPress = "down=$($script:selftestDowns);up=$($script:selftestUps)"
    if ($script:selftestDowns -ne 1 -or $script:selftestUps -ne 1) {
      throw "The in-deadline press control did not pair exactly one down and up: $pairedPress"
    }
    Write-SelftestPhase 'control-press-pairing'
    $script:selftestDowns = 0
    $script:selftestUps = 0
    $expiredClock = [pscustomobject]@{ ElapsedMilliseconds = 250 }
    $expiredPressError = ''
    try { Send-Click $pressPoint.X $pressPoint.Y $false $expiredClock 200 }
    catch { $expiredPressError = $_.Exception.Message }
    $expiredPressDowns = $script:selftestDowns
    if ($script:selftestDowns -ne 0 -or $script:selftestUps -ne 0 -or $expiredPressError -notmatch 'the menu press') {
      throw "The expired-press control pressed a button or failed for another reason: down=$($script:selftestDowns) up=$($script:selftestUps) $expiredPressError"
    }
    Write-SelftestPhase 'control-expired-press'
    $addressBar = New-Test-Edit 'view_1017' '127.0.0.1:23403' 'Address and search bar' 'OmniboxViewViews'
    $body = New-Test-Edit 'document-body' 'http://127.0.0.1:23403/'
    $root = Select-LoopbackAddress @($addressBar, $body) 'http://127.0.0.1:23403/'
    if (@($root.accepted).Count -ne 1 -or $root.accepted[0] -cne 'http://127.0.0.1:23403/') {
      throw 'The root address-bar control did not accept the expected navigation.'
    }
    $wrongPath = New-Test-Edit 'view_1017' 'http://127.0.0.1:23403/wrong' 'Address and search bar' 'OmniboxViewViews'
    $wrong = Select-LoopbackAddress @($wrongPath, $body) 'http://127.0.0.1:23403/'
    if (@($wrong.accepted).Count -ne 0) { throw 'A body edit spoofed the expected navigation.' }
    Write-SelftestPhase 'control-address'
    Test-WatchCandidates
    Write-SelftestPhase 'control-watch-candidates'
    $ForegroundDeadlineTick = 10000
    Assert-ForegroundDeadline 10000
    $foregroundLateError = ''
    try { Assert-ForegroundDeadline 10001 } catch { $foregroundLateError = $_.Exception.Message }
    if ($foregroundLateError -notmatch 'exceeded the menu selection deadline') { throw 'The late foreground control did not reject its sample.' }
    Write-SelftestPhase 'control-foreground'
    [pscustomobject]@{
      beforeDeadline = 'accepted'; afterDeadline = 'rejected'; afterClickCount = $script:selftestClicks
      addressRoot = 'accepted'; addressWrongPath = 'rejected'
      foregroundOnTime = 'accepted'; foregroundLate = 'rejected'; occludedClickCount = $script:selftestClicks
      censusIdentityClickCount = $script:selftestClicks
      pressPairing = $pairedPress; expiredPressDowns = $expiredPressDowns
    } | ConvertTo-Json -Compress
  } elseif ($Action -eq 'screenshot') {
    Capture-Desktop $OutputFile
  } elseif ($Action -eq 'census') {
    $rows = @([QuickChat917Native]::WindowCensus($null) | Where-Object { $_.ClassName -ceq 'Chrome_WidgetWin_1' } | ForEach-Object {
      [pscustomobject]@{ title = $_.Text; pid = $_.ProcessId; className = $_.ClassName; visible = $_.Visible; hwnd = $_.Handle.ToInt64(); bounds = $_.Bounds }
    })
    ConvertTo-Json -InputObject $rows -Depth 4 -Compress
  } elseif ($Action -eq 'process') {
    if ($OwnerPid -le 0) { throw 'A browser process ID is required.' }
    $rows = @([QuickChat917Native]::WindowCensus($null) | Where-Object { $_.ProcessId -eq $OwnerPid } | ForEach-Object {
      [pscustomobject]@{ title = $_.Text; pid = $_.ProcessId; className = $_.ClassName; visible = $_.Visible; bounds = $_.Bounds }
    })
    ConvertTo-Json -InputObject $rows -Depth 4 -Compress
  } elseif ($Action -eq 'watch') {
    try {
      $result = Poll {
        $candidate = Quick-Window
        if ($candidate -and $candidate.foreground) { return $candidate }
        return $false
      } 'a timely owned foreground window'
    } finally {
      try { Record-Event 'foreground-samples' @{ samples = $script:watchSamples.ToArray(); incomplete = $script:watchIncomplete } }
      catch { <# The evidence sink cannot override the watch result. #> }
    }
    $result | ConvertTo-Json -Compress
  } elseif ($Action -eq 'measure') {
    $result = Poll { Quick-Window } 'an owned quick-chat browser window'
    $result | ConvertTo-Json -Compress
  } elseif ($Action -eq 'close') {
    $result = Close-Quick-Tab
    $result | ConvertTo-Json -Compress
  } else {
    Open-Tray
    $name = if ($Action -eq 'open') { '快速对话' } else { '退出（停止服务）' }
    $selection = Invoke-MenuSelection $name
    $selection | ConvertTo-Json -Depth 6 -Compress
  }
} finally {
  $lease.ReleaseMutex()
  $lease.Dispose()
}
