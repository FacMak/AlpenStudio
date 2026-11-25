# PoC 3 – Telemetrie-Engine, Fallback & Drift-Sync – FINDINGS

**Stand:** 25.11.2026 · **Ordner:** `poc/03_telemetry/` · **Gesamtstatus: TEILWEISE** (Kernmechanismen funktionieren und sind getestet; mehrere Quellformate nur synthetisch, keine echten parallelen Aufnahmen).

*(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und leicht gekürzt.)*

## 1. System- & Tool-Stand
| Komponente | Details |
|---|---|
| OS | Windows 11 Pro 10.0.26340 |
| Runtime | Node v24.21.0, TypeScript via nativem Type-Stripping (`.ts`-Importe, nur erasable syntax) |
| Typecheck | TypeScript 5.9.3, fehlerfrei |
| Tests | `node:test`, **20/20 bestanden** (ca. 1,4 s) |
| Runtime-Abhängigkeiten | **keine** (nur `node:fs`, `node:zlib` inkl. zstd, `node:crypto`) |
| devDependencies (Gegenprüfung) | `gopro-telemetry` 1.2.11 (ISC), `gpmf-extract` 0.3.3 (ISC), `@garmin/fitsdk` 21.222.0 (**Garmin FIT Protocol License – nicht ausliefern**) |

Befehle: `npm test` · `npm run typecheck` · `npm run synth` · `npm run real` · `npm run crosscheck`.

## 2. Getestete Dateien
**Real (nur gelesen):** `D:\x Ski bearbeitung\GX010257.MP4` (2,26 GB, HEVC 4K 119,88 fps, 181,5 s, gpmd 182 Samples / 1,63 MB) · `GX010257_1_GPS5.gpx` (Telemetry Overlay, 1431 trkpt) · `D:\gopro_import_bench\perf\gps.mp4` (künstlich wirkend).

