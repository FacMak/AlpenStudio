# Telemyra

Actioncam-Medien-, Telemetrie- und Produktionsplattform für GoPro HERO13, Insta360 X6, Garmin Fenix 8 und Slopes – mit portabler Bibliothek, Telemetrie-Sync, linearer Clip-Montage, Widgets, lokaler KI, 3D-Skikarten, 360°-Reframing, MCP-Schnittstelle und Integrationen für After Effects und DaVinci Resolve Studio.

Spezifikation: [`CLAUDE.md`](CLAUDE.md) · Architekturentscheidungen: [`docs/ARCHITECTURE_DECISIONS.md`](docs/ARCHITECTURE_DECISIONS.md) · Phase-0-Ergebnisse: `poc/*/FINDINGS.md`

## Starten

**Installiert (empfohlen):** Startmenü oder Desktop → **Telemyra**
(Installationsort: `%LOCALAPPDATA%\Programs\Telemyra\Telemyra.exe`; neu installieren mit `apps\desktop\release\Telemyra Setup 0.1.0.exe`, per Benutzer, keine Adminrechte).

**Aus dem Quellcode:**
```powershell
cd F:\Telemyra
npm install                      # einmalig
npm run start                    # baut und startet die App
npm test                         # Engine-Tests (67)
npm run dist                     # Windows-Installer nach apps\desktop\release\
```

Voraussetzungen: Windows 10/11 x64, **FFmpeg/ffprobe im PATH** (z. B. `winget install Gyan.FFmpeg`), NVIDIA-Treiber für NVENC/NVDEC (sonst CPU-Fallback), optional **Ollama** für die lokale KI (`ollama pull qwen3:4b`).

## Erste Schritte
1. **Bibliothek anlegen** (am besten auf der externen SSD) – oder „Demo-Bibliothek erstellen“ für einen synthetischen Saalbach-Skitag.
2. **Import-Center:** SD-Karte / DCIM-Ordner / FIT / `.slopes` / GPX hineinziehen → Copy-first-Import mit SHA-256-Verifikation, Duplikaterkennung, „Karte kann formatiert werden“-Meldung.
3. **Skitage & Projekte:** Skitag anlegen → alle Medien dieses Datums werden zugeordnet.
4. **Telemetrie & Sync:** Quellenpriorität („GoPro verwenden“), Vergleich/Fallback-Hinweise, automatischer Sync (Versatz + Drift), Video-Sync-Editor, Runs erkennen.
5. **Clip-Montage:** In/Out setzen, anhängen, Reihenfolge/Ton, Export (optional mit eingebrannten Widgets).
6. **Widgets & KI:** Presets oder lokale KI → Vorschau 16:9/9:16 → Alpha-Export (ProRes 4444/PNG) für AE/Resolve.
7. **3D-Skikarten:** Skigebiet, 5 Stile, Run, Verfolgen-Kamera oder Kamerafahrt → MP4 oder Alpha-Overlay.
8. **360° Reframing:** 2:1-Export aus Insta360 Studio → virtuelle Kamera, Ziel wählen, Tracking, Export 16:9/9:16.
9. **Für anderen Rechner vorbereiten** (Übersicht) → prüft, konsolidiert und gibt die Bibliothek zum Auswerfen frei.

## Plugins in After Effects & DaVinci Resolve aktivieren
Installation: Telemyra → **Einstellungen → Schnittprogramm-Integrationen → „… installieren“**
oder manuell (AE/Resolve vorher schließen):
```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Telemyra\resources\plugins\install.ps1" -Target all
# Entfernen: ... install.ps1 -Target all -Uninstall
```
Telemyra muss laufen (lokale Bridge auf `127.0.0.1:47831`, Token wird automatisch gelesen) und eine Bibliothek geöffnet sein.

