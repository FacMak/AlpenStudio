# AlpenStudio

Actioncam-Medien-, Telemetrie- und Produktionsplattform für GoPro HERO13, Insta360 X6, Garmin Fenix 8 und Slopes – mit portabler Bibliothek, Telemetrie-Sync, linearer Clip-Montage, Widgets, lokaler KI, 3D-Skikarten, 360°-Reframing, MCP-Schnittstelle und Integrationen für After Effects und DaVinci Resolve Studio. Dazu der Bereich **AlpenMesh Player** für den Skihelm-MP3-Player AlpenMesh Light 2 (vorher eigenes Programm „AlpenMesh Studio“). Läuft auf **Windows** und **macOS (Apple Silicon)**.

Spezifikation: [`CLAUDE.md`](CLAUDE.md) · **Status-Matrix: [`docs/STATUS.md`](docs/STATUS.md)** · Entscheidungen: [`docs/DECISIONS_SUMMARY.md`](docs/DECISIONS_SUMMARY.md) (Kurz) / [`docs/ARCHITECTURE_DECISIONS.md`](docs/ARCHITECTURE_DECISIONS.md) · Klick-Checkliste Hosts: [`docs/HOST_CHECKLIST.md`](docs/HOST_CHECKLIST.md) · **Weiterarbeiten auf anderem Rechner/Mac: [`docs/HANDOFF.md`](docs/HANDOFF.md)** · Phase-0-Ergebnisse: `poc/*/FINDINGS.md`

## Weitermachen (Stand 04.12.2026)

**Neu 04.12.2026 – eine App:** AlpenMesh Studio ist jetzt der Bereich **Geräte → AlpenMesh Player** in AlpenStudio (eigenes
Fenster, kein Browser; auch ohne geöffnete Bibliothek). Der Code liegt unter `apps/alpenmesh/` (vorher `AlpenMesh Studio/`).
AlpenStudio gibt es jetzt auch als **Mac-App** (`npm run dist:mac`). Am Mac noch nicht gestartet – das ist der nächste Schritt (Abschnitt 1).

### 0. Umbenennung Telemyra → AlpenStudio (einmalig, am Windows-PC)
Das Projekt hieß bis 03.12.2026 **Telemyra**. Bestehende Bibliotheken, Einstellungen (Bridge-Token, letzte Bibliothek,
MCP), das ZXP-Zertifikat und alte Plugins werden weiter erkannt bzw. übernommen. Einmal zu tun:
```powershell
# 1. Ordner + Git-Adresse (nach dem Umbenennen des GitHub-Repos)
cd F:\
ren Telemyra AlpenStudio
cd F:\AlpenStudio
git remote set-url origin https://github.com/FacMak/AlpenStudio.git
git pull
npm ci
# 2. Alte App deinstallieren: Windows-Einstellungen → Apps → „Telemyra“ → Deinstallieren
# 3. Neue App bauen und installieren
npm run dist
& "apps\desktop\release\AlpenStudio Setup 0.1.0.exe"
# 4. Plugins neu installieren (AE und Resolve vorher schließen; entfernt die alten Telemyra-Plugins)
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\AlpenStudio\resources\plugins\install.ps1" -Target all
# 5. MCP in Claude Code neu eintragen
claude mcp remove telemyra
claude mcp add alpenstudio -- "$env:LOCALAPPDATA\Programs\AlpenStudio\resources\alpenstudio-mcp.cmd"
```
- Der lokale Cache liegt jetzt unter `%LOCALAPPDATA%\AlpenStudio\cache` und wird neu aufgebaut. Der alte Ordner
  `%LOCALAPPDATA%\Telemyra` kann danach gelöscht werden (Zertifikat und `ZXPSignCmd.exe` werden beim nächsten
  `sign-zxp.ps1` automatisch übernommen).
- Selbst erzeugte Resolve-Titel „Telemyra Speed …“ bleiben unter *Titles → Telemyra* und funktionieren weiter.
- Bewusst **nicht** umbenannt: `poc/` (Phase-0-Prototypen) und `docs/evidence/` (aufgezeichnete Nachweise). Dort steht
  weiter „Telemyra“, damit die Nachweise unverändert bleiben.
- Am Mac genügt: neu klonen (Abschnitt 1) oder im alten Ordner `git remote set-url` wie oben.

### 1. Am Mac mit Claude Code weiterarbeiten
Alles liegt auf `main` (AlpenStudio inkl. `apps/alpenmesh/`). Einmalig im Terminal am Mac:
```bash
brew install gh
gh auth login                                   # GitHub.com → HTTPS → im Browser anmelden
gh repo clone FacMak/AlpenStudio ~/AlpenStudio  # liegt der Ordner schon da: cd ~/AlpenStudio && git pull
cd ~/AlpenStudio
claude
```
Claude Code liest `CLAUDE.md` (Spezifikation und Regeln) selbst, die Regeln musst du nicht mitschicken. Die folgenden Sätze
kannst du so kopieren:

