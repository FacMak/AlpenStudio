# Projekt-Spezifikation V4: AlpenStudio – Actioncam-Medien-, Telemetrie- und Produktionsplattform

**Projektname:** AlpenStudio  
**Repository:** Privates GitHub-Repository des Nutzers (Visibility zwingend `private`)  
**Stand:** 25. November 2026  

**Status:** Konsolidierte Produkt- und Arbeitsgrundlage für Claude Code und parallele Sub-Agenten. Technische Architekturentscheidungen bleiben bis zum Abschluss der Phase-0-PoCs offen.

> **Wichtig:** Dieses Dokument legt **Anforderungen, Leitlinien und Abnahmekriterien** fest – noch keine Programmiersprache, kein GUI-Framework, keine starre Ordnerstruktur und keine Rendering-Bibliothek. Technische Festlegungen erfolgen erst nach den dokumentierten Phase-0-Ergebnissen.

## 1. Arbeitsregeln für Claude Code & Sub-Agenten

### 1.1 Allgemeine Projektregeln

1. **Keine stillschweigenden Grundsatzentscheidungen:** Wesentliche Produkt-, Lizenz-, Datenformat- oder Architekturentscheidungen nicht eigenmächtig treffen. Alternativen, Auswirkungen, Risiken und eine klare Empfehlung vorlegen.

2. **Pragmatik bei Kleindetails:** Kleine technische Details dürfen pragmatisch umgesetzt werden, sofern Anforderungen, Datenportabilität, Austauschbarkeit, Sicherheit und Kompatibilität nicht eingeschränkt werden.

3. **Keine starre Ordnerstruktur erzwingen:** Die physische Ordnerstruktur darf technisch sinnvoll gewählt oder angepasst werden. Verbindlich sind stabile IDs, nachvollziehbare Referenzen, Datenintegrität und Portabilität.

4. **Phase 0 vor Architekturfestlegung:** Kritische Risiken zuerst durch kleine, messbare Prototypen (PoCs) prüfen, bevor die Kernarchitektur zementiert wird.

5. **Nichts als garantiert ausgeben ohne realen Nachweis:** Funktionen erst als belastbar bewerten, wenn sie mit realen Dateien, realer Hardware und den tatsächlichen Ziel-Hosts getestet wurden.

6. **Strikte Nicht-Destruktivität:** Originalmedien und originale Telemetriedateien niemals verändern oder überschreiben. Schnittentscheidungen, Korrekturen, Indizes, Caches und Exporte getrennt speichern.

7. **Nur lokale KI im ersten Scope:** Externe KI-APIs und Cloud-Konto-Integrationen gehören nicht zum ersten Produktumfang. KI-Funktionen müssen lokal/offline ausführbar sein. Während finaler Renderjobs pausiert die KI standardmäßig und gibt GPU-/Systemressourcen frei.

8. **Keine vorgetäuschte Plugin-Fähigkeit:** Ein gerendertes Video ist nicht dasselbe wie ein editierbares Widget, eine editierbare Karte oder eine native Komposition. Den tatsächlichen Editiergrad je Host offenlegen und testen.

9. **Fehler und Datenunsicherheit sichtbar machen:** Fehlende, interpolierte, geschätzte oder aus einer Ersatzquelle stammende Werte müssen erkennbar sein. Keine falsche Messgenauigkeit darstellen.

10. **Git & privates GitHub-Repository (`AlpenStudio`):**
    * Das Projekt **AlpenStudio** wird in einem **privaten GitHub-Repository** des Nutzers verwaltet. Beim Einrichten/Initialisieren über GitHub CLI (`gh`) oder API muss zwingend `--private` verwendet werden; die Sichtbarkeit darf niemals auf `public` gestellt werden.
    * Eine saubere `.gitignore` ist verpflichtend: Große Testvideos, Sample-Medien (`poc/sample_data/`), lokale Caches, temporäre Render-Outputs, Datenbank-Testdateien, Secrets/Tokens sowie lokale KI-Modelldateien dürfen nicht ins Git-Repository committet werden.

### 1.2 Regeln für parallele Sub-Agenten (Orchestrierung)

1. **Strikte Verzeichnis- und Dateitrennung:** Jeder Sub-Agent arbeitet ausschließlich in seinem zugewiesenen PoC-Ordner (z. B. `poc/01_library/`, `poc/02_telemetry/`). Gemeinsame Root-Dateien oder fremde PoC-Ordner werden nicht gleichzeitig verändert.

