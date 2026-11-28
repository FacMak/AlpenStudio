# PoC 7 – Import-Center, Duplikaterkennung & lineare Montage – FINDINGS

**Stand:** 2026-11-25 · **Gesamt: TEILWEISE** (korr. 28.11.; synthetisch + 1 reale HERO10-Datei); reale HERO13/X6-Karten ausstehend. *(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und leicht gekürzt.)*

## 1. System, Tools, Testdaten
- Win 11 Pro 10.0.26340, Ryzen 9 5900X, RTX 3060 12 GB (610.88), Node 24.21, FFmpeg/ffprobe 9.0.2.
- Engine (nur importiert): `packages/engine/src/library`, `telemetry/mp4.ts`, `gpmf/klv.ts`.
- Real (nur gelesen): `D:\x Ski bearbeitung\GX010257.MP4` (HERO10 4K119.88 HEVC) → 3-s-Ausschnitt auf simulierter Karte; `clip4k.MP4`.
- Simulierte Karten: `gopro_A` (GH-Kapitel + LRV/THM, Legacy GOPR/GP01, Foto, echter 4K120-Ausschnitt, Multi-Cam-Clip, Schwarz-Clip, Junk), `gopro_B` (Zwilling mit gleichem Namen/Start/Dauer/Auflösung aber anderem Inhalt; Remux gleicher Essenz **und gleicher Bytegröße**; Kapitel-Lücke), `insta360_x6` (.insv/.lrv + 2:1-Export), `misc_folder` (FIT, kaputtes FIT, .slopes, KMZ, GPX, WAV, SVG, TTF, Template, Junk, umbenannte Bytekopie).
- Sync-Clips: Blitz + 1-kHz-Beep alle 1,001 s, Framezähler eingebrannt.

## 2. Ergebnisse
**Scanner:** GoPro-Kapitel → 1 Aufnahme (modern + legacy); LRV/THM als `low_res`/`thumbnail`; Kapitel-Lücke gewarnt; Insta360 gruppiert; 2:1 → `equirect_2to1`; FIT per Signatur, Slopes/KMZ per ZIP-Magic, GPX-Hersteller per `creator`; 120–460 ms pro Karte. **GPMF-Light-Read** (moov + erste gpmd-Samples) 12–19 ms auch bei 2,2 GB: Modell, Firmware, Seriennummer-Hash, GPSU-UTC.

**Duplikaterkennung** (5 Läufe, 28 Items): Multi-Cam-Zwilling → neu ✔; Schwarz-Clip gleicher Größe/Essenz → nur Hinweis `same_essence` ✔; gleicher Kopf/Ende, Mitte anders → kein Duplikat ✔; umbenannte Bytekopie → Duplikat ✔; Karte erneut eingesteckt → 6/6 ✔. **0 falsch-positive, 0 falsch-negative.** Nur volle SHA-256-Gleichheit ist ein Duplikat.

**Hash-Durchsatz (MB/s, Datei 2,26 GB):** SHA-256 node:crypto 1951 · BLAKE3 nativ 2468 · BLAKE3 WASM 548. Kaltes Lesen D: 373 MB/s → Hashing nie Engpass. `blake3@3.0.0` nicht installierbar. → **SHA-256 behalten.**

**Copy-first-Import:** Byte-Fortschritt; simulierter Absturz → Recovery rollt zurück, `resumeImport` setzt fort; Abbruch → Karte nicht formatierbar bis Resume. **„Karte kann formatiert werden“** nur wenn Batch `done`, jede Quelle unverändert, SHA-256 in Bibliothek vorhanden **und** Bibliothekskopie erneut gleich hasht; Gegentests blockieren korrekt.

**Montage** (In/Out absichtlich nicht frame-aligned, Mute, Wiederverwendung, Umsortierung):

| Sequenz | Strategie | Frames ist/soll | max. Blitz↔Beep | Render |
|---|---|---|---|---|
| mixed 1080p59.94 (6 Segmente) | filter / NVENC h264 | 1045/1045 | 0.66 ms | 5.2 s |
| mixed 1080p59.94 | segments | 1045/1045 | 0.83 ms | 11.2 s |
| mixed 360p29.97 | filter / x264 | 273/273 | 0.97 ms | 0.6 s |
| **real 4K119.88 HEVC** + Sync-Clips | filter / NVENC hevc | 1332/1332 | 0.99 ms | 19.6 s |

