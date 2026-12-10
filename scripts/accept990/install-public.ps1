# Verify and install the PUBLIC v1.17.1 x64 installer, then record install provenance.
# Test tooling only: the product under test is the installed EXE, never the checkout.
param([Parameter(Mandatory)][string]$OutDir)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$exeUrl = 'https://github.com/nehcuh/cmspark/releases/download/v1.17.1/CMspark-Setup-v1.17.1-windows-x64.exe'
$zipUrl = 'https://github.com/nehcuh/cmspark/releases/download/v1.17.1/CMspark-Chrome-Extension-v1.17.1.zip'
$wantExeSha = '0a725c81fc81ee534a49071c7661e7843f1581bda791ee6bcf9965f7203b62ff'
$wantExeBytes = 116196528
$wantZipSha = '924c44b867b76712a6405bf7158084c7c42d5ec3681d23380b41c70896324a5d'
$wantZipBytes = 15961641

$dl = Join-Path $env:RUNNER_TEMP 'accept990-dl'
New-Item -ItemType Directory -Force -Path $dl | Out-Null
$exe = Join-Path $dl 'CMspark-Setup-v1.17.1-windows-x64.exe'
$zip = Join-Path $dl 'CMspark-Chrome-Extension-v1.17.1.zip'
& curl.exe -fL --retry 3 --silent --show-error -o $exe $exeUrl
if ($LASTEXITCODE -ne 0) { throw "installer download failed ($LASTEXITCODE)" }
& curl.exe -fL --retry 3 --silent --show-error -o $zip $zipUrl
if ($LASTEXITCODE -ne 0) { throw "extension zip download failed ($LASTEXITCODE)" }

$exeSha = (Get-FileHash -Algorithm SHA256 $exe).Hash.ToLowerInvariant()
$zipSha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
$exeBytes = (Get-Item $exe).Length
$zipBytes = (Get-Item $zip).Length
if ($exeSha -ne $wantExeSha -or $exeBytes -ne $wantExeBytes) { throw "installer identity mismatch sha=$exeSha bytes=$exeBytes" }
if ($zipSha -ne $wantZipSha -or $zipBytes -ne $wantZipBytes) { throw "extension zip identity mismatch sha=$zipSha bytes=$zipBytes" }
$signature = Get-AuthenticodeSignature $exe

# Silent per-user NSIS install into the product default directory.
$proc = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru
$inst = Join-Path $env:LOCALAPPDATA 'CMspark'
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
  if ((Test-Path (Join-Path $inst 'cmspark-agent.js')) -and (Test-Path (Join-Path $inst 'node.exe')) -and
      (Test-Path (Join-Path $inst 'launch-hidden.vbs')) -and (Test-Path (Join-Path $inst 'chrome-extension\manifest.json')) -and
      (Test-Path (Join-Path $inst 'uninstall.exe'))) { break }
  Start-Sleep -Milliseconds 500
}
$required = @('cmspark-agent.js','node.exe','launch-hidden.vbs','uninstall.exe','chrome-extension\manifest.json','host-scripts-win\mini-orb.ps1','host-scripts-win\mini-region.ps1')
$missing = @($required | Where-Object { -not (Test-Path (Join-Path $inst $_)) })
if ($missing.Count -gt 0) { throw "installed payload missing: $($missing -join ', ')" }

$uninstall = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CMspark'
$runKey = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name CMspark).CMspark
$manifest = Get-Content (Join-Path $inst 'chrome-extension\manifest.json') -Raw | ConvertFrom-Json