**Synthetisch** (`scripts/generate_synthetic.ts` → `poc/sample_data/03_telemetry/`): deterministischer Skitag Saalbach (6 Lifte + 6 Abfahrten, 1,71 h) und Flachau (5 + 5). Fenix-8-ähnliche FIT (inkl. Developer-Fields, unbekanntes Feld #107, `split`-Messages, Laps, Session), Variante mit +3,4 s / 40 ppm Drift, Variante mit Compressed-Timestamps; `.slopes` (Pipe/Komma-Varianten, Metadata.xml mit Lift/Run-Actions, GPS.csv, RawGPS.csv); GPX 1.1 mit Garmin TPX v2; KML/KMZ (gx:Track + LineString/TimeSpan); GeoJSON; HERO13-artiges GPMF mit GPS9 und 35 s ohne Fix plus unbekannte Streams.

## 3. Ergebnisse
### 3.1 Einheitliches Modell (`src/model.ts`)
`TelemetrySource` (kind gopro|garmin|slopes|gpx|kml|geojson, device, file.relPath, clock, streams, events, raw, parser, meta). `clock.kind`: utc · gps-derived · device-relative · local-unknown-tz (+ Unsicherheit, SyncModel). Streams spaltenorientiert: `t` Float64Array ms UTC, `values` Float64Array, `quality` Uint8Array (0 measured, 1 interpolated, 2 estimated, 3 fallback, 4 invalid), optional `origin`. Kanonische Keys (`position`, `speed`, `heart_rate`, …) oder `native.<x>`/`dev.<x>`. `RawRecord` nimmt alles nicht kanonisch Abgebildete auf.

### 3.2 Parser
**GPMF (eigene Implementierung):** KLV, DEVC/STRM, alle Typen inkl. `?`+TYPE, SCAL, SIUN/UNIT, ORIN, GPS5, GPS9, GPSF/GPSP/GPSU, ACCL, GYRO, GRAV, CORI, IORI, TMPC, STMP. Unbekanntes → `native.<FourCC>` bzw. Raw.
- **Reale Datei ist eine HERO10 Black** (Firmware H21.01.01.50.00), keine HERO13 → GPS5; GPS9 nur synthetisch getestet.
- 25 272 Blatt-KLVs, **0 fehlgeschlagen**. GPS5 1814 Samples @ 10,0 Hz; ACCL/GYRO 35 832 @ 197,4 Hz; CORI/IORI/GRAV 21 757 @ 119,88 Hz.
- Gegen gopro-telemetry: Lat/Lon-Differenz **0**. Parsen 181-s-Clip ca. 150 ms.

| Extraktionspfad | Dauer | Timing pro Sample |
|---|---|---|
| Eigene MP4-Sample-Table | ca. 8 ms | exakt |
| `ffmpeg -map 0:3 -c copy` | 654 ms | fehlt |
Beide byte-identisch → **eigene Sample-Table**.

**FIT (eigener Encoder + Decoder):** CRC, verkettete FIT, LE/BE, Developer-Fields, Compressed-Timestamp-Header, unbekannte Felder verlustfrei. Garmin SDK: 6159/6159 Records, 6/6 Laps, **Abweichung 0**. Garmin-JS-SDK kann keine Compressed-Timestamps (eigener Decoder schon).

**GPX / KML/KMZ / GeoJSON / Slopes:** vollständig mit Raw-Erhalt; Slopes-Parser schema-adaptiv (Trennzeichen, Header, Zeitformate, Synonyme). **Slopes-Format nur aus öffentlichem Wissen rekonstruiert, nicht verifiziert** (`meta.formatVerified=false`).

### 3.3 Fallback („GoPro verwenden“, `src/fallback.ts`)
`resolveMetric(sources, metric, ['gopro','garmin','slopes'], opts)` → zusammengeführter Stream mit `origin`/Qualität, Hinweise (no-fix | high-dop | gap | missing | not-covered | user-override) mit deutschem Text, Vergleichsdatensatz (Abdeckung, Bias/RMS/Max), Overrides pro Intervall.
- Synthetisch: 35-s-Lücke auf 0 ms getroffen; Speed-RMS GoPro–Garmin 0,23 m/s; Position im Mittel 2,2 m.
- **Real: der HERO10-Clip hat im ganzen Clip GPSF=0, DOP 99,99, Speed 0, Positionssprünge über km** → alle Samples `invalid`, 1 Hinweis „kein GPS-Fix“. **Die Telemetry-Overlay-GPX enthält genau diese unbrauchbaren Punkte.**

### 3.4 Drift-Sync (`src/sync.ts`)
Modell `t_ref − origin = a·(t_src − origin) + b`; grobe + feine Kreuzkorrelation, robuste Ausgleichsgerade über Fenster, manuelle Anker. `applySync` ist nicht-destruktiv.

| Szenario (Wahrheit +3400 ms / 40 ppm) | Ergebnis |
|---|---|
| Ganzer Tag, Geschwindigkeit | Drift 29,1 ppm, **max. Fehler 47,8 ms** |
| Ganzer Tag, Höhe | Drift 44,5 ppm, **max. Fehler 43,3 ms** |
| Ganzer Tag, nur Versatz | max. Fehler 143 ms |
| GoPro-Clip vs. driftende Garmin | −9,9 / +12,8 / +47,7 ms |
| 2 manuelle Anker | exakt |

Real: GPX vs. eigene Zeit Median +0,5 ms; erster Payload-GPSU ≈ 1 s veraltet (eigene Median-Zuordnung korrigiert das, gopro-telemetry nicht). `creation_time` ist Lokalzeit (UTC+1), Kamerauhr +29,8 s daneben → nie Referenz.

### 3.5 Speicherformat (`src/store.ts`, `.tlmy`)
Magic + JSON-Manifest + spaltenweise Sections (zstd), Raw als NDJSON. Bitgleichheit für alle Quellen verifiziert.

| Format | Größe | Schreiben | Lesen |
|---|---|---|---|
| **.tlmy zstd** | **2,04 MB** | 67 ms | 91 ms |
| .tlmy shuffle+zstd | 3,01 MB | 53 ms | 236 ms |
| JSON | 14,8 MB | 246 ms | 810 ms |
≈ 40 MB pro Stunde GoPro-Material.

## 4. Abnahmekriterien
| Kriterium | Status | Nachweis / Lücke |
|---|---|---|
| Alle Quellformate verlustfrei normalisierbar | **TEILWEISE** | GPMF real 0 Fehler; FIT vom Garmin SDK bestätigt (synthetisch); GPX real ok; Slopes/KML/GeoJSON/GPS9/echte Fenix-FIT nur synthetisch |
| Fallback löst Hinweis + Vergleichsdaten aus | **BESTANDEN** | synthetisch exakt; real fehlender Fix erkannt |
| Driftkorrektur reproduzierbar | **TEILWEISE** | deterministisch 43–48 ms über 1,7 h; echte parallele Aufnahmen fehlen |

## 5. Risiken & Lizenzen
1. Slopes-Format unverifiziert (größtes Formatrisiko).
2. Echte Fenix-8-FIT reicher (split/split_summary, HRV, …) – verlustfrei im Raw, aber noch nicht interpretiert.
3. GPS9/HERO13 nur synthetisch.
4. GoPro-GPS ohne Fix kann völlig falsch sein → GPSF/GPSP-Filter Pflicht (umgesetzt).
5. Kamerauhr ±30 s, Lokalzeit ohne TZ.
6. Sync mit 1-Hz-Quellen realistisch 40–150 ms; manuelle Anker bleiben Pflicht.
7. `@garmin/fitsdk` nicht ausliefern; gopro-telemetry nur als Orakel.

## 6. Architekturempfehlung
1. Eigene, abhängigkeitsfreie TypeScript-Parser (GPMF, FIT, GPX, KML, GeoJSON, Slopes).
2. GPMF über MP4-Sample-Table.
3. Float64-epoch-ms UTC; Sync-Modelle getrennt von Rohdaten im Projekt.
4. Fallback als reine Funktion; Overrides im Projekt.
5. Pro Quelle unveränderliche `telemetry/<sourceId>.tlmy`; SQLite nur Metadaten/Events/Sync/Overrides.
6. Später: intN-Spalten, Chunking, FIT-Profil erweitern, Slopes nach echter Datei schärfen.

## 7. Benötigte echte Dateien
1. Fenix-8-Original-`.fit` eines Skitags. 2. Slopes `.slopes` + KMZ + GPX derselben Aktivität. 3. Parallele Aufnahmen eines Tages (GoPro mit Fix + FIT + Slopes). 4. HERO13-Clip mit GPS9 (+ einer ohne Fix am Start). 5. Optional Telemetry-Overlay-Vorlage, Garmin-GPX/TCX.

## 8. Module
`src/model.ts` · `src/mp4.ts` · `src/gpmf/{klv,decode}.ts` · `src/fit/{profile,crc,encoder,decoder}.ts` · `src/parsers/{common,gpx,kml,geojson,slopes}.ts` · `src/util/{xml,zip}.ts` · `src/sync.ts` · `src/fallback.ts` · `src/store.ts` · `src/synth/{skiday,generators}.ts`.
