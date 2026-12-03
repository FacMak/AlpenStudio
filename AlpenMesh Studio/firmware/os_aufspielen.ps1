# AlpenMesh Light 2 OS - fertige Firmware aufspielen (ohne Kompilieren). Einfacher geht es mit AlpenMesh Studio.
$ErrorActionPreference = 'Continue'
$uf2 = Get-ChildItem $PSScriptRoot -Filter 'AlpenMeshLight2_OS_*.uf2' | Sort-Object Name | Select-Object -Last 1
if (-not $uf2) { Write-Host 'FEHLER: keine AlpenMeshLight2_OS_*.uf2 neben diesem Skript'; exit 1 }
Write-Host "Firmware: $($uf2.Name)"
Write-Host ''
Write-Host '#####  JETZT: USB-C anstecken, + und - gleichzeitig 3 s halten  #####'
Write-Host '#####  (alte Firmware ohne Reaktion: USB ab, Pads BOOT + GND verbinden, USB an)  #####'
Write-Host ''
$vol = $null
for ($i = 0; $i -lt 600 -and -not $vol; $i++) {
  $vol = Get-Volume -ErrorAction SilentlyContinue | Where-Object FileSystemLabel -eq 'RPI-RP2'
  if (-not $vol) { Start-Sleep -Milliseconds 500 }
}
if (-not $vol) { Write-Host 'FEHLER: Laufwerk RPI-RP2 nicht erschienen (5 min gewartet)'; exit 1 }
Start-Sleep -Milliseconds 700
Copy-Item $uf2.FullName "$($vol.DriveLetter):\"
Write-Host "== FERTIG: $($uf2.Name) auf $($vol.DriveLetter): kopiert - das Geraet startet neu."