2. **Einheitliches Ergebnisformat (`FINDINGS.md`):** Jeder Sub-Agent legt am Ende seiner Aufgabe in seinem Ordner eine `FINDINGS.md` an mit:

   * System-/Tool-Stand und getesteten Beispieldateien;

   * Messwerten und Benchmark-Ergebnissen;

   * festgestellten Risiken, Lizenz-/API-Grenzen und Fehlerfällen;

   * Status der Abnahmekriterien (`BESTANDEN` / `TEILWEISE` / `GESCHEITERT`);

   * konkreter Architekturempfehlung.

3. **Keine Blockade auf fehlende Testmedien:** Falls reale Beispieldateien in `poc/sample_data/` noch fehlen, prüft der Sub-Agent zuerst alle System-, API-, Lizenz- und Synthetik-Tests und listet benötigte Beispieldateien klar in `FINDINGS.md` auf.

4. **Synthese durch den Haupt-Agenten:** Erst wenn die `FINDINGS.md`-Berichte einer Welle vorliegen, führt der Haupt-Agent die Ergebnisse zusammen und schlägt die Architektur-Entscheidung vor.

## 2. Produktvision und verbindliche Leitlinien

### 2.1 Was entwickelt wird

Mit **AlpenStudio** entsteht eine eigenständige Desktop-Anwendung als **Actioncam-Medien-, Telemetrie- und Produktionsplattform** mit einer gemeinsamen Produktions-Engine, die sowohl die Hauptanwendung als auch Integrationen für **Adobe After Effects** und **DaVinci Resolve Studio** sowie eine lokale **MCP-Schnittstelle (Model Context Protocol)** bedient.

AlpenStudio ist **kein vollständiges Videoschnittprogramm (NLE)**, enthält aber bewusst eine **einfache lineare Clip-Montage** (Clips nicht-destruktiv per In/Out kürzen, in einer Spur hintereinander anordnen, harte Schnitte, Originalton übernehmen/stummschalten, Overlays anwenden und exportieren).

### 2.2 Plattform-Reihenfolge & Hardware

1. **Windows zuerst:** Referenzplattform mit NVIDIA RTX 3060 (12 GB VRAM). Exakte CPU, RAM, Windows-Version und Treiberstand werden vom Agenten lokal ermittelt.

2. **macOS später:** Portierung und Hardwareoptimierung für Apple Silicon (Zielgerät: MacBook M5 Pro, 24 GB RAM, Metal / VideoToolbox) erst nach stabiler Windows-Version.

3. **Linux optional/zukünftig:** Architektonisch nicht unnötig verbauen, aktuell nicht priorisiert.

### 2.3 Kameras, Datenquellen und verbindliche Festlegungen

* **Projektname & Hosting:** **AlpenStudio**, gehostet in einem **privaten GitHub-Repository** des Nutzers.

* **GoPro HERO13 Black:** Video und GPMF-Telemetrie.

* **Insta360 X6:** Zunächst vollständiger 2:1-360°-Panorama-MP4-Export aus Insta360 Studio; anschließend eigenes Reframing und lokales Objekttracking (manuell gewähltes Hauptziel).

* **Garmin Fenix 8:** FIT-Dateien inkl. Standard- und Developer-Fields.

* **Slopes (Plus, ohne Explore):** Offizielle Exporte (`.slopes`, KMZ, GPX-Varianten, Guide-KML/GPX/GeoJSON).

* **Nutzungszweck:** Reines Privatprojekt für den persönlichen Workflow.

* **Schnittprogramme:** Adobe After Effects und DaVinci Resolve Studio gleichrangig; Premiere Pro nachrangig (Dynamic Link setzt gleiche Adobe-Major-Version voraus).

* **Keine zweite Backup-Platte erforderlich:** Originaldaten sind anderweitig gesichert.

## 3. Kernfunktionen im Überblick

