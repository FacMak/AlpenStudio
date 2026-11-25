# Nachweis: Kartenbeschriftungen bei gedrehter Kamera (Folgeauftrag Punkt 5)

Gleiche Szene (Demo-Run Saalbach, Follow-Kamera, **Blickwinkel +180°**, Neigung 62°, Zoom 14,2), gerendert mit dem deterministischen Offscreen-Export der App (`TELEMYRA_SMOKE_MAPS=…`, Frame bei t = 4 s).

| Datei | Stand |
|---|---|
| `before-topo-light.png`, `before-topo-dark.png` | Build 0.1.0: basemap.at-Raster mit eingebrannten Beschriftungen → Labels liegen verzerrt/gedreht/kopfstehend auf dem Gelände |
| `after-topo-light.png`, `after-topo-dark.png`, `after-satellite.png` | Neu: Topo-Basis aus beschriftungsfreien Vektorebenen (OpenFreeMap/OpenMapTiles), eigene Label-Ebene (Orte, Gipfel mit Höhe) mit `text-rotation-alignment`/`text-pitch-alignment: viewport` → immer aufrecht und lesbar |

Hinweis: basemap.at bietet keine beschriftungsfreie Topo-Variante (geprüft: `bmaphidpi` enthält Labels, `bmapoverlay` nur Labels/Straßen, `bmapgelaende`/`bmapoberflaeche` sind reine Reliefs). Das Orthofoto (Satellit) bleibt basemap.at, nur die Beschriftung kommt aus der Vektorebene.
