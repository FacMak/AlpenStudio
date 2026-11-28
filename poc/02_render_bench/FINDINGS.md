# PoC 2 – Hardware- & Rendering-Benchmark RTX 3060 – FINDINGS

**Stand:** 25.11.2026 · Ordner `poc/02_render_bench/` · Medien `poc/sample_data/02_render_bench/` (gitignored, ~17 GB) · Rohdaten `results/*.json` · **Gesamt: TEILWEISE**

*(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und leicht gekürzt.)*

## 1. System-/Tool-Stand
| Komponente | Wert |
|---|---|
| OS | Windows 11 Pro Insider Preview 10.0.26340 |
| CPU / RAM | Ryzen 9 5900X 12C/24T · 32 GB |
| GPU | RTX 3060 12 288 MiB, Treiber 610.88, PCIe 4.0 x16; VRAM-Grundlast ~1,5 GB |
| Tools | FFmpeg 9.0.2 gyan full · Node 24.21 · @napi-rs/canvas 1.2.1 · skia-canvas 4.0.1 · Ollama 0.40.18 · AE 26.5 · Resolve 21.1.1.10 |
| F: (SN850X NVMe) | seq. Lesen 5 866 MB/s; Schreiben 1 501 MiB/s |
| D: (SATA, Quellen) | 453 MB/s Lesen |

GoPro 4K120 ≈ 12,5 MB/s → Platte kein Engpass. Externe USB-SSD nicht gemessen.

## 2. Testdateien
Real: `GX010257.MP4` (HEVC 8-bit 4K 119,88, yuvj420p/pc, 99 Mbit/s), nur gelesen; 10-s-Stream-Copy-Segment (1 199 Frames; `nb_frames` unzuverlässig wegen Edit-List; `-map 0` scheitert an tmcd → v/a/gpmd explizit mappen). Synthetisch: 4K60 H.264/HEVC8/HEVC10, 4K120 HEVC8, 8K30 HEVC8/10.

## 3. Messwerte
**Decode (fps):** Real 4K119.88 CPU 188 · **NVDEC 454 (3,8× RT)** · NVDEC+Download 351. 8K30 HEVC NVDEC ~75.

**Encode (4K120 HEVC NVENC):** p1 193 · p2 134 · p3 119 · p4 96 · p7 38 fps. Main10 ohne Mehrkosten. 8K HEVC p4 25 fps. **8K H.264 und AV1 GESCHEITERT** (H.264 max. 4096 px, Ampere ohne AV1-Encoder). Ein NVENC-Chip ist der Engpass.

**Proxys:**
| Proxy | Erzeugung | Mbit/s | Decode | Seek avg |
|---|---|---|---|---|
| **1080p H.264 NVENC all-intra, volle fps** | 366 fps | 108 | 1 183 fps | 123 ms |
| 1080p GOP12 | 377 | 68 | 719 | 159 ms |
| 720p all-intra | 383 | 38 | 2 641 | 91 ms |
| Original CPU / NVDEC | – | 99 | 188 / 454 | 712 / 401 ms |

**Canvas (draw+read):** @napi-rs/canvas `getImageData` 1,2 ms (760×420) · 2,8 ms (1520×840) · 16 ms (4K); skia-canvas langsamer. `canvas.data()` ist premultiplied und OOM bei 4K.

**Compositing (Real 4K119.88, Widget 1520×840 RGBA via stdin):**
| Variante | fps | RT | VRAM max |
|---|---|---|---|
| overlay_cuda p1 | **180,7** | 1,51 | 2,3 GB |
| overlay_cuda p4 | 94,8 | 0,79 | 2,6 GB |
| CPU-overlay p1 | 141,2 | 1,18 | 2,1 GB |
| Vollbild-RGBA 4K p1 | 45,6 | 0,38 | 2,5 GB |
| Alpha-only ProRes 4444 4K | 22,0 | 0,18 | 1,7 GB |

**Alpha (4K, Roundtrip):**
| Format | fps | pix_fmt | Alpha max Δ | Bewertung |
|---|---|---|---|---|
| PNG-Sequenz | 163 | rgba | 0 | Primär |
| ProRes 4444 prores_aw | **84** | yuva444p12le | 1 | empfohlen |
| ProRes 4444 prores_ks | 22 | yuva444p12le | 1 | Fallback |
| DNxHR 444 | 51 | yuv444p10le | **255** | **GESCHEITERT – Alpha still verworfen (Exit 0)** |
| qtrle / PNG-in-MOV | 42 / 210 | argb / rgba | 0 | Host-Support offen |

