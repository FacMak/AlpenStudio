# PoC 4 – 3D-Skikarten, Terrain & Lizenzcheck – FINDINGS

Stand 25.11.2026 · Windows 11 Pro 26340 · RTX 3060 12 GB · Node 24.21 · **Electron 45.5.0** (Chromium 156) · **MapLibre GL JS 6.19.0** · FFmpeg 9.0.2 · WebGL: ANGLE D3D11 auf der GPU. *(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und gekürzt.)*

## 1. Testdaten
- **OSM über Overpass** (je Gebiet eine Abfrage, ~37 s, gecacht):
  - Skicircus SHLF: 653 Pisten-Ways (easy 408, intermediate 195, advanced 21, expert 1, …), 86 Lifte (32 Gondel, 22 Sessel, 21 Schlepp, …).
  - Salzburger Sportwelt (Bbox 47.26–47.41 N, 13.20–13.52 E): 446 Pisten-Ways, 84 Lifte.
- **Synthetische Runs auf echter Pistengeometrie** (Höhe aus Terrarium z13, Qualitätsflag „synthetisch“, im Video als Badge): Saalbach „Westabfahrt“ 2001 m, 2089 → 1497 m; Sportwelt „Schiweg 8-er Highliner I“ 3385 m.
- **Wetter (Open-Meteo Archive)** 14.02.2026: Saalbach −2,8 °C, WMO 71 → nur als „modelliert“ angezeigt.

## 2. Datenquellen & Lizenzen (aus Wissen, Terms nicht online gegengeprüft)
| Zweck | URL-Template | Lizenz | Attribution | Snapshot |
|---|---|---|---|---|
| DEM | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | AWS Open Data | „Terrain Tiles (AWS/Mapzen)“ | ja |
| Satellit | `https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg` | CC BY 4.0 | „Orthofoto: basemap.at“ | ja |
| Topo hell | `…/basemap/bmaphidpi/normal/google3857/{z}/{y}/{x}.jpeg` | CC BY 4.0 | „Karte: basemap.at“ | ja |
| Topo dunkel | `…/basemap/bmapgrau/normal/google3857/{z}/{y}/{x}.png` invertiert | CC BY 4.0 | „Karte: basemap.at“ | ja |
| DEM-Upgrade AT | DGM Österreich 10 m (geoland) | CC BY 4.0 | geoland.at | ja (selbst kacheln) |
| **Nicht nutzen** | Esri World Imagery | Offline-Caching untersagt | – | **nein** |
| Pisten/Lifte | Overpass API | ODbL 1.0 | „© OpenStreetMap contributors“ | ja |
| Wetter | Open-Meteo Archive | CC BY 4.0 | „Weather data by Open-Meteo.com“ | ja |

## 3. Prototyp
Fünf Stile + Alpha-Modus; raster-dem-Terrain (Exaggeration 1,5), Pisten nach Schwierigkeit, Lifte gestrichelt, Route mit gefahrenem Teil, Fahrer-Marker; keine Symbol-Layer (Labels/Run-Karte via Canvas 2D). Follow- und Keyframe-Kamera als reine Funktionen von t. Export: Zustand setzen → `idle` → Canvas → RGBA per IPC → FFmpeg. Tiles über `protocol.handle('https')` in `TileCache` mit Host-Allow-List; Offline = nur Cache.

## 4. Messwerte (1920×1080 @ 30 fps, 360 Frames)
| Lauf | ms/Frame Ø | Frames > 100 ms | Gesamt |
|---|---|---|---|
| Follow Topo hell, kalt online, MSAA | 72 | 22 | 40,5 s |
| Keyframes Satellit, kalt online | 98 | 61 | 48,5 s |
| Follow Topo hell, Determinismus-Profil | 90 | 34 | 57,8 s + 12,3 s Warm-up |
| dasselbe **offline** | 82 | 6 | 54,0 s |
| Alpha-Overlay, Profil | 65 | 1 | 42,4 s |

Export ≈ 11–15 fps (0,4× Echtzeit).

**Determinismus:** Standard (MSAA) **nicht** deterministisch (MSAA-Resolve ANGLE/D3D11). **Profil** (`antialias:false`, `pixelRatio 2` + Herunterskalieren, Warm-up, Settle-Schleife bis zwei Captures gleich) → **bitidentisch**, online vs. offline 360/360.

**Snapshot:** 1469 Dateien, 77,2 MB, SHA-256-Prüfung 0,4 s.

**Alpha:** ProRes 4444 (`prores_aw`, `yuva444p12le`) und PNG-RGBA korrekt.

## 5. three.js-Vergleich (begründet)
MapLibre liefert Terrain-LOD, Draping, Hillshade, Style-Spec, PMTiles; Nachteile: Determinismus nur mit Profil, Pitch ≤ 85°. Eigener three.js-Renderer = Wochen Aufwand → nur als CustomLayer.

## 6. Risiken
1. Determinismus hängt am Profil → Regressionstest behalten.
2. Warm-up bei weiten Keyframe-Flügen teuer (154 s) → Prefetch anhand Kamerapfad.
3. basemap.at-Raster mit eingebrannten Labels; nur Österreich.
4. OSM-Pisten: Richtung/Aufteilung uneinheitlich.
5. Follow-Kamera ohne Sichtlinienprüfung.
6. Snapshot als Ordner mit vielen Kleindateien (exFAT) → später PMTiles.
7. Lizenz-Terms nicht online gegengeprüft.

## 7. Abnahmekriterien
| Kriterium | Status |
|---|---|
| Video einer 3D-Run-Animation mit Überhöhung, Pisten/Liften, Run-Infokarte | **BESTANDEN** |
| Alpha-Overlay ProRes 4444 + PNG | **BESTANDEN** technisch; Host-Import offen |
| Flüssig | **TEILWEISE** (Export 0,4× Echtzeit) |
| Lizenzen dokumentiert | **TEILWEISE** (Terms-Gegenprüfung offen) |
| Snapshot + Offline-Re-Render | **BESTANDEN** (360/360 bitidentisch) |
| Gleicher Frame = gleicher Hash | **BESTANDEN** mit Profil, **GESCHEITERT** ohne |
| Wetter als „modelliert“ | **BESTANDEN** |
| Echte Tracks | **TEILWEISE** |

## 8. Empfehlung
MapLibre GL JS hinter schmalem Interface; Stile als Code, Labels/Karten im 2D-Layer; Pisten/Lifte via Overpass als GeoJSON im Projekt; DEM Terrarium (später DGM 10 m); Snapshot `maps/<id>/manifest.json` (später PMTiles); Vorschau mit MSAA, Export in Offscreen-Fenster mit Determinismus-Profil; Tiles nur über `protocol.handle` im Main-Prozess; Frames per IPC an FFmpeg.

## 9. Module (`poc/04_maps_3d/`)
`src/{osm,resorts,dem,track,camera,scene,styles,card,tilecache,exporter,weather,jobs}.ts` · `renderer/{index.html,app.ts}` · `scripts/{render_main.mjs,preload.cjs,fetch_osm,build_track,fetch_weather,report}.ts` · `test/maps.test.ts` (9 grün) · `screens/` (6 Stile) · `results/*.json`.

Wichtig für Electron: MapLibre 6 braucht unter `file://` bzw. eigenen Schemes `maplibregl.setWorkerUrl(...)` (Vite `?url`-Import).
