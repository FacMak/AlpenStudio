# PoC 5 – Schnittprogramm-Integrationen: After Effects & DaVinci Resolve Studio – FINDINGS

Stand 25.11.2026 · Windows 11 Pro 26340 · RTX 3060 · Node 24 · FFmpeg (prores_aw) · VS Build Tools 2022 (MSVC 14.44). *(Vom Sub-Agenten erstellt, vom Haupt-Agenten gespeichert und gekürzt. Die produktiven Plugins liegen jetzt unter `plugins/`.)*

## 1. Inventar (verifiziert)
| Host / Technik | Befund |
|---|---|
| After Effects 2026 | **26.5x89**; AE 2025 ebenfalls installiert |
| AE CEP | **lebt in AE 26** (PlugPlug 12 → `CSXS.12`, CEPHtmlEngine Chromium 99). Unsignierte Extensions nur mit `PlayerDebugMode=1` |
| AE UXP | keine öffentliche UXP-API für Drittanbieter in AE nachweisbar → derzeit nicht nutzbar |
| AE C++ SDK | machbar (MSVC 14.44 vorhanden), SDK-Download fehlt – nicht getestet |
| Premiere Pro 2026 | 26.5.2 (gleiche Major-Version → Dynamic Link möglich) – nicht getestet |
| DaVinci Resolve | **Studio bestätigt** per `GetProductName()` = „DaVinci Resolve Studio“, 21.1.1.10 (Uninstall-Eintrag ist kein Indikator) |
| Resolve-Scripting | Python 3.14 mitgeliefert; `System.Scripting.Mode = 1` (Local) war bereits gesetzt |
| Resolve Workflow Integration | Electron 36, sandboxed, `WorkflowIntegration.node`; nur Studio |
| **Resolve OGraf (neu in 21.x)** | EBU-OGraf-HTML-Grafiken als Titel; Manifest-Parameter → native Inspector-Controls (max. 20), keyframebar |

## 2. Gebaut
- `engine_stub/server.mjs` – Emulation der echten Bridge-API (Token, Render ProRes 4444 mit Alpha, Handoff).
- `ae_cep/com.telemyra.poc/` → produktiv als `plugins/aftereffects/com.telemyra.panel/`: Overlay rendern (Comp-Größe, rationale FPS, Arbeitsbereich) → Import in aktive Comp mit Tag in Kommentar/Marker; „In Telemyra bearbeiten“ → Handoff → `FootageItem.replace()`.
- `resolve_wi/com.telemyra.poc/` → produktiv als `plugins/resolve/com.telemyra.workflow/`: gleiche Logik, `ImportMedia` → `AppendToTimeline`, Handoff → `ReplaceClip`.
- `resolve_ograf/Telemyra-Speed/` → `plugins/resolve/ograf-Telemyra-Speed/`: OGraf-Titel mit 12 Parametern (eingebettete Telemetrie-CSV, Sync-Offset, Farbe …), fehlende Daten als „--“. BMD-Linter 0 Fehler.

## 3. Messergebnisse
**AE 26.5** (Wegwerfprojekt): Start → Report ≈ 10 s (früherer 300-s-Hänger = Pref „Skripten erlauben, Dateien zu schreiben“ aus). Import ProRes 4444: `hasAlpha=true`, `alphaMode=STRAIGHT` ✔. Replace nach Handoff: Position, Marker, Kommentar bleiben ✔. CEP-Panel lädt, ruft `/api/status`, `/api/projects`, `/api/projects/:id/widgets` ✔. Button-Klicks in der UI nicht automatisiert.

**Resolve Studio 21.1.1** (Python, Wegwerfprojekte gelöscht): modaler Update-Dialog lässt API still `None` liefern (Blocker). ImportMedia: „Apple ProRes 4444“, **Alpha „Straight“** ✔; AppendToTimeline ✔; `ReplaceClip` aktualisiert Media-Pool und Timeline ✔. OGraf rendert Widget mit Alpha (16 Frames in 2,4 s) ✔; **per `SetInput` gesetzte Parameter werden im Render nicht übernommen**; Einfügen per Script findet OGraf-Titel nicht. WI-Plugin-Start manuell offen.

