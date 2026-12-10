# Runner preparation only; never product behaviour.
#
# The hosted Windows Server image offers only en-US to Windows.Media.Ocr, while the
# product read runs its OCR layer in zh-Hans and fails closed when that language is
# missing (computer-ocr.ps1 exits 3, so the read never reaches the per-frame card).
# The supply is Microsoft's own optional capability, fetched by DISM from Windows Update:
#   Language.OCR~~~zh-CN~0.0.1.0    NotPresent on the image, zh-Hans-CN once installed
# Public runs on the same Server 2025 image needed 11.5 to 14.3 minutes for it, so the
# install runs as a bounded child and its real duration is reported, never assumed.
#
# The per-frame acceptance may run only after both proofs pass through the product's
# own script:
#   computer-ocr.ps1 -ListLanguages        lists zh-Hans or zh-Hans-*
#   computer-ocr.ps1 -Language zh-Hans     reads a drawn fictional Chinese window
# The proof window is drawn first, with the system drawing stack the product's own
# capture scripts use, so a drawing fault fails in seconds, before the long install.
# The exit code is 0 only when both proofs hold. Every line printed here is a closed
# token or a count: no OCR text, image, path or user data.
param(
    [ValidateSet('Run', 'Add', 'Probe')] [string] $Mode = 'Run',
    [string] $Capability = 'Language.OCR~~~zh-CN~0.0.1.0',
    [int] $InstallSeconds = 1200,
    [string] $OcrScript = '',
    [string] $Image = ''
)

# The product's language for every read. The proof never substitutes another.
$Language = 'zh-Hans'
# The fictional notepad the fixture model asks to read (U+865A U+6784 U+8BB0 U+4E8B
# U+672C). Code points keep this file ASCII, so no host code page can distort it.
$Fiction = -join @([char] 0x865A, [char] 0x6784, [char] 0x8BB0, [char] 0x4E8B, [char] 0x672C)

# Windows PowerShell 5.1: the native host of the DISM module and the only host that
# projects Windows.Media.Ocr for the product script.
function Get-PowerShell5 {
    return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
}

# First standalone line of the child that matches, or an empty string.
function Get-OwnedToken([string] $Text, [string] $Pattern) {
    foreach ($line in ($Text -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -cmatch $Pattern) { return $trimmed }
    }
    return ''
}

# The failure code of the innermost exception: the only detail of a fault that leaves.
function Get-FailureCode($ErrorRecord) {
    $inner = $ErrorRecord.Exception
    while ($inner -and $inner.InnerException) { $inner = $inner.InnerException }
    if ($inner -and $inner.HResult) { return (' hresult=0x{0:x8}' -f $inner.HResult) }
    return ''
}

function Stop-OwnedTree([System.Diagnostics.Process] $Child) {
    if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
        $Child.Kill()
        return
    }
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $info.Arguments = '/PID ' + $Child.Id + ' /T /F'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $killer = New-Object System.Diagnostics.Process
    $killer.StartInfo = $info
    try {
        [void] $killer.Start()
        [void] $killer.WaitForExit(30000)
    } catch { }
    $killer.Dispose()
}

