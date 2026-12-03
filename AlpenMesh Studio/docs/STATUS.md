# AlpenMesh Studio – Status (03.12.2026)

| Teil | Version im Repo | Auf Markus' Geräten |
| --- | --- | --- |
| Firmware AlpenMesh Light 2 OS | **2.0.2** | 2.0.1 aufgespielt (Light Mini Rev C, Platine 2) |
| App AlpenMesh Studio | **1.0.2** (Windows, Mac arm64/amd64) | Windows 1.0.1 installiert, Mac noch nie gestartet |

## Verlauf
- **25.11. – 2.0.0 / 1.0.0:** Erstfassung. Protokoll, Einstellungen, Klang, Pieptöne, Fortsetzen, Datei-Upload per App, Firmware-Update aus der App.
- **26.11. – 2.0.1 / 1.0.1:** Unter Windows riss die Verbindung nach 6–15 s ab. Ursachen:
  1. Eine verspätete Antwort wurde als Antwort auf den nächsten Befehl gelesen („unbekanntes Gerät ''“).
  2. Das Gerät blockierte mehrere Sekunden. SD.begin ohne Karte braucht ca. 2 s und lief alle 2 s.

  Fix: Antwortkennung `re`, verspätete Antworten verwerfen, erst nach 3 STATUS-Zeitüberschreitungen trennen. Mit offener App
  liest das Gerät die Karte nur ein, wenn der Kartenschalter „steckt“ meldet. Diagnose in STATUS: `rst`, `lag`, `lagAt`,
  `heap`. App schreibt das Gerätelog in studio.log.
- **03.12. – 2.0.2 / 1.0.2:** studio.log vom Windows-PC (26.–29.11.) ausgewertet. Mit 2.0.1 ist die Verbindung **stabil**:
  - kein Watchdog-Neustart mehr. Alle Trennungen fallen mit „Start durch Strom an“ bzw. „Serial port not found“ zusammen, also Abstecken.
  - Fortsetzen an der Stelle funktioniert („fortgesetzt“), Upload und Löschen über die App funktionieren (183 → 182 Lieder).
  - **Fehler gefunden und behoben (2.0.2):** Beim Liedwechsel wurde kurz der neue Liedname mit der Position des alten Liedes
    gespeichert (`startTrack`: erst sichern, dann `cur` umsetzen). Bei Stromverlust direkt danach wäre das neue Lied mitten
    drin gestartet. 2.0.2 ist nur im Repo, noch nicht aufgespielt.

## Geprüft
- Im Container (Linux): Firmware kompiliert ohne Warnungen. `test/run_tests.sh`: Klangfilter-Frequenzgang, 52 Protokolltests
  (ASan/UBSan sauber), 26 Ende-zu-Ende-Tests mit echter App + Chrome. Dazu Blockade-Simulation (5 s bei jedem 4. STATUS) → bleibt verbunden.
- Windows (laut studio.log): App 1.0.1 verbindet, Firmware-Update aus der App 2.0.0 → 2.0.1 klappte („FERTIG: Firmware 2.0.1 läuft“),
  Upload/Löschen/Fortsetzen funktionieren.

## Offen
1. **Mac-App zum ersten Mal starten** (`app/build_all.sh`, dann `open "dist/mac_arm64/AlpenMesh Studio.app"`). Prüfen:
   Gerät wird unter `/dev/cu.usbmodem*` gefunden, Fenster öffnet in Chrome (App-Modus) bzw. Safari, Upload, Firmware-Update über `/Volumes/RPI-RP2`.
2. 2.0.2 aufs Gerät (App → Gerät → Firmware aktualisieren, oder `firmware/build.sh --flash`).
3. Karte einlesen blockiert 3,5–5 s bei 182 Liedern (`lagAt: karte einlesen`) → eine STATUS-Zeitüberschreitung (wird toleriert).
   Verbesserung: USB während `scanDir` bedienen (Achtung Reentrancy: nur lesende Befehle zulassen) oder Bibliothek auf der Karte zwischenspeichern.
4. Nicht gemessen: USB-Übertragungsrate (geschätzt 0,3–0,8 MB/s), Pieptöne/Klang im Helm, Bass +9 dB ohne Aussetzer (CPU), Laufzeit.
5. Light-2-Platinen (Rev A): Firmware läuft dort laut Pinbelegung gleich, ist aber noch nicht auf echter Light-2-Hardware getestet.
6. Hardware-Hinweis aus dem Chat (28.11.): Die MAX98357A-Ausgänge sind Brückenausgänge. Daher Stereo nur mit 4 Adern; 3 Adern mit
   gemeinsamer Rückleitung schließen die Verstärker kurz. 2 Adern = Mono (beide Lautsprecher parallel an L, in der App „Mono“ einschalten).

## Protokoll (Kurzfassung, Details im Kopf von `amlib.h`)
`HELLO`, `STATUS`, `GET`, `SET <key> <wert>`, `CMD <play|pause|toggle|next|prev|on|off|beep|vol N|track N>`, `TRACKS`, `LS`, `CARD`,
`RESCAN`, `MKDIR`, `RM`, `MV von<TAB>nach`, `PUT <größe> <crc32> <pfad>` (16-kB-Blöcke, je `+<summe>`), `GETF`, `BOOTSEL`, `REBOOT`, `FACTORY`.
Antwort immer genau eine Zeile `={...,"re":"<BEFEHL>"}`; andere Zeilen sind Gerätelog.
