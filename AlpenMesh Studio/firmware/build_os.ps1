# AlpenMesh Light 2 OS - aus dem Quellcode kompilieren und aufs Board spielen (Windows, PowerShell)
# Laedt beim ersten Lauf arduino-cli, den RP2040-Kern (Earle Philhower) und ESP8266Audio herunter.
# Protokoll: firmware\AlpenMeshLight2_OS\build.log
$ErrorActionPreference = 'Continue'
$sketch = Join-Path $PSScriptRoot 'AlpenMeshLight2_OS'
$tools  = Join-Path $env:USERPROFILE 'Downloads\arduino-cli'
$log    = Join-Path $sketch 'build.log'
$url    = 'https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json'
Start-Transcript -Path $log -Force | Out-Null
function Invoke-Ard { $o = & $script:cli @args 2>&1 | ForEach-Object { "$_" }; $c = $LASTEXITCODE; $o | Out-Host; Add-Content -Path (Join-Path $sketch 'cli.log') -Value (("`n>>> arduino-cli " + ($args -join ' ')) + "`n" + ($o -join "`n") + "`nexit $c"); $global:LASTEXITCODE = $c }
try {
  New-Item -ItemType Directory -Force $tools | Out-Null
  $script:cli = Join-Path $tools 'arduino-cli.exe'; $cli = $script:cli
  if (-not (Test-Path $cli)) {
    Write-Host '== arduino-cli herunterladen'
    $zip = Join-Path $tools 'arduino-cli.zip'
    $ErrorActionPreference='Stop'; Invoke-WebRequest 'https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.zip' -OutFile $zip -UseBasicParsing
    Expand-Archive $zip $tools -Force; $ErrorActionPreference='Continue'
  }
  Invoke-Ard version

  Write-Host '== RP2040-Kern und ESP8266Audio installieren'
  Invoke-Ard core update-index --additional-urls $url
  Invoke-Ard core install 'rp2040:rp2040@6.3.2' --additional-urls $url
  if ($LASTEXITCODE -ne 0) { Write-Host 'Version 6.3.2 nicht verfuegbar -> neueste'; Invoke-Ard core install 'rp2040:rp2040' --additional-urls $url }
  Invoke-Ard lib install 'ESP8266Audio@2.4.1'
  if ($LASTEXITCODE -ne 0) { Invoke-Ard lib install 'ESP8266Audio' }

  Write-Host '== Board-Optionen ermitteln'
  $det = & $cli board details -b rp2040:rp2040:generic --additional-urls $url --format json | ConvertFrom-Json
  $want = @{ 'CPU Speed' = '^133 ?MHz'; 'Flash Size' = '^2MB \(no FS\)'; 'Boot Stage 2' = 'W25Q080 QSPI /4'; 'USB Stack' = '^Pico SDK' }
  $opts = @()
  foreach ($o in $det.config_options) {
    if ($want.ContainsKey($o.option_label)) {
      $v = $o.values | Where-Object { $_.value_label -match $want[$o.option_label] } | Select-Object -First 1
      if (-not $v) { throw "Option '$($o.option_label)' ohne passenden Wert" }
      $opts += "$($o.option)=$($v.value)"
      Write-Host "  $($o.option_label) -> $($v.value_label)"
    }
  }
  if ($opts.Count -ne 4) { throw "Nur $($opts.Count) von 4 Board-Optionen gefunden" }
  $fqbn = 'rp2040:rp2040:generic:' + ($opts -join ',')
  Write-Host "  FQBN: $fqbn"

  Write-Host '== Kompilieren'
  $out = Join-Path $sketch 'build'
  Invoke-Ard compile --build-property 'compiler.c.extra_flags=-Wno-error=incompatible-pointer-types' --fqbn $fqbn --additional-urls $url --output-dir $out $sketch
  if ($LASTEXITCODE -ne 0) { throw 'Kompilieren fehlgeschlagen' }
  $uf2 = Get-ChildItem $out -Filter *.uf2 | Select-Object -First 1
  Write-Host "  UF2: $($uf2.FullName) ($($uf2.Length) Bytes)"

  Write-Host ''; Write-Host '#####  JETZT: + und - gleichzeitig 3 s halten (USB steckt)  -  falls nichts passiert: USB ab, Pads BOOT + GND (Unterseite) verbinden, USB an  #####'; Write-Host ''
  $vol = Get-Volume -ErrorAction SilentlyContinue | Where-Object FileSystemLabel -eq 'RPI-RP2'
  if (-not $vol) {
    $dev = Get-CimInstance Win32_PnPEntity | Where-Object { $_.PNPDeviceID -match 'VID_2E8A' -and $_.Name -match '\((COM\d+)\)' } | Select-Object -First 1
    $sent = $false
    if ($false) {
      $port = [regex]::Match($dev.Name, 'COM\d+').Value
      Write-Host "  Port $port"
      try { $sp = New-Object System.IO.Ports.SerialPort $port, 1200; $sp.Open(); $sp.DtrEnable = $true; Start-Sleep -Milliseconds 200; $sp.DtrEnable = $false; $sp.Close(); $sent = $true }
      catch { Write-Host "  1200-Baud-Reset ging nicht: $_" }
    }
    if (-not $sent) { Write-Host '  Ich warte bis zu 5 Minuten auf das Laufwerk RPI-RP2 ...' }
    for ($i = 0; $i -lt 600 -and -not $vol; $i++) {
      Start-Sleep -Milliseconds 500
      $vol = Get-Volume -ErrorAction SilentlyContinue | Where-Object FileSystemLabel -eq 'RPI-RP2'
    }
  }
  if (-not $vol) { throw 'Laufwerk RPI-RP2 nicht erschienen' }
  Copy-Item $uf2.FullName "$($vol.DriveLetter):\"
  Write-Host "== FERTIG: Firmware auf $($vol.DriveLetter): kopiert"
} catch {
  Write-Host "FEHLER: $_"
} finally {
  Stop-Transcript | Out-Null
}
