param([string]$Driver = (Join-Path $PSScriptRoot 'quick-chat-windows-driver.ps1'))
$ErrorActionPreference = 'Stop'
$ast = [Management.Automation.Language.Parser]::ParseFile($Driver, [ref]$null, [ref]$null)
foreach ($name in @('Tab-Identity', 'Cleanup-TabPair', 'Select-LoopbackAddress', 'Cleanup-Selection', 'Send-BrowserKeys', 'Close-Quick-Tab')) {
  $function = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true)
  . ([scriptblock]::Create($function.Extent.Text))
}

# Drive the real key guard and postcondition against this synthetic desktop.
function New-Tab([int]$Id, [string]$Title) {
  $tab = [pscustomobject]@{ Id = $Id; Count = $null; Current = [pscustomobject]@{ Name = $Title } }
  $tab | Add-Member ScriptMethod GetRuntimeId { @(42, $this.Id) }
  $tab | Add-Member ScriptMethod GetCurrentPattern { [pscustomobject]@{ Current = @{ IsSelected = ($script:selected -eq $this.Id) } } }
  return $tab
}
if ($env:OS -eq 'Windows_NT') {
  Add-Type -AssemblyName UIAutomationClient
} else {
  Add-Type 'namespace Windows.Automation { public class SelectionItemPattern { public static object Pattern; } public class ValuePattern { public static object Pattern; } }'
}
Add-Type @'
public class QuickChat917Native {
  public static int foreground = 71, owner = 12;
  public static System.IntPtr GetForegroundWindow() { return new System.IntPtr(foreground); }
  public static int OwnerPid(System.IntPtr handle) { return owner; }
  public static ulong GetTickCount64() { return 1000; }
  public static bool IsWindow(long handle) { return handle == 71; }
  public static bool IsWindowVisible(long handle) { return handle == 71; }
}
'@
function Add-Type {} # The control sends no Windows Forms input.
function Get-Process([int]$Id) { if ($Id -ne 12) { throw 'Unexpected process lookup' } }
$ExpectedAddress = 'http://127.0.0.1:23403/'
$script:quickWindow = [pscustomobject]@{ Current = @{ NativeWindowHandle = 71; ProcessId = 12 } }
$original = New-Tab 1 'CMspark 快速对话'
$blank = New-Tab 2 'about:blank'
$replacement = New-Tab 3 'CMspark 快速对话'
function Quick-Window { return @{ foreground = $true; pid = 12; hwnd = 71; address = $ExpectedAddress } }
function Browser-Edits($Window) {
  $edit = [pscustomobject]@{ Current = @{ Name = 'Address and search bar'; AutomationId = 'view_1017'; ClassName = 'OmniboxViewViews' } }
  $edit | Add-Member ScriptMethod GetCurrentPattern {
    $url = if ($scenario -eq 'wrong-address') { 'http://127.0.0.1:23403/other' } else { $ExpectedAddress }
    return @{ Current = @{ Value = $url } }
  }
  return $edit
}
function Poll($Probe, $Stage, $Clock) {
  for ($i = 0; $i -lt 3; $i++) {
    $value = & $Probe
    if ($value) {
      if ($Stage -like '*before closing') {
        if ($scenario -eq 'switched-at-send') { $script:selected = $blank.Id }
        if ($scenario -eq 'expired-at-send') { $Clock | Add-Member NoteProperty ElapsedMilliseconds 15000 -Force }
      }
      return $value
    }
  }
  throw "Control deadline: $Stage"
}
function Quick-Tab($Name) { return @(All-Quick-Tabs | Where-Object { $_.Current.Name -ceq $Name }) }
function Record-Quick-Tabs { $null = @(All-Quick-Tabs) }
function Record-Event {}
function Select-Quick-Tab($Tab) {
  if ($scenario -ne 'witness-selected' -or -not $script:navigated) { $script:selected = $Tab.Id }
  if ($script:navigated -and $scenario -eq 'wrong-owner') { [QuickChat917Native]::owner = 13 }
  if ($script:navigated -and $scenario -eq 'background') { [QuickChat917Native]::foreground = 72 }
}
function All-Quick-Tabs {
  if ($script:closed) { return $blank }
  if (-not $script:newTab) { return $original }
  if ($script:navigated) {
    $script:pairReads++
    if ($scenario -eq 'missing' -or ($scenario -eq 'transient' -and $script:pairReads -eq 1)) { return $blank }
    if ($scenario -eq 'separate-lookup' -and $script:pairReads -eq 3) { return $blank }
    if ($scenario -eq 'replaced') { return @($replacement, $blank) }
    if ($scenario -eq 'duplicate') { return @($original, $replacement, $blank) }
    if ($scenario -eq 'two-witnesses') { return @($original, $blank, (New-Tab 4 'about:blank')) }
  }
  return @($original, $blank)
}
function Send-BrowserKeyInput($Keys) {
  switch -CaseSensitive ($Keys) {
    '^t' { $script:newTab = $true; $script:selected = $blank.Id }
    '{ENTER}' { $script:navigated = $true }
    '^w' { $script:closed = $script:selected }
  }
}
foreach ($scenario in 'separate-lookup','transient','missing','replaced','duplicate','two-witnesses','wrong-address','wrong-owner','background','witness-selected','switched-at-send','expired-at-send') {
  $script:closed = $script:selected = $script:pairReads = 0
  $script:newTab = $script:navigated = $false
  [QuickChat917Native]::foreground = 71
  [QuickChat917Native]::owner = 12
  $result = $reason = $null
  try { $result = Close-Quick-Tab }
  catch { $reason = $_.Exception.Message }
  if ($scenario -in 'transient','separate-lookup') {
    $expectedReads = if ($scenario -eq 'transient') { 2 } else { 1 }
    if (-not $result.targetClosed -or -not $result.witnessAlive -or $script:closed -ne $original.Id -or $script:pairReads -ne $expectedReads) { throw "$scenario failed: $reason" }
  } elseif ($script:closed -ne 0 -or $reason -notmatch 'Control deadline|ambiguous|changed or expired') { throw "$scenario failed: $reason" }
}
'tab cleanup controls passed'
