param([string]$Driver = (Join-Path $PSScriptRoot 'quick-chat-windows-driver.ps1'))
$ErrorActionPreference = 'Stop'
# Which phase of this control the runner was in, and how many milliseconds it had taken, on
# stderr. The hosted runner runs the control under Windows PowerShell 5.1 with a time limit of
# its own, and a killed process leaves only its command line; the phase names are this script's
# own and the count is one integer, so a stall can be told from a scenario that hangs.
$script:controlStarted = [Diagnostics.Stopwatch]::StartNew()
function Write-ControlPhase([string]$Phase) { [Console]::Error.WriteLine(('QC917_CONTROL_PHASE {0} {1}' -f $Phase, [int]$script:controlStarted.ElapsedMilliseconds)) }
$ast = [Management.Automation.Language.Parser]::ParseFile($Driver, [ref]$null, [ref]$null)
foreach ($name in @('Tab-Identity', 'Test-TabTitle', 'Get-TabNameShape', 'Get-TabNameRecord', 'Cleanup-TabPair', 'Select-LoopbackAddress', 'Cleanup-Selection', 'Send-BrowserKeys', 'Record-Quick-Tabs', 'Close-Quick-Tab')) {
  $function = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true)
  . ([scriptblock]::Create($function.Extent.Text))
}
Write-ControlPhase 'functions-loaded'

