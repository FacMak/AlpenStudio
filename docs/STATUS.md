# AlpenStudio – Status-Matrix

Stand: 04.12.2026 · Build 0.1.0 · Bezug: `CLAUDE.md` §3.1, §3.2, §4 · neu: AlpenMesh Player (§11), macOS (§12)

**Spalten:** *umgesetzt* = ja / teilweise / nein · *getestet mit* = **echt** (reale Dateien bzw. echte Hosts/Hardware) / **synthetisch** (generierte Daten) / **nicht** · *Nachweis* = Test, Datei oder Befehl.
**Regel:** Keine Zeile steht auf „echt“ ohne konkreten Nachweis (CLAUDE.md §1.1/5). Markierungen `⟨rt:…⟩` aktualisiert der Echtdaten-Befehl (`npm run echtdaten`, siehe unten) automatisch auf „echt ✓ (Datum)“, sobald eine passende reale Datei die Prüfung besteht.

**Nachweis-Kürzel:**
- **T:** Datei unter `packages/engine/test/…` (`npm test`, aktuell 85 Tests, 80 grün, 5 ohne Testmedien übersprungen).
- **SM:** App-Startlauf `ALPENSTUDIO_SMOKE=<dir> [ALPENSTUDIO_SMOKE_FULL=1] [ALPENSTUDIO_SMOKE_UI=1] electron .` (Bericht `smoke-report.json`).
- **EV:** `docs/evidence/…`.
- **RC:** `node scripts/real-clip-check.ts <Clip> <Ordner>` (echter HERO10-Clip `GX010257.MP4`).
- **FD:** `poc/<nr>/FINDINGS.md`.

## §3.1 Kernfunktionen

### 1 Import-Center
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Copy-first-Import mit SHA-256 + Verifikation, Originale schreibgeschützt | ja | echt (HERO10-Clip, 2,26 GB, 278 MB/s, Quelle unverändert) | RC; T `service/engine.test.ts` | – |
| Speicherkarten-/Ordner-Scan, GoPro-Kapitel, LRV/THM-Ausschluss | ja | synthetisch | T `engine.test.ts` (Scanner); FD 07 | echte HERO13-/X6-Karte |
| Duplikaterkennung (Größe → Teil-Hash → voller Hash), Multi-Cam nie Duplikat | ja | synthetisch | T `engine.test.ts` (Re-Import = 5 Duplikate); FD 07 | echte zeitgleiche Kameras |
| Audio, Grafiken/SVG, Schriften, Vorlagen, Kartendaten importieren | teilweise (Klassifizierung + Copy-first; keine eigene Weiterverarbeitung für Schriften/SVG) | nicht | `packages/engine/src/service/scan.ts` | Nutzung von Schriften/SVG in Widgets |
| „Karte kann formatiert werden“ erst nach verifiziertem Batch | ja | synthetisch | UI Import-Center; FD 07 | – |
| GoPro-Cloud-Zugriff | nein (keine öffentliche API; Hinweis auf Browser-Download → Import) | nicht | FD 07 §3 | Open-GoPro-HTTP als zweite Quelle |

### 2 Medienpool
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Chronologische Übersicht nach Datum/Uhrzeit, Zeitleiste mit Spuren je Kamera | ja | synthetisch | SM UI-Rundgang (`view-2.png`) | – |
| Manuelle Metadatenkorrektur (Overrides, Original unverändert) | ja | synthetisch | T `engine.test.ts` (`updateMediaOverrides`) | – |
| Offline-Kennzeichnung fehlender Originale | ja | nicht (nur Positivfall: verschobene Bibliothek online) | `engine.ts` `refreshOnline` | Test mit fehlender Datei |
| GPS-Zeit statt Kamerauhr, „gps_nofix“ markiert | ja | echt | RC (`timeSource: gps_nofix`) | – |

