# AlpenStudio – Architekturentscheidungen (ADR)

Stand: 25.11.2026 · Grundlage: Phase-0-PoCs 1–8 (`poc/*/FINDINGS.md`) · Referenzsystem: Windows 11 Pro 26340, Ryzen 9 5900X, 32 GB RAM, RTX 3060 12 GB (Treiber 610.88), After Effects 26.5, Premiere Pro 26.5.2, DaVinci Resolve **Studio** 21.1.1.10.

Der Nutzer hat für den autonomen Durchlauf ausdrücklich beauftragt, die offenen Grundsatzentscheidungen selbstständig nach Best Practice zu treffen und hier zu dokumentieren (CLAUDE.md §1.1 Regel 1 → Entscheidung + Alternativen + Risiken). Jede Entscheidung ist mit dem PoC-Beleg verknüpft und bleibt revidierbar.

## Übersicht

| # | Entscheidung | Beleg | Status |
|---|---|---|---|
| ADR-01 | Sprache/Runtime: **TypeScript auf Node 24** (eine Sprache für Engine, UI, MCP, Plugins) | PoC 1, 3, 7, 8 | umgesetzt |
| ADR-02 | Desktop-Shell: **Electron 45** (Chromium 156 + Node 24), React-UI mit Vite | PoC 1, 4, 6 | umgesetzt |
| ADR-03 | Portable Bibliothek: Ordner `*.library` + `library.json` + **eine SQLite-DB** via `node:sqlite` | PoC 1 | umgesetzt |
| ADR-04 | SQLite-Modus: **DELETE-Journal + synchronous=FULL + EXCLUSIVE + STRICT** | PoC 1 | umgesetzt |
| ADR-05 | Caches/Proxys **lokal pro Rechner** außerhalb der Bibliothek | PoC 1, 2 | umgesetzt |
| ADR-06 | Telemetrie: **eigene, abhängigkeitsfreie Parser**, unveränderliche `.tlmy`-Spaltendateien pro Quelle | PoC 3 | umgesetzt |
| ADR-07 | Render-Pipeline: **FFmpeg als Subprozess** (NVDEC/NVENC), Overlays mit **@napi-rs/canvas** | PoC 2, 7, 8 | umgesetzt |
| ADR-08 | Alpha-Formate: **ProRes 4444 (prores_aw)** + PNG-Sequenz; DNxHR nur ohne Alpha; jeder Export wird verifiziert | PoC 2, 5 | umgesetzt |
| ADR-09 | Widgets: JSON-Modell v1, **eine Canvas-2D-Zeichenroutine** für Vorschau und Export, Zeit in Sekunden | PoC 8 | umgesetzt |
| ADR-10 | Lokale KI: **Ollama nur über 127.0.0.1**, strukturierte Ausgabe + Schema-Validierung, Pause beim Rendern | PoC 2, 8 | umgesetzt |
| ADR-11 | MCP: offizielles TS-SDK, **stdio + Streamable HTTP (Loopback, Token)**, Stufen read/write/render | PoC 8 | umgesetzt |
| ADR-12 | 3D-Karten: **MapLibre GL JS** + basemap.at/Terrarium/OSM, deterministischer Offscreen-Export, Projekt-Snapshot | PoC 4 | umgesetzt |
| ADR-13 | 360°: eigene Sphären-Mathematik, **WebGL2-Vorschau**, FFmpeg-v360-Export, eigener NCC+Kalman-Tracker | PoC 6 | umgesetzt |
| ADR-14 | Host-Integration: **gerendertes Overlay + Handoff/Replace** über lokale Bridge; AE = CEP-Panel, Resolve = Workflow Integration + OGraf | PoC 5 | umgesetzt (Teile manuell zu prüfen) |
| ADR-15 | Import: Copy-first mit SHA-256, Duplikat nur bei vollem Hash-Gleichstand | PoC 1, 7 | umgesetzt |
| ADR-16 | Paketierung: electron-builder **NSIS, per-User**, ohne Code-Signatur (Privatprojekt) | – | umgesetzt |

