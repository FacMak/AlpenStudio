# Telemyra PoC 5 – installs TEST plugins / enables debug settings. Every change is listed
# in FINDINGS.md and reverted by revert_test_plugins.ps1. Run with AE and Resolve CLOSED.
$ErrorActionPreference = 'Stop'
$root = 'F:\Telemyra\poc\05_host_plugins'
$bak  = 'F:\Telemyra\poc\sample_data\05_host_plugins\backup'
New-Item -ItemType Directory -Force $bak | Out-Null

# 1) AE CEP panel (per user, no admin)
$cep = "$env:APPDATA\Adobe\CEP\extensions\com.telemyra.poc"
New-Item -ItemType Directory -Force $cep | Out-Null
Copy-Item "$root\ae_cep\com.telemyra.poc\*" $cep -Recurse -Force

# 2) CEP debug mode (unsigned extensions) – CSXS.12 = AE 26 (PlugPlug 12), CSXS.11 = AE 25
foreach ($v in 11, 12) { reg add "HKCU\Software\Adobe\CSXS.$v" /v PlayerDebugMode /t REG_SZ /d 1 /f | Out-Null }

# 3) AE pref "Allow Scripts to Write Files and Access Network" (backup first)
$pf = "$env:APPDATA\Adobe\After Effects\26.5\Adobe After Effects 26.5 Einstellungen.txt"
if (-not (Test-Path "$bak\AE26.5_Einstellungen.txt.bak")) { Copy-Item $pf "$bak\AE26.5_Einstellungen.txt.bak" }
(Get-Content $pf -Raw) -replace '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"', '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"' | Set-Content $pf -NoNewline -Encoding utf8

# 4) Resolve Workflow Integration plugin (ProgramData; usually writable for Users, else admin)
$wi = 'C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.telemyra.poc'
New-Item -ItemType Directory -Force $wi | Out-Null
Copy-Item "$root\resolve_wi\com.telemyra.poc\*" $wi -Recurse -Force
# BMD native bridge – taken from the installed dev kit (not committed to git)
Copy-Item 'C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node' $wi -Force

# 5) Resolve OGraf title template (per user, no admin)
$og = "$env:APPDATA\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra"
New-Item -ItemType Directory -Force $og | Out-Null
Copy-Item "$root\resolve_ograf\Telemyra-Speed\*" $og -Force
Write-Host 'installed'
