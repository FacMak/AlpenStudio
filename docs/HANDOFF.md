# Übergabe: Weiterarbeiten auf einem anderen Rechner (z. B. MacBook mit Claude Code)

Stand 03.12.2026 · Commit siehe `git log -1` · Repo **privat** (`FacMak/AlpenStudio`) – Sichtbarkeit niemals ändern.

**Umbenennung 03.12.2026:** Das Projekt hieß vorher **Telemyra**. Code, App, Plugins, MCP und Doku heißen jetzt AlpenStudio. Alte Kennungen werden nur noch als Rückfall gelesen (`telemyra-library`, `telemyra-lock`, `x-telemyra-token`, `%APPDATA%\Telemyra\settings.json`, Plugin-/Zertifikatsordner). Diese Rückfälle nicht entfernen, solange alte Bibliotheken existieren. `poc/` und `docs/evidence/` behalten absichtlich den alten Namen (Nachweise bleiben unverändert). Schritte für den Wechsel am PC: README, Abschnitt „0. Umbenennung“.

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
brew install node@24 ffmpeg      # Node >= 24 (node:sqlite, .ts direkt ausführbar), ffmpeg/ffprobe im PATH
npm ci
npm test                         # Engine-Tests – sollen plattformunabhängig grün sein (80, davon 5 ohne Testmedien übersprungen)
npm run typecheck
npm run start                    # Electron-App (siehe Abschnitt 4: Windows-Annahmen)
```
`npm run dist` baut nur den **Windows**-Installer (`electron-builder --win`); ein macOS-Target fehlt noch.

## 3. Was nicht im Repo ist (bewusst, `.gitignore`)
| Was | Wo (Windows-Rechner) | Bedeutung für den Mac |
|---|---|---|
| Testmedien (`poc/sample_data/`, echter HERO10-Clip, Telemetry-Overlay-GPX) | Windows-Rechner, `D:\x Ski bearbeitung` | Tests laufen ohne sie (synthetisch). Für `npm run echtdaten` eigene Dateien nach `poc/sample_data/real/` legen |
| ZXP-Signaturzertifikat + `ZXPSignCmd.exe` | `%LOCALAPPDATA%\AlpenStudio\signing` (bis 03.12.2026 `...\Telemyra\signing`; `sign-zxp.ps1` übernimmt beides automatisch) | Nur für das Windows-AE-Panel nötig. Auf dem Mac ggf. neues Zertifikat mit `ZXPSignCmd` (macOS-Version) erzeugen |
| Signiertes `com.alpenstudio.panel.zxp`, Installer `apps/desktop/release/` | Build-Ausgaben | werden neu gebaut |
| Claude-Code-Memory der Windows-Sitzung | lokal | Inhalt ist in diese Datei übernommen |

## 4. macOS-Portierung (Phase 7) – bekannte Windows-Annahmen im Code
Plattformpfade für Cache, MCP-Settings und Resolve-Titelordner haben bereits `darwin`-Zweige. Offen:
- **Encoder:** `h264_nvenc`/`hevc_nvenc` fest in `packages/engine/src/render/montage.ts`, `packages/engine/src/maps/exporter.ts`, `apps/desktop/src/main/proxy.ts` (Montage/Proxy fallen auf `libx264` zurück; Kartenexport nicht). Für Apple Silicon `h264_videotoolbox`/`hevc_videotoolbox` ergänzen. ProRes 4444 (`prores_ks`/`prores_aw`) ist plattformneutral.
- **Paketierung:** `apps/desktop/package.json` hat nur `win`-Target; `build/alpenstudio-mcp.cmd` ist Windows-only → `.sh`-Launcher + `mac`-Target (dmg/zip, arm64) ergänzen.
- **Plugin-Installer:** `plugins/install.ps1` ist PowerShell. macOS-Pfade: CEP `~/Library/Application Support/Adobe/CEP/extensions/`, PlayerDebugMode via `defaults write com.adobe.CSXS.11 PlayerDebugMode 1`; Resolve WI `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/`.
- **UI-Texte:** `apps/desktop/src/renderer/views/Settings.tsx` zeigt den Windows-Pfad zum MCP-Launcher; `apps/desktop/src/main/main.ts` nutzt `APPDATA` für Plugin-Pfade.
- **Schrift:** Icon-Generator nutzt „Segoe UI“ (`apps/desktop/build/make-icon.mjs`), Fusion-Titel „Arial“.
- Spezifikation: macOS erst **nach** stabiler Windows-Version; vor größeren Umbauten Entscheidung beim Nutzer einholen (Regel 1).

## 5. Offene Punkte (Priorität) – Details in `docs/STATUS.md` Spalte „offen“
1. **Echte Daten:** HERO13 (GPS9), Insta360 X6 2:1-Export, Garmin Fenix 8 `.fit`, Slopes `.slopes`/KMZ (größtes Formatrisiko: Slopes-Format nur rekonstruiert). Ablauf: Dateien nach `poc/sample_data/real/` → `npm run echtdaten` → aktualisiert `docs/STATUS.md` automatisch.
2. **Manueller Klick-Test** Resolve-Workflow-Integration-Panel + OGraf-Inspector: `docs/HOST_CHECKLIST.md` (nur Windows-Rechner mit Resolve Studio).
3. Physisches USB-Abziehen / exFAT-SSD (Bibliothek), „Für anderen Rechner vorbereiten“ auf echter SSD, **Öffnen derselben Bibliothek auf macOS**.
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
- Bridge `127.0.0.1:47831`, Header `x-alpenstudio-token` (Token in den App-Settings), `x-alpenstudio-client` zeigt Plugins in `/api/status`.
- Resolve-Scripting: `InsertFusionTitleIntoTimeline` macht einen Ripple-Insert über alle Spuren → erst Titel einfügen, dann Clips per `AppendToTimeline` mit `trackIndex`/`recordFrame`. Offene modale Resolve-Dialoge blockieren die API still. Kein API-Weg, OGraf-Titel einzufügen.
- AE: `AfterFX.exe -r` schickt Skripte an die laufende Instanz; CEP-Remote-Debugging nur mit `.debug`-Datei (nicht im signierten Build). Mit `Pref_SCRIPTING_FILE_NETWORK_SECURITY=0` blockiert `app.project.save`.
- ZXPSignCmd 4.1.103 stürzt mit `-tsa` ab → ohne Zeitstempel signiert (Zertifikat bis 2036).
- Git Bash unter Windows schreibt `/S` zu `S:/` um → Installer aus PowerShell starten.