### 3 Skitage & Projekte
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Skitag anlegen, Medien des Tages automatisch zuordnen | ja | synthetisch | T `engine.test.ts`; SM | – |
| Projekte mit Kameras, Telemetrie, Runs, Karten, Widgets | ja | synthetisch | T `engine.test.ts`, `mcp.test.ts` | – |

### 4 Einfache Clip-Montage
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| In/Out, Reihenfolge, harte Schnitte, eine Spur | ja | synthetisch | T `engine.test.ts`; SM `montage+widgets` | – |
| Originalton übernehmen / stumm | ja | synthetisch | `render/montage.ts`; FD 07 (A/V ≤ 1 ms) | – |
| Format standardmäßig vom ersten Clip, manuell änderbar | ja | synthetisch | T `engine.test.ts` (`sequenceFormat`) | – |
| A/V-synchroner Export ohne Veränderung der Quellen | ja | echt im PoC (HERO10 4K119,88-Ausschnitt, 1332/1332 Frames, ≤ 1 ms); App synthetisch | FD 07; SM | echte Montage in der App mit 4K120 |
| Widgets in Montage einbrennen (zeitsynchron) | ja | synthetisch | SM (`montage+widgets`, Frame geprüft) | – |

### 5 Telemetrie & Sync
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| GoPro GPMF (GPS5, IMU, alle FourCCs verlustfrei) | ja | echt (HERO10, 25 272 KLVs, 0 Fehler, verlustfrei) ⟨rt:gpmf⟩ | FD 03; `npm run echtdaten -- "D:\x Ski bearbeitung"` | – |
| GoPro HERO13 GPS9 | ja | synthetisch ⟨rt:gpmf-gps9⟩ | T `telemetry/gpmf.test.ts` | echter HERO13-Clip |
| Garmin FIT inkl. Developer-Fields | ja | synthetisch ⟨rt:fit⟩ | T `telemetry/fit.test.ts`; FD 03 (Garmin-SDK-Abgleich) | echte Fenix-8-FIT |
| GPX (inkl. `<fix>none</fix>` → ungültig) | ja | echt (Telemetry-Overlay-Export, 1431 Punkte, 100 % ohne Fix erkannt) ⟨rt:gpx⟩ | FD 03; echtdaten-Lauf; T `telemetry/formats.test.ts` | – |
| KML/KMZ | ja | synthetisch ⟨rt:kml⟩ | T `telemetry/formats.test.ts` | echter Slopes-KMZ-Export |
| GeoJSON | ja | synthetisch ⟨rt:geojson⟩ | T `telemetry/formats.test.ts` | reale Datei |
| Slopes `.slopes` | ja (Format aus öffentlichem Wissen rekonstruiert) | synthetisch ⟨rt:slopes⟩ | T `telemetry/formats.test.ts` | **echte `.slopes`-Datei (größtes Formatrisiko)** |
| Erhalt unbekannter Rohfelder (verlustfrei, `.tlmy`) | ja | echt (GPMF/GPX bitgleich) | T `telemetry/store.test.ts`; echtdaten-Lauf (`lossless: true`) | – |
| „GoPro verwenden“ + Hinweis + Vergleichsauswahl bei Fallback | ja | echt (fehlender GPS-Fix des HERO10 erkannt) ⟨rt:fallback⟩ | T `telemetry/fallback.test.ts`, `engine.test.ts`; RC | echter Fallback GoPro → Garmin/Slopes |
| Lineare Driftkorrektur, Kreuzkorrelation, manuelle Anker | ja | synthetisch ⟨rt:sync⟩ | T `telemetry/sync.test.ts`; FD 03 (43–48 ms über 1,7 h) | parallele echte Aufnahmen eines Tages |
| Visueller Sync-Editor (Video + Telemetrie-Kurve, Feinjustage) | ja | synthetisch | SM UI-Rundgang (`view-4.png`) | – |
| Run-Erkennung (Slopes-Aktionen / Höhe+Speed) | ja | synthetisch | T `engine.test.ts` | – |