---

## ADR-01 TypeScript / Node 24
**Entscheidung:** Engine, UI, MCP-Server, Bridge und Host-Plugins in TypeScript bzw. JavaScript. Die Engine nutzt nur „erasable syntax“ und läuft ohne Build-Schritt per Type-Stripping in Node 24 (Tests). Für Electron bündelt esbuild.
**Alternativen:** Rust/Tauri (Rust 1.99 installiert): schnelle Binärdateien, aber zwei Sprachen (WebView-UI + Rust), WebView2 ohne einheitliche WebGL/Video-Pipeline. C#/.NET: Windows-zentriert, schlechter für macOS. Python: Paketierung schwer (PoC 6: Wheel-Risiko 3.14).
**Begründung:** Alle Performance-Messungen reichen: GPMF 181 s in 150 ms, SQLite 250k Inserts/s, Widget-Frame 2,8 ms; Schwerlast liegt in FFmpeg/GPU. Eine Sprache macht Sub-Agenten-Arbeit und Wartung einfacher.
**Risiko:** Node-Type-Stripping verbietet Enums/Parameter-Properties → per `erasableSyntaxOnly` erzwungen.

## ADR-02 Electron 45 + React
**Entscheidung:** Electron 45.5 (Chromium 156, Node 24.22), Renderer mit React 19 + Vite 8, Main-Prozess hält die einzige Engine-Instanz.
**Begründung:** `node:sqlite` und better-sqlite3 13 laufen ohne Rebuild (PoC 1); WebGL2 auf der RTX 3060 via ANGLE/D3D11 (PoC 4, 6); HEVC-Hardware-Decode im `<video>`; Offscreen-Fenster für deterministischen Kartenexport (PoC 4); identischer Stack auf macOS (Apple Silicon) später.
**Alternativen:** Tauri (kein einheitlicher Chromium → WebGL/Video/Offscreen je OS anders), Qt (C++).
**Risiko:** App-Größe (~130 MB Installer) – für Desktop akzeptabel.

## ADR-03/04 Portable Bibliothek & SQLite
**Entscheidung:** `<Ort>/<Name>.library/` mit `library.json` (UUIDv7), `db/library.sqlite`, `originals/YYYY-MM-DD/` (schreibgeschützt), `projects/<id>/`, `derived/telemetry/*.tlmy`, `assets/`, `quarantine/`, `reports/`, `lock/`. Alle Referenzen relativ (POSIX). Journal **DELETE**, `synchronous=FULL`, `locking_mode=EXCLUSIVE`, Fremdschlüssel, STRICT-Tabellen, Schema-Migrationen über `user_version` (aktuell v2).
**Begründung PoC 1:** 150 harte Kills ohne Korruption/Verlust; Laufwerksbuchstabenwechsel relink-frei; WAL verliert bei Explorer-Kopien still ~4 % Daten und ist auf exFAT riskant.
**Locking:** Lock-Datei mit Hostname/PID/Heartbeat, Übernahme bei Stale-Lock, sonst read-only. Ein Schreiber pro Bibliothek: UI, MCP und Host-Plugins gehen über die Engine im App-Prozess; der stdio-MCP-Server leitet an die laufende App weiter.
**„Für anderen Rechner vorbereiten“:** Integritäts-/FK-Prüfung, Datei-Verifikation (Größe oder voller SHA-256), Backup, Konsolidierung auf eine DB-Datei, Bericht, Transfer-Prüfsumme, Lock-Freigabe.
**Offen:** physisches USB-Abziehen und exFAT-Test auf der echten SSD.

