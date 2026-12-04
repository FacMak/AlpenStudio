# Übergabe: Weiterarbeiten auf einem anderen Rechner (z. B. MacBook mit Claude Code)

Stand 04.12.2026 · Commit siehe `git log -1` · Repo **privat** (`FacMak/AlpenStudio`) – Sichtbarkeit niemals ändern.

**Umbenennung 03.12.2026:** Das Projekt hieß vorher **Telemyra**. Code, App, Plugins, MCP und Doku heißen jetzt AlpenStudio. Alte Kennungen werden nur noch als Rückfall gelesen (`telemyra-library`, `telemyra-lock`, `x-telemyra-token`, `%APPDATA%\Telemyra\settings.json`, Plugin-/Zertifikatsordner). Diese Rückfälle nicht entfernen, solange alte Bibliotheken existieren. `poc/` und `docs/evidence/` behalten absichtlich den alten Namen (Nachweise bleiben unverändert). Schritte für den Wechsel am PC: README, Abschnitt „0. Umbenennung“.

**Zusammenführung 04.12.2026:** AlpenMesh Studio (Skihelm-MP3-Player) ist jetzt der Bereich **„AlpenMesh Player“** in AlpenStudio – eine App. Code liegt unter `apps/alpenmesh/` (vorher Ordner `AlpenMesh Studio/`). Gleichzeitig ist die **macOS-Version** (Apple Silicon) vorgezogen worden. Entscheidungen: `docs/ARCHITECTURE_DECISIONS.md` ADR-17/18.

Diese Datei ist der Einstieg für eine neue Claude-Code-Sitzung. Sie fasst zusammen, was in keinem anderen Dokument steht (Arbeitsstand, Stolperfallen, lokale Dinge, die nicht im Repo sind).

## 1. Zuerst lesen (in dieser Reihenfolge)
1. `CLAUDE.md` – Spezifikation und Arbeitsregeln (verbindlich).
2. `docs/STATUS.md` – was umgesetzt/getestet ist, mit Nachweis und offenen Punkten je Funktion.
3. `docs/DECISIONS_SUMMARY.md` – getroffene Architekturentscheidungen (Details: `docs/ARCHITECTURE_DECISIONS.md`).
4. `README.md` – Start, Plugins, MCP, Echtdaten-Lauf.
5. Bei Bedarf `poc/0x_*/FINDINGS.md` (Phase-0-Ergebnisse; Korrekturen sind mit „korr. 28.11.“ markiert).

## 2. Einrichtung auf dem Mac
```bash
git clone https://github.com/FacMak/AlpenStudio.git && cd AlpenStudio
brew install node@24 ffmpeg go   # Node >= 24 (node:sqlite, .ts direkt ausführbar), ffmpeg/ffprobe, Go (AlpenMesh-USB-Programm)
npm ci                           # am Mac ausführen: holt die Mac-Varianten der nativen Module
npm test                         # Engine-Tests (85, davon 5 ohne Testmedien übersprungen)
npm run typecheck
npm run start                    # App aus dem Quellcode (baut das AlpenMesh-Programm mit, wenn Go da ist)
npm run dist:mac                 # Mac-App: apps/desktop/release/AlpenStudio-0.1.0-mac-arm64.dmg (+ .zip)
```
`npm run dist` baut den **Windows**-Installer (am Windows-PC; braucht dort ebenfalls Go: `winget install GoLang.Go`).
Die Mac-App ist ad-hoc signiert, nicht beglaubigt. Selbst gebaut startet sie normal; aus einem Download heraus beim ersten Mal Rechtsklick → Öffnen (oder `xattr -cr /Applications/AlpenStudio.app`).

## 3. Was nicht im Repo ist (bewusst, `.gitignore`)
| Was | Wo (Windows-Rechner) | Bedeutung für den Mac |
|---|---|---|
| Testmedien (`poc/sample_data/`, echter HERO10-Clip, Telemetry-Overlay-GPX) | Windows-Rechner, `D:\x Ski bearbeitung` | Tests laufen ohne sie (synthetisch). Für `npm run echtdaten` eigene Dateien nach `poc/sample_data/real/` legen |
| ZXP-Signaturzertifikat + `ZXPSignCmd.exe` | `%LOCALAPPDATA%\AlpenStudio\signing` (bis 03.12.2026 `...\Telemyra\signing`; `sign-zxp.ps1` übernimmt beides automatisch) | Nur für das Windows-AE-Panel nötig. Auf dem Mac ggf. neues Zertifikat mit `ZXPSignCmd` (macOS-Version) erzeugen |
| Signiertes `com.alpenstudio.panel.zxp`, Installer `apps/desktop/release/` | Build-Ausgaben | werden neu gebaut |
| Claude-Code-Memory der Windows-Sitzung | lokal | Inhalt ist in diese Datei übernommen |

