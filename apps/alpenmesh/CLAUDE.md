# AlpenMesh Studio – Arbeitsanweisung für Claude Code

Seit 04.12.2026 Teil der App **AlpenStudio**: Ordner `apps/alpenmesh/` (vorher `AlpenMesh Studio/`). Das USB-Programm aus `app/`
wird beim Bauen von AlpenStudio mitgebaut (`apps/desktop/build-alpenmesh.mjs`), in die App gepackt und von AlpenStudio
unsichtbar mit `AM_EMBEDDED=1` gestartet; die Oberfläche erscheint dort als Bereich **Geräte → AlpenMesh Player**
(Einbindung: `apps/desktop/src/main/alpenmesh.ts`, Entscheidung: `docs/ARCHITECTURE_DECISIONS.md` ADR-17 im Repo-Root).
Die AlpenStudio-Spezifikation im Root-`CLAUDE.md` gilt für Firmware und Geräteprotokoll **nicht** – nur deren Git-Regeln
(Repo bleibt privat, keine Medien/Secrets committen). Firmware/Protokoll: nur in diesem Ordner arbeiten. Änderungen an der
Einbindung in AlpenStudio gehören nach `apps/desktop/` und folgen den Root-Regeln.
**Eingebetteter Modus ist Vertrag mit AlpenStudio:** `AM_EMBEDDED=1` → erste Ausgabezeile ist die URL (`…?t=<token>&e=1`) oder
`BUSY` (Port 47391 belegt); Ende, sobald stdin geschlossen wird. Port 47391 ist in AlpenStudio als einzige http-Adresse freigegeben.

**Was es ist:** Betriebssystem (Firmware) für den MP3-Player **AlpenMesh Light 2** im Skihelm (RP2040, microSD, 2× MAX98357A,
3 Tasten) plus PC-Programm **AlpenMesh Studio** (Windows + macOS), das per USB auf das Gerät zugreift.
Aktueller Stand, Messwerte und offene Punkte: [`docs/STATUS.md`](docs/STATUS.md). Bedienung für Markus: [`README.md`](README.md).

## Aufbau
| Pfad | Inhalt |
| --- | --- |
| `firmware/AlpenMeshLight2_OS/os.cpp` | Gerät: Player, Tasten, Strom, Pieptöne, USB-Anbindung (Basis: Light-Mini-Firmware C6) |
| `firmware/AlpenMeshLight2_OS/amlib.h` | gerätunabhängig: USB-Protokoll, Einstellungen (EEPROM-Layout!), Klangfilter, Akku-% – wird auch nativ getestet |
| `firmware/*.ino` | absichtlich leer (keine Arduino-Prototypen-Magie) |
| `firmware/build.sh` | Kompilieren auf macOS/Linux (`--flash` kopiert auf RPI-RP2); Windows: `FIRMWARE_OS_KOMPILIEREN.bat` |
| `app/` | Go-Programm ohne cgo; Oberfläche `ui/index.html` (eingebettet), eingebettete Firmware `fw/` |
| `app/build_all.sh` | baut Windows-exe + Mac-Apps (arm64/amd64) nach `dist/` |
| `installer/build_installer.sh` | Windows-Installer (NSIS) |
| `test/run_tests.sh` | Klangfilter + 52 Protokolltests (Simulator aus `amlib.h`) + Go-Tests (`app/*_test.go`) + 49 Ende-zu-Ende-Prüfungen mit echter Oberfläche |
| `app/plapi.go`, `plsource.go`, `spotify.go`, `musiclib.go`, `tags.go` | Playlists (ab 1.1.0): Titelliste von Spotify/Apple Music, Abgleich mit eigener Musik, Übertragung. **Lädt nie Musik von Diensten** (DRM) |
| `app/musicsource.go`, `docs/MUSIKQUELLE.md`, `vorlagen/musikquelle.sh` | Eigene Musikquelle (1.2.0): Datei `musikquelle.*` des Nutzers im Konfigurationsordner holt fehlende Lieder (Vertrag in MUSIKQUELLE.md). Keine Dienst-Downloader mitliefern |

## Feste Regeln
- **Protokoll und Einstellungen sind ein Vertrag zwischen Firmware und App.** Änderungen an `amlib.h` (Befehle, JSON-Felder,
  `Settings`-Struct) immer in beiden Teilen nachziehen. `Settings` wird roh ins EEPROM geschrieben: Feldreihenfolge nicht
  ändern, neue Felder nur hinten anhängen und `static_assert(sizeof...)` in `os.cpp` anpassen. Bei inkompatibler Änderung
  `SET_MAGIC` erhöhen (setzt Einstellungen zurück).
- Jede Antwortzeile trägt `"re":"<BEFEHL>"` (ab 2.0.1). Die App verwirft nicht passende (verspätete) Antworten.
- Firmware-Version `AM_FW_VERSION` (amlib.h) und App-Version `appVersion` (main.go, `res/app.rc`) bei jeder Auslieferung erhöhen.
  `firmware/build.sh` kopiert die UF2 automatisch nach `app/fw/` (die App bringt die Firmware für Updates mit).
- Nach jeder Änderung: `test/run_tests.sh` muss grün sein (Port 47391 frei, also AlpenStudio/AlpenMesh Studio vorher schließen).
- Boot Stage 2 bleibt „W25Q080 QSPI /4“, solange nicht am Light 2 mit vollem Takt getestet.
- Benutzertexte auf Deutsch mit echten Umlauten. Ausnahme: der Statuswert `chg` (`laedt`/`voll`) ist ASCII, weil die App ihn vergleicht.

## Testen auf welchem Rechner
- **Mac (hier):** Mac-App starten und testen, Firmware bauen/flashen, alle Tests. Ergebnisse vom Mac darfst du direkt eintragen.
- **Windows-PC (pc-markus):** Installer, Windows-App, studio.log (`%APPDATA%\AlpenMeshStudio\studio.log`). Von macOS aus
  kannst du dort nichts prüfen. Windows-Ergebnisse nur eintragen, wenn Markus sie meldet, sonst „nicht geprüft“.
- **Echtes Gerät:** Nur was Markus meldet oder was du am Mac über USB direkt beobachtest, gilt als geprüft.
- Markus möchte selbst möglichst wenig tun: so weit wie möglich selbst bauen, testen und erst dann melden.

## Bauen auf dem Mac
```bash
brew install go arduino-cli          # einmalig; Installer zusätzlich: brew install makensis mingw-w64
cd apps/alpenmesh
firmware/build.sh                     # Firmware -> firmware/*.uf2 und app/fw/
app/build_all.sh                      # dist/: Windows-exe, Mac-Apps (+ zip)
open "dist/mac_arm64/AlpenMesh Studio.app"
test/run_tests.sh                     # e2e braucht: pip3 install playwright && python3 -m playwright install chromium
                                      # (anderer Chromium: CHROME=/pfad/zu/chrome test/run_tests.sh)
```
Go-Abhängigkeiten liegen gekürzt in `app/third_party` (go.bug.st/serial 1.6.2, creack/goselect, golang.org/x/sys 0.25.0),
weil der Erstellungsrechner keinen Go-Proxy hatte. Auf normale Module umstellen geht mit
`go mod edit -dropreplace=...` für alle drei, dann `go mod tidy`, dann `third_party/` löschen.
