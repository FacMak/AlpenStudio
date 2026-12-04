#!/bin/bash
# AlpenStudio – Host-Integrationen auf macOS installieren / entfernen (Gegenstück zu install.ps1).
#   bash install.sh [all|aftereffects|resolve] [--uninstall]
# After Effects : CEP-Panel -> ~/Library/Application Support/Adobe/CEP/extensions/com.alpenstudio.panel
#                 (unsigniert: PlayerDebugMode=1 für CSXS.11/12 per "defaults"; beim Entfernen wieder gelöscht)
# Resolve Studio: Workflow-Integration -> /Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/
#                 (systemweit: braucht Administratorrechte – macOS fragt nach dem Passwort)
#                 OGraf-Titel -> ~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles/AlpenStudio
# Stand 04.12.2026: am Mac noch nicht mit echtem After Effects / Resolve geprüft (docs/STATUS.md).
set -euo pipefail
TARGET="${1:-all}"
UNINSTALL=0
for a in "$@"; do [ "$a" = "--uninstall" ] && UNINSTALL=1; done
SRC="$(cd "$(dirname "$0")" && pwd)"
LIB="$HOME/Library/Application Support"

if [ "$TARGET" = all ] || [ "$TARGET" = aftereffects ]; then
  CEP="$LIB/Adobe/CEP/extensions"
  rm -rf "$CEP/com.alpenstudio.panel" "$CEP/com.telemyra.panel" "$CEP/com.telemyra.poc"
  if [ $UNINSTALL = 0 ]; then
    mkdir -p "$CEP/com.alpenstudio.panel"
    if [ -f "$SRC/aftereffects/com.alpenstudio.panel.zxp" ]; then
      unzip -oq "$SRC/aftereffects/com.alpenstudio.panel.zxp" -d "$CEP/com.alpenstudio.panel"
      for v in 11 12; do defaults delete "com.adobe.CSXS.$v" PlayerDebugMode 2>/dev/null || true; done
      echo "After Effects: signiertes Panel installiert ($CEP/com.alpenstudio.panel)"
    else
      cp -R "$SRC/aftereffects/com.alpenstudio.panel/." "$CEP/com.alpenstudio.panel/"
      for v in 11 12; do defaults write "com.adobe.CSXS.$v" PlayerDebugMode 1; done
      echo "After Effects: unsigniertes Entwickler-Panel installiert ($CEP/com.alpenstudio.panel), PlayerDebugMode=1 (CSXS.11/12)"
    fi
  else
    for v in 11 12; do defaults delete "com.adobe.CSXS.$v" PlayerDebugMode 2>/dev/null || true; done
    echo "After Effects: Panel entfernt, PlayerDebugMode entfernt"
  fi
fi

if [ "$TARGET" = all ] || [ "$TARGET" = resolve ]; then
  RES="/Library/Application Support/Blackmagic Design/DaVinci Resolve"
  WI="$RES/Workflow Integration Plugins/com.alpenstudio.workflow"
  OG="$LIB/Blackmagic Design/DaVinci Resolve/Fusion/Templates/Edit/Titles/AlpenStudio"
  # nur die mitgelieferten OGraf-Dateien; selbst erzeugte „AlpenStudio Speed …“-Titel (.setting) bleiben
  rm -f "$OG/AlpenStudio-Speed.js" "$OG/AlpenStudio-Speed.ograf.json"
  NODE="$(find "$RES/Developer/Workflow Integrations" -name WorkflowIntegration.node -print -quit 2>/dev/null || true)"
  # Systemordner: mit Administratorrechten (Passwortabfrage von macOS)
  SCRIPT="rm -rf '$WI' '$RES/Workflow Integration Plugins/com.telemyra.workflow' '$RES/Workflow Integration Plugins/com.telemyra.poc'"
  if [ $UNINSTALL = 0 ]; then
    SCRIPT="$SCRIPT; mkdir -p '$WI' && cp -R '$SRC/resolve/com.alpenstudio.workflow/.' '$WI/'"
    [ -n "$NODE" ] && SCRIPT="$SCRIPT && cp '$NODE' '$WI/'"
  fi
  if [ ! -d "$RES" ]; then
    echo "Resolve: DaVinci Resolve ist auf diesem Mac nicht installiert – Workflow-Integration übersprungen"
  elif [ -w "$RES" ]; then sh -c "$SCRIPT"
  else osascript -e "do shell script \"$SCRIPT\" with administrator privileges"; fi
  if [ $UNINSTALL = 0 ]; then
    if [ ! -d "$RES" ]; then :
    elif [ -n "$NODE" ]; then echo "Resolve: Workflow-Integration installiert ($WI)"; else echo "Resolve: WorkflowIntegration.node nicht gefunden – Resolve Studio mit Developer-Kit installieren"; fi
    mkdir -p "$OG" && cp "$SRC/resolve/ograf-AlpenStudio-Speed/"* "$OG/"
    echo "Resolve: OGraf-Titel installiert ($OG)"
  else
    echo "Resolve: Workflow-Integration und OGraf-Titel entfernt"
  fi
fi
