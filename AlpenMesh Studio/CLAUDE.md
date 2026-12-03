# AlpenMesh Studio – Arbeitsanweisung für Claude Code

Eigenständiges Teilprojekt im AlpenStudio-Repo (eigener Ordner, unabhängig von AlpenStudio-Code). Die AlpenStudio-Spezifikation
im Root-`CLAUDE.md` gilt hier **nicht** – nur deren Git-Regeln (Repo bleibt privat, keine Medien/Secrets committen).
Arbeite nur in diesem Ordner. Root-Dateien des Repos nicht ändern.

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
| `test/run_tests.sh` | Klangfilter + 52 Protokolltests (Simulator aus `amlib.h`) + 26 Ende-zu-Ende-Tests mit echter Oberfläche |

## Feste Regeln
- **Protokoll und Einstellungen sind ein Vertrag zwischen Firmware und App.** Änderungen an `amlib.h` (Befehle, JSON-Felder,
  `Settings`-Struct) immer in beiden Teilen nachziehen. `Settings` wird roh ins EEPROM geschrieben: Feldreihenfolge nicht
  ändern, neue Felder nur hinten anhängen und `static_assert(sizeof...)` in `os.cpp` anpassen. Bei inkompatibler Änderung
  `SET_MAGIC` erhöhen (setzt Einstellungen zurück).
- Jede Antwortzeile trägt `"re":"<BEFEHL>"` (ab 2.0.1). Die App verwirft nicht passende (verspätete) Antworten.
- Firmware-Version `AM_FW_VERSION` (amlib.h) und App-Version `appVersion` (main.go, `res/app.rc`) bei jeder Auslieferung erhöhen.
  `firmware/build.sh` kopiert die UF2 automatisch nach `app/fw/` (die App bringt die Firmware für Updates mit).
- Nach jeder Änderung: `test/run_tests.sh` muss grün sein (Port 47391 frei, also AlpenMesh Studio vorher schließen).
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
cd "AlpenMesh Studio"
firmware/build.sh                     # Firmware -> firmware/*.uf2 und app/fw/
app/build_all.sh                      # dist/: Windows-exe, Mac-Apps (+ zip)
open "dist/mac_arm64/AlpenMesh Studio.app"
test/run_tests.sh                     # e2e braucht: pip3 install playwright && python3 -m playwright install chromium
```
Go-Abhängigkeiten liegen gekürzt in `app/third_party` (go.bug.st/serial 1.6.2, creack/goselect, golang.org/x/sys 0.25.0),
weil der Erstellungsrechner keinen Go-Proxy hatte. Auf normale Module umstellen geht mit
`go mod edit -dropreplace=...` für alle drei, dann `go mod tidy`, dann `third_party/` löschen.