# Runs one owned child with captured UTF-8 output. The child's text is returned to
# the caller only; callers print closed tokens. A child still running at $Seconds is
# killed with its tree, which the throwaway hosted desktop allows.
function Invoke-Owned {
    param([string] $File, [string[]] $ChildArgs, [int] $Seconds, [string] $WaitToken = '')
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    # Windows command-line quoting: double backslashes that precede a quote, then escape the quote.
    $info.Arguments = (($ChildArgs | ForEach-Object { '"' + (($_ -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }) -join ' ')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $child = New-Object System.Diagnostics.Process
    $child.StartInfo = $info
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    [void] $child.Start()
    $out = $child.StandardOutput.ReadToEndAsync()
    $null = $child.StandardError.ReadToEndAsync()
    $timedOut = $false
    $minute = 0
    while (-not $child.WaitForExit(1000)) {
        if ($watch.Elapsed.TotalSeconds -ge ($minute + 1) * 60) {
            $minute++
            if ($WaitToken) { Write-Host ($WaitToken + ' minute=' + $minute) }
        }
        if ($watch.Elapsed.TotalSeconds -ge $Seconds) {
            $timedOut = $true
            Stop-OwnedTree $child
            [void] $child.WaitForExit(30000)
            break
        }
    }
    $watch.Stop()
    $text = ''
    if ($out.Wait(10000)) { $text = $out.Result }
    $code = -1
    if (-not $timedOut -and $child.HasExited) { $code = $child.ExitCode }
    $child.Dispose()
    return [pscustomobject] @{
        TimedOut = $timedOut
        ExitCode = $code
        Seconds = [int][Math]::Floor($watch.Elapsed.TotalSeconds)
        Out = $text
    }
}

# Draws the fictional Chinese window: a white surface with the Chinese title and one
# ASCII body line, in an installed Chinese family. Returns one closed token. A fault
# names its stage and failure code, never the message.
function Save-FictionalWindow([string] $Path) {
    $stage = 'assembly'
    $font = $null
    $bitmap = $null
    $graphics = $null
    try {
        Add-Type -AssemblyName System.Drawing
        $stage = 'font'
        foreach ($name in 'Microsoft YaHei', 'SimSun', 'DengXian', 'SimHei', 'KaiTi', 'FangSong') {
            try {
                $font = New-Object System.Drawing.Font($name, [single] 48, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
                break
            } catch { }
        }
        if (-not $font) { return 'OCR_ZH_FONT_ABSENT' }
        $stage = 'bitmap'
        $bitmap = New-Object System.Drawing.Bitmap(560, 190)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $stage = 'draw'
        $graphics.Clear([System.Drawing.Color]::White)
        $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
        $graphics.DrawString($Fiction, $font, [System.Drawing.Brushes]::Black, [single] 40, [single] 18)
        $graphics.DrawString('SYNTHETIC PAD 364', $font, [System.Drawing.Brushes]::Black, [single] 40, [single] 108)
        $stage = 'save'
        $bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
        return 'OCR_ZH_RENDERED'
    } catch {
        return 'OCR_ZH_RENDER_FAILED stage=' + $stage + (Get-FailureCode $_)
    } finally {
        if ($graphics) { $graphics.Dispose() }
        if ($font) { $font.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
    }
}

if ($Mode -eq 'Add') {
    # The bounded child. One closed token says what happened; the caller decides.
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    try {
        $offered = Get-WindowsCapability -Online -Name $Capability
        $state = ''
        if ($offered) { $state = [string] $offered.State }
        if ($state -eq '') { Write-Output 'OCR_CAP_ABSENT'; exit 0 }
        if ($state -eq 'Installed') { Write-Output 'OCR_CAP_PRESENT'; exit 0 }
        $added = Add-WindowsCapability -Online -Name $Capability
        if ($added -and $added.RestartNeeded) { Write-Output 'OCR_CAP_RESTART'; exit 0 }
        Write-Output 'OCR_CAP_INSTALLED'
        exit 0
    } catch {
        Write-Output ('OCR_CAP_FAILED' + (Get-FailureCode $_))
        exit 0
    }
}

if ($Mode -eq 'Probe') {
    # Proof through the product's own script, in the host it is written for. Every
    # outcome is one closed token; the product's text itself is never printed.
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $stage = 'list'
    try {
        $reader = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $OcrScript)
        $host5 = Get-PowerShell5
        $list = Invoke-Owned -File $host5 -ChildArgs ($reader + '-ListLanguages') -Seconds 60
        if ($list.TimedOut -or $list.ExitCode -ne 0) { Write-Output ('OCR_PROBE_LIST_FAILED exit=' + $list.ExitCode); exit 1 }
        # Installed tags look like zh-Hans-CN: the product accepts exact or prefix.
        $languages = @((ConvertFrom-Json -InputObject $list.Out).languages)
        $exact = @($languages | Where-Object { $_ -eq $Language }).Count -gt 0
        $prefix = @($languages | Where-Object { $_ -like ($Language + '-*') }).Count -gt 0
        if (-not $exact -and -not $prefix) { Write-Output 'OCR_ZH_ABSENT'; exit 1 }
        Write-Output ('OCR_ZH_LISTED exact=' + [int] $exact + ' prefix=' + [int] $prefix)
        # The invocation the product's read uses for a captured frame, on the drawn window.
        $stage = 'read'
        $read = Invoke-Owned -File $host5 -ChildArgs ($reader + @('-ImagePath', $Image, '-Language', $Language)) -Seconds 120
        if ($read.TimedOut -or $read.ExitCode -ne 0) { Write-Output ('OCR_PROBE_READ_FAILED exit=' + $read.ExitCode); exit 1 }
        $words = @((ConvertFrom-Json -InputObject $read.Out).words)
        $text = ((-join @($words | ForEach-Object { [string] $_.text })) -replace '\s', '')
        $found = @($Fiction.ToCharArray() | Where-Object { $text.IndexOf([string] $_) -ge 0 }).Count
        if ($text.Contains($Fiction)) {
            Write-Output ('OCR_ZH_RECOGNIZED chars=' + $found + '/' + $Fiction.Length)
            exit 0
        }
        Write-Output ('OCR_ZH_MISREAD chars=' + $found + '/' + $Fiction.Length)
        exit 1
    } catch {
        Write-Output ('OCR_PROBE_FAILED stage=' + $stage + (Get-FailureCode $_))
        exit 1
    }
}

# Mode Run: the workflow step. Draw, provision, then prove; only then may the
# acceptance run.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
    Write-Output 'OCR_HOST_UNSUPPORTED'
    exit 1
}
$repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
# The product's own script. Staged copies are byte copies of this file.
$ocrScript = [System.IO.Path]::Combine($repoRoot, 'companion', 'src', 'host-use', 'win', 'scripts', 'computer-ocr.ps1')
if (-not (Test-Path -LiteralPath $ocrScript -PathType Leaf)) { Write-Output 'OCR_PROBE_SCRIPT_MISSING'; exit 1 }
$host5 = Get-PowerShell5
if (-not (Test-Path -LiteralPath $host5 -PathType Leaf)) { Write-Output 'OCR_HOST_UNSUPPORTED'; exit 1 }
$own = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
$work = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'cmspark-ocr-364-' + [guid]::NewGuid().ToString('n'))
try {
    # Owned scratch for the proof image only; removed below whatever happens.
    $null = New-Item -ItemType Directory -Path $work
    $image = [System.IO.Path]::Combine($work, 'fictional-window.png')
    # Drawn before the install: a drawing fault fails here in seconds.
    $rendered = Save-FictionalWindow $image
    Write-Output $rendered
    if ($rendered -cne 'OCR_ZH_RENDERED') { exit 1 }

    $add = Invoke-Owned -File $host5 -ChildArgs ($own + @('-Mode', 'Add', '-Capability', $Capability)) -Seconds $InstallSeconds -WaitToken 'OCR_CAP_WAIT'
    $token = Get-OwnedToken $add.Out '^OCR_CAP_[A-Z]+( hresult=0x[0-9a-f]{8})?$'
    if ($add.TimedOut) { $token = 'OCR_CAP_TIMEOUT' }
    if ($token -eq '') { $token = 'OCR_CAP_FAILED exit=' + $add.ExitCode }
    Write-Output ($token + ' seconds=' + $add.Seconds)

    # The proof decides, whatever the install token said.
    $probe = Invoke-Owned -File $host5 -ChildArgs ($own + @('-Mode', 'Probe', '-OcrScript', $ocrScript, '-Image', $image)) -Seconds 240
    $last = ''
    foreach ($line in ($probe.Out -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -cmatch '^OCR_(ZH|PROBE)_[A-Z_]+( chars=[0-9]+/[0-9]+| exit=-?[0-9]+| stage=[a-z]+( hresult=0x[0-9a-f]{8})?| exact=[01] prefix=[01])?$') { Write-Output $trimmed; $last = $trimmed }
    }
    if ($last -eq '') { Write-Output ('OCR_PROBE_FAILED exit=' + $probe.ExitCode); exit 1 }
    if ($last -cnotlike 'OCR_ZH_RECOGNIZED chars=*' -or $probe.ExitCode -ne 0 -or $probe.TimedOut) { exit 1 }
    exit 0
} catch {
    Write-Output 'OCR_STEP_FAILED'
    exit 1
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
}