**Erste Sitzung (Einrichtung + Mac-App bauen):**
> Richte dieses Repo auf diesem Mac ein. Installiere mit Homebrew, was fehlt (Node 24, ffmpeg, Go, arduino-cli), dann
> `npm ci`, `npm test`, `npm run typecheck`, `apps/alpenmesh/test/run_tests.sh` und `npm run dist:mac`. Kopiere die App
> nach /Programme, starte sie und prüfe die Punkte aus docs/HANDOFF.md §4 (u. a. AlpenMesh Player mit dem Gerät am USB).
> Sag mir am Ende kurz, was läuft und was nicht. Was nur am Windows-PC prüfbar ist (NVENC, Windows-Installer), bleibt
> „nicht geprüft“.

**AlpenStudio weiterbauen (jede neue Sitzung):**
> Lies docs/HANDOFF.md und docs/STATUS.md und arbeite die offenen Punkte ab, die am Mac machbar sind, der Reihe nach.
> Arbeite so lange und selbstständig wie möglich und frag nur, wenn eine Entscheidung wirklich von mir abhängt.

**Nach einem Skitag (Echtdaten):** Dateien nach `poc/sample_data/real/` legen, dann:
> Werte die Echtdaten in poc/sample_data/real aus (`npm run echtdaten`), behebe gefundene Fehler und trag das Ergebnis ein.

**AlpenMesh Player (Skihelm-Player, Firmware):** Claude Code im Unterordner starten (`cd ~/AlpenStudio/apps/alpenmesh && claude`):
> Lies CLAUDE.md und docs/STATUS.md. Das AlpenMesh Light 2 hängt per USB am Mac. Öffne AlpenStudio → AlpenMesh Player,
> prüfe die Verbindung und bring die Firmware auf 2.0.2. Danach arbeite die offenen Punkte aus docs/STATUS.md ab.

(Zum Firmware-Aufspielen musst du am Gerät + und − gleichzeitig 3 s halten, wenn die App darum bittet.)

**Am Ende jeder Sitzung:**
> Trag den Stand in docs/STATUS.md und docs/HANDOFF.md ein, committe und pushe auf main.

### 2. Was bei AlpenStudio als Nächstes dran ist (Reihenfolge laut `docs/HANDOFF.md` §5)
| # | Aufgabe | Wo | Was du tun musst |
|---|---|---|---|
| 1 | **Echte Daten testen:** HERO13-Clip (GPS9), Insta360-X6-2:1-Export, Fenix-8-`.fit`, Slopes `.slopes` + KMZ (Slopes ist das größte Formatrisiko) | beide Rechner | Dateien nach `poc/sample_data/real/` legen, dann `npm run echtdaten` (trägt das Ergebnis selbst in `docs/STATUS.md` ein) |
| 2 | **Klick-Test Resolve-Panel + OGraf-Titel** | nur Windows-PC (Resolve Studio) | Liste `docs/HOST_CHECKLIST.md` abarbeiten |
| 3 | **Externe SSD:** echtes Abziehen, „Für anderen Rechner vorbereiten“, dieselbe Bibliothek am Mac öffnen | Windows → Mac | SSD am PC vorbereiten, am Mac öffnen, Ergebnis Claude Code sagen |
| 4 | Funktionen, die nur im PoC belegt sind, in der App nachweisen: X6-Reframing-Export, Alpha-Kartenexport, Kamerafahrt, KI Text→Widget | Windows-PC | Claude Code: „Arbeite Punkt 4 aus HANDOFF ab“ |
| 5 | Noch nicht umgesetzt: perspektivische 360°-Overlays, Premiere Dynamic Link | – | erst entscheiden, ob gewünscht |
| 6 | **Sicherheit:** Ollama hört auf `0.0.0.0` (im LAN erreichbar) | Windows-PC | `OLLAMA_HOST` auf `127.0.0.1` stellen |

**macOS-Version von AlpenStudio:** auf deinen Wunsch vorgezogen und umgesetzt (04.12.2026, `docs/ARCHITECTURE_DECISIONS.md`
ADR-18), aber noch nicht am Mac gestartet. Prüfliste: `docs/HANDOFF.md` §4, Stand: `docs/STATUS.md` §12.

