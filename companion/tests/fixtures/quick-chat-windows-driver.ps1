param(
  [Parameter(Mandatory)][ValidateSet('open','measure','quit','close')][string]$Action,
  [string]$Profile = '',
  [string]$ExcludeProfile = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class QuickChat917Native {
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
  $script:iconKinds = @()
  $script:overflowOpened = $false
  $script:iconScopes = @()
  $findIcon = {
    $taskbar = [QuickChat917Native]::FindWindow('Shell_TrayWnd', $null)
    $overflowWindow = [QuickChat917Native]::FindWindow('NotifyIconOverflowWindow', $null)
    $scopes = @($taskbar, $overflowWindow) | Where-Object { $_ -ne [IntPtr]::Zero }
    $script:iconScopes = @($scopes | ForEach-Object { $_.ToString() })
    $matches = @()
    foreach ($scope in $scopes) {
      $elements = [Windows.Automation.AutomationElement]::FromHandle($scope).FindAll(
        [Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition
      )
      $owned = @($elements | Where-Object { $_.Current.Name.StartsWith('CMspark') -and -not $_.Current.BoundingRectangle.IsEmpty })
      $script:iconKinds += @($owned | ForEach-Object { $_.Current.Name + ' / ' + $_.Current.ControlType.ProgrammaticName })
      $matches += $owned
    }
    if ($matches.Count -gt 1) { throw 'More than one CMspark notification icon is visible.' }
    if ($matches.Count -eq 1) { $matches[0] }
  }
  $icon = & $findIcon
  if (-not $icon) {
    $taskbar = [QuickChat917Native]::FindWindow('Shell_TrayWnd', $null)
    if ($taskbar -eq [IntPtr]::Zero) { throw 'The Windows taskbar is unavailable.' }
    $condition = [Windows.Automation.AndCondition]::new(
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button),
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'Show Hidden Icons')
    )
    $overflow = [Windows.Automation.AutomationElement]::FromHandle($taskbar).FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    if (-not $overflow) { throw 'The notification overflow control is unavailable.' }
    Click-At $overflow $false
    $script:overflowOpened = $true
  }
  try {
    $icon = Poll $findIcon 'the CMspark notification icon'
  } catch {
    $observed = @($script:iconKinds | Select-Object -Unique | Select-Object -First 16)
    throw "Notification icon unavailable; overflowOpened=$script:overflowOpened scopes=$($script:iconScopes.Count) ownedLabels=$($observed -join '; '); $($_.Exception.Message)"
  }
  Click-At $icon $true
}
function Menu-Item([string]$Name) {
  return Poll {
    $handle = [QuickChat917Native]::FindWindow('#32768', $null)
    if ($handle -eq [IntPtr]::Zero) { return $null }
    $items = [Windows.Automation.AutomationElement]::FromHandle($handle).FindAll(
      [Windows.Automation.TreeScope]::Descendants,
      [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::MenuItem)
    )
    $visible = @($items | Where-Object { -not $_.Current.IsOffscreen -and $_.Current.IsEnabled })
    if ($Name -ceq '快速对话') {
      if ($visible.Count -gt 0 -and $visible[0].Current.Name -ceq $Name) { $visible[0] }
    } else {
      $matches = @($visible | Where-Object { $_.Current.Name -ceq $Name })
      if ($matches.Count -eq 1) { $matches[0] }
    }
  } "the $Name menu item"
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
  if ($Action -eq 'measure') {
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
    [pscustomobject]@{ menuItem = $actual; invoked = $true } | ConvertTo-Json -Compress
  }
} finally {
  $lease.ReleaseMutex()
  $lease.Dispose()
}
