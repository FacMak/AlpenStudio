# AlpenMesh Studio / AlpenMesh Player – Status (05.12.2026)

| Teil | Version im Repo | Auf Markus' Geräten |
| --- | --- | --- |
| Firmware AlpenMesh Light 2 OS | **2.0.2** | 2.0.1 aufgespielt (Light Mini Rev C, Platine 2) |
| App AlpenMesh Studio | **1.2.1** (in AlpenStudio eingebaut; eigenständig weiter baubar) | Windows 1.0.1 installiert, Mac noch nie gestartet |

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

- **04.12. – App 1.0.3 (Firmware unverändert 2.0.2):** in AlpenStudio eingebaut (Bereich „AlpenMesh Player“, Ordner jetzt
  `apps/alpenmesh/`). Neu nur: eingebetteter Modus `AM_EMBEDDED=1` (kein eigenes Fenster, URL bzw. `BUSY` auf stdout, Ende bei
  geschlossenem stdin) und AlpenStudio-Farben, wenn die Oberfläche mit `e=1` geöffnet wird.

- **05.12. – App 1.2.1 (Firmware unverändert 2.0.2): „Alle Songs löschen“.** Knopf unter Musik → Dateien. Die App sucht über `LS`
  alle `.mp3` auf der Karte, fragt mit Anzahl/Größe nach, löscht einzeln per `RM` (Fortschritt, Stopp) und entfernt danach nur
  Ordner, aus denen Lieder gelöscht wurden und die jetzt leer sind. Andere Dateien und vorher leere Ordner bleiben. Kein neuer
  Firmware-Befehl nötig.

- **05.12. – App 1.1.0 (Firmware unverändert 2.0.2): Playlist-Link.** Musik → „Playlist-Link“: Spotify- oder Apple-Music-Link
  (Playlist/Album) → Titelliste → Abgleich mit der **eigenen Musik** auf dem Rechner (`musiclib.go`, Tags aus ID3/MP4/FLAC
  in `tags.go`, Index `musikindex.json` im Konfigurationsordner) → gefundene Dateien nummeriert nach `/<Playlist>/NN Interpret - Titel.mp3`
  (`plapi.go`), danach Abspielordner + Zufall aus. Keine Firmware-Änderung (Gerät spielt alphabetisch).
  - Bewusst **kein Herunterladen** von Spotify/Apple Music (DRM, Nutzerentscheidung 05.12.: „Link + eigene Musik“).
    `.m4p` bzw. MP4 mit `drms`/`enca` gilt als geschützt und wird nicht kopiert.
  - Spotify (`spotify.go`): Anmeldung PKCE mit eigener Client-ID des Nutzers, Rückleitung `http://127.0.0.1:47391/spotify/callback`,
    nur Refresh-Token gespeichert (`spotify.json`, 0600). Liest `/playlists/{id}/items` (Feld `item`, alt `track`), Alben, Einzeltitel.
    Laut Berichten zur Spotify-Änderung Februar 2026 nur eigene/gemeinsame Playlists und Premium des App-Besitzers nötig.
  - Apple Music (`plsource.go`): öffentliche Seite, liest eingebettete Daten (`serialized-server-data`: title + artistName,
    schema.org `MusicRecording`). **Seitenaufbau nur nachgebildet**, echte Seite im Container nicht erreichbar.
  - Ausweg: Titelliste einfügen (`Interpret - Titel` je Zeile, auch Tab-Text aus der Musik-App).

- **05.12. – App 1.1.1:** Playlists als eigener Bereich, auch **ohne angestecktes Gerät** bedienbar (kein „Gerät anstecken“-Vorhang;
  Übertragen-Knopf wartet aufs Gerät; letztes Ergebnis bleibt nach Neustart erhalten). AlpenStudio: Absturz „Object has been
  destroyed“ beim Beenden am Mac behoben (Meldung des AlpenMesh-Programms an das schon geschlossene Fenster; `send()` prüft das
  Fenster, nach `stop()` keine Meldungen mehr; Test `apps/desktop/test/alpenmesh.test.ts`). Vom Nutzer am Mac gemeldet (Screenshot).

- **05.12. – App 1.2.0: Eigene Musikquelle** (`musicsource.go`, Vertrag `docs/MUSIKQUELLE.md`, Vorlage `vorlagen/musikquelle.sh`).
  Auf Wunsch des Nutzers: Die Beschaffung fehlender Lieder übernimmt eine Datei `musikquelle.*`, die er selbst in den
  Konfigurationsordner legt (Lieder laut Nutzer von seinem Server). AlpenMesh liefert nur die Schnittstelle: Liste (JSON auf
  stdin + TSV-Datei, inkl. ISRC von Spotify), nimmt gelieferte Dateien nur aus Musikordnern, abspielbar, < 512 MB und ohne DRM an.
  Kein Downloader für Musikdienste im Repo.