### 6 Widgets & lokale KI
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Widget-Modell, Presets, Designer, Vorschau = Render | ja | synthetisch | T `service/widgets.test.ts`; SM (`view-6.png`) | – |
| Zeitbasierte Animationen (FPS-unabhängig) | ja | synthetisch | T `widgets.test.ts` (30 vs 120 fps bitgleich) | – |
| 16:9 ↔ 9:16 | ja | synthetisch | T `widgets.test.ts` | – |
| Datenqualität sichtbar (interpoliert/Ersatzquelle/fehlend) | ja | synthetisch | T `widgets.test.ts`, `scripts_templates.test.ts` | – |
| Programmierbare Widgets in Sandbox (QuickJS-wasm) | ja | synthetisch (Sicherheitstests: Escape, Loop, Speicher, ungültige Ops); in der installierten App geprüft (Sandbox lädt, 8 Zeichenbefehle) | T `service/scripts_templates.test.ts`; SM (`scriptSandbox`) | – |
| Import Telemetry-Overlay-/AE-Vorlagen | ja (Vorschlag + Fidelity-Bericht, nicht pixelgleich) | echt (reale `.aep` und `.toptrn`) | T `scripts_templates.test.ts` (reale Dateien) | weitere Vorlagen |
| Lokale KI Text-/Bild→Widget (Ollama, nur 127.0.0.1) | ja | echt im PoC (gemma4:12b, qwen3:4b); App-Pfad nicht automatisiert getestet | FD 08; `apps/desktop/src/main/ai.ts` | App-Test Text→Widget |
| KI pausiert beim Rendern, gibt VRAM frei | ja | echt im PoC (−8,4 GB VRAM); in der App nur Codepfad | FD 02, 08; `render.ts` (`pauseForRender`) | VRAM-Messung in der App |

### 7 3D-Skikarten & Wetter
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Saalbach Hinterglemm Leogang Fieberbrunn: Gelände, Pisten, Lifte | ja | echt (OSM/Terrarium/basemap.at); Run synthetisch | SM Kartenexport; EV `map-labels/` | echter Run |
| Salzburger Sportwelt (Flachau/Zauchensee) | ja | echt im PoC (OSM 446 Pisten, 84 Lifte); App nicht | FD 04 | App-Export Flachau |
| 5 Kartenstile | ja | echt (3 Stile per Export-Frame belegt), alle 5 per Test | T `service/maps.test.ts`; EV `map-labels/after-*.png` | – |
| Beschriftungen bei gedrehter Kamera lesbar | ja | echt | EV `map-labels/before-*.png` vs `after-*.png` | – |
| Kamerafahrten (Verfolgen, Keyframes) | ja | Verfolgen: App (echt Kartendaten); Keyframes: nur PoC | SM; FD 04 | Keyframe-Export in App |
| On-Demand-Abruf + Projekt-Snapshot (offline reproduzierbar) | ja | echt im PoC (360/360 Frames bitgleich offline); App nicht | FD 04; `apps/desktop/src/main/maps.ts` | Offline-Re-Render in der App |
| Fahrer-Marker, Run-Infokarte | ja | echt (Kartendaten) / synthetischer Run | SM Kartenexport-Frame | – |
| Wetter (Open-Meteo, „modelliert“ gekennzeichnet) | ja | echt (API-Abruf im Kartenexport) | SM; FD 04 | gemessene Wetterdaten |
| Video-Export / Alpha-Export | ja | Video: App; Alpha: nur PoC | SM; FD 04 | Alpha-Kartenexport in App |