**After Effects 2026:** AE starten → **Fenster → Erweiterungen → Telemyra**.
- „Overlay rendern & importieren“: Projekt + Widgets wählen → Telemyra rendert ProRes 4444 (Alpha) passend zu Comp-Größe/-Framerate und legt die Ebene in die aktive Comp.
- Ebene markieren → „In Telemyra bearbeiten“ → in Telemyra unter **Widgets & KI → „Rendern & zurückgeben“** → AE ersetzt das Footage (Position/Effekte bleiben).
- Hinweis: Das Panel ist unsigniert; der Installer setzt dafür `PlayerDebugMode=1` (HKCU, CSXS.11/12).

**DaVinci Resolve Studio 21:** Resolve starten → **Arbeitsbereich → Workflow Integrations → Telemyra**.
- Overlay rendern → wird in den Media Pool importiert und an die Timeline angehängt; Handoff → `ReplaceClip`.
- Zusätzlich: Edit-Seite → **Effects → Titles → Telemyra → „Telemyra Speed“** (OGraf-Titel, Parameter direkt im Inspector).
- Ein offener modaler Resolve-Dialog (z. B. Update-Hinweis) blockiert die Scripting-API – vorher schließen.

**Editiergrad (ehrlich):** Im Schnittprogramm ist ein Widget ein gerenderter Overlay-Clip (Transform/Timing/Effekte editierbar). Der Inhalt wird in Telemyra geändert und zurückgegeben. Nur der Resolve-OGraf-Titel hat native Parameter.

## MCP (Model Context Protocol)
- Läuft automatisch mit der App (Einstellungen → MCP; Schreibzugriff standardmäßig **aus**).
- Claude Code einbinden:
  ```powershell
  claude mcp add telemyra -- "$env:LOCALAPPDATA\Programs\Telemyra\resources\telemyra-mcp.cmd"
  ```
  Der Launcher leitet an die laufende App weiter (ein Schreiber pro Bibliothek) oder öffnet ohne App die zuletzt genutzte Bibliothek nur lesend.
- Tools: `library_status`, `list_media`, `list_skidays`, `list_projects`, `get_project_status`, `list_telemetry_sources`, `get_track`, `get_metric_summary`, `list_runs`, `list_sequences`, `list_widgets`, `list_render_jobs`, `get_widget_schema` (lesen) · `create_skiday`, `create_project`, `add_media_to_project`, `set_telemetry_preference`, `estimate_sync`, `set_sync_offset`, `detect_runs`, `create_sequence`, `create_widget`, `update_widget`, `configure_map_scene` (schreiben) · `queue_render` (erfordert `confirm=true`). Ressourcen: `telemyra://library/status`, `telemyra://projects`, `telemyra://widgets/schema`.

## Repository-Struktur
```
packages/engine/     Produktions-Engine (TypeScript, Node 24): library, telemetry, service, widgets, render, maps, x360, mcp, bridge
apps/desktop/        Electron-App (main, preload, React-Renderer), Paketierung (electron-builder)
plugins/             After-Effects-CEP-Panel, Resolve-Workflow-Integration, OGraf-Titel, install.ps1
poc/01…08/           Phase-0-Prototypen mit FINDINGS.md
docs/                Architekturentscheidungen
scripts/             Prüfskripte (z. B. MCP-stdio-Check)
```

## Hinweise
- Originalmedien werden nie verändert (schreibgeschützte Kopien in `originals/`); Korrekturen, Sync, Schnitte, Widgets liegen getrennt in der Datenbank.
- Fehlende/interpolierte/geschätzte/Ersatz-Werte werden in UI und Overlays gekennzeichnet; Wetter immer „modelliert“.
- Kartendaten: basemap.at (CC BY 4.0), Terrain Tiles (AWS/Mapzen), © OpenStreetMap contributors (ODbL), Open-Meteo (CC BY 4.0) – Attribution wird eingebrannt.
- Nur lokale KI (Ollama auf 127.0.0.1).
