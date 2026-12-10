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
#   computer-ocr.ps1 -Language zh-Hans     reads a rendered fictional Chinese window
# The exit code is 0 only when both hold. Every line printed here is a closed token
# or a count: no OCR text, image, path or user data.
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

# A real system typeface that has every fictional character. Chinese families are
# tried first; any installed family with the glyphs is accepted. None is reported
# as OCR_ZH_FONT_ABSENT instead of rendering placeholder boxes.
function Test-FictionGlyphs($Face) {
    [System.Windows.Media.GlyphTypeface] $glyphs = $null
    try {
        if (-not $Face.TryGetGlyphTypeface([ref] $glyphs)) { return $false }
        foreach ($code in $Fiction.ToCharArray()) {
            if (-not $glyphs.CharacterToGlyphMap.ContainsKey([int] $code)) { return $false }
        }
        return $true
    } catch { return $false }
}

function Find-FictionTypeface {
    Add-Type -AssemblyName PresentationCore, WindowsBase
    $preferred = 'Microsoft YaHei', 'Microsoft YaHei UI', 'SimSun', 'NSimSun', 'DengXian', 'SimHei', 'KaiTi', 'FangSong'
    $installed = @([System.Windows.Media.Fonts]::SystemFontFamilies)
    $ordered = @()
    foreach ($name in $preferred) { $ordered += @($installed | Where-Object { $_.Source -eq $name }) }
    $ordered += $installed
    $seen = @{}
    foreach ($family in $ordered) {
        $key = [string] $family.Source
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $face = New-Object System.Windows.Media.Typeface -ArgumentList @($family, [System.Windows.FontStyles]::Regular, [System.Windows.FontWeights]::Normal, [System.Windows.FontStretches]::Normal)
        if (Test-FictionGlyphs $face) { return $face }
    }
    return $null
}

# Renders the fictional Chinese window: a framed white surface with the Chinese title
# and one ASCII body line, the kind of frame the read OCRs in the acceptance.
function Save-FictionalWindow($Face, [string] $Path) {
    $culture = New-Object System.Globalization.CultureInfo 'zh-CN'
    $black = [System.Windows.Media.Brushes]::Black
    $white = [System.Windows.Media.Brushes]::White
    $flow = [System.Windows.FlowDirection]::LeftToRight
    $title = New-Object System.Windows.Media.FormattedText -ArgumentList @($Fiction, $culture, $flow, $Face, [double] 64, $black, [double] 1)
    $body = New-Object System.Windows.Media.FormattedText -ArgumentList @('SYNTHETIC PAD 364', $culture, $flow, $Face, [double] 40, $black, [double] 1)
    $margin = [double] 48
    $width = [double][int][Math]::Ceiling($title.Width + 2 * $margin)
    $height = [double][int][Math]::Ceiling($title.Height + $body.Height + 3 * $margin)
    $frame = New-Object System.Windows.Rect -ArgumentList @([double] 0, [double] 0, $width, $height)
    $titleAt = New-Object System.Windows.Point -ArgumentList @($margin, $margin)
    $bodyAt = New-Object System.Windows.Point -ArgumentList @($margin, ($margin + $title.Height + $margin))
    $visual = New-Object System.Windows.Media.DrawingVisual
    $drawing = $visual.RenderOpen()
    $drawing.DrawRectangle($white, $null, $frame)
    $drawing.DrawText($title, $titleAt)
    $drawing.DrawText($body, $bodyAt)
    $drawing.Close()
    $bitmap = New-Object System.Windows.Media.Imaging.RenderTargetBitmap -ArgumentList @([int] $width, [int] $height, [double] 96, [double] 96, [System.Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($visual)
    $encoder = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
    $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $stream = [System.IO.File]::Create($Path)
    try { $encoder.Save($stream) } finally { $stream.Dispose() }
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
        # The DISM failure code sits on the innermost exception; only that code leaves.
        $detail = ''
        $inner = $_.Exception
        while ($inner -and $inner.InnerException) { $inner = $inner.InnerException }
        if ($inner -and $inner.HResult) { $detail = (' hresult=0x{0:x8}' -f $inner.HResult) }
        Write-Output ('OCR_CAP_FAILED' + $detail)
        exit 0
    }
}

if ($Mode -eq 'Probe') {
    # Proof through the product's own script, in the host it is written for. Every
    # outcome is one closed token; the product's text itself is never printed.
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    try {
        $reader = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $OcrScript)
        $host5 = Get-PowerShell5
        $list = Invoke-Owned -File $host5 -ChildArgs ($reader + '-ListLanguages') -Seconds 60
        if ($list.ExitCode -ne 0) { Write-Output ('OCR_PROBE_LIST_FAILED exit=' + $list.ExitCode); exit 1 }
        # Installed tags look like zh-Hans-CN: exact or prefix, as the product accepts them.
        $languages = @((ConvertFrom-Json -InputObject $list.Out).languages)
        $listed = @($languages | Where-Object { $_ -eq $Language -or $_ -like ($Language + '-*') }).Count -gt 0
        if (-not $listed) { Write-Output 'OCR_ZH_ABSENT'; exit 1 }
        Write-Output 'OCR_ZH_LISTED'
        $face = $null
        $renderFailed = $false
        try {
            $face = Find-FictionTypeface
            if ($face) { Save-FictionalWindow -Face $face -Path $Image }
        } catch { $face = $null; $renderFailed = $true }
        if ($renderFailed) { Write-Output 'OCR_ZH_RENDER_FAILED'; exit 1 }
        if (-not $face) { Write-Output 'OCR_ZH_FONT_ABSENT'; exit 1 }
        Write-Output 'OCR_ZH_FONT_FOUND'
        # The invocation the product's read uses for a captured frame.
        $read = Invoke-Owned -File $host5 -ChildArgs ($reader + @('-ImagePath', $Image, '-Language', $Language)) -Seconds 120
        if ($read.ExitCode -ne 0) { Write-Output ('OCR_PROBE_READ_FAILED exit=' + $read.ExitCode); exit 1 }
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
        Write-Output 'OCR_PROBE_FAILED'
        exit 1
    }
}

# Mode Run: the workflow step. Provision, then prove; only then may the acceptance run.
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
    $add = Invoke-Owned -File $host5 -ChildArgs ($own + @('-Mode', 'Add', '-Capability', $Capability)) -Seconds $InstallSeconds -WaitToken 'OCR_CAP_WAIT'
    $token = Get-OwnedToken $add.Out '^OCR_CAP_[A-Z]+( hresult=0x[0-9a-f]{8})?$'
    if ($add.TimedOut) { $token = 'OCR_CAP_TIMEOUT' }
    if ($token -eq '') { $token = 'OCR_CAP_FAILED exit=' + $add.ExitCode }
    Write-Output ($token + ' seconds=' + $add.Seconds)

    # The proof decides, whatever the install token said.
    $probe = Invoke-Owned -File $host5 -ChildArgs ($own + @('-Mode', 'Probe', '-OcrScript', $ocrScript, '-Image', [System.IO.Path]::Combine($work, 'fictional-window.png'))) -Seconds 240
    $last = ''
    foreach ($line in ($probe.Out -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -cmatch '^OCR_(ZH|PROBE)_[A-Z_]+( chars=[0-9]+/[0-9]+| exit=-?[0-9]+)?$') { Write-Output $trimmed; $last = $trimmed }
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