### 3. AlpenMesh Player (Ordner `apps/alpenmesh/`)
Firmware für den Skihelm-MP3-Player AlpenMesh Light 2 und das USB-Programm dazu. Das USB-Programm (Go) wird beim Bauen von
AlpenStudio automatisch mitgebaut und in die App gepackt; die Oberfläche erscheint in AlpenStudio unter **Geräte → AlpenMesh
Player**. Firmware und Geräteprotokoll haben eine eigene `apps/alpenmesh/CLAUDE.md`, Stand in `apps/alpenmesh/docs/STATUS.md`.
```bash
cd apps/alpenmesh
firmware/build.sh                         # Firmware 2.0.2 bauen (--flash: aufs Gerät, + und − 3 s halten)
test/run_tests.sh                         # alle Tests ohne Hardware (AlpenStudio vorher schließen: Port 47391)
app/build_all.sh                          # nur falls nötig: eigenständiges AlpenMesh Studio wie bisher
```
Nächste Schritte: AlpenStudio am Mac starten, Gerät anstecken, Firmware 2.0.2 aufspielen (AlpenMesh Player → Gerät →
Firmware aktualisieren), danach die offenen Punkte in `apps/alpenmesh/docs/STATUS.md`.

### 4. Abgleich zwischen den Rechnern
- Gearbeitet wird auf `main`. Der Branch `alpenmesh-studio` ist vollständig in `main` gemergt (PR #1) und wird nicht mehr gebraucht.
- Vor jedem Rechnerwechsel: am alten Rechner committen und pushen, am neuen `git pull`. Testmedien, Zertifikate und Installer
  sind absichtlich nicht im Repo (`docs/HANDOFF.md` §3).
- Ergebnisse, die nur am Windows-PC prüfbar sind (AE, Resolve, NVENC, Installer), trägt Claude Code am Mac als „nicht geprüft“
  ein, bis du sie meldest.

## Starten

**Mac:** `npm run dist:mac` → `apps/desktop/release/AlpenStudio-0.1.0-mac-arm64.dmg` öffnen, AlpenStudio nach *Programme*
ziehen. Voraussetzungen: `brew install node@24 ffmpeg go` (Go nur zum Bauen), optional Ollama. Lokale Caches:
`~/Library/Caches/AlpenStudio`, Einstellungen: `~/Library/Application Support/AlpenStudio`.

**Windows, installiert (empfohlen):** Startmenü oder Desktop → **AlpenStudio**
(Installationsort: `%LOCALAPPDATA%\Programs\AlpenStudio\AlpenStudio.exe`; neu installieren mit `apps\desktop\release\AlpenStudio Setup 0.1.0.exe`, per Benutzer, keine Adminrechte).

**Aus dem Quellcode:**
```powershell
cd F:\AlpenStudio                # bis 03.12.2026: F:\Telemyra (siehe Abschnitt 0)
npm install                      # einmalig
npm run start                    # baut und startet die App
npm test                         # Engine-Tests (85)
npm run dist                     # Windows-Installer nach apps\desktop\release\ (braucht Go: winget install GoLang.Go)
```

Voraussetzungen Windows: Windows 10/11 x64, **FFmpeg/ffprobe im PATH** (z. B. `winget install Gyan.FFmpeg`), NVIDIA-Treiber für NVENC/NVDEC (sonst CPU-Fallback), optional **Ollama** für die lokale KI (`ollama pull qwen3:4b`).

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
Installation: AlpenStudio → **Einstellungen → Schnittprogramm-Integrationen → „… installieren“**
oder manuell (AE/Resolve vorher schließen):
```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\AlpenStudio\resources\plugins\install.ps1" -Target all
# Entfernen: ... install.ps1 -Target all -Uninstall
```
Mac (noch nicht mit AE/Resolve am Mac geprüft; die Resolve-Integration fragt nach dem Mac-Passwort, weil sie systemweit liegt):
```bash
bash /Applications/AlpenStudio.app/Contents/Resources/plugins/install.sh all     # Entfernen: ... all --uninstall
```
AlpenStudio muss laufen (lokale Bridge auf `127.0.0.1:47831`, Token wird automatisch gelesen) und eine Bibliothek geöffnet sein.

**After Effects 2026:** AE starten → **Fenster → Erweiterungen → AlpenStudio**.
- „Overlay rendern & importieren“: Projekt + Widgets wählen → AlpenStudio rendert ProRes 4444 (Alpha) passend zu Comp-Größe/-Framerate und legt die Ebene in die aktive Comp.
- Ebene markieren → „In AlpenStudio bearbeiten“ → in AlpenStudio unter **Widgets & KI → „Rendern & zurückgeben“** → AE ersetzt das Footage (Position/Effekte bleiben).
- Das Panel wird als **selbstsigniertes ZXP** installiert – kein CEP-Debug-Modus nötig (`PlayerDebugMode` bleibt unverändert). Neu signieren: `plugins\sign-zxp.ps1 -ZXPSignCmd "$env:LOCALAPPDATA\AlpenStudio\signing\ZXPSignCmd.exe"` (Adobe ZXPSignCmd 4.1.103; das selbstsignierte Zertifikat liegt lokal im selben Ordner und wird nie committet).

**DaVinci Resolve Studio 21:** Resolve starten → **Arbeitsbereich → Workflow Integrations → AlpenStudio**.
- Overlay rendern → wird in den Media Pool importiert und an die Timeline angehängt; Handoff → `ReplaceClip`.
- **AlpenStudio-Titel:** In AlpenStudio unter *Widgets & KI* → „Als Resolve-Titel installieren“ → nach Resolve-Neustart Edit-Seite → **Effects → Titles → AlpenStudio → „AlpenStudio Speed …“** (Geschwindigkeit eingebettet; Schrift/Farbe/Position im Inspector editierbar). Zusätzlich der OGraf-Titel „AlpenStudio Speed (PoC)“.
- Ein offener modaler Resolve-Dialog (z. B. Update-Hinweis) blockiert die Scripting-API – vorher schließen.

**Editiergrad (ehrlich):** Im Schnittprogramm ist ein Widget ein gerenderter Overlay-Clip (Transform/Timing/Effekte editierbar). Der Inhalt wird in AlpenStudio geändert und zurückgegeben. Nur der Resolve-OGraf-Titel hat native Parameter.

## Echtdaten-Lauf (nach einem Aufnahmetag)
Reale Dateien (HERO13-Clips, X6-2:1-Export, Fenix-8-`.fit`, Slopes `.slopes`/KMZ/GPX) nach `poc\sample_data\real\` legen und ausführen:
```powershell
npm run echtdaten
```
Parser-, Verlustfreiheits-, Fallback- und Sync/Drift-Prüfung; Ergebnis in `docs\evidence\echtdaten\latest.json` und automatisch in `docs\STATUS.md`.

## MCP (Model Context Protocol)
- Läuft automatisch mit der App (Einstellungen → MCP; Schreibzugriff standardmäßig **aus**).
- Claude Code einbinden:
  ```powershell
  claude mcp add alpenstudio -- "$env:LOCALAPPDATA\Programs\AlpenStudio\resources\alpenstudio-mcp.cmd"
  ```
  Mac:
  ```bash
  claude mcp add alpenstudio -- /bin/sh "/Applications/AlpenStudio.app/Contents/Resources/alpenstudio-mcp.sh"
  ```
  Der Launcher leitet an die laufende App weiter (ein Schreiber pro Bibliothek) oder öffnet ohne App die zuletzt genutzte Bibliothek nur lesend.
- Tools: `library_status`, `list_media`, `list_skidays`, `list_projects`, `get_project_status`, `list_telemetry_sources`, `get_track`, `get_metric_summary`, `list_runs`, `list_sequences`, `list_widgets`, `list_render_jobs`, `get_widget_schema` (lesen) · `create_skiday`, `create_project`, `add_media_to_project`, `set_telemetry_preference`, `estimate_sync`, `set_sync_offset`, `detect_runs`, `create_sequence`, `create_widget`, `update_widget`, `configure_map_scene` (schreiben) · `queue_render` (erfordert `confirm=true`). Ressourcen: `alpenstudio://library/status`, `alpenstudio://projects`, `alpenstudio://widgets/schema`.

## Repository-Struktur
```
packages/engine/     Produktions-Engine (TypeScript, Node 24): library, telemetry, service, widgets, render, maps, x360, mcp, bridge
apps/desktop/        Electron-App (main, preload, React-Renderer), Paketierung (electron-builder, Windows + Mac)
apps/alpenmesh/      AlpenMesh Player: Firmware AlpenMesh Light 2 + USB-Programm (Go, in die App gepackt), eigene CLAUDE.md
plugins/             After-Effects-CEP-Panel, Resolve-Workflow-Integration, OGraf-Titel, install.ps1 (Windows), install.sh (Mac)
poc/01…08/           Phase-0-Prototypen mit FINDINGS.md
docs/                Architekturentscheidungen
scripts/             Prüfskripte (z. B. MCP-stdio-Check)
```

## Hinweise
- Originalmedien werden nie verändert (schreibgeschützte Kopien in `originals/`); Korrekturen, Sync, Schnitte, Widgets liegen getrennt in der Datenbank.
- Fehlende/interpolierte/geschätzte/Ersatz-Werte werden in UI und Overlays gekennzeichnet; Wetter immer „modelliert“.
- Kartendaten: basemap.at (CC BY 4.0), Terrain Tiles (AWS/Mapzen), © OpenStreetMap contributors (ODbL), Open-Meteo (CC BY 4.0) – Attribution wird eingebrannt.
- Nur lokale KI (Ollama auf 127.0.0.1).
