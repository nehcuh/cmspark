param(
  [string]$Pulse = (Join-Path $PSScriptRoot 'quick-chat-windows-pulse.ps1'),
  [string]$Load = (Join-Path $PSScriptRoot 'quick-chat-windows-diskload.ps1')
)
$ErrorActionPreference = 'Stop'
# The two diagnostic ledgers, the machine pulse and the load of an experiment, each report a
# failure of its own as a category and numbers. Drive what each wrote for that, taken from its
# own text, with errors whose messages name a file and a folder of a controlled machine, and
# check what reaches the ledger's file.
$categories = [Enum]::GetNames([Management.Automation.ErrorCategory])
$keys = 'k,stage,where,category,type,innerType,hresult,native,length,line'
$temporary = [IO.Path]::GetTempFileName()
$root = [IO.Path]::GetDirectoryName($temporary)
$file = Join-Path $root 'controlled-ledger.jsonl'
try {
  foreach ($ledger in 'Pulse', 'Load') {
    $source = if ($ledger -ceq 'Pulse') { $Pulse } else { $Load }
    $short = $ledger.ToLowerInvariant()
    $ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$null, [ref]$null)
    $functions = @(('Write-' + $ledger + 'Line'), ('Get-' + $ledger + 'ErrorName'), ('Get-' + $ledger + 'ErrorType'),
      ('ConvertTo-' + $ledger + 'Failure'), ('Write-' + $ledger + 'Failure'))
    foreach ($name in $functions) {
      $function = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name }, $true)
      if (-not $function) { throw "The $ledger ledger has no $name." }
      . ([scriptblock]::Create($function.Extent.Text))
    }
    $types = '$script:' + $short + 'ErrorTypes'
    $table = $ast.Find({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -ceq $types }, $true)
    if (-not $table) { throw "The $ledger ledger does not name the types it reports." }
    . ([scriptblock]::Create($table.Extent.Text))
    $writer = Get-Item ('Function:Write-' + $ledger + 'Failure')
    $known = @('other', '')
    foreach ($item in (Get-Variable -Name ($short + 'ErrorTypes') -Value)) { $known += $item }
    $OutputFile = $file
    $utf8 = [Text.UTF8Encoding]::new($false)
    # One failure, written once: the names of its fields are fixed, every name it reports is one
    # of a known list, its numbers are bounded, and nothing of what the message said is in it.
    $check = {
      param([string]$Label, $Failure, [string]$Category, [string[]]$Type, [string[]]$InnerType, [string]$Hresult, $Native, [int]$Least)
      [IO.File]::WriteAllText($file, '', $utf8)
      & $writer 'control' $Failure
      $text = [IO.File]::ReadAllText($file)
      $lines = @($text.Split("`n") | Where-Object { $_ -ne '' -and $_ -ne "`r" })
      if ($lines.Count -ne 1) { throw "$ledger $Label wrote $($lines.Count) lines" }
      $row = $lines[0] | ConvertFrom-Json
      $categoryOk = if ($Category -ceq '*') { $categories -ccontains $row.category } else { $row.category -ceq $Category }
      $hresultOk = if ($Hresult -ceq '*') { [string]$row.hresult -cmatch '^0x[0-9A-F]{8}$' } else { $row.hresult -ceq $Hresult }
      $nativeOk = if ($null -eq $Native) { $null -eq $row.native } else { $row.native -eq $Native }
      if ((@($row.PSObject.Properties.Name) -join ',') -cne $keys -or $row.k -cne 'error' -or $row.stage -cne $short -or $row.where -cne 'control' -or
          -not $categoryOk -or $Type -cnotcontains [string]$row.type -or $InnerType -cnotcontains [string]$row.innerType -or -not $hresultOk -or
          -not $nativeOk -or $row.length -lt $Least -or $row.length -gt 100000 -or $row.line -lt 0 -or $row.line -gt 100000 -or
          $text -cmatch 'controlled|private|\.txt|\.jsonl') {
        throw "$ledger $Label wrote: $($lines[0])"
      }
      # A type is one the ledger set out to report, its word for anything else, or none.
      if ($known -cnotcontains [string]$row.type -or ($known -cnotcontains [string]$row.innerType)) {
        throw "$ledger $Label reported a type outside its list: $($lines[0])"
      }
    }
    $missing = Join-Path $root 'controlled-private.txt'
    try { [IO.File]::ReadAllText($missing) }
    catch { & $check 'method' $_ '*' @('FileNotFoundException', 'MethodInvocationException', 'RuntimeException') @('FileNotFoundException') '0x80070002' $null 1 }
    try { Get-Item -LiteralPath (Join-Path $root 'controlled-private') -ErrorAction Stop | Out-Null }
    catch { & $check 'cmdlet' $_ 'ObjectNotFound' @('ItemNotFoundException') @('ItemNotFoundException') '*' $null 1 }
    try { throw [ComponentModel.Win32Exception]::new(5) }
    catch { & $check 'native' $_ '*' @('Win32Exception', 'RuntimeException') @('Win32Exception') '*' 5 0 }
    try {
      try { [IO.File]::ReadAllText($missing) }
      catch { throw [InvalidOperationException]::new('wrapped ' + $missing, $_.Exception) }
    }
    catch { & $check 'wrapped' $_ '*' @('InvalidOperationException', 'RuntimeException') @('FileNotFoundException') '0x80070002' $null 1 }
    # What a reader returns is the name of an exception and its code, or something else.
    & $check 'reader' 'InvalidOperationException:0x80131501' 'reader' 'InvalidOperationException' '' '0x80131501' $null 31
    & $check 'reader-unknown' ('controlled-private:0x' + $missing) 'reader' 'other' '' '' $null 1
    & $check 'none' $null 'none' '' '' '' $null 0
  }
}
finally {
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
}
'ledger failure controls passed'
