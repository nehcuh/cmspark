$ErrorActionPreference='Stop'
$fixture=Join-Path $PSScriptRoot 'mini-orb-driver.ps1'
$hostText=[IO.File]::ReadAllText((Resolve-Path 'companion/src/host-use/win/scripts/mini-orb.ps1'))
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($fixture,[ref]$tokens,[ref]$errors)
if($errors){throw 'driver parse failed'}
foreach($fn in $ast.FindAll({param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -in 'Expect','Check','Get-StartupSnapshot'},$false)){
    . ([ScriptBlock]::Create($fn.Extent.Text))
}
$stage='startup'
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=Join-Path $env:TEMP 'absent-child.exe'
$start.CreateNoWindow=$true
$start.UseShellExecute=$false
$start.RedirectStandardInput=$start.RedirectStandardOutput=$start.RedirectStandardError=$true
$started=$false
try { $child=[Diagnostics.Process]::Start($start); $started=$true } catch [System.Management.Automation.MethodInvocationException] { if($_.Exception.InnerException.NativeErrorCode -ne 2){throw} }
if($started){throw 'unexpected launch'}
'CONTROL absent executable -> Process.Start failed before Expect, Win32 2'
$start.FileName=[Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
$env:CMSPARK_MINI_POSITION_FILE=Join-Path $env:TEMP 'fictional-position'
$HostScript=Join-Path $env:TEMP 'fictional-host.ps1'
$start.Arguments='-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "'+$HostScript+'"'
$gate='$null=[Console]::ReadLine()'
$renderGate="            if (Console.ReadLine() == null) throw new Exception();`n            Emit(`"ready`");"
$lateRender=$hostText.Replace('            Emit("ready");',$renderGate)
if($hostText -ceq $lateRender){throw 'missing real render anchor'}
foreach($case in 'exit','wrong','ontime','beforeWpf','atRender'){
    $source=switch($case){
        'exit' {'exit 37'}
        'wrong' {'[Console]::WriteLine("READY"); $null=[Console]::ReadLine()'}
        'ontime' {$hostText}
        'beforeWpf' {$gate+"`n"+$hostText}
        'atRender' {$lateRender}
    }
    [IO.File]::WriteAllText($HostScript,$source,[Text.UTF8Encoding]::new($true))
    $child=[Diagnostics.Process]::Start($start)
    $child.StandardInput.AutoFlush=$true
    try {
        $err='OK'
        try { . Expect 'ready' } catch { $err=$_.Exception.Message }
        $sample='not sampled'
        if(-not $child.HasExited){
            $child.Refresh()
            $modules=@($child.Modules | Where-Object { $_.ModuleName -match '^(PresentationFramework|PresentationCore)(\.ni)?\.dll$|^wpfgfx_v0400\.dll$' } | ForEach-Object { $_.ModuleName })
            $sample="graphics=$($modules -join ',') hasMainWindow=$($child.MainWindowHandle -ne [IntPtr]::Zero)"
        }
        switch($case){
            'exit' { if($err -notlike 'unexpected receipt at startup*' -or -not $child.WaitForExit(2000) -or $child.ExitCode -ne 37){ throw "exit: $err" }; $sample='exitCode=37' }
            'wrong' { if($err -notlike 'unexpected receipt at startup*'){throw "wrong: $err"} }
            'ontime' { if($err -ne 'OK'){throw "ontime: $err"} }
            default {
                if($err -notlike 'no receipt at startup*'){throw "expected deadline: $err"}
                # Only the control releases its child after the real assertion has failed.
                $child.StandardInput.WriteLine('release')
                if(-not $read.Wait(7000) -or $read.Result -cne 'ready'){throw 'missing late real receipt'}
                $sample+=' same_read_later=ready'
            }
        }
        "CONTROL $case -> $err ; $sample"
    } finally {
        if(-not $child.HasExited){$child.StandardInput.Close();if(-not $child.WaitForExit(4000)){$child.Kill();$child.WaitForExit()}}
        $child.Dispose()
    }
}

