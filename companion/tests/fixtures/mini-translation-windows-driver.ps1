param([Parameter(Mandatory)][ValidateSet('quick','capture')][string]$Mode)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$lease=[Threading.Mutex]::new($false,'Local\CMsparkMiniOrbNativeFixture')
try{$acquired=$lease.WaitOne(0)}catch [Threading.AbandonedMutexException]{$acquired=$true}
if(-not $acquired){throw 'Another Mini orb fixture is using the desktop.'}
function Poll([scriptblock]$probe){
  $stop=[Diagnostics.Stopwatch]::StartNew()
  do{$result=& $probe;if($result){return $result};Start-Sleep -Milliseconds 40}while($stop.ElapsedMilliseconds -lt 7000)
  throw 'Mini control did not become available'
}
$window=$null
try{
  $window=Poll {
    $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'CMspark Mini')
    $matches=@([Windows.Automation.AutomationElement]::RootElement.FindAll(
      [Windows.Automation.TreeScope]::Children,
      $condition
    ) | Where-Object {$_.Current.Name -ceq 'CMspark Mini'})
    if($matches.Count -eq 1){$matches[0]}
  }
  function Element([string]$id){
    $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
    $window.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
  }
  function Invoke-Control([string]$id){(Poll {Element $id}).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()}
  function Expand {
    (Poll {Element 'MiniOrb'}).GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
  }
  if($Mode -eq 'quick') {
    Expand
    Invoke-Control MiniTranslate
  } else {
    Expand
    Invoke-Control MiniShot
    Invoke-Control MiniTranslate_image
  }
} finally {
  if($window){$null=$window}
  $lease.ReleaseMutex()
  $lease.Dispose()
}