### 3.1 Desktop-Anwendung & Hauptbereiche

 1. **Import-Center:** Zentraler Import (Copy-first) für lokale Medien, Speicherkarten, Audio, Telemetrie, Grafiken/SVGs, Schriften, Vorlagen, Kartendaten sowie GoPro-Cloud-Zugriff über integrierten Browser / offizielle Schnittstellen.

 2. **Medienpool:** Chronologische Übersicht nach Datum und Uhrzeit, parallele/überlappende Clips verschiedener Kameras nebeneinander darstellbar, manuelle Metadatenkorrektur, Offline-Kennzeichnung.

 3. **Skitage & Projekte:** Manuell angelegte Skitag-Projekte mit mehreren Kameras, Telemetrie-Aufzeichnungen, Runs, Karten und Widgets.

 4. **Einfache Clip-Montage:** Eine lineare Sequenz, In-/Out-Trimmung, Reihenfolge ändern, harte Schnitte, Originalton übernehmen oder stummschalten, Auflösung/Framerate standardmäßig vom ersten Clip (manuell änderbar).

 5. **Telemetrie & Sync:** Einheitliches internes Zeitreihen-/Event-Modell (GPMF, FIT, GPX, KML, GeoJSON, `.slopes`, KMZ), Erhalt unbekannter Rohfelder, manuelle Quellenpriorität („GoPro verwenden“ mit Benachrichtigung & Vergleichsauswahl bei Fallback auf Garmin/Slopes), visueller Sync-Editor mit linearer Driftkorrektur und manueller Nachjustage.

 6. **Widgets & lokale KI:** Frei gestaltbare/editierbare Widgets, Sets/Presets, zeitbasierte Animationen (unabhängig von FPS), programmierbare Widgets in abgesicherter Sandbox, Import-Prüfung für bestehende Telemetry-Overlay-Vorlagen, lokale Offline-KI (Text-/Bild-zu-Widget, pausiert beim Rendern).

 7. **3D-Skikarten & Wetter:** Skigebietsauswahl (Fokus: Saalbach Hinterglemm Leogang Fieberbrunn sowie Salzburger Sportwelt mit Flachau/Zauchensee), fünf Kartenstile (Topografisch hell/dunkel, Satellit, Schematisch hell/dunkel), dynamische Kamerafahrten/Perspektiven, On-Demand-Online-Abruf (kein Voll-Offline-Zwang, aber Projekt-Snapshot für Reproduzierbarkeit), Fahrer-Marker, Run-Infokarten, optionales Wetter (modelliert vs. gemessen gekennzeichnet) und Video-/Alpha-Export.

 8. **360°-Bearbeitung (X6):** 2:1-Panorama-Import, virtuelle Kamera mit Keyframes, lokales Objekttracking (inkl. Stitching-Naht & Verdeckung) mit manueller Korrektur, flache und 360°-perspektivische Overlays.

 9. **Rendering & Plugins:** Flüssige Echtzeitvorschau via lokaler Proxys; Finalexport standardmäßig in Quellqualität (z. B. 4K120 -> 4K120, 8K sofern unterstützt) oder bewusst reduziert; Alpha-Export primär als PNG-Sequenz und ProRes 4444 / DNxHR 444; gemeinsame Engine für AE und Resolve Studio inkl. „In Hauptanwendung bearbeiten“ und Rückgabe an den Host.

10. **MCP-Schnittstelle (Model Context Protocol):** AlpenStudio stellt einen lokalen MCP-Server bereit (z. B. über `stdio` oder lokalen Streamable-HTTP-Transport), über den KI-Agenten (wie Claude Code oder lokale KI-Clients) strukturiert, validiert und nicht-destruktiv auf die Produktions-Engine zugreifen können.

    * **Lesende Ressourcen & Tools:** Medienpool, Skitage, Runs, Telemetrie-Metriken, Sync-Status, Projektstruktur, Widgets, Karten-Szenen und Render-Queue abfragen.

    * **Steuernde & bearbeitende Tools:** Projekte/Runs anlegen, Telemetrie-Quellen/Offsets anpassen, Widgets erstellen oder modifizieren, 3D-Karten-Presets/Kamerafahrten konfigurieren, Clip-Sequenzen zusammenstellen und Renderjobs einreihen.

    * **Sicherheit & Kontrolle:** Strikte Schema-Validierung aller Eingaben, Einhaltung der Nicht-Destruktivität (keine Löschung von Originalmedien über MCP), klare Berechtigungs-/Bestätigungsstufen für schreibende Aktionen und optional deaktivierbar in den Einstellungen.

### 3.2 Portable Bibliothek & Rechnerwechsel

* Externe SSD/Festplatte wird einzeln zwischen Windows und später macOS umgesteckt (kein Cloud- oder Multi-PC-Sync).

* Stabile IDs und bibliotheksrelative Referenzen statt absoluter Laufwerkspfade; Locking und Recovery nach unsauberem Auswerfen.

* **Lokale Caches + Vorbereitungs-Button:** Temporäre Caches/Proxys liegen lokal pro Rechner; ein expliziter Button **„Für anderen Rechner vorbereiten“** prüft, verifiziert und packt alle portablen Projektdaten auf die externe Platte und bereitet das sichere Auswerfen vor.

## 4. Phase 0 – Optimierte PoC-Reihenfolge für Sub-Agenten