# Drive the real key guard and postcondition against this synthetic desktop.
function New-Tab([int]$Id, [string]$Title) {
  $bounds = [pscustomobject]@{}
  $bounds | Add-Member ScriptMethod ToString { '0,0,10,10' } -Force
  $tab = [pscustomobject]@{ Id = $Id; Count = $null; Current = [pscustomobject]@{ Name = $Title; IsOffscreen = $false; BoundingRectangle = $bounds } }
  $tab | Add-Member ScriptMethod GetRuntimeId { @(42, $this.Id) }
  $tab | Add-Member ScriptMethod GetCurrentPattern {
    if ($script:reselected -and $scenario -eq 'original-unavailable' -and $this.Id -eq 1) { throw 'Control stale element' }
    return [pscustomobject]@{ Current = @{ IsSelected = ($script:selected -eq $this.Id) } }
  }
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
  public static ulong tick = 1000;
  public static ulong GetTickCount64() { return tick; }
  public static bool IsWindow(long handle) { return handle == 71; }
  public static bool IsWindowVisible(long handle) { return handle == 71; }
}
'@
function Add-Type {} # The control sends no Windows Forms input.
function Get-Process([int]$Id) { if ($Id -ne 12) { throw 'Unexpected process lookup' } }
Write-ControlPhase 'types-compiled'
$ExpectedAddress = 'http://127.0.0.1:23403/'
$script:quickWindow = [pscustomobject]@{ Current = @{ NativeWindowHandle = 71; ProcessId = 12 } }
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
        if ($scenario -in 'renamed-at-send','renamed-and-switched-at-send') {
          # #1075 recorded ready, then a different label 47 ms later at the key guard.
          [QuickChat917Native]::tick += 47
          $original.Current.Name = 'controlled changed label'
          if ($scenario -eq 'renamed-and-switched-at-send') { $script:selected = $blank.Id }
        }
        if ($scenario -eq 'switched-at-send') { $script:selected = $blank.Id }
        if ($scenario -eq 'switch-during-name-read') {
          $original.Current | Add-Member ScriptProperty Name {
            $script:selected = $blank.Id
            return 'CMspark 快速对话'
          } -Force
        }
        if ($scenario -eq 'replaced-at-send') { $script:replaceAtSend = $true }
        if ($scenario -eq 'expired-at-send') { $Clock | Add-Member NoteProperty ElapsedMilliseconds 15000 -Force }
      }
      return $value
    }
  }
  throw "Control deadline: $Stage"
}
function Quick-Tab($Name) { return @(All-Quick-Tabs | Where-Object { Test-TabTitle $_.Current.Name $Name }) }
# The browser's own line after a page title, as the failing stage's last enumeration showed it.
$decoration = @{ original = ' - Memory usage - 34.9 MB'; blank = ' - Memory usage - 21.3 MB' }
function Set-TabDecoration { $original.Current.Name = 'CMspark 快速对话' + $decoration.original; $blank.Current.Name = 'about:blank' + $decoration.blank }
function Record-Event($Kind, $Fields) {
  if ($Kind -ceq 'browser-close-selection') { $script:observed = $Fields.firstObserved }
  if ($Kind -ceq 'browser-tab-pair-unreached') { $script:pairTrace = $Fields }
  if ($Kind -ceq 'browser-tab-candidates') { $script:candidateTrace = $Fields }
  if ($Kind -ceq 'browser-witness') { $script:witnessTrace = $Fields }
}
function Select-Quick-Tab($Tab) {
  if ($scenario -ne 'witness-selected' -or -not $script:navigated) { $script:selected = $Tab.Id }
  if ($script:navigated) {
    $script:reselected = $true
    if ($scenario -eq 'decorated-at-send') { Set-TabDecoration }
    if ($scenario -in 'renamed-selected','renamed-unselected') { $original.Current.Name = 'controlled changed label' }
    if ($scenario -eq 'renamed-unselected') { $script:selected = $blank.Id }
    if ($scenario -eq 'other-selected') { $script:selected = $replacement.Id }
  }
  if ($script:navigated -and $scenario -eq 'wrong-owner') { [QuickChat917Native]::owner = 13 }
  if ($script:navigated -and $scenario -eq 'background') { [QuickChat917Native]::foreground = 72 }
}
function All-Quick-Tabs {
  if ($script:closed) { return $blank }
  if (-not $script:newTab) { return $original }
  if ($script:reselected) {
    if ($scenario -eq 'target-replaced-after-click' -or $script:replaceAtSend) { return @($replacement, $blank) }
    if ($scenario -eq 'witness-replaced-after-click') { return @($original, (New-Tab 4 'about:blank')) }
    if ($scenario -eq 'other-selected') { return @($original, $blank, $replacement) }
  } elseif ($script:navigated) {
    $script:pairReads++
    if ($scenario -eq 'decorated-after-navigation') { Set-TabDecoration }
    if ($scenario -eq 'decorated-missing-witness') { Set-TabDecoration; return $original }
    if ($scenario -eq 'lookalike-witness') { $blank.Current.Name = 'about:blank - Memory usage' }
    if ($scenario -eq 'slow-enumeration') { Start-Sleep -Milliseconds 60; return $blank }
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
    '^w' { $script:closeKeys++; $script:closed = $script:selected }
  }
}
$scenarios = @(
  'separate-lookup','transient','renamed-selected','renamed-unselected','target-replaced-after-click','witness-replaced-after-click',
  'original-unavailable','other-selected','missing','slow-enumeration','replaced','duplicate','two-witnesses','wrong-address','wrong-owner',
  'background','witness-selected','switched-at-send','switch-during-name-read','replaced-at-send','expired-at-send',
  'renamed-at-send','renamed-and-switched-at-send',
  'decorated','decorated-after-navigation','decorated-at-send','decorated-missing-witness','lookalike-witness','lookalike-original'
)
$expectedRefusals = @{
  'renamed-unselected' = 'witness-selection-unconfirmed'
  'switch-during-name-read' = 'witness-selection-unconfirmed'
  'other-selected' = 'tab-unselected'
  'target-replaced-after-click' = 'tab-pair-changed'
  'witness-replaced-after-click' = 'tab-pair-changed'
  'replaced-at-send' = 'tab-pair-changed'
}
foreach ($scenario in $scenarios) {
  Write-ControlPhase $scenario
  $script:closed = $script:selected = $script:pairReads = $script:closeKeys = 0
  $script:newTab = $script:navigated = $script:reselected = $script:replaceAtSend = $false
  $script:observed = @{}
  $script:pairTrace = $null
  $script:candidateTrace = $null
  $script:witnessTrace = $null
  $original = New-Tab 1 'CMspark 快速对话'
  $blank.Current.Name = 'about:blank'
  if ($scenario -eq 'decorated') { Set-TabDecoration }
  if ($scenario -eq 'lookalike-original') { $original.Current.Name = 'CMspark 快速对话 - Memory usage - 1.0 MB more' }
  # What the tabs are named when the stage begins is what its first ledger has to describe.
  $openingNames = @($original.Current.Name)
  [QuickChat917Native]::foreground = 71
  [QuickChat917Native]::owner = 12
  [QuickChat917Native]::tick = 1000
  $result = $reason = $null
  try { $result = Close-Quick-Tab }
  catch { $reason = $_.Exception.Message }
  $states = @($script:observed.Keys)
  if ($scenario -in 'renamed-at-send','renamed-and-switched-at-send') {
    $atSend = if ($scenario -eq 'renamed-at-send') { 'ready-name-changed' } else { 'witness-selection-unconfirmed' }
    if ($script:observed.Count -ne 2 -or $script:observed['ready'] -ne 1000 -or $script:observed[$atSend] -ne 1047) {
      throw "$scenario failed (states=$states, closeKeys=$script:closeKeys): $reason"
    }
  }
  if ($scenario -in 'transient','separate-lookup','renamed-selected','renamed-at-send','decorated','decorated-after-navigation','decorated-at-send') {
    $expectedReads = if ($scenario -eq 'transient') { 2 } else { 1 }
    $expectedState = if ($scenario -eq 'renamed-selected') { 'ready-name-changed' } else { 'ready' }
    if (-not $result.targetClosed -or -not $result.witnessAlive -or $script:closed -ne $original.Id -or $script:closeKeys -ne 1 -or
      $script:pairReads -ne $expectedReads -or $states -cnotcontains $expectedState) { throw "$scenario failed (states=$states, closeKeys=$script:closeKeys): $reason" }
  } elseif ($script:closeKeys -ne 0 -or $reason -notmatch 'Control deadline|ambiguous|changed or expired|Control stale element|exact quick-chat tab could not be identified') {
    throw "$scenario failed (states=$states, closeKeys=$script:closeKeys, closed=$script:closed): $reason"
  }
  if ($expectedRefusals.ContainsKey($scenario) -and $states -cnotcontains $expectedRefusals[$scenario]) { throw "$scenario observed ${states}: $reason" }
  if ($scenario -eq 'original-unavailable' -and $reason -notmatch 'Control stale element') { throw "$scenario failed: $reason" }
  if ($scenario -eq 'lookalike-original' -and $reason -notmatch 'The exact quick-chat tab could not be identified') { throw "$scenario failed: $reason" }
  # A ledger says of a tab only which name it is, of the two this stage works with, with or
  # without the browser's line, and how long the name is: no name is in any of them. The first
  # ledger is taken when the stage begins, with whatever the tabs are named then.
  $opening = @($script:candidateTrace.tabs)
  $openingShape = if ($opening.Count -eq 1) { $opening[0].shape } else { 'none' }
  $expectedShape = if ($scenario -eq 'decorated') { 'page+line' } elseif ($scenario -eq 'lookalike-original') { 'other' } else { 'page' }
  if ($opening.Count -ne 1 -or $openingShape -cne $expectedShape -or $opening[0].length -ne $openingNames[0].Length -or
      (($opening[0].PSObject.Properties.Name | Sort-Object) -join ',') -cne 'bounds,length,offscreen,shape' -or
      ($script:candidateTrace | ConvertTo-Json -Depth 4 -Compress) -match 'Memory usage|CMspark|about:blank') {
    throw "$scenario opening ledger: $($script:candidateTrace | ConvertTo-Json -Depth 4 -Compress)"
  }
  # The ledger of an accepted pair says of the witness the same, and whether each name of the
  # pair carried the browser's line. No stage records a witness without the pair: the ones that
  # never reach it, the ones whose pair is ambiguous, and the one without an original tab.
  $witness = $script:witnessTrace
  $noPair = $scenario -in 'missing','slow-enumeration','lookalike-witness','decorated-missing-witness','replaced','duplicate','two-witnesses','lookalike-original'
  $decoratedPair = $scenario -in 'decorated','decorated-after-navigation'
  if ($noPair -and $null -ne $witness) { throw "$scenario recorded a witness without the pair" }
  if (-not $noPair -and $null -eq $witness) { throw "$scenario recorded no witness for the pair" }
  if ($null -ne $witness) {
    $witnessShape = if ($decoratedPair) { 'blank+line' } else { 'blank' }
    if ($witness.witnessShape -cne $witnessShape -or $witness.targetDecorated -ne $decoratedPair -or $witness.witnessDecorated -ne $decoratedPair -or
        (($witness.Keys | Sort-Object) -join ',') -cne 'hwnd,pid,targetDecorated,witnessDecorated,witnessShape') {
      throw "$scenario witness ledger: $($witness | ConvertTo-Json -Depth 4 -Compress)"
    }
  }
  # A stage that ends without the pair records its enumerations with the slowest one and its own
  # clock, and the last enumeration by the shape and length of each name without reading it as
  # the bound original. A stage that ended with the pair or in a refusal records nothing.
  $trace = $script:pairTrace
  if ($scenario -in 'missing','slow-enumeration','lookalike-witness','decorated-missing-witness') {
    $probeFloor = if ($scenario -eq 'slow-enumeration') { 30 } else { 0 }
    $clockFloor = if ($scenario -eq 'slow-enumeration') { 180 } else { 0 }
    $tabCount = if ($scenario -eq 'lookalike-witness') { 2 } else { 1 }
    $lastName = if ($scenario -eq 'lookalike-witness') { 'about:blank - Memory usage' }
                elseif ($scenario -eq 'decorated-missing-witness') { 'CMspark 快速对话' + $decoration.original }
                else { 'about:blank' }
    $lastShape = if ($scenario -eq 'lookalike-witness') { 'other' } elseif ($scenario -eq 'decorated-missing-witness') { 'page+line' } else { 'blank' }
    $lastOriginal = $scenario -eq 'decorated-missing-witness'
    if ($trace.probes -ne 3 -or $trace.slowestMs -lt $probeFloor -or $trace.elapsedMs -lt $clockFloor -or
      @($trace.tabs).Count -ne $tabCount -or $trace.tabs[-1].shape -cne $lastShape -or $trace.tabs[-1].length -ne $lastName.Length -or
      $trace.tabs[-1].original -ne $lastOriginal -or
      @($trace.tabs | Where-Object { (($_.PSObject.Properties.Name | Sort-Object) -join ',') -cne 'bounds,length,offscreen,original,shape' }).Count -ne 0 -or
      ($trace | ConvertTo-Json -Depth 6 -Compress) -match 'Memory usage|CMspark|about:blank') {
      throw "$scenario trace: $($trace | ConvertTo-Json -Depth 4 -Compress)"
    }
    if ($scenario -eq 'lookalike-witness' -and ($trace.tabs[0].shape -cne 'page' -or $trace.tabs[0].original -ne $true)) { throw "$scenario trace: the bound original is missing" }
  } elseif ($null -ne $trace) { throw "$scenario recorded the unreached pair" }
}
Write-ControlPhase 'done'
'tab cleanup controls passed'