## 4. macOS-Version (umgesetzt 04.12.2026, am Mac noch nicht geprüft) und AlpenMesh Player
Erledigt (Details ADR-17/18, Prüfstand `docs/STATUS.md` §11/§12):
- **Encoder:** `toolchainStatus().hwEncoder` (VideoToolbox am Mac, NVENC am PC); Montage/Reframe/Proxy mit Software-Rückfall (`render.ts` `withSoftwareFallback`, `proxy.ts`). Kartenvideo: NVENC oder x264.
- **Paket:** `build.mac` in `apps/desktop/package.json` (DMG/ZIP arm64, `identity: "-"`), `build/alpenstudio-mcp.sh`, `plugins/install.sh`; Plugin-Pfade/MCP-Pfad in `main.ts` (`pluginPaths()`, `mcpLauncher()`), Homebrew-`PATH`, App-Menü.
- **AlpenMesh Player:** `apps/desktop/build-alpenmesh.mjs` baut das Go-Programm nach `dist/alpenmesh/<os>-<arch>/`; `src/main/alpenmesh.ts` startet es mit `AM_EMBEDDED=1` und stoppt es in `before-quit`; Ansicht `views/AlpenMesh.tsx` (iframe auf `http://127.0.0.1:47391`, einzige erlaubte http-Adresse, `maps.ts`).
Als Erstes am Mac prüfen: `npm run dist:mac`, App starten, Demo-Bibliothek, Montage-Export (VideoToolbox – Log/Render-Queue zeigt Rückfall), Proxy eines HERO-Clips, AlpenMesh-Gerät anstecken (`/dev/cu.usbmodem*`), Upload per Ziehen, Firmware 2.0.2 über `/Volumes/RPI-RP2`, Bibliothek von der Windows-SSD öffnen.
Noch offen am Mac: Schriften „Segoe UI“ in Widgets/Karten-Infokarte fallen auf Systemschrift zurück (kein Fehler, nur Optik); AE/Resolve am Mac ungetestet.

## 5. Offene Punkte (Priorität) – Details in `docs/STATUS.md` Spalte „offen“
1. **Echte Daten:** HERO13 (GPS9), Insta360 X6 2:1-Export, Garmin Fenix 8 `.fit`, Slopes `.slopes`/KMZ (größtes Formatrisiko: Slopes-Format nur rekonstruiert). Ablauf: Dateien nach `poc/sample_data/real/` → `npm run echtdaten` → aktualisiert `docs/STATUS.md` automatisch.
2. **Manueller Klick-Test** Resolve-Workflow-Integration-Panel + OGraf-Inspector: `docs/HOST_CHECKLIST.md` (nur Windows-Rechner mit Resolve Studio).
3. Physisches USB-Abziehen / exFAT-SSD (Bibliothek), „Für anderen Rechner vorbereiten“ auf echter SSD, **Öffnen derselben Bibliothek auf macOS**.
3a. **Mac-App erstmals bauen und starten** (§4) und **AlpenMesh Player mit echtem Gerät** (Mac und PC) – `docs/STATUS.md` §11/§12.
4. App-Exporte, die nur im PoC belegt sind: X6-Reframing-Export, Alpha-Kartenexport, Keyframe-Kamerafahrt, Offline-Re-Render aus Snapshot, KI Text→Widget in der App.
5. Perspektivische 360°-Overlays (nicht umgesetzt), Premiere Dynamic Link (nicht umgesetzt).
6. Sicherheit beim Nutzer: Ollama läuft dort mit `OLLAMA_HOST=0.0.0.0` (im LAN erreichbar) → auf `127.0.0.1` umstellen.

## 6. Arbeitsweise, die sich bewährt hat
- **Regel 5 streng:** „echt“/„BESTANDEN“ nur mit Nachweis in `docs/evidence/` oder Test. Neue Ergebnisse in `docs/STATUS.md` eintragen.
- Host-Tests nur in **Wegwerf-Projekten** (nie Nutzerprojekte in AE/Resolve anfassen); Systemänderungen (Registry, Plugins, Settings) dokumentieren und zurücksetzen.
- Keine Screenshots des ganzen Desktops (private Fenster) – nur gezielte App-/Fenster-Captures.
- Commits: Englisch, Präfix `feat/fix/docs/test(scope):`; nach jedem Abschnitt `npm test` + `npm run typecheck`, dann pushen.

## 7. Stolperfallen (technisch)
- Engine läuft als TypeScript direkt in Node 24 (erasable syntax, Imports mit `.ts`-Endung) – keine Enums/Namespaces/Parameter-Properties verwenden.
- Electron-Bundle: `@napi-rs/canvas` und `quickjs-emscripten*`/`@jitl/*` müssen `external` (esbuild), `dependencies` von `apps/desktop` und in `asarUnpack` sein – sonst bricht die Skript-Sandbox nur in der gepackten App.
- Single-Instance-Lock: Läuft die installierte App, beendet sich `npm run start` sofort.
- AlpenMesh-Port 47391 ist fest: läuft das eigenständige AlpenMesh Studio, zeigt der Bereich „läuft bereits separat“. `apps/alpenmesh/test/run_tests.sh` braucht den Port ebenfalls frei (AlpenStudio schließen).
- `maps.ts` sperrt jedes http in den App-Fenstern außer `http://127.0.0.1:47391` – neue lokale http-Ziele dort freigeben.
- Läuft das AlpenMesh-Programm beim Beenden noch, hing Electron (Linux) – deshalb Stopp in `before-quit`, nicht `will-quit`.
- Bridge `127.0.0.1:47831`, Header `x-alpenstudio-token` (Token in den App-Settings), `x-alpenstudio-client` zeigt Plugins in `/api/status`.
- Resolve-Scripting: `InsertFusionTitleIntoTimeline` macht einen Ripple-Insert über alle Spuren → erst Titel einfügen, dann Clips per `AppendToTimeline` mit `trackIndex`/`recordFrame`. Offene modale Resolve-Dialoge blockieren die API still. Kein API-Weg, OGraf-Titel einzufügen.
- AE: `AfterFX.exe -r` schickt Skripte an die laufende Instanz; CEP-Remote-Debugging nur mit `.debug`-Datei (nicht im signierten Build). Mit `Pref_SCRIPTING_FILE_NETWORK_SECURITY=0` blockiert `app.project.save`.
- ZXPSignCmd 4.1.103 stürzt mit `-tsa` ab → ohne Zeitstempel signiert (Zertifikat bis 2036).
- Git Bash unter Windows schreibt `/S` zu `S:/` um → Installer aus PowerShell starten.
