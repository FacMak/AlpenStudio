#!/bin/bash
# Windows-Installer bauen (makensis; macOS: brew install makensis, Linux: apt install nsis).
# Vorher: ../app/build_all.sh (erzeugt ../dist/AlpenMeshStudio.exe). Ergebnis: ../dist/AlpenMesh_Studio_Setup_<Version>.exe
set -euo pipefail
cd "$(dirname "$0")"
VER=$(sed -n 's/^const appVersion = "\(.*\)"/\1/p' ../app/main.go)
cp ../dist/AlpenMeshStudio.exe .
makensis -V2 -DVER="$VER" studio.nsi
mv "AlpenMesh_Studio_Setup_$VER.exe" ../dist/
rm -f AlpenMeshStudio.exe
echo "== ../dist/AlpenMesh_Studio_Setup_$VER.exe"
