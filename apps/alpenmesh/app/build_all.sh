#!/bin/bash
# AlpenMesh Studio bauen (Linux oder macOS mit Go >= 1.22). Ergebnis in ../dist
# Windows-Ressourcen (Icon, Version) liegen fertig in rsrc_windows_amd64.syso; nach Versionswechsel neu erzeugen:
#   cd res && x86_64-w64-mingw32-windres --preprocessor=cpp -O coff -i app.rc -o ../rsrc_windows_amd64.syso  (macOS: brew install mingw-w64)
set -e
cd "$(dirname "$0")"
export CGO_ENABLED=0 GOFLAGS=-mod=mod GOPROXY=off
OUT=../dist; mkdir -p "$OUT"
VER=$(sed -n 's/^const appVersion = "\(.*\)"/\1/p' main.go)
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -H windowsgui" -o "$OUT/AlpenMeshStudio.exe" .
for A in arm64 amd64; do
  GOOS=darwin GOARCH=$A go build -trimpath -ldflags "-s -w" -o "$OUT/mac_$A/AlpenMeshStudio" .
  APP="$OUT/mac_$A/AlpenMesh Studio.app"
  rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  mv "$OUT/mac_$A/AlpenMeshStudio" "$APP/Contents/MacOS/AlpenMeshStudio"
  cp res/icon.icns "$APP/Contents/Resources/AppIcon.icns"
  cat > "$APP/Contents/Info.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>AlpenMesh Studio</string>
  <key>CFBundleDisplayName</key><string>AlpenMesh Studio</string>
  <key>CFBundleIdentifier</key><string>at.alpenmesh.studio</string>
  <key>CFBundleVersion</key><string>$VER</string>
  <key>CFBundleShortVersionString</key><string>$VER</string>
  <key>CFBundleExecutable</key><string>AlpenMeshStudio</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
P
  # auf dem Mac selbst: Bundle ad-hoc signieren (Go signiert nur das Programm)
  if command -v codesign >/dev/null; then codesign --force --deep -s - "$APP"; fi
done
(cd "$OUT/mac_arm64" && rm -f "../AlpenMesh_Studio_${VER}_Mac_AppleSilicon.zip" && zip -qry "../AlpenMesh_Studio_${VER}_Mac_AppleSilicon.zip" "AlpenMesh Studio.app")
(cd "$OUT/mac_amd64" && rm -f "../AlpenMesh_Studio_${VER}_Mac_Intel.zip" && zip -qry "../AlpenMesh_Studio_${VER}_Mac_Intel.zip" "AlpenMesh Studio.app")
echo "fertig: $OUT (Version $VER)"