### 8 360°-Bearbeitung (X6)
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| 2:1-Panorama-Import (Projektion erkannt) | ja | synthetisch ⟨rt:x6⟩ | `probe.ts`; FD 06 | echter X6-Export |
| Virtuelle Kamera mit Keyframes, nahtlos über ±180° | ja | synthetisch | T `x360/core.test.ts`; FD 06 | echter X6-Export |
| Lokales Objekttracking inkl. Naht/Verdeckung, Korrektur | ja | synthetisch | T `x360/core.test.ts`; FD 06 | echte Stitching-Naht, Skalenwechsel |
| Export 16:9 / 9:16 (v360) | ja | nicht in der App (nur PoC) | `x360/service.ts` | App-Export-Test |
| Flache + 360°-perspektivische Overlays | teilweise (flache Overlays; perspektivische nicht) | nicht | – | perspektivische Overlays |

### 9 Rendering & Plugins
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Proxy-Vorschau (1080p all-intra, NVENC) | ja | echt im PoC (4K120 HEVC); App synthetisch | FD 02; SM | Proxy echter 4K120-Clip in App |
| Finalexport in Quellqualität (HEVC NVENC) | ja | synthetisch in App; Decoder/Encoder echt im PoC | SM; FD 02 | 4K120-Montage-Export in App |
| Alpha: PNG-Sequenz, ProRes 4444; DNxHR ohne Alpha | ja | echt (Erkennung in AE + Resolve) | EV `host/ae-e2e-report.json`, `host/resolve-e2e-report.json` | – |
| AE-Panel: Overlay rendern + importieren | ja | **echt** (AE 26.5 + echte App) | `node scripts/ae-e2e.mjs`; EV `host/ae-e2e-report.json`, `host/ae-panel.png` | – |
| AE: „In AlpenStudio bearbeiten“ + Rückgabe | ja | **echt** (Footage ersetzt, Host-Transform bleibt) | EV `host/ae-e2e-report.json` | – |
| AE-Panel signiert (ZXP), ohne PlayerDebugMode | ja | **echt** | EV `host/ae-signed-zxp.json`; `plugins/sign-zxp.ps1` | Zeitstempel (ZXPSignCmd-Absturz mit TSA) |
| Resolve Studio: Overlay-Import mit Alpha, Timeline, Rendern | ja | **echt** (Resolve Studio 21.1.1) | `scripts/resolve-e2e.py`; EV `host/resolve-e2e-report.json`, `host/resolve-render-frame.png` | – |
| Resolve: AlpenStudio-Titel (Fusion, Telemetrie eingebettet) platzieren + rendern | ja | **echt** | dito | – |
| Resolve: Workflow-Integration-Panel | ja | nicht automatisierbar (UI-Start) | `plugins/resolve/com.alpenstudio.workflow`; Checkliste `docs/HOST_CHECKLIST.md` | manueller Klick-Test |
| Resolve: OGraf-Titel | ja | nur PoC (Rendern ok, Parameter per API nicht steuerbar) | FD 05 | Inspector-Test manuell |
| Premiere Dynamic Link | nein | nicht | – | – |
| Windows-Installer (NSIS, per Benutzer) + installierte App | ja | echt (Neuinstallation 28.11.: Import, Montage+Widgets, Alpha, 3D-Karte, Skript-Sandbox, Bridge, MCP-stdio) | `npm run dist`; SM gegen `%LOCALAPPDATA%\Programs\AlpenStudio\AlpenStudio.exe`; `scripts/mcp-stdio-check.mjs` | Code-Signatur (SmartScreen) |

### 10 MCP-Schnittstelle
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Lesende Ressourcen/Tools (13 Tools, 3 Ressourcen) | ja | synthetisch (Testbibliothek, echtes Protokoll) | T `service/mcp.test.ts`; `node scripts/mcp-stdio-check.mjs` | – |
| Steuernde Tools (11) mit Schema-Validierung | ja | synthetisch | T `mcp.test.ts` | – |
| Bestätigungsstufe für Render, Schreibsperre, Audit, Token, Origin-Schutz | ja | synthetisch | T `mcp.test.ts` | – |
| stdio-Launcher der installierten App | ja | echt (gepackte App, SDK-Client) | `scripts/mcp-stdio-check.mjs` | – |
| In Einstellungen deaktivierbar | ja | nicht automatisiert | Settings-UI; `bridge/http.ts` (403) | Test „MCP aus“ |

