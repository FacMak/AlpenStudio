# PoC 6 – Insta360 X6 Reframing & Objekttracking – FINDINGS

Stand 2026-11-25 · Ergebnisse vollständig **synthetisch** (keine echte X6-Datei vorhanden) → reale Verifikation offen (CLAUDE.md §1.1 Regel 5). *(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert.)*

## 1. System / Tools
- Windows 11 Pro 10.0.26340, Ryzen 9 5900X (24 Threads), RTX 3060 12 GB, Treiber 610.88
- Node 24.21 (Type-Stripping, ESM), FFmpeg 9.0.2 (NVDEC/NVENC, v360), Electron 38.8.6 (PoC-lokal, ANGLE D3D11)
- Python 3.14.2 + `opencv-contrib-python` 5.1.0 (nur Vergleich; venv in `poc/sample_data/06_x6_360/.venv`)
- Modelle (nicht im Git): NanoTrack v2, VitTrack ONNX → `poc/sample_data/06_x6_360/models/`

## 2. Testdaten (synthetisch, `scripts/synth.ts`)
- `synth_4k.mp4` 3840×1920@30, 15 s; `synth_8k.mp4` 7680×3840@30, 4 s.
- Nahtloser Rausch-Hintergrund + 15°-Gradnetz (Distraktoren). Ziel: sphärische Kappe Ø 6°, kreuzt ±180°-Naht bei Frame 97, läuft hinter Pfosten (< 50 % sichtbar für 43 Frames / 1,43 s). Kamera-Gier-Drift 2 °/s + Sinus. Ground Truth je Frame als `*.gt.json`.

## 3. Reframing (virtuelle Kamera)
Konvention: +x rechts, +y oben, +z vorn; yaw rechts-positiv, pitch oben-positiv; R = Ry(yaw)·Rx(−pitch)·Rz(−roll). Keyframes mit Slerp (kürzester Weg), FOV-Interpolation im tan-Raum.

**Naht-Riss-Test** (Ansicht exakt auf yaw = 180°, 1920×1080, hFOV 90°):

| Renderer | Schritt an Nahtspalte | Mittel Nachbarspalten | Ergebnis |
|---|---|---|---|
| Node CPU-Remap (bilinear, u modulo W) | 0.0025 | 0.0378 | kein Riss |
| FFmpeg v360 `interp=line` | 0.0105 | 0.0378 | kein Riss |
| WebGL2-Shader (REPEAT, LINEAR) | 0.0025 | 0.0378 | kein Riss |

Telemyra-yaw/pitch == v360-yaw/pitch (MAD 0,38 LSB). **Wichtig:** v360-Laufzeitkommandos sind **kumulativ** ohne `reset_rot=1` (in `src/v360.ts` gekapselt).

**Durchsatz → 1080p (fps):**

| Pfad | 4K-Quelle | 8K-Quelle |
|---|---|---|
| Nur Decode (NVDEC) | 306 | 74.6 |
| FFmpeg v360 statisch | 173 | 55.5 |
| v360 statisch + h264_nvenc | 142 | 50.6 |
| v360 + sendcmd yaw+pitch/Frame + NVENC | 22 | – |
| Node CPU-Remap, 22 Worker | 123 | 124 |
| WebGL2 `<video>` HW-Decode → Shader | 58.8 | 37.9 |

Echtzeit-Vorschau 4K30 per WebGL2 klar; 8K30 knapp → Equirect-Proxy empfohlen.

## 4. Tracking
Orchestrierung (`src/tracker.ts`): je Frame rectilineare Ansicht **um die vorhergesagte Zielrichtung** (keine Equirect-Verzerrung, keine Naht) → NCC → yaw/pitch; Konstante-Winkelgeschwindigkeit-Kalman; Verdeckung: NCC < 0,45 → Coasting, Wiederaufnahme bei NCC ≥ 0,6; manuelle Korrektur-Keyframes setzen neu.

| Metrik (eigener NCC+Kalman-Tracker) | 4K (450 f) | 8K (120 f) |
|---|---|---|
| Winkelfehler Mittel / Median / p95 / Max | 0.33° / 0.08° / 1.93° / 7.43° | 0.12° / – / – / < 1° |
| Frames ≤ 3° (alle / Ziel ≥ 50 % sichtbar) | 96.2 % / 99.5 % | 100 % |
| Tracker-Zeit / Frame | 9.3 ms | 7.6 ms |
| Naht-Übergang (±15 Frames) | max. 0.19° | max. 0.22° |