# Bundled extension provenance: byte-for-byte comparison against the public extension zip.
$zipRoot = Join-Path $dl 'extension-zip'
Expand-Archive -Path $zip -DestinationPath $zipRoot -Force
$zipManifest = Get-ChildItem -Path $zipRoot -Recurse -Filter manifest.json | Select-Object -First 1
if (-not $zipManifest) { throw 'release extension zip has no manifest.json' }
function Tree-Hashes([string]$root) {
  $map = [ordered]@{}
  Get-ChildItem -Path $root -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($root.Length).TrimStart('\','/') -replace '\\','/'
    $map[$rel] = (Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLowerInvariant()
  }
  return $map
}
$installedTree = Tree-Hashes (Join-Path $inst 'chrome-extension')
$zipTree = Tree-Hashes $zipManifest.Directory.FullName
$missingInInstall = @($zipTree.Keys | Where-Object { -not $installedTree.Contains($_) })
$extraInInstall = @($installedTree.Keys | Where-Object { -not $zipTree.Contains($_) })
$changed = @($zipTree.Keys | Where-Object { $installedTree.Contains($_) -and $installedTree[$_] -ne $zipTree[$_] })

# Byte-level detail for every differing file: not waived, recorded for provenance analysis.
$diffDetail = @()
foreach ($rel in $changed) {
  $a = Join-Path $inst ('chrome-extension\' + ($rel -replace '/','\'))
  $b = Join-Path $zipManifest.Directory.FullName ($rel -replace '/','\')
  $aText = [System.IO.File]::ReadAllText($a)
  $bText = [System.IO.File]::ReadAllText($b)
  $limit = [Math]::Min($aText.Length, $bText.Length)
  $first = -1
  for ($i = 0; $i -lt $limit; $i++) { if ($aText[$i] -ne $bText[$i]) { $first = $i; break } }
  if ($first -lt 0) { $first = $limit }
  $start = [Math]::Max(0, $first - 120)
  $diffDetail += [ordered]@{
    file = $rel
    installed_bytes = (Get-Item $a).Length; zip_bytes = (Get-Item $b).Length
    installed_lines = ($aText -split "`n").Count; zip_lines = ($bText -split "`n").Count
    first_difference_offset = $first
    installed_context = $aText.Substring($start, [Math]::Min(400, $aText.Length - $start))
    zip_context = $bText.Substring($start, [Math]::Min(400, $bText.Length - $start))
    installed_tail = $aText.Substring([Math]::Max(0, $aText.Length - 160))
    zip_tail = $bText.Substring([Math]::Max(0, $bText.Length - 160))
    normalized_identical = ($aText.Replace("`r`n", "`n") -ceq $bText)
  }
}
$diffDetail | ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $OutDir 'extension-diff.json') -Encoding UTF8
$normalizedMismatch = @($diffDetail | Where-Object { -not $_.normalized_identical } | ForEach-Object { $_.file })

$os = Get-CimInstance Win32_OperatingSystem
$record = [ordered]@{
  installer = [ordered]@{
    url = $exeUrl; sha256 = $exeSha; bytes = $exeBytes; expected_sha256 = $wantExeSha; expected_bytes = $wantExeBytes
    authenticode_status = [string]$signature.Status
    authenticode_signer = $(if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { $null })
    silent_exit_code = $proc.ExitCode
  }
  install_dir = $inst
  registry = [ordered]@{
    DisplayName = $uninstall.DisplayName; DisplayVersion = $uninstall.DisplayVersion
    InstallLocation = $uninstall.InstallLocation; UninstallString = $uninstall.UninstallString
    QuietUninstallString = $uninstall.QuietUninstallString; RunKey = $runKey
  }
  installed_top_level = @((Get-ChildItem $inst | Select-Object -ExpandProperty Name) | Sort-Object)
  bundled_node_version = (& (Join-Path $inst 'node.exe') --version)
  extension = [ordered]@{
    installed_manifest_version = $manifest.version
    installed_manifest_name = $manifest.name
    release_zip_url = $zipUrl; release_zip_sha256 = $zipSha; release_zip_bytes = $zipBytes
    installed_files = $installedTree.Count; zip_files = $zipTree.Count
    missing_in_install = $missingInInstall; extra_in_install = $extraInInstall; changed = $changed
    identical = ($missingInInstall.Count -eq 0 -and $extraInInstall.Count -eq 0 -and $changed.Count -eq 0)
    crlf_normalized_identical = ($normalizedMismatch.Count -eq 0)
    normalized_mismatch = $normalizedMismatch
  }
  host = [ordered]@{ caption = $os.Caption; version = $os.Version; build = $os.BuildNumber; powershell = $PSVersionTable.PSVersion.ToString() }
}
$record | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $OutDir 'install-record.json') -Encoding UTF8
Write-Output ('ACCEPT990_INSTALL ' + ($record | ConvertTo-Json -Depth 6 -Compress))
if ($missingInInstall.Count -gt 0 -or $extraInInstall.Count -gt 0) { throw 'bundled extension file set differs from the public release zip' }
if ($normalizedMismatch.Count -gt 0) { throw "bundled extension differs beyond CRLF normalization: $($normalizedMismatch -join ', ')" }
if ($record.registry.DisplayVersion -ne '1.17.1') { throw "unexpected installed version $($record.registry.DisplayVersion)" }