## Geprüft
- 05.12. im Container (Linux), App 1.2.1 (inkl. 1.2.0): `test/run_tests.sh` grün – 52 Protokolltests, Go-Tests und 55 Ende-zu-Ende-Prüfungen,
  davon neu: „Alle Songs löschen“ (Abbrechen löscht nichts, Rückfrage nennt Anzahl, alle MP3 weg, Textdateien und leerer Ordner
  bleiben, leer gewordene Ordner weg, Wiedergabeliste leer). Am echten Gerät: nicht geprüft.
- 05.12., App 1.2.0: Go-Tests grün (u. a. `TestMusicSource`: Tabellen-/JSON-Antwort, Fehler, Datei außerhalb, `.m4p`, fehlende
  Antwort, zwei Quellen, Stopp; nicht ausführbar), Ende-zu-Ende 49/49 (Musikquelle hinzufügen → 1 Lied geholt → 4 Lieder übertragen).
  Nicht geprüft: echte Musikquelle des Nutzers, Windows-Skripte (.cmd/.ps1).
- 05.12., App 1.1.1: Go-Tests grün, Ende-zu-Ende 45/45 (neu: Playlists ohne Gerät, Ergebnis nach Neuladen, Vorhang nur in Gerätebereichen).
- 05.12. im Container (Linux), App 1.1.0: `test/run_tests.sh` grün – 52 Protokolltests, 10 Go-Tests (ID3 v2.3/v2.4 UTF-16, MP4, FLAC
  mit echten ffmpeg-Dateien, Dateinamen-Ersatz, Abgleich inkl. Remaster/feat./Umlaute, PKCE-Ablauf und `/items` gegen nachgebildeten
  Spotify-Server, Apple-Seite nachgebildet, FAT-Namen) und 41 Ende-zu-Ende-Prüfungen, davon neu: Musikordner einlesen,
  Spotify-Anmeldung über die echte Rückleitung, Playlist abgleichen (3/5, 1 geschützt), Übertragung in Reihenfolge, m4a → MP3,
  Abspielordner gesetzt, Originale unverändert, fremde/geschützte Dateien über die Schnittstelle abgelehnt, Titelliste.
  **Nicht geprüft:** echtes Spotify (Konto, Developer-App, Premium-Pflicht), echte Apple-Music-Seite, große Mediatheken (Tempo
  des Einlesens), Mac-Musik-App-Ordner, echtes Gerät. Screenshots: `test/shots/9_playlist.png`, `10_playlist_fertig.png`.
- 04.12. im Container (Linux): `test/run_tests.sh` mit 1.0.3 komplett grün (52 Protokoll-, 26 Ende-zu-Ende-Tests). Eingebettet in
  AlpenStudio (Electron, xvfb) mit Simulator: verbunden, Name/Akku/Lieder angezeigt, beendet sich mit AlpenStudio
  (`docs/evidence/alpenmesh/` im Repo-Root).
- Im Container (Linux): Firmware kompiliert ohne Warnungen. `test/run_tests.sh`: Klangfilter-Frequenzgang, 52 Protokolltests
  (ASan/UBSan sauber), 26 Ende-zu-Ende-Tests mit echter App + Chrome. Dazu Blockade-Simulation (5 s bei jedem 4. STATUS) → bleibt verbunden.
- Windows (laut studio.log): App 1.0.1 verbindet, Firmware-Update aus der App 2.0.0 → 2.0.1 klappte („FERTIG: Firmware 2.0.1 läuft“),
  Upload/Löschen/Fortsetzen funktionieren.

## Offen
0. **Playlist-Link am Mac ausprobieren:** Apple-Music-Link (Seitenaufbau nur nachgebildet!), Spotify-App anlegen + anmelden,
   Musikordner (`~/Music`) einlesen, Übertragung aufs Gerät. Bei Fehlern die Meldung bzw. studio.log mitschicken.
1. **Am Mac zum ersten Mal starten – jetzt über AlpenStudio** (`npm run dist:mac` im Repo-Root, App starten → AlpenMesh Player). Prüfen:
   Gerät wird unter `/dev/cu.usbmodem*` gefunden, Upload (auch Ziehen ins Fenster), Herunterladen (Speichern-Dialog), Firmware-Update über `/Volumes/RPI-RP2`.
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
