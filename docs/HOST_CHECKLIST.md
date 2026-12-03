# Klick-Checkliste: DaVinci Resolve Studio × AlpenStudio

Automatisch geprüft (siehe `docs/STATUS.md`): Overlay-Import mit Alpha, AlpenStudio-Titel in Timeline, Rendern (`scripts/resolve-e2e.py`) sowie der komplette After-Effects-Ablauf (`scripts/ae-e2e.mjs`). Nur per Klick prüfbar ist die Bedienung der Plugin-Oberflächen in Resolve:

Voraussetzung: AlpenStudio läuft, eine Bibliothek mit Projekt, Telemetrie und mindestens einem Widget ist geöffnet; Plugins installiert (AlpenStudio → Einstellungen → „Resolve-Integration installieren“).

| # | Schritt | Erwartetes Ergebnis |
|---|---|---|
| 1 | Resolve Studio starten, ein Projekt öffnen; offene Dialoge (z. B. Update-Hinweis) schließen | Projekt ist bedienbar, kein modaler Dialog offen |
| 2 | **Arbeitsbereich → Workflow Integrations → AlpenStudio** | AlpenStudio-Fenster öffnet sich und zeigt Verbindung „alpenstudio 0.1.0“ sowie die Projekte der Bibliothek |
| 3 | Projekt und Widget-Set wählen, Start-UTC und Dauer eintragen, **„Overlay rendern → Timeline“** | Nach dem Render liegt ein ProRes-4444-Clip im Media Pool und ist an die aktuelle Timeline angehängt (bei Bedarf auf eine Spur über dem Video ziehen) |
| 4 | Clip im Media Pool anklicken → Inspector/Clip-Attribute | Alpha-Modus „Straight“; das Video darunter scheint durch |
| 5 | Overlay-Clip im Media Pool auswählen → **„In AlpenStudio bearbeiten (Media-Pool-Auswahl)“** | In AlpenStudio erscheint unter *Widgets & KI* „Bearbeitungsanfragen aus Schnittprogrammen – DaVinci Resolve“ |
| 6 | In AlpenStudio ein Widget ändern (z. B. Akzentfarbe) → **„Rendern & zurückgeben“** | Nach dem Render ersetzt Resolve den Clip (`ReplaceClip`); Position/Timing auf der Timeline bleiben, neue Farbe sichtbar |
| 7 | In AlpenStudio: *Widgets & KI* → Run wählen → **„Als Resolve-Titel installieren“** | Hinweis „Resolve-Titel … installiert (N Werte)“ |
| 8 | Resolve neu starten → Edit-Seite → **Effekte → Titel → AlpenStudio → „AlpenStudio Speed …“** auf die Timeline ziehen | Titel zeigt „SPEED nn km/h“, Wert ändert sich beim Abspielen; fehlende Daten erscheinen als „--“ |
| 9 | Titel auswählen → Inspector: Schrift, Größe, Farbe, Position ändern | Änderungen sofort im Viewer sichtbar (nativ editierbar) |
| 10 | Optional: Edit-Seite → Effekte → Titel → AlpenStudio → **„AlpenStudio Speed (PoC)“** (OGraf) einfügen, Parameter im Inspector ändern | Widget rendert mit Transparenz; bitte melden, ob Parameteränderungen sofort im Viewer erscheinen |

Bei Abweichungen: Schritt-Nr. und Screenshot notieren; Bridge-Status unter `http://127.0.0.1:47831/api/status` (zeigt verbundene Plugins).