## ADR-05 Lokale Caches
Proxys, Thumbnails, Render-Temp liegen in `%LOCALAPPDATA%\AlpenStudio\cache\<libraryId>\`. „Vorbereiten“ blockiert Cache-artige Ordner in der Bibliothek. Render-Ausgaben standardmäßig in `Videos\AlpenStudio` (Einstellung).

## ADR-06 Telemetrie
Eigene Parser: GoPro GPMF (MP4-Sample-Table, GPS5/GPS9, IMU, alle FourCCs verlustfrei), Garmin FIT (inkl. Developer-Fields, Compressed Timestamps), GPX 1.1, KML/KMZ, GeoJSON, Slopes. Einheitliches Modell (UTC-ms, Qualitätsflags measured/interpolated/estimated/fallback/invalid). Speicherung als `.tlmy` (zstd-Spalten, bitgleich verifiziert); SQLite hält nur Metadaten, Sync-Modelle, Overrides, Hinweise.
Quellenpriorität „GoPro verwenden“ mit Fallback-Hinweis + Vergleichsdatensatz + Overrides pro Intervall. Drift-Sync: Kreuzkorrelation + robuste lineare Drift (Fehler 43–48 ms über 1,7 h synthetisch) + manuelle Anker/Video-Sync-Editor.
**Nachtrag 28.11.2026:** GPX-Punkte mit `<fix>none</fix>` werden jetzt als ungültig markiert (vorher als gemessen).
**Wichtige Realbefunde:** Der vorhandene Clip `GX010257.MP4` stammt von einer HERO10 und hat **keinen GPS-Fix** (GPSF=0, DOP 99,99) – AlpenStudio markiert diese Positionen als ungültig, während die mitgelieferte Telemetry-Overlay-GPX sie ungeprüft enthält. Kamerauhr/`creation_time` ist Lokalzeit ohne Zeitzone → nie Referenz.
**Lizenz:** Garmin-FIT-SDK nur als Test-Orakel, nicht ausgeliefert.

## ADR-07 Render-Pipeline
FFmpeg 9 (gyan full) als Subprozess. Decode NVDEC, Encode `hevc_nvenc` (p2 „Schnell“ / p6 „Qualität“, CQ 18–20); H.264 nur ≤ 4096 px; kein AV1-Encode auf Ampere. Montage: Trim per Input-Seeking, Konformierung auf Sequenzformat (Standard = erster Clip), Stille für stumme Clips, `concat` – A/V-Sync ≤ 1 ms (PoC 7). Widgets werden pro Frame zeitsynchron (Clip-Aufnahmezeit + Sync-Offset + Drift) als RGBA eingebrannt. Proxys: 1080p H.264 NVENC all-intra (Seek 123 ms statt 400–700 ms).
**Grenze:** Vollbild-RGBA-Overlay bei 4K ≈ 46 fps (PoC 2) – Regionen-Optimierung ist eine spätere Optimierung.

## ADR-08 Alpha
ProRes 4444 über `prores_aw` (84 fps @4K) bzw. PNG-Sequenz. DNxHR 444 kann kein Alpha (FFmpeg verwirft still) → nicht angeboten. Jeder Alpha-Export wird per ffprobe auf ein Alpha-Pixelformat geprüft. In AE (hasAlpha, straight) und Resolve Studio (Alpha „Straight“) verifiziert (PoC 5).

## ADR-09 Widgets
JSON-Modell v1 (`packages/engine/src/widgets/model.ts`): Typen speedometer/digital/graph/elevation/minimap/gforce/bar/clock/text/image/script; normierte Layouts mit Anker und optionalem 9:16-Layout; Keyframes in Sekunden; Datenqualität sichtbar (≈ interpoliert, ⇄ Ersatzquelle, — fehlend). Eine Zeichenroutine (Canvas 2D) für UI-Vorschau und Export → Vorschau = Render. Frame bei t=2 s bitgleich bei 30 und 120 fps (Test).
**Script-Widgets:** PoC 8 empfiehlt QuickJS-wasm + Display-Liste im Worker (node:vm ist unsicher). In v0.1 ist der Typ `script` im Modell vorgesehen, die Sandbox-Ausführung ist **noch nicht in die App integriert** (siehe „Offene Punkte“).
**Vorlagen-Import:** AEP/Telemetry-Overlay-Import ist im PoC 8 nachgewiesen (Parameter + Platzierung, nicht Optik) – in v0.1 noch nicht in der UI.

## ADR-10 Lokale KI
Ollama über `http://127.0.0.1:11434` (Client ignoriert `OLLAMA_HOST`, nur Loopback-URLs via `ALPENSTUDIO_OLLAMA_URL`). Strukturierte Ausgabe mit dem Widget-JSON-Schema, danach Validierung (Ollama erzwingt keine Zahlenbereiche). Render-Pause: laufende Generierung abbrechen, Modelle mit `keep_alive:0` entladen, `/api/ps` prüfen; Reload bei Bedarf (PoC 2/8: −8,4 GB VRAM in < 0,5 s).
**Sicherheitsbefund:** Auf diesem Rechner ist `OLLAMA_HOST=0.0.0.0:11434` gesetzt → der Ollama-Server ist im LAN erreichbar. Empfehlung an den Nutzer: auf `127.0.0.1:11434` setzen (nicht automatisch geändert).

