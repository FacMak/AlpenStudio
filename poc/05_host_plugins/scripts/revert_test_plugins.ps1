# Telemyra PoC 5 – reverts everything install_test_plugins.ps1 changed. Close AE/Resolve first.
$bak = 'F:\Telemyra\poc\sample_data\05_host_plugins\backup'
Remove-Item -Recurse -Force "$env:APPDATA\Adobe\CEP\extensions\com.telemyra.poc" -ErrorAction SilentlyContinue
foreach ($v in 11, 12) { reg delete "HKCU\Software\Adobe\CSXS.$v" /v PlayerDebugMode /f 2>$null | Out-Null }
# AE pref: only flip the single key back (keeps any other pref changes the user made since)
$pf = "$env:APPDATA\Adobe\After Effects\26.5\Adobe After Effects 26.5 Einstellungen.txt"
(Get-Content $pf -Raw) -replace '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "1"', '"Pref_SCRIPTING_FILE_NETWORK_SECURITY" = "0"' | Set-Content $pf -NoNewline -Encoding utf8
Remove-Item -Recurse -Force 'C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.telemyra.poc' -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "$env:APPDATA\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra" -ErrorAction SilentlyContinue
Write-Host 'reverted (backup of AE prefs remains in' $bak ')'