## §3.2 Portable Bibliothek & Rechnerwechsel
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Stabile IDs, bibliotheksrelative Referenzen | ja | synthetisch | T `library/*.test.ts` | – |
| Laufwerksbuchstabenwechsel relink-frei | ja | echt (`subst`-Laufwerk, anderes physisches Laufwerk) | FD 01; T `engine.test.ts` (verschobene Kopie) | echte USB-SSD |
| Locking + Recovery nach unsauberem Trennen | ja | synthetisch (150 harte Prozess-Kills) | FD 01; T `library/recovery.test.ts`, `lock.test.ts` | **physisches USB-Abziehen, exFAT** |
| Lokale Caches pro Rechner, getrennt von der Bibliothek | ja | echt (Windows) | T `library/cache.test.ts`; FD 01 | macOS |
| „Für anderen Rechner vorbereiten“ | ja | synthetisch | T `library/prepare.test.ts`, `engine.test.ts` | auf echter SSD |
| Windows ↔ macOS | teilweise (Mac-Version gebaut, siehe §12; Bibliotheksformat plattformneutral) | nicht | T `library/relpath.test.ts` | **dieselbe Bibliothek am Mac öffnen** |

## §4 Abnahmekriterien Phase 0
| PoC | Kriterium | Status | Nachweis |
|---|---|---|---|
| 1 | 5 unsaubere Trennungen ohne Korruption | TEILWEISE (150 Kills, kein physisches Abziehen) | FD 01 |
| 1 | Relink-freies Öffnen bei geändertem Laufwerksbuchstaben | BESTANDEN | FD 01 |
| 1 | Caches beim Vorbereiten getrennt | BESTANDEN | FD 01 |
| 2 | Reproduzierbare Frame-Zeiten/VRAM | BESTANDEN | FD 02 |
| 2 | Proxy-Vorschau flüssig | TEILWEISE | FD 02 |
| 2 | Alpha-Export in AE/Resolve mit Transparenz erkannt | **BESTANDEN** (korr. 28.11.) | EV `host/` |
| 3 | Alle Quellformate verlustfrei normalisierbar | TEILWEISE (GPMF/GPX echt; FIT/Slopes/KML/GeoJSON/GPS9 synthetisch) | FD 03; echtdaten |
| 3 | Fallback löst Hinweis + Vergleich aus | BESTANDEN | FD 03 |
| 3 | Driftkorrektur reproduzierbar | TEILWEISE (synthetisch) | FD 03 |
| 4 | 3D-Run-Animation mit Gelände, Pisten/Liften, Infokarte als Video + Alpha | BESTANDEN (echte Kartendaten, synthetischer Run) | FD 04; SM |
| 4 | Lizenzen dokumentiert | TEILWEISE (Terms nicht online gegengeprüft) | FD 04 |
| 5 | Beide Hosts laden Plugin stabil, rendern Frames aus der Engine | TEILWEISE (AE vollständig echt; Resolve per Scripting echt, WI-Panel-Start manuell) | FD 05; EV `host/` |
| 5 | Editiergrad dokumentiert | BESTANDEN | FD 05; `docs/DECISIONS_SUMMARY.md` |
| 6 | Sphärische Transformation ohne Naht-Riss | TEILWEISE (korr. 28.11., synthetisch) | FD 06 |
| 6 | Tracker hält Ziel über Naht, manuelle Korrektur | TEILWEISE (korr. 28.11., synthetisch) | FD 06 |
| 7 | 0 falsch-positive Duplikate bei zeitgleichen Kameras | TEILWEISE (korr. 28.11., synthetisch) | FD 07 |
| 7 | Lineare Sequenz bild- und tonsynchron, Quellen unverändert | BESTANDEN (echter HERO10-Ausschnitt) | FD 07 |
| 8 | Widgets skalieren 16:9 ↔ 9:16 | TEILWEISE (korr. 28.11., synthetische Telemetrie) | FD 08 |
| 8 | Lokale KI offline im VRAM-Budget, pausiert bei Render | BESTANDEN (PoC, echtes Modell/GPU) | FD 08, 02 |
| 8 | MCP-Client liest Status, legt Widget validiert an/ändert es | BESTANDEN | FD 08; T `mcp.test.ts` |

