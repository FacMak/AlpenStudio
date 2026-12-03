<#
  Signs the After Effects CEP panel as a self-signed ZXP (Adobe ZXPSignCmd).
    pwsh -File sign-zxp.ps1 -ZXPSignCmd <path\ZXPSignCmd.exe> [-Out <file.zxp>]
  The self-signed certificate (.p12) and its random password are created once and kept locally in
  %LOCALAPPDATA%\AlpenStudio\signing (never committed).
  No RFC-3161 timestamp: ZXPSignCmd 4.1.103 crashes (0xC0000005) with every -tsa server on this system
  (cf. Adobe CEP-Resources KnownIssue2024). The self-signed certificate is valid for 10 years; re-sign before.
#>
param(
  [Parameter(Mandatory)] [string] $ZXPSignCmd,
  [string] $Out = ''
)
if (-not $Out) { $Out = Join-Path $PSScriptRoot 'aftereffects\com.alpenstudio.panel.zxp' }
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'AlpenStudio\signing'
New-Item -ItemType Directory -Force $dir | Out-Null
$p12 = Join-Path $dir 'alpenstudio-selfsigned.p12'
$pwFile = Join-Path $dir 'p12.pass'
# vorhandenes Zertifikat aus der Zeit vor der Umbenennung (Telemyra) weiterverwenden statt ein neues zu erzeugen
$legacy = Join-Path $env:LOCALAPPDATA 'Telemyra\signing'
if (Test-Path $legacy) {
  if (-not (Test-Path $p12) -and (Test-Path (Join-Path $legacy 'telemyra-selfsigned.p12')) -and (Test-Path (Join-Path $legacy 'p12.pass'))) {
    Copy-Item (Join-Path $legacy 'telemyra-selfsigned.p12') $p12
    Copy-Item (Join-Path $legacy 'p12.pass') $pwFile
  }
  # ZXPSignCmd.exe lag bisher im alten Ordner -> mitkopieren, damit der neue Pfad aus der README stimmt
  $oldExe = Join-Path $legacy 'ZXPSignCmd.exe'
  if ((Test-Path $oldExe) -and -not (Test-Path (Join-Path $dir 'ZXPSignCmd.exe'))) { Copy-Item $oldExe $dir }
  if (-not (Test-Path $ZXPSignCmd) -and (Test-Path $oldExe)) { $ZXPSignCmd = $oldExe }
}
if (-not (Test-Path $p12)) {
  $pw = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
  Set-Content -Path $pwFile -Value $pw -NoNewline -Encoding ascii
  & $ZXPSignCmd -selfSignedCert AT Salzburg AlpenStudio "AlpenStudio Private" $pw $p12 -validityDays 3650 | Out-Host
}
$pw = Get-Content $pwFile -Raw
# sign a clean copy (no .debug or other dev files – signature covers every file)
$stage = Join-Path $env:TEMP ("alpenstudio-zxp-" + [guid]::NewGuid())
Copy-Item (Join-Path $PSScriptRoot 'aftereffects\com.alpenstudio.panel') $stage -Recurse
Get-ChildItem $stage -Force -Filter '.debug' | Remove-Item -Force
if (Test-Path $Out) { Remove-Item $Out -Force }
Push-Location $env:TEMP   # ZXPSignCmd writes an OpenSSL .rnd seed file into the working directory
& $ZXPSignCmd -sign $stage $Out $p12 $pw | Out-Host
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "ZXP signing failed ($LASTEXITCODE)" }
& $ZXPSignCmd -verify $Out -certinfo | Out-Host
Pop-Location
Remove-Item $stage -Recurse -Force
Write-Output $Out