## ADR-11 MCP
`@modelcontextprotocol/sdk` 1.32. Transport 1: Streamable HTTP, zustandslos, nur 127.0.0.1 (Host/Origin-Prüfung gegen DNS-Rebinding/CSRF, Token `x-alpenstudio-token`). Transport 2: stdio-Launcher `resources/alpenstudio-mcp.cmd`, der an die laufende App weiterleitet oder (ohne App) die Bibliothek selbst öffnet – nur lesend, außer `--allow-write`. 13 Lese-, 11 Schreib-Tools, 1 Render-Tool (`confirm=true` Pflicht); kein Tool kann Originalmedien ändern oder löschen; Schreibaktionen im Audit-Log; in den Einstellungen abschaltbar, Schreibzugriff standardmäßig aus. Port-Fallback 47831–47840 (aktiver Port in den Einstellungen).

## ADR-12 3D-Skikarten
MapLibre GL JS 6 mit Stil-Builder für 5 Stile (Topo hell/dunkel, Satellit, Schematisch hell/dunkel). Daten: basemap.at (CC BY 4.0), AWS Terrain Tiles (Terrarium), OSM-Pisten/Lifte via Overpass (ODbL; Mirrors + Retry), Wetter Open-Meteo (CC BY 4.0, als „modelliert“). Alle https-Anfragen aus Renderern laufen über einen Allow-List-Tile-Cache, der **im Projekt** liegt (`projects/<id>/maps/snapshot`) → reproduzierbares, offline-fähiges Re-Rendering. Export in verstecktem Offscreen-Fenster mit Determinismus-Profil (kein MSAA, 2× Supersampling, Warm-up, Settle-Schleife; PoC 4: 360/360 Frames bitgleich online/offline). Attribution wird eingebrannt.
**Nachtrag 28.11.2026:** Topo-Stile nutzen jetzt beschriftungsfreie Vektordaten (OpenFreeMap) plus eigene, immer aufrechte Label-Ebene (Nachweis `docs/evidence/map-labels/`).
**Risiken:** basemap.at nur Österreich; Lizenz-Terms noch nicht online gegengeprüft.

## ADR-13 360° / Insta360 X6
Import des 2:1-Exports aus Insta360 Studio (kein `.insv`-Rohformat). Gleiche Projektionskonvention in Shader, Tracker und FFmpeg v360 (`reset_rot=1`, absolute Kommandos). Vorschau WebGL2 (nahtlos über ±180°), Tracking mit eigenem NCC+Kalman-Tracker auf Analyseauflösung (synthetisch: 0,33° mittlerer Fehler, Wiederaufnahme nach Verdeckung, Korrektur-Keyframes), Follow-Cam One-Euro/Feder, Export 16:9 und 9:16.
**Offen:** reale X6-Stitching-Naht, Skalenwechsel des Ziels.

## ADR-14 Host-Integration
*Nachtrag 28.11.2026:* AE-Panel jetzt als selbstsigniertes ZXP ohne `PlayerDebugMode` (in AE 26.5 nachgewiesen). Resolve: zusätzlich ein AlpenStudio-**Fusion-Titel** (Text+-Vorlage mit eingebetteter Telemetrie, per Script/Effektbibliothek einfügbar, im Inspector editierbar) – in Resolve Studio 21.1 per Scripting eingefügt und gerendert. Beide Hosts end-to-end gegen die echte App getestet (`docs/evidence/host/`).