Originale 11/11 SHA-256-identisch und read-only. 4K120-Export ≈ 0,57× Echtzeit (Engpass CPU-Scale/Pad).

## 3. GoPro Cloud (Recherche, ohne Zugangsdaten)
- GoPro Cloud/Quik: **keine öffentliche API**; Download über Web-Mediathek/Quik-App. Inoffizielle Clients ToS-riskant → nicht empfohlen.
- **Open GoPro** (MIT, HERO9+ inkl. HERO13): Medienliste/Download per HTTP über Kamera-WLAN, USB oder COHN; BLE kann keine Medien laden.
- Empfehlung: 1) SD-Karte/USB, 2) Open-GoPro-HTTP als zweite Quelle (gleicher Scanner/Dedupe), 3) Cloud nur via Browser-Download in überwachten Ordner.

## 4. Risiken
- Engine `importFile`: kein `onProgress`/`AbortSignal`, immer neues Asset, keine Probe-Metadaten → API erweitern.
- `sequence_item.in_ms/out_ms` STRICT INTEGER → runden (1 ms < ½ Frame bis 480 fps).
- GoPro `creation_time` = Lokalzeit; GPSU ohne Fix weicht ab; ffmpeg-Ausschnitt verliert udta/CASN.
- `tmcd`-Spur nicht stream-kopierbar → beim Schneiden auslassen.
- `.insv` nur synthetisch.
- Filter-Strategie öffnet alle Segmente gleichzeitig (VRAM-Risiko) → lange Sequenzen per `segments`.
- Gemischte fps per `fps`-Filter (Drop/Dup).

## 5. Abnahmekriterien
| Kriterium | Status |
|---|---|
| 0 falsch-positive Duplikate bei zeitgleichen Kameras | **TEILWEISE** (korr. 28.11.: nur synthetische Multi-Cam-Zwillinge; echte zeitgleiche Kameras fehlen) |
| Lineare Sequenz bild- und tonsynchron | **BESTANDEN** (≤ 1 ms, Frames exakt, inkl. echtem 4K120) |
| Quelldateien unverändert | **BESTANDEN** |
| Copy-first, Fortschritt, Resume, formatierbar erst nach Verifikation | **TEILWEISE** (korr. 28.11.: Copy-first + Verifikation echt mit 2,26-GB-HERO10-Clip; Resume/Abbruch nur synthetisch) |
| GoPro-Cloud-Vergleich | **TEILWEISE** (nur Recherche) |
| Reale Karten HERO13 / X6 / Fenix 8 | **AUSSTEHEND** |

## 6. Architekturempfehlung
1. Import als Engine-Modul: `scan → plan(Journal) → dedupe → copy+verify → attach → verifyCard`.
2. Dedupe: Größe → Teil-Hash (2 MiB) → voller SHA-256 (= Import-Hash); Essenz-Hash nur Hinweis.
3. Montage: rationale fps, In/Out auf Quellframes snappen; `segments` als Standard für Export, `filter` für kurze Sequenzen/Vorschau; Scale/Pad später auf GPU.
4. `importFile` um `{assetId?, role?, onProgress?, signal?}` erweitern; Seriennummern nur als Hash.

## 7. Benötigte reale Dateien
HERO13-Karte (Kapitel > 4 GB, LRV/THM, GPS-Fix); zweite zeitgleiche Kamera; X6-Karte (.insv/.lrv + 2:1-Export); Fenix-8 per USB; Slopes-Exporte; ein GoPro-Cloud-Download.

## 8. Module
`src/{ffmpeg,detect,gopro_meta,scanner,dedupe,importer,sequence,montage,avsync,synth}.ts` · `scripts/{make_card,scan_cli,run_import_poc,run_montage_poc,bench_hash,paths}.ts` · `test/{detect,sequence,dedupe,import,montage}.test.ts` (18/18 grün) · `results/*.json`.

## Status-Korrektur 28.11.2026 (Haupt-Agent, Folgeauftrag Punkt 1)
Regel CLAUDE.md §1.1/5: Ein Kriterium ist nur **BESTANDEN**, wenn es mit realen Dateien/Hosts nachgewiesen ist. Rein synthetisch belegte Kriterien stehen auf **TEILWEISE**. Geänderte Zeilen sind mit „(korr. 28.11.)“ markiert; Nachweise siehe `docs/STATUS.md`.