Die acht Proof-of-Concepts werden in **drei logischen Wellen** abgearbeitet, damit Fundament, Datenmodell und Hardware-Grenzen feststehen, bevor komplexe UI-, Karten- oder Plugin-Integrationen darauf aufbauen. Innerhalb jeder Welle laufen die PoCs **parallel über Sub-Agenten** in isolierten Verzeichnissen.

### Welle 1: Fundament, Hardware & Telemetrie-Kern (sofort parallel starten)

* **PoC 1 – Portable Bibliothek, SQLite & Rechnerwechsel (`poc/01_library/`)**

  * **Ziel:** Portables Bibliotheksformat mit stabilen IDs, relativen Referenzen, SQLite-Journalmodus (WAL vs. Rollback), Lock-Mechanismus, Recovery nach unsauberem Trennen und „Für anderen Rechner vorbereiten“-Export testen.

  * **Abnahmekriterien:** 5 simulierte unsaubere Trennungen ohne Datenbankkorruption; relink-freies Öffnen unter geändertem Laufwerksbuchstaben; lokale Caches bleiben beim Vorbereitungs-Export sauber getrennt.

* **PoC 2 – Hardware- & Rendering-Benchmark RTX 3060 (`poc/02_render_bench/`)**

  * **Ziel:** CPU, RAM, OS, NVIDIA-Treiber sowie externe Datenträger-Performance auslesen; Hardware-Decode, GPU-Compositing und Hardware-Encode (4K60/4K120, 8K, 10-Bit, Alpha als PNG-Sequenz & ProRes 4444 / DNxHR 444) messen; KI-Ressourcenfreigabe beim Export prüfen.

  * **Abnahmekriterien:** Reproduzierbare Frame-Zeiten und VRAM-Werte dokumentiert; Proxy-Vorschau läuft flüssig; Alpha-Export wird in AE und Resolve Studio korrekt mit Transparenz erkannt.

* **PoC 3 – Telemetrie-Engine, Fallback & Drift-Sync (`poc/03_telemetry/`)**

  * **Ziel:** Parser für GoPro GPMF, Garmin FIT und Slopes-Exporte in ein gemeinsames Zeitreihenmodell überführen; unbekannte Rohfelder erhalten; „GoPro verwenden“ mit Benachrichtigung & Vergleichsauswahl bei Garmin/Slopes-Fallback testen; lineare Driftkorrektur prüfen.

  * **Abnahmekriterien:** Alle Quellformate lassen sich verlustfrei in das interne Modell normalisieren; Fallback löst Hinweis + Vergleichsdaten aus; Driftkorrektur synchronisiert parallele Aufnahmen reproduzierbar.

### Welle 2: Karten, Schnittprogramme & 360°-Tracking (parallel nach Welle-1-Sync)

* **PoC 4 – 3D-Skikarten, Terrain & Lizenzcheck (`poc/04_maps_3d/`)**

  * **Ziel:** Für „Salzburger Sportwelt (Flachau/Zauchensee)“ und „Saalbach Hinterglemm Leogang Fieberbrunn“ Terrain-, Pisten- und Liftdaten sowie Lizenzen prüfen; MapLibre GL JS vs. eigenen 3D-Renderer für dynamische Kamerafahrten und Video-/Alpha-Export vergleichen; On-Demand-Online-Abruf + Projekt-Snapshot testen.

  * **Abnahmekriterien:** Mindestens ein Renderpfad exportiert eine flüssige 3D-Run-Animation mit Geländeüberhöhung, Pisten/Liften und Run-Infokarte als Video und Alpha-Overlay; Datenquellen-Lizenzen sind dokumentiert.

* **PoC 5 – Schnittprogramm-Integrationen: AE & Resolve Studio (`poc/05_host_plugins/`)**

  * **Ziel:** Installierte Versionen von Adobe After Effects und DaVinci Resolve Studio prüfen; minimale Host-Integration (AE UXP/CEP/C++ Effect SDK vs. Resolve OpenFX/Workflow-API) an gemeinsame Engine anbinden; „In Hauptanwendung bearbeiten“ + Rückgabe und Dynamic Link (AE → Premiere) testen.

  * **Abnahmekriterien:** Beide Hosts laden das Test-Plugin stabil, rendern Frames aus der gemeinsamen Engine und dokumentieren den exakt erreichbaren Editiergrad.