## Klick-Checkliste Hosts
Was sich nicht automatisieren ließ: [`docs/HOST_CHECKLIST.md`](HOST_CHECKLIST.md).

## Echtdaten-Lauf
Dateien (HERO13-Clips, X6-2:1-Export, Fenix-8-`.fit`, Slopes `.slopes`/KMZ/GPX) nach `poc/sample_data/real/` legen (beliebige Unterordner, wird nicht committet) und ausführen:

```powershell
cd F:\AlpenStudio
npm run echtdaten
```

Prüft jede Datei mit Parser, verlustfreiem Round-Trip und Qualitäts-/GPS-Fix-Analyse, rendert für X6-Exporte eine Ansicht genau auf der ±180°-Naht, gruppiert nach Tag und führt Fallback („GoPro verwenden“) sowie Sync/Drift aus. Ergebnis: `docs/evidence/echtdaten/latest.json`, die Tabelle unten und die `⟨rt:…⟩`-Zellen oben werden automatisch aktualisiert.

<!-- ECHTDATEN:START (automatisch von npm run echtdaten, 2026-11-28T18:17:10.979Z) -->

| Datei | Typ | Gerät/Format | Ergebnis | Details |
|---|---|---|---|---|
| GX010257.MP4 | gpmf | GoPro HERO10 Black H21.01.01.50.00 | OK | 210923 Samples, GPS ungültig 100 %, verlustfrei |
| GX010257_1_GPS5.gpx | gpx | HERO10 Black | OK | 4293 Samples, GPS ungültig 100 %, verlustfrei |

| Tag (UTC) | Quellen | Fallback | Sync/Drift |
|---|---|---|---|
| 2024-02-04 | 2 | 1 Hinweis(e) | GX010257_1_GPS5.gpx: – |

Vollständiger Bericht: `docs/evidence/echtdaten/latest.json`
<!-- ECHTDATEN:END -->

