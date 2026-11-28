# PoC 8 – Widget-Engine, Vorlagen-Import, lokale KI & MCP-Server – FINDINGS

Stand 2026-11-25 · Windows 11 Pro 26340 · RTX 3060 12 GB (610.88) · Node 24.21 · @napi-rs/canvas 1.2.1 · zod 4.6.7 · @modelcontextprotocol/sdk 1.32.2 · quickjs-emscripten 0.32.0 · isolated-vm 7.0.2 · Ollama 0.40.18 (gemma4:12b; qwen3:4b neu gezogen, Apache-2.0, 2,5 GB). Tests 19/19 (+1 optionaler Live-KI-Test). *(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und leicht gekürzt.)*

## Getestete reale Dateien (nur gelesen)
- AE-Vorlage `D:\Creative\Adobe\Adobe Vorlagen\…\tmpAEtoAMEProject-links unten.aep` (RIFX, GTE-Stil, mgJSON-getrieben).
- Telemetry-Overlay-Pattern `F:\gopro alt\GX010021 pattern.toptrn` (JSON, TO 1.11.7: Speedometer + GPS Path).
- TO-Export-ZIP (912 RGBA-PNG-Frames, keine Vorlagendaten → Bild-Input für Bild→Widget).

## 1 Widget-Modell & Renderer
- Schema v1 (zod → JSON-Schema), 10 Typen; Binding mit Glättung in **Sekunden**; Layout: 9 Anker in Safe-Area, Größe relativ zur kurzen Kante, `clamp`, Orientation-Overrides; Keyframes in Sekunden.
- Datenqualität (Regel 9): interpolated / estimated / fallback (Quellen-Badge) / missing jeweils eigener Stil.

| Messung (10 Widgets) | 1920×1080 | 1080×1920 |
|---|---|---|
| Frame t=2,0 s @30 vs @120 fps (SHA-256) | identisch | identisch |
| Überlappungen / außerhalb Safe-Area | 0 / 0 | 0 / 0 |
| Vollbild-Render + getImageData | ~31 ms | ~29 ms |

## 2 Sandbox (programmierbare Widgets)
Nutzer-JS erhält nur einen aufzeichnenden ctx → JSON-Display-Liste → Host-Whitelist-Validierung → Skia.

| Angriff | node:vm | isolated-vm | QuickJS-wasm |
|---|---|---|---|
| `constructor.constructor('return process')` | **ENTKOMMT** | blockiert | blockiert |
| import() | **unhandledRejection im Host** | blockiert | blockiert |
| Endlosschleife | Timeout | Timeout | Interrupt |
| Speicherbombe | **Host-OOM** | Isolate verworfen | OOM-Fehler (~4 s in nativem Array.fill) |
| µs pro Frame (42 Ops) | 255 | 49 | 184 |

→ node:vm keine Sicherheitsgrenze; isolated-vm nativ (Electron-Rebuild nötig); **QuickJS-wasm + Display-Liste im Worker mit Watchdog empfohlen.**

## 3 Vorlagen-Import
- **AEP (RIFX-Walker, 24 ms):** Comps, Layer, 22 Effekt-Controls (Max Speed 80, Gauge Angle 95° …), 121 Expressions als Text, mgJSON-Quelle, Layer-Transform → `speed_gauge`-Vorschlag.
- **Nicht importierbar (Regel 8, im Report):** Shape-Geometrie, Farben (per Expression), Expression-Verhalten, Schriften, Blendmodes, Keyframes.
- **.toptrn:** Speedometer → speed_gauge (Farben, Coverage), GPS Path → minimap; Größe/Glättung undokumentiert.

## 4 Lokale KI Text/Bild→Widget
„KI schlägt vor, Schema entscheidet“: Draft-Schema via Ollama `format`, deterministische Abbildung, zod-Validierung, 1 Reparaturrunde. **Ollama erzwingt keine Zahlen-min/max** → Validierung zwingend.

| | gemma4:12b (Vision) | qwen3:4b (Text) |
|---|---|---|
| VRAM Modell | ≈ 8,4 GB | ≈ 2,5 GB |
| warm pro Widget | 3–6 s | 1,6–1,8 s |
| Text→Widget gültig | 4/4 (2 nach Reparatur) | 4/4 |
| Bild→Widget (realer TO-Frame) | ✓ | – |

**Render-Pause:** Abbruch + `keep_alive:0` + `/api/ps`-Prüfung → Freigabe nach 0,30–0,45 s; VRAM 10,5 → 2,1 GB. Der PoC-2-Wert „3,6 tok/s“ war nicht repräsentativ (27–90 tok/s).

**Risiko:** `OLLAMA_HOST=0.0.0.0:11434` auf diesem Rechner ⇒ Ollama im LAN erreichbar (Konflikt mit Regel 7). Empfehlung an Nutzer: auf 127.0.0.1 umstellen. Telemyra nutzt ausschließlich Loopback.

## 5 MCP-Server
stdio + Streamable HTTP nur 127.0.0.1 (DNS-Rebinding-Schutz, Token, 4-MB-Body-Limit); Stufen off/read/write; create_widget/update_widget validiert (Merge-Patch + Revalidierung); queue_render mit `confirm=true`; kein Lösch-/Medien-Tool; Audit in `library_event`. SDK-Client-Tests (stdio + HTTP) bestanden.

## Abnahmekriterien
| Kriterium | Status |
|---|---|
| Widgets skalieren 16:9 ↔ 9:16, FPS-unabhängig | **TEILWEISE** (korr. 28.11.: Renderer/Skalierung nachgewiesen, Telemetrie nur synthetisch) |
| Lokale KI offline im VRAM-Budget + Pause bei Render | **BESTANDEN** |
| MCP-Client liest Status, legt/ändert Widget validiert | **BESTANDEN** |
| Import realer TO-/AE-Vorlage | **TEILWEISE** (Parameter/Platzierung, nicht Optik) |
| Sandbox | **BESTANDEN** (QuickJS/isolated-vm); node:vm **GESCHEITERT** (erwartet) |

## Architekturempfehlung
1. Widget-Modell v1 ins Engine-Paket; Zeit in Sekunden; Qualitätsstil verpflichtend.
2. Renderer auf @napi-rs/canvas als pure Funktion; Export regionenweise.
3. Script-Widgets: QuickJS-wasm + Display-Liste im Worker mit Watchdog.
4. Vorlagen-Import als „Vorschlag + Fidelity-Report“.
5. KI lokal: Draft-Schema + Validierung + Reparatur; qwen3:4b Text, gemma4:12b Bild; PoC-2-Pause-Protokoll verbindlich.
6. MCP: stdio + Loopback-HTTP mit Token; off/read/write; validiert, auditiert, Render nur mit Bestätigung.

## Dateien
`src/widget/*` · `src/sandbox/{displaylist,sandbox,runner}.ts` · `src/templates/{rifx,aep,toptrn}.ts` · `src/ai/{generate,pause}.ts` · `src/mcp/{store,server,main}.ts` · `scripts/*` · `test/*`.

## Status-Korrektur 28.11.2026 (Haupt-Agent, Folgeauftrag Punkt 1)
Regel CLAUDE.md §1.1/5: Ein Kriterium ist nur **BESTANDEN**, wenn es mit realen Dateien/Hosts nachgewiesen ist. Rein synthetisch belegte Kriterien stehen auf **TEILWEISE**. Geänderte Zeilen sind mit „(korr. 28.11.)“ markiert; Nachweise siehe `docs/STATUS.md`.