## 4. Editiergrad-Matrix (Regel 8)
| Weg | Im Host editierbar | Status |
|---|---|---|
| AE: ProRes-4444-Overlay via CEP | Transform, Effekte, Masken, Timing, Blendmodus. **Widget-Inhalt nicht** (gerendertes Video) → per Handoff ändern | **getestet** |
| AE: native Komposition (Shapes/Expressions) | voll nativ | nicht gebaut |
| AE: C++-Effekt | Effektparameter | nicht getestet |
| Premiere via Dynamic Link | wie AE-Footage | nicht getestet |
| Resolve: ProRes-Overlay via Script/WI | Transform, Composite, Color, Timing; Inhalt via Handoff + `ReplaceClip` | **Script getestet**, WI manuell offen |
| **Resolve: OGraf-Titel** | **Widget-Parameter live im Inspector**, keyframebar | Rendering getestet; Inspector manuell offen; API-Steuerung gescheitert |
| Resolve: OpenFX / Fuse / DCTL | Effektparameter | nicht getestet |

## 5. Risiken
1. CEP ist Legacy (Chromium 99) → Panel dünn, Logik in der Bridge.
2. Unsigniert → `PlayerDebugMode`; für Release ZXP-Signierung.
3. Modale Resolve-Dialoge blockieren API still.
4. OGraf: max. 20 Parameter, CPU-Rendering, API-Steuerung unzuverlässig.
5. Bridge muss absoluten `outputPath` liefern (in der App umgesetzt: `output_name` = absoluter Pfad).

## 6. Abnahmekriterien
| Kriterium | Status |
|---|---|
| Beide Hosts laden das Test-Plugin stabil | **TEILWEISE** (korr. 28.11.: AE **echt** – Panel gegen echte App bedient, signiertes ZXP lädt ohne PlayerDebugMode; Resolve **echt** über Scripting-API + Telemyra-Fusion-Titel; Start des Workflow-Integration-Panels in der Resolve-UI weiterhin nur manuell prüfbar) |
| Frames aus der gemeinsamen Engine | **BESTANDEN** (korr. 28.11.: jetzt mit der echten Telemyra-App in AE 26.5 und Resolve Studio 21.1 nachgewiesen, `docs/evidence/host/`) |
| Editiergrad dokumentiert | **BESTANDEN** |
| „In Hauptanwendung bearbeiten“ + Rückgabe | **TEILWEISE** (korr. 28.11.: AE **echt BESTANDEN** gegen echte App inkl. erhaltener Host-Transformation; Resolve-Rückgabe (`ReplaceClip`) nur gegen API-Emulation des PoC) |
| Dynamic Link AE → Premiere | **NICHT GETESTET** |

## 7. Empfehlung
Standard in beiden Hosts: gerendertes Overlay (ProRes 4444 straight) + Handoff/Replace über die Bridge, ehrlich als „Overlay-Clip, Inhalt in Telemyra editierbar“ gekennzeichnet. AE: CEP-Panel; C++-Effekt nur bei echtem Bedarf; UXP beobachten. Resolve: WI-Plugin + Script-Fallback; OGraf als Zusatzweg für einfache, live editierbare Widgets.

## 7a. Systemänderungen des PoC (Revert: `scripts/revert_test_plugins.ps1`, bzw. `plugins/install.ps1` entfernt die PoC-Versionen)
| Änderung | Revert |
|---|---|
| `%APPDATA%\Adobe\CEP\extensions\com.telemyra.poc\` | Ordner löschen |
| `HKCU\Software\Adobe\CSXS.11/.12`: `PlayerDebugMode`=`"1"` | `reg delete … /v PlayerDebugMode /f` |
| AE-Pref `Pref_SCRIPTING_FILE_NETWORK_SECURITY` 0 → 1 (Backup in `poc/sample_data/05_host_plugins/backup/`) | auf `"0"` setzen |
| AE-Arbeitsbereich: Panel in `UserWorkspace.xml` | Arbeitsbereich zurücksetzen |
| `C:\ProgramData\…\Workflow Integration Plugins\com.telemyra.poc\` | Ordner löschen |
| `%APPDATA%\Blackmagic Design\…\Templates\Edit\Titles\Telemyra\` | Ordner löschen |
| Resolve: Wegwerfprojekte angelegt und gelöscht; keine Nutzerprojekte verändert | – |

## 8. Offen
Lauf mit echter App in den Hosts (UI-Klicks), manueller WI-Start, OGraf-Inspector-Test, Premiere-Dynamic-Link, ZXP-Signierung.

## Status-Korrektur 28.11.2026 (Haupt-Agent, Folgeauftrag Punkt 1)
Regel CLAUDE.md §1.1/5: Ein Kriterium ist nur **BESTANDEN**, wenn es mit realen Dateien/Hosts nachgewiesen ist. Rein synthetisch belegte Kriterien stehen auf **TEILWEISE**. Geänderte Zeilen sind mit „(korr. 28.11.)“ markiert; Nachweise siehe `docs/STATUS.md`.