Ehrlicher Editiergrad (Regel 8): In AE/Resolve ist das Widget ein **gerenderter Overlay-Clip** (Transform/Timing/Effekte im Host editierbar), der Inhalt wird über „In AlpenStudio bearbeiten“ → Handoff → Re-Render → `replace`/`ReplaceClip` geändert. Zusätzlich Resolve-OGraf-Titel mit nativen Inspector-Parametern. AE-C++-Effekt und Premiere-Dynamic-Link nicht umgesetzt. CEP ist Legacy, aber in AE 26.5 funktionsfähig; unsigniert → `PlayerDebugMode=1` (HKCU).

## ADR-15 Import
Copy-first, Streaming-SHA-256 + Re-Hash der Kopie, Originale schreibgeschützt, Intent-Zeile für Crash-Recovery. Duplikat nur bei identischem SHA-256 (Größe → Teil-Hash → voller Hash); zeitgleiche Kameras sind nie Duplikate (PoC 7: 0 falsch-positiv). GoPro-Cloud: keine öffentliche API → Browser-Download in Ordner und importieren; Open-GoPro-HTTP als spätere zweite Quelle.

## ADR-16 Paketierung
electron-builder 26, NSIS, per-User-Installation (`%LOCALAPPDATA%\Programs\AlpenStudio`), Desktop-Verknüpfung, keine Code-Signatur (SmartScreen-Hinweis möglich). FFmpeg wird nicht mitgeliefert (GPL-Build, bereits per winget installiert; Pfad überschreibbar per `ALPENSTUDIO_FFMPEG`/`ALPENSTUDIO_FFPROBE`). Host-Plugins und MCP-Launcher liegen in `resources/`.

## ADR-17 AlpenMesh Studio als Bereich „AlpenMesh Player“ in AlpenStudio (04.12.2026, Auftrag des Nutzers)
Der Nutzer hat entschieden: AlpenMesh Studio (PC-Programm für den Skihelm-MP3-Player AlpenMesh Light 2) und AlpenStudio sind **eine App „AlpenStudio“**, nicht nur im Browser. Die Umsetzungsart sollte Claude Code wählen („wie am gescheitesten“).
- **Gewählt – mitgeliefertes USB-Programm:** Das bestehende, am Gerät bewährte Go-Programm (`apps/alpenmesh/app`, vorher Ordner `AlpenMesh Studio/`) wird in das AlpenStudio-Paket eingebaut (`resources/alpenmesh/`). AlpenStudio startet es beim ersten Öffnen des Bereichs unsichtbar (`AM_EMBEDDED=1`, kein Chrome-/Edge-Fenster), liest die lokale Adresse (127.0.0.1:47391, Zufallsschlüssel) und zeigt die Oberfläche im AlpenStudio-Fenster (Seitenleiste → Geräte → AlpenMesh Player, auch ohne geöffnete Bibliothek). Farben passen sich AlpenStudio an. Der Bereich bleibt nach dem ersten Öffnen geladen, damit Uploads/Firmware-Updates beim Bereichswechsel weiterlaufen. Das Programm endet, wenn AlpenStudio seine Eingabe schließt (auch bei Absturz); AlpenStudio stoppt es vor dem Beenden (`before-quit`), sonst blieb Electron beim Herunterfahren hängen.
- **Verworfen – Neuschreiben in TypeScript (Web Serial in Electron):** eine Codebasis, aber Protokoll-/Upload-/Firmware-Logik (52 Protokoll- und 26 Ende-zu-Ende-Tests, Windows-Verbindungsfehler 1.0.1 behoben) müsste neu entwickelt und am Gerät neu bewiesen werden. Bleibt möglich, falls Go später stört.
- **Sicherheit:** Die AlpenStudio-Fenster lassen weiterhin kein unverschlüsseltes http ins Netz; einzige Ausnahme ist exakt `http://127.0.0.1:47391` (vorher pauschal 403 über einen Protokoll-Handler, jetzt `webRequest`-Filter, damit Musikdateien ohne Umweg gestreamt werden). Die Go-API prüft weiterhin Host und Token.
- **Firmware/Protokoll unverändert** (2.0.2). App-Version AlpenMesh 1.0.3 (nur eingebetteter Modus + Farbschema). Das eigenständige AlpenMesh Studio (`app/build_all.sh`) lässt sich weiter bauen; läuft es gleichzeitig, meldet der Bereich das (Port belegt).
- **Kosten:** ~6–7 MB je Plattform; Bauen braucht Go (`brew install go`).

