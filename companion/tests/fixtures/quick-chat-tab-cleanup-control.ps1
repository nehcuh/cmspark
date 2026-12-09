param([string]$Driver = (Join-Path $PSScriptRoot 'quick-chat-windows-driver.ps1'))
$ErrorActionPreference = 'Stop'
$ast = [Management.Automation.Language.Parser]::ParseFile($Driver, [ref]$null, [ref]$null)
foreach ($name in @('Tab-Identity', 'Cleanup-TabPair', 'Close-Quick-Tab')) {
  $function = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true)
  . ([scriptblock]::Create($function.Extent.Text))
}

# All input and UIA rows below belong to this synthetic desktop. Stop at the close keystroke.
function New-Tab([int]$Id, [string]$Title) {
  $tab = [pscustomobject]@{ Id = $Id; Current = [pscustomobject]@{ Name = $Title } }
  $tab | Add-Member ScriptMethod GetRuntimeId { @(42, $this.Id) }
  $tab | Add-Member ScriptMethod GetCurrentPattern { [pscustomobject]@{ Current = @{ IsSelected = ($script:selected -eq $this.Id) } } }
  return $tab
}
if ($env:OS -eq 'Windows_NT') {
  Add-Type -AssemblyName UIAutomationClient
} else {
  Add-Type 'namespace Windows.Automation { public class SelectionItemPattern { public static object Pattern; } }'
}
function Add-Type {} # The control sends no Windows Forms input.
$ExpectedAddress = 'http://127.0.0.1:23403/'
$script:quickWindow = [pscustomobject]@{ Current = @{ NativeWindowHandle = 71; ProcessId = 12 } }
$original = New-Tab 1 'CMspark 快速对话'
$blank = New-Tab 2 'about:blank'
$replacement = New-Tab 3 'CMspark 快速对话'
function Quick-Window {
  $url = if ($scenario -eq 'wrong-address') { 'http://127.0.0.1:23403/other' } else { $ExpectedAddress }
  $hwnd = if ($scenario -eq 'wrong-window') { 72 } else { 71 }
  return @{ foreground = $scenario -ne 'background'; pid = 12; hwnd = $hwnd; address = $url }
}
function Poll($Probe, $Stage, $Clock) {
  for ($i = 0; $i -lt 3; $i++) { $value = & $Probe; if ($value) { return $value } }
  throw "Control deadline: $Stage"
}
function Quick-Tab($Name) { return @(All-Quick-Tabs | Where-Object { $_.Current.Name -ceq $Name }) }
function Record-Quick-Tabs { $null = @(All-Quick-Tabs) }
function Record-Event {}
function Select-Quick-Tab($Tab) {
  if ($scenario -ne 'witness-selected' -or -not $script:navigated) { $script:selected = $Tab.Id }
}
function All-Quick-Tabs {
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
function Send-BrowserKeys($Keys) {
  switch -CaseSensitive ($Keys) {
    '^t' { $script:newTab = $true; $script:selected = $blank.Id }
    '{ENTER}' { $script:navigated = $true }
    '^w' { $script:closed = $script:selected; throw 'Control close' }
  }
}
foreach ($scenario in 'separate-lookup','transient','missing','replaced','duplicate','two-witnesses','wrong-address','wrong-window','background','witness-selected') {
  $script:closed = $script:selected = $script:pairReads = 0
  $script:newTab = $script:navigated = $false
  try { Close-Quick-Tab; throw 'Unexpected completion' }
  catch { $reason = $_.Exception.Message }
  if ($scenario -in 'transient','separate-lookup') {
    $expectedReads = if ($scenario -eq 'transient') { 2 } else { 1 }
    if ($reason -ne 'Control close' -or $script:closed -ne $original.Id -or $script:pairReads -ne $expectedReads) { throw "$scenario failed: $reason" }
  } elseif ($script:closed -ne 0 -or $reason -notmatch 'Control deadline|ambiguous') { throw "$scenario failed: $reason" }
}
'tab cleanup controls passed'
