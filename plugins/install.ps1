<#
  Telemyra – install / uninstall host integrations (per user, no admin rights needed).
    pwsh -File install.ps1 -Target all|aftereffects|resolve [-Uninstall]
  After Effects : CEP panel  -> %APPDATA%\Adobe\CEP\extensions\com.telemyra.panel
                  + PlayerDebugMode=1 for CSXS.11/12 (unsigned extension; HKCU only)
  Resolve Studio: Workflow Integration -> %PROGRAMDATA%\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.telemyra.workflow
                  (WorkflowIntegration.node is copied from the installed Resolve developer kit)
                  OGraf title -> %APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra
  Also removes the PoC test versions (com.telemyra.poc). Close AE / Resolve before running.
#>
param(
  [ValidateSet('all', 'aftereffects', 'resolve')] [string] $Target = 'all',
  [switch] $Uninstall
)
$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$done = @()

function Remove-DebugMode {
  # restore the original state (value absent) without failing when it is already absent
  foreach ($v in 11, 12) {
    $k = "HKCU:\Software\Adobe\CSXS.$v"
    if ((Test-Path $k) -and ($null -ne (Get-ItemProperty $k -ErrorAction SilentlyContinue).PlayerDebugMode)) { Remove-ItemProperty -Path $k -Name PlayerDebugMode }
  }
}
function Remove-Dir($p) { if (Test-Path $p) { Remove-Item $p -Recurse -Force; $script:done += "entfernt: $p" } }

if ($Target -in 'all', 'aftereffects') {
  $cepRoot = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
  Remove-Dir (Join-Path $cepRoot 'com.telemyra.poc')
  $cep = Join-Path $cepRoot 'com.telemyra.panel'
  Remove-Dir $cep
  if (-not $Uninstall) {
    New-Item -ItemType Directory -Force $cep | Out-Null
    $zxp = Join-Path $src 'aftereffects\com.telemyra.panel.zxp'
    if (Test-Path $zxp) {
      # signed build: unpack the ZXP (zip incl. META-INF signature) – no CEP debug mode needed
      $zip = Join-Path $env:TEMP ("telemyra-panel-" + [guid]::NewGuid() + '.zip')
      Copy-Item $zxp $zip
      Expand-Archive -Path $zip -DestinationPath $cep -Force
      Remove-Item $zip -Force
      Remove-DebugMode
      $done += "After Effects: signiertes Panel installiert ($cep), PlayerDebugMode entfernt (Originalzustand)"
    } else {
      Copy-Item (Join-Path $src 'aftereffects\com.telemyra.panel\*') $cep -Recurse -Force
      foreach ($v in 11, 12) { & reg.exe add "HKCU\Software\Adobe\CSXS.$v" /v PlayerDebugMode /t REG_SZ /d 1 /f | Out-Null }
      $done += "After Effects: unsigniertes Entwickler-Panel installiert ($cep), PlayerDebugMode=1 (CSXS.11/12)"
    }
  } else {
    Remove-DebugMode
    $done += 'After Effects: PlayerDebugMode entfernt'
  }
}

if ($Target -in 'all', 'resolve') {
  $wiRoot = Join-Path $env:ProgramData 'Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins'
  Remove-Dir (Join-Path $wiRoot 'com.telemyra.poc')
  $wi = Join-Path $wiRoot 'com.telemyra.workflow'
  Remove-Dir $wi
  $og = Join-Path $env:APPDATA 'Blackmagic Design\DaVinci Resolve\Support\Fusion\Templates\Edit\Titles\Telemyra'
  # only the shipped OGraf files – user-generated "Telemyra Speed …" titles (.setting) in the same folder stay
  foreach ($f in 'Telemyra-Speed.js', 'Telemyra-Speed.ograf.json') { $fp = Join-Path $og $f; if (Test-Path $fp) { Remove-Item $fp -Force } }
  if (-not $Uninstall) {
    New-Item -ItemType Directory -Force $wi | Out-Null
    Copy-Item (Join-Path $src 'resolve\com.telemyra.workflow\*') $wi -Recurse -Force
    $node = Get-ChildItem (Join-Path $env:ProgramData 'Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations') -Recurse -Filter WorkflowIntegration.node -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($node) { Copy-Item $node.FullName $wi -Force; $done += "Resolve: Workflow-Integration installiert ($wi)" }
    else { $done += 'Resolve: WorkflowIntegration.node nicht gefunden – Resolve Studio mit Developer-Kit installieren' }
    New-Item -ItemType Directory -Force $og | Out-Null
    Copy-Item (Join-Path $src 'resolve\ograf-Telemyra-Speed\*') $og -Force
    $done += "Resolve: OGraf-Titel installiert ($og)"
  }
}
$done | ForEach-Object { Write-Output $_ }