## §11 AlpenMesh Player (Skihelm-MP3-Player, seit 04.12.2026 Teil von AlpenStudio)
Code: `apps/alpenmesh/` (Firmware + Go-USB-Programm, eigener Stand in `apps/alpenmesh/docs/STATUS.md`), Einbindung `apps/desktop/src/main/alpenmesh.ts`, Ansicht `views/AlpenMesh.tsx`. Entscheidung: `ARCHITECTURE_DECISIONS.md` ADR-17.
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Bereich „AlpenMesh Player“ im AlpenStudio-Fenster (kein Browserfenster), auch ohne Bibliothek | ja | synthetisch (Linux, Geräte-Simulator) | SM `ALPENSTUDIO_SMOKE_ALPENMESH=1`; EV `alpenmesh/smoke-report-2026-12-04.json`, `alpenmesh/alpenmesh-in-alpenstudio.png` | am Mac und Windows-PC mit echtem Gerät |
| Verbindung, Wiedergabe, Musik hochladen/umwandeln, Klang, Einstellungen, Firmware-Update | ja (unverändertes Go-Programm 1.0.3) | synthetisch: 52 Protokoll- + 26 Ende-zu-Ende-Tests grün (04.12.); echt nur Windows 1.0.1 (studio.log) | `apps/alpenmesh/test/run_tests.sh` | im eingebetteten Bereich: Datei-Upload per Ziehen, Herunterladen (Speichern-Dialog) am echten Rechner klicken |
| Bereich bleibt beim Wechsel geladen (Uploads laufen weiter) | ja | synthetisch | SM (`keptAfterSwitch: true`) | – |
| Programm endet mit AlpenStudio (auch bei Absturz), kein Hängen beim Beenden | ja | synthetisch (Linux) | SM (Exit 0, studio.log „AlpenStudio beendet -> Ende“) | macOS/Windows |
| Playlist-Link (Spotify/Apple Music → eigene Musik → Gerät), App 1.1.0, kein Herunterladen von Diensten (DRM) | ja | synthetisch: Go-Tests + Ende-zu-Ende mit nachgebildetem Spotify-Server und Geräte-Simulator (05.12.) | `apps/alpenmesh/test/run_tests.sh`, `apps/alpenmesh/docs/STATUS.md` | echtes Spotify-Konto/Developer-App, echte Apple-Music-Seite, Mac-Mediathek, echtes Gerät |
| Eigene Musikquelle für fehlende Playlist-Lieder (Datei `musikquelle.*` des Nutzers, App 1.2.0) | ja | synthetisch: Go-Tests + Ende-zu-Ende (05.12.) | `apps/alpenmesh/docs/MUSIKQUELLE.md` | mit der echten Quelle/dem Server des Nutzers |
| Hinweis, wenn eigenständiges AlpenMesh Studio parallel läuft | ja | synthetisch (`BUSY`) | manueller Lauf 04.12. | – |
| Im Paket enthalten (Windows-Installer, Mac-App) | ja | Mac: nur Paketstruktur unter Linux (`electron-builder --mac dir`, Mach-O arm64 in `Resources/alpenmesh/`) | `npm run dist` / `npm run dist:mac` | Installer neu bauen und starten |

## §12 macOS (Apple Silicon, MacBook M5 Pro) – vorgezogen auf Wunsch des Nutzers (ADR-18)
| Funktion | umgesetzt | getestet mit | Nachweis | offen |
|---|---|---|---|---|
| Mac-Paket `npm run dist:mac` (DMG + ZIP, arm64, ad-hoc signiert) | ja | GitHub-Mac (macos-15, 04.12.2026): Typprüfung, `npm test` 80/0/5 übersprungen, DMG gebaut, `codesign --verify` gültig, AlpenMesh-Programm arm64 enthalten; nicht am Gerät des Nutzers | `.github/workflows/mac-app.yml` → Vorabversion `mac-latest` | **am MacBook installieren und starten** |
| VideoToolbox-Encoder im Homebrew-ffmpeg vorhanden (h264/hevc/prores_videotoolbox) | – | GitHub-Mac (Encoder-Liste) | Protokoll `mac-app.yml` | Kodieren am echten Mac |
| VideoToolbox für Montage/Reframe/Proxy (+ Hardware-Decode für Proxys), Rückfall auf Software | ja | Argumente: T `render/encoders.test.ts`; Rückfall: SM (NVENC ohne GPU → Software, Montage + Proxy erzeugt) | T; EV `alpenmesh/smoke-report-2026-12-04.json` (`jobs`) | Qualität/Tempo VideoToolbox am Mac messen (4K120 HEVC) |
| ffmpeg/ffprobe/Ollama aus Homebrew gefunden, auch beim Start aus dem Finder | ja | nicht | `main.ts` (PATH-Ergänzung) | am Mac |
| App-Menü (Kopieren/Einfügen, Beenden) | ja | nicht | `main.ts` `appMenu()` | am Mac |
| MCP-Starter `alpenstudio-mcp.sh` | ja | nicht | `build/alpenstudio-mcp.sh` | `claude mcp add` am Mac |
| Plugin-Installer `plugins/install.sh` (AE-CEP, Resolve-WI + OGraf) | ja | Probelauf mit Ersatz-`defaults` (Linux) | – | mit AE/Resolve am Mac |
| Lokale Caches unter `~/Library/Caches/AlpenStudio` | ja (schon vorher) | nicht am Mac | `library/cache.ts` | – |
