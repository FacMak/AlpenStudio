#!/bin/bash
# AlpenMesh Light 2 OS kompilieren (macOS / Linux) - Gegenstueck zu FIRMWARE_OS_KOMPILIEREN.bat (Windows).
#   ./build.sh            kompilieren, UF2 nach firmware/ und in die App (app/fw/) kopieren
#   ./build.sh --flash    danach auf das Laufwerk RPI-RP2 kopieren (+ und - 3 s am Geraet halten)
# Voraussetzung: arduino-cli (macOS: brew install arduino-cli). Kern + Bibliothek werden beim ersten Lauf installiert.
# BOOT2=boot2_w25q080_2_padded_checksum ./build.sh  -> voller Flash-Takt (erst nach Test am Light 2; Standard /4)
set -euo pipefail
cd "$(dirname "$0")"
URL=https://github.com/earlephilhower/arduino-pico/releases/download/global/package_rp2040_index.json
CLI=${ARDUINO_CLI:-arduino-cli}
command -v "$CLI" >/dev/null || { echo "arduino-cli fehlt (macOS: brew install arduino-cli)"; exit 1; }
"$CLI" core update-index --additional-urls "$URL" || echo "(Index-Update fehlgeschlagen - mache mit vorhandenem weiter)"
"$CLI" core list | grep -qE "^rp2040:rp2040 +6\.3\.2" || "$CLI" core install rp2040:rp2040@6.3.2 --additional-urls "$URL"
"$CLI" lib list | grep -qE "^ESP8266Audio +2\.4\.1" || "$CLI" lib install ESP8266Audio@2.4.1
B2=${BOOT2:-boot2_w25q080_4_padded_checksum}
FQBN="rp2040:rp2040:generic:freq=133,flash=2097152_0,boot2=$B2,usbstack=picosdk"
# EXTRA_PROPS: nur fuer Sonderumgebungen (z. B. eigener ctags-Pfad)
# shellcheck disable=SC2086
"$CLI" compile --additional-urls "$URL" --fqbn "$FQBN" --warnings default \
  --build-property 'compiler.c.extra_flags=-Wno-error=incompatible-pointer-types' \
  --build-property 'build.usb_product="AlpenMesh Light 2"' --build-property 'build.usb_manufacturer="AlpenMesh"' \
  ${EXTRA_PROPS:-} --output-dir build AlpenMeshLight2_OS
VER=$(sed -n 's/^#define AM_FW_VERSION "\(.*\)"/\1/p' AlpenMeshLight2_OS/amlib.h)
rm -f AlpenMeshLight2_OS_*.uf2
cp build/AlpenMeshLight2_OS.ino.uf2 "AlpenMeshLight2_OS_$VER.uf2"
cp build/AlpenMeshLight2_OS.ino.uf2 ../app/fw/AlpenMeshLight2_OS.uf2
printf %s "$VER" > ../app/fw/version.txt
echo "== Firmware $VER: firmware/AlpenMeshLight2_OS_$VER.uf2 (auch in app/fw/ fuer die App)"
if [ "${1:-}" = "--flash" ]; then
  echo "== + und - gleichzeitig 3 s halten (USB steckt) - warte bis zu 2 min auf RPI-RP2 ..."
  for _ in $(seq 240); do
    for d in /Volumes/RPI-RP2 /media/*/RPI-RP2 /run/media/*/RPI-RP2; do
      if [ -f "$d/INFO_UF2.TXT" ]; then sleep 0.7; cp "AlpenMeshLight2_OS_$VER.uf2" "$d/"; echo "== FERTIG: auf $d kopiert"; exit 0; fi
    done
    sleep 0.5
  done
  echo "FEHLER: RPI-RP2 nicht gefunden"; exit 1
fi