Verdeckung: 43 Frames Coasting, max. 6,8°, **Wiederaufnahme 2 Frames** nach Sichtbarkeit. Fehl-Lock (14,9°) erholt sich nicht selbst; **Korrektur-Keyframe → sofort < 3°**.

OpenCV 5.1 (CSRT / NanoTrack / VitTrack): 6,4–20 ms/Frame, Naht 0,2–0,5°, **alle scheitern an Verdeckung/Wiederaufnahme**; OpenCV-DNN nur CPU.

## 5. Follow-Cam
| Pfad | RMS-Winkelbeschl. | mittl./max. Abstand GT |
|---|---|---|
| Roh-Track | 464 °/s² | 0.32° / 7.43° |
| One-Euro (Standard) | 49.9 °/s² | 1.97° / 5.84° |
| Kritisch gedämpfte Feder („cineastisch“) | 11.3 °/s² | 4.35° / 6.27° |

Export 1080p 16:9 (hFOV 75°) und 9:16 (hFOV 55°) mit NVENC.

## 6. Abnahmekriterien
| Kriterium | Status |
|---|---|
| Sphärische Transformation ohne Naht-Riss | **TEILWEISE** (korr. 28.11.: nur synthetisch, numerisch) |
| Tracker hält Ziel über ±180°-Naht | **TEILWEISE** (korr. 28.11.: nur synthetisch) |
| Verdeckung + Wiederaufnahme | **TEILWEISE** (korr. 28.11.: nur synthetisch) |
| Manuelle Korrektur | **TEILWEISE** (korr. 28.11.: nur synthetisch) |
| Gesamt inkl. realer X6-Stitching-Naht | **TEILWEISE** – reale Dateien fehlen |

## 7. Risiken / Grenzen
- Reale Stitching-Naht (Parallaxe, Belichtungssprung) nur mit echten Dateien prüfbar.
- NCC-Tracker ohne Skalensuche; Kalman degeneriert nahe den Polen.
- Lizenzen: OpenCV Apache-2.0; VitTrack Apache-2.0; NanoTrack-Gewichte prüfen; **kein** YOLO/Ultralytics (AGPL); FFmpeg-Build GPL (Privatprojekt ok).
- v360 mit per-Frame-Kommandos langsam; WebGL2-Vorschau braucht sichtbares Fenster.

## 8. Architekturempfehlung
1. Node-only-Kern → `@telemyra/engine/src/x360/` (sphere, quat, remap(+Pool), tracker, smooth, v360).
2. Vorschau: Electron-Renderer WebGL2 mit HW-Decode → Equirect-Shader.
3. Export: GPU-Pipeline; FFmpeg v360 (`reset_rot=1`) als Fallback; Node-Worker-Remap als GPU-freier Fallback.
4. Tracking: eigener NCC+Kalman-Tracker; optional VitTrack via onnxruntime-node (ungetestet). **Kein Python-Sidecar.**
5. Tracking-Spur + Korrektur-Keyframes nicht-destruktiv im Projekt; Follow-Cam One-Euro (Standard), Feder als Preset.

## 9. Benötigte reale X6-Dateien (`poc/sample_data/06_x6_360/real/`)
1. Insta360-Studio-Export 2:1 8K30 H.265, 30–60 s Abfahrt mit vorausfahrendem Fahrer durch die Stitching-Naht und hinter Hindernisse.
2. Gleiche Szene als 5.7K-Export.
3. Clip mit FlowState aus und an.
4. Kleines/fernes Ziel, Gegenlicht, Skalenwechsel.
5. Optional `.insv`-Original + Studio-Version/Exportoptionen.

## 10. Dateien
`src/` sphere, quat, remap, remapPool/remapWorker, synth, ffio, tracker, smooth, v360 · `test/core.test.ts` (7 Tests grün) · `scripts/` synth, track, track_opencv.py, bench_reframe, seam_v360, followcam, webgl/ · `results/*.json` · `screens/`.

## Status-Korrektur 28.11.2026 (Haupt-Agent, Folgeauftrag Punkt 1)
Regel CLAUDE.md §1.1/5: Ein Kriterium ist nur **BESTANDEN**, wenn es mit realen Dateien/Hosts nachgewiesen ist. Rein synthetisch belegte Kriterien stehen auf **TEILWEISE**. Geänderte Zeilen sind mit „(korr. 28.11.)“ markiert; Nachweise siehe `docs/STATUS.md`.