**KI-Pause** (Broker HTTP+SSE 127.0.0.1:47820 + Flag-Datei; Ollama gemma4:12b real): VRAM 1,46 → 10,7 GB geladen; Unload nach Signal in **179–231 ms** auf 1,46 GB; Reload 4,7 s warm. Render ohne Pause Peak **11,7 GB**, mit Pause 2,3 GB. Nebenbefund: gemma4:12b nur ~3,6 tok/s.

**Hosts:** `host_checks/ae_check_alpha.jsx` via `AfterFX.exe -r` lieferte nach 300 s keinen Report (vermutlich Pref „Skripten Dateischreiben erlauben“ aus oder Startdialog; Prefs nicht verändert). `host_checks/resolve_check_alpha.py` nicht gelaufen (Resolve lief nicht).

## 4. Risiken
1. Ein NVENC-Chip: 4K120-Export mit p4–p7 unter Echtzeit.
2. Kein AV1-Encode; H.264 max. 4096 px.
3. DNxHR ohne Alpha, ohne Fehlermeldung → jeder Export wird per ffprobe + Roundtrip verifiziert.
4. FFmpeg-ProRes nicht Apple-lizenziert (Privatprojekt unkritisch).
5. Full-Range-GoPro → Range korrekt behandeln.
6. Edit-Lists: `nb_frames` unzuverlässig.
7. Vollbild-RGBA-Pipe halbiert den Durchsatz → Widgets als Regionen.
8. AE-Automatisierung ohne GUI unzuverlässig.

## 5. Abnahme
| Kriterium | Status |
|---|---|
| Reproduzierbare Frame-Zeiten/VRAM dokumentiert | **BESTANDEN** |
| Proxy-Vorschau flüssig | **TEILWEISE** (Decode-Reserve belegt, UI-Wiedergabe offen) |
| Alpha in AE/Resolve erkannt | **BESTANDEN** (korr. 28.11.: echt – AE 26.5 `hasAlpha=true`/straight, Resolve Studio 21.1 „Alpha mode: Straight“; `docs/evidence/host/ae-e2e-report.json`, `resolve-e2e-report.json`) |
| HW-Decode/-Encode 4K60/120/8K/10-bit | BESTANDEN (mit Grenzen) |
| DNxHR 444 Alpha | GESCHEITERT (technisch unmöglich → ProRes 4444/PNG) |
| KI-Ressourcenfreigabe | BESTANDEN (Prototyp, reales Modell) |

## 6. Architekturempfehlung
- Node/TS-Engine steuert FFmpeg; Widgets mit @napi-rs/canvas (`getImageData`) als Regionen-Buffer per stdin; NVDEC → `scale_cuda=format=yuv420p` → `overlay_cuda` → NVENC.
- Presets: Decode `-hwaccel cuda -hwaccel_output_format cuda`; Final „Echtzeit“ `hevc_nvenc -preset p2 -tune hq -rc vbr -cq 18–20`; „Qualität“ p5–p7; 10-bit `p010le`+`main10`; 8K nur HEVC; H.264 nur bis 4096 px.
- Proxy: 1080p H.264 NVENC all-intra, volle fps, lokal pro Rechner.
- Alpha: PNG-Sequenz → ProRes 4444 (prores_aw) → DNxHR 444 nur ohne Alpha; immer verifizieren.
- KI-Pause: Render-Start → Epoch++ → Worker entladen Modell (Ollama `keep_alive:0`) → ACK → VRAM-Prüfung → Render; Timeout → Hard-Kill.

## 7. Reproduktion
`npm install`; `node scripts/sysinfo.mjs` · `gen_synthetic.mjs` · `bench_codec.mjs decode encode proxy` · `canvas_bench.mjs` · `composite.mjs --mode cuda|cpu --preset p1|p4 [--full] [--fps60]` · `composite.mjs --alpha prores` · `bench_alpha.mjs` · `ai_pause/demo.mjs --backend ollama|ffmpeg`.

## 8. Offene Tests
Echter HERO13-10-bit-Clip, X6-8K-Export, USB-SSD, manueller AE-Test (Pref aktivieren), Resolve-Check (External Scripting = Local), Electron-Proxy-Wiedergabe.

## Status-Korrektur 28.11.2026 (Haupt-Agent, Folgeauftrag Punkt 1)
Regel CLAUDE.md §1.1/5: Ein Kriterium ist nur **BESTANDEN**, wenn es mit realen Dateien/Hosts nachgewiesen ist. Rein synthetisch belegte Kriterien stehen auf **TEILWEISE**. Geänderte Zeilen sind mit „(korr. 28.11.)“ markiert; Nachweise siehe `docs/STATUS.md`.