* **PoC 6 – Insta360 X6 Reframing & Objekttracking (`poc/06_x6_360/`)**

  * **Ziel:** 2:1-Panorama-MP4 einlesen, virtuelle Kamera mit Keyframes rendern und lokales Objekttracking (manuell gewähltes Hauptziel) inklusive Stitching-Naht-Übergang und kurzzeitiger Verdeckung testen.

  * **Abnahmekriterien:** Sphärische Koordinaten-Transformation arbeitet ohne Naht-Riss; Tracker hält Ziel über Stitching-Naht und erlaubt manuelle Korrektur.

### Welle 3: Import-Center, Clip-Montage, Widgets & MCP-Schnittstelle (parallel)

* **PoC 7 – Import-Center, Duplikaterkennung & lineare Montage (`poc/07_import_montage/`)**

  * **Ziel:** Copy-first-Import, mehrstufige Duplikaterkennung (Metadaten + BLAKE3/SHA-256, Trennung zeitgleicher Multi-Cam-Clips), GoPro-Cloud-Browser/API-Vergleich sowie nicht-destruktive lineare Clip-Montage (In/Out, harte Schnitte, Originalton) testen.

  * **Abnahmekriterien:** 0 falsch-positive Duplikate bei zeitgleichen Kameras; lineare Sequenz exportiert bild- und tonsynchron ohne Veränderung der Quelldateien.

* **PoC 8 – Widget-Engine, Vorlagen-Import, lokale KI & MCP-Server (`poc/08_widgets_mcp/`)**

  * **Ziel:** FPS-unabhängiges Widget-Modell und abgesicherte Skript-Sandbox testen; Import einer realen Telemetry-Overlay-Vorlage prüfen; lokales Text-/Bild-zu-Widget-Modell auf 12 GB VRAM testen; minimalen MCP-Server prototypisch an Projekt-/Telemetrie-/Widget-Zustand anbinden.

  * **Abnahmekriterien:** Widgets skalieren sauber zwischen 16:9 und 9:16; lokale KI läuft offline innerhalb des VRAM-Budgets und pausiert bei Render-Signal; MCP-Client kann Projektstatus auslesen und ein Widget per Tool-Call validiert anlegen/ändern.

## 5. Entwicklungsphasen nach Abschluss von Phase 0

Nach Freigabe der Architektur anhand der `FINDINGS.md`-Berichte folgt die schrittweise Umsetzung:

1. **Phase 1 – Fundament & Medienverwaltung:** Portable Bibliothek, Datenträger-Assistent, Import-Center, Duplikaterkennung, chronologischer Medienpool und Skitag-Projekte.

2. **Phase 2 – Telemetrie & Sync-Editor:** Importer (GPMF, FIT, GPX, Slopes), einheitliches Datenmodell, Quellenpriorität/Fallback-Vergleich und visueller Sync-Editor.

3. **Phase 3 – Clip-Montage & Render-Pipeline:** Nicht-destruktive lineare Sequenzen, Proxy-System, GPU-Compositing, Alpha-Exporte und Render-Warteschlange.

4. **Phase 4 – Widgets, Vorlagen & MCP-Schnittstelle:** Widget-Designer, Skript-Sandbox, Vorlagen-Importer und vollständiger MCP-Server für externe/lokale Agenten-Steuerung.

5. **Phase 5 – 3D-Skikarten & Wetter:** Skigebiets-Layer, 5 Kartenstile, dynamische Kamera-Keyframes, Run-Infokarten, optionales Wetter und animierter Export.

6. **Phase 6 – Insta360 X6 & 360°-Workflow:** 2:1-Reframing, lokales Tracking mit manueller Korrektur und perspektivische 360°-Overlays.

7. **Phase 7 – Host-Plugins, lokale KI & macOS-Portierung:** After Effects & DaVinci Resolve Studio Integration, lokale Text-/Bild-zu-Widget-KI, UI-Polishing und Portierung auf macOS (Apple Silicon M5 Pro).

## Arbeitsstand (Pflege durch Claude Code)

Aktueller Umsetzungsstand, offene Punkte und Übergabe für neue Sitzungen/Rechner: [`docs/HANDOFF.md`](docs/HANDOFF.md) → [`docs/STATUS.md`](docs/STATUS.md).

Nutzerentscheidungen 04.12.2026 (ADR-17/18 in `docs/ARCHITECTURE_DECISIONS.md`): AlpenMesh Studio (Skihelm-MP3-Player, `apps/alpenmesh/`, eigene `CLAUDE.md`) ist als Bereich „AlpenMesh Player“ Teil der App AlpenStudio; die macOS-Version (Apple Silicon) ist vorgezogen (§2.2 Reihenfolge auf Wunsch des Nutzers geändert).
