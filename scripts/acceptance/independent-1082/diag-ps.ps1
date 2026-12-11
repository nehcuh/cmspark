# Diagnostic only (non-author driver bring-up for PR #1082, #723): what
# Windows PowerShell 5.1 does with the driver's own scripts on a disposable
# hosted session. Run by the job's Windows PowerShell step.
# Prints versions, counts, codes, timings, numeric display facts and sanitized
# error text (paths removed). No window title is printed.
param([int]$ScalePercent = 0)
$ErrorActionPreference = 'Continue'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Short($text) {
  $t = [string]$text
  $t = $t -replace '[A-Za-z]:\\[^\s"'']+', '[path]'
  $t = $t -replace '\s+', ' '
  $t = $t.Trim()
  if ($t.Length -gt 320) { $t = $t.Substring(0, 320) }
  return $t
}
function Fail($text) { Write-Host ('DIAG-FAIL ' + (Short $text)) }

# 1. Version and module path facts of this Windows PowerShell.
Write-Host ('DIAG ps-version=' + $PSVersionTable.PSVersion + ' edition=' + $PSVersionTable.PSEdition + ' process64bit=' + [Environment]::Is64BitProcess)
$moduleDir = Join-Path $env:SystemRoot 'system32\WindowsPowerShell\v1.0\Modules'
$entries = @($env:PSModulePath -split ';' | Where-Object { $_ -ne $null -and $_ -ne '' })
Write-Host ('DIAG modulepath-entries=' + $entries.Count + ' has-system32-modules=' + ($entries -contains $moduleDir))

# 2. Parse and compile each driver script under Windows PowerShell 5.1.
$fails = 0
foreach ($name in @('winctl.ps1', 'display.ps1')) {
  $file = Join-Path $dir $name
  $tokens = $null
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
  $count = 0
  foreach ($e in @($errors)) {
    $count = $count + 1
    $fails = $fails + 1
    Fail ('parse ' + $name + ' line=' + $e.Extent.StartLineNumber + ' column=' + $e.Extent.StartColumnNumber + ' id=' + $e.ErrorId + ' message=' + $e.Message)
  }
  Write-Host ('DIAG parse ' + $name + ' errors=' + $count)
  $text = [System.IO.File]::ReadAllText($file)
  $m = [regex]::Match($text, "(?s)@'\r?\n(.*?)\r?\n'@")
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    Add-Type -TypeDefinition $m.Groups[1].Value -ErrorAction Stop
    Write-Host ('DIAG add-type ' + $name + ' ok ms=' + $watch.ElapsedMilliseconds)
  } catch {
    $watch.Stop()
    $fails = $fails + 1
    Fail ('add-type ' + $name + ' ms=' + $watch.ElapsedMilliseconds + ' type=' + $_.Exception.GetType().FullName + ' id=' + $_.FullyQualifiedErrorId + ' message=' + $_.Exception.Message)
  }
}

# 3. Launch a driver script the way the product launches its own scripts and
#    the way the driver does; print exit code, time and a sanitized summary.
function RunScript($name, $arguments) {
  $file = Join-Path $dir $name
  $err = Join-Path $env:RUNNER_TEMP ($name + '.diag.err')
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $out = & $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $file @arguments 2> $err
  $code = $LASTEXITCODE
  $watch.Stop()
  $lines = @($out | Where-Object { $_ -ne $null -and ([string]$_).Trim() -ne '' })
  $bytes = 0
  if (Test-Path $err) { $bytes = (Get-Item $err).Length }
  Write-Host ('DIAG run ' + $name + ' args=[' + ($arguments -join ' ') + '] exit=' + $code + ' ms=' + $watch.ElapsedMilliseconds + ' stdoutLines=' + $lines.Count + ' stderrBytes=' + $bytes)
  if ($code -ne 0) {
    $shown = 0
    foreach ($line in @(Get-Content $err)) {
      if ($shown -lt 16 -and $line.Trim() -ne '') { Write-Host ('DIAG stderr ' + (Short $line)); $shown = $shown + 1 }
    }
  }
  return ($lines | Select-Object -Last 1)
}
function Summarize($line, $label) {
  if (-not $line) { Write-Host ('DIAG ' + $label + ' no-output'); return }
  $text = [string]$line
  try { $o = $text | ConvertFrom-Json } catch { Fail ($label + ' json ' + $_.Exception.Message); return }
  if ($o.result) {
    Write-Host ('DIAG ' + $label + ' winctl perMonitorV2=' + $o.perMonitorV2 + ' psVersion=' + $o.psVersion + ' dpi=' + $o.dpi + ' screen=' + ($o.screen -join 'x') + ' rows=' + @($o.result.rows).Count + ' topLevel=' + $o.result.topLevel)
  } else {
    Write-Host ('DIAG ' + $label + ' display ' + $text)
  }
}

Summarize (RunScript 'winctl.ps1' @('-Action', 'list')) 'before'
if ($ScalePercent -gt 0) {
  Summarize (RunScript 'display.ps1' @('-ScalePercent', [string]$ScalePercent)) ('scale-' + $ScalePercent)
  Summarize (RunScript 'winctl.ps1' @('-Action', 'list')) 'after'
}
Write-Host ('DIAG fails=' + $fails)
exit 0