## ADR-18 macOS-Version (Apple Silicon) vorgezogen (04.12.2026, Auftrag des Nutzers)
Die Spezifikation sah macOS erst nach stabiler Windows-Version vor (§2.2); der Nutzer hat die Mac-Nutzung jetzt ausdrücklich beauftragt.
- **Paket:** `npm run dist:mac` → `AlpenStudio-<version>-mac-arm64.dmg` + `.zip` (electron-builder, arm64, macOS ≥ 13). Ad-hoc-signiert (`identity: "-"`, ohne Hardened Runtime) – keine Apple-Developer-ID, keine Beglaubigung (Privatprojekt). Muss **am Mac** gebaut werden (native Module `@napi-rs/canvas-darwin-arm64`, Signatur). Unter Linux nur Paketstruktur geprüft.
- **Encoder:** `hwEncoder` = VideoToolbox auf macOS, NVENC auf Windows, sonst Software. Montage/Reframe/Proxy versuchen Hardware und fallen bei Fehler einmal auf x264/x265 zurück (Meldung im Protokoll) – gilt auch für Windows (vorher: Job fehlgeschlagen). Proxys am Mac mit `-hwaccel videotoolbox`. Kartenvideo: NVENC wie bisher, sonst x264 (Renderer ist der Engpass; ein Fehlstart wäre ohne neues Rendern nicht wiederholbar).
- **Mac-Eigenheiten:** Homebrew-Pfade (`/opt/homebrew/bin`, `/usr/local/bin`) werden ergänzt, weil Finder-Apps kein Shell-`PATH` haben (sonst kein ffmpeg/Ollama). App-Menü (Bearbeiten → Kopieren/Einfügen, Beenden), MCP-Starter `alpenstudio-mcp.sh`, Plugin-Installer `plugins/install.sh` (CEP per `defaults`, Resolve-WI systemweit mit Passwortabfrage), Resolve-Titelordner ohne „Support“, Resolve-Plugin liest den Token aus `~/Library/Application Support`.
- **Nicht geprüft am Mac:** alles oben (VideoToolbox-Qualität/-Tempo, AE/Resolve am Mac, Bibliothek von Windows-SSD öffnen). Siehe `STATUS.md`.

---

## Offene Punkte / bewusst nicht im Scope v0.1
1. **Echte Dateien** fehlen für: HERO13 (GPS9), Insta360-X6-Export, Fenix-8-FIT, Slopes-Export, parallele Aufnahmen eines Tages, echte USB-SSD (exFAT). Alle Parser/Algorithmen sind darauf vorbereitet und mit synthetischen Daten getestet.
2. Script-Widget-Sandbox (QuickJS) und Vorlagen-Import (AEP/TO) aus PoC 8 noch nicht in die App übernommen.
3. Host-Plugins: Klick-Tests in der AE-Panel-UI und Start des Resolve-WI-Plugins sind manuell zu prüfen; OGraf-Parameter-Steuerung per API funktioniert nicht.
4. Offline-Proxy-Wiedergabe in Electron funktioniert; Vollbild-4K-Widget-Overlay ist CPU-gebunden (Regionen-Optimierung offen).
5. macOS-Portierung: seit 04.12.2026 umgesetzt (ADR-18), aber noch nicht auf dem Mac geprüft.
