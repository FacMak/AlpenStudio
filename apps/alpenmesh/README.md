# AlpenMesh Light 2 OS 2.0.2 + AlpenMesh Studio 1.2.1 (Stand 05.12.2026)

> **Neu: in AlpenStudio eingebaut.** Normalerweise brauchst du kein eigenes Programm mehr: AlpenStudio öffnen →
> Seitenleiste **Geräte → AlpenMesh Player**. Alles unten unter „AlpenMesh Studio“ (Wiedergabe, Musik, Klang, Einstellungen,
> Gerät/Firmware) steht dort genauso zur Verfügung, im AlpenStudio-Fenster. Das eigenständige Programm (Abschnitt 1 und 4)
> funktioniert weiter, darf aber nicht gleichzeitig mit AlpenStudio laufen.

Neues Betriebssystem für den AlpenMesh Light 2 (läuft auch auf dem Light Mini Rev C, gleiche Pins) und das
PC-Programm **AlpenMesh Studio** für Windows und Mac. Am PC läuft der Zugriff auf das Gerät nur über die App –
die microSD erscheint nicht als Laufwerk.

## 1. Installieren
1. `AlpenMesh_Studio_Setup_1.0.2.exe` ausführen (entsteht mit `app/build_all.sh` + `installer/build_installer.sh` in `dist/`) (keine Administratorrechte nötig). Legt Startmenü- und
   Desktop-Verknüpfung an. Windows SmartScreen kann warnen („Unbekannter Herausgeber“) → *Weitere Informationen* → *Trotzdem ausführen*.
2. AlpenMesh Studio starten, Gerät mit USB-C-**Daten**kabel anstecken.
3. Läuft auf dem Gerät noch die alte Firmware, zeigt die App „Ein Gerät antwortet nicht“ → **Neue Firmware aufspielen**
   → am Gerät **+ und − gleichzeitig 3 s halten**. Die App findet das Laufwerk RPI-RP2 und kopiert die Firmware selbst.
   Notfall (keine Reaktion): USB ab, Pads BOOT + GND verbinden, USB an.
   Ohne App: Windows `firmware\FIRMWARE_OS_AUFSPIELEN.bat`, Mac `firmware/build.sh --flash`.

Die Firmware ist mit „W25Q080 QSPI /4“ (halber Flash-Takt) gebaut – passt für Light 2 und für Light-Mini-Platine 1.

## 2. Bedienung am Gerät (wie bisher, Neues mit ★)
| Taste | kurz | lang |
| --- | --- | --- |
| Play | Play / Pause | 1 s (aus) = Ein, 2 s = Aus |
| + | lauter | nächstes Lied |
| − | leiser | voriges Lied |
| ★ + und − zusammen | Akkustand als Pieptöne (4 = voll, 3, 2, 1 = fast leer) | 3 s am USB = Bootloader |

★ Pieptöne (abschaltbar): Ein/Aus, Lautstärke-Grenze erreicht, Akku fast leer (alle 5 min), Karte gezogen.
★ Weiter an der letzten Stelle im Lied (auch nach Aus/Ein).

## 3. AlpenMesh Studio
- **Wiedergabe:** aktuelles Lied, Fortschritt, Play/Pause/vor/zurück, Lautstärke, Ein/Aus, Akku (%, Spannung, Laden, Chip-Temperatur).
- **Musik:** Dateien und Ordner auf der Karte ansehen, hochladen (Knopf oder ins Fenster ziehen, auch ganze Ordner),
  löschen, umbenennen/verschieben, Ordner anlegen, auf den PC laden, freier Speicher, Wiedergabeliste mit Suche
  und „dieses Lied spielen“. m4a/flac/wav/ogg … werden in MP3 umgewandelt (128 kbit/s, 44,1 kHz, Lautheit angeglichen,
  wie MUSIK_FUER_ALPENMESH.bat), wenn ffmpeg gefunden wird (PATH, neben der App oder `Downloads\M4A_zu_MP3`).
  Während Dateiänderungen pausiert die Musik am Gerät.
- **Musik → „Alle Songs löschen“ (neu in 1.2.1):** löscht nach einer Rückfrage (mit Anzahl und Größe) alle MP3-Lieder auf der
  ganzen Karte, mit Fortschrittsbalken und Stopp-Knopf. Andere Dateien bleiben, Ordner, die dadurch leer werden, kommen weg.
  Kann nicht rückgängig gemacht werden. Funktioniert mit der vorhandenen Firmware 2.0.2.
- **Playlists (neu in 1.1.0, eigener Bereich in der Seitenleiste, geht auch ohne angestecktes Gerät):** Spotify- oder Apple-Music-Link einfügen (Playlist oder Album) → AlpenMesh holt
  die **Titelliste** und sucht die Lieder in **deiner eigenen Musik** auf diesem Rechner (Ordner einstellbar, Mac-Standard
  `~/Music` mit der Musik-App-Mediathek). Gefundene Lieder kommen nummeriert in einen Ordner auf der Karte
  (`/Playlistname/01 Interpret - Titel.mp3`), auf Wunsch gleich als Abspielordner mit Zufall aus, also in Playlist-Reihenfolge.
  Fehlende Titel werden angezeigt und lassen sich als Liste kopieren. Ohne Gerät kannst du Playlists schon zu Hause abgleichen;
  das Ergebnis bleibt gespeichert, „Übertragen“ geht, sobald das Gerät angesteckt ist.
  - **Keine Musik von Spotify/Apple Music:** Deren Lieder sind kopiergeschützt (DRM) und werden nicht heruntergeladen.
    Kopiert werden nur Dateien, die du selbst hast (MP3, gekaufte iTunes-Titel .m4a, CD-Rips, FLAC …).
    Apple-Music-Abo-Titel (.m4p) sind geschützt und werden als „kopiergeschützt“ übersprungen.
  - **Spotify einmal einrichten:** developer.spotify.com/dashboard → „Create app“ → Redirect URI genau
    `http://127.0.0.1:47391/spotify/callback`, „Web API“ ankreuzen → Client ID in AlpenMesh eintragen → „Mit Spotify
    anmelden“. Spotify liefert seit Februar 2026 nur Lieder **eigener oder gemeinsamer** Playlists (fremde Playlist: in
    Spotify alle Lieder markieren → „Zu Playlist hinzufügen“ → „Neue Playlist“) und verlangt für Entwickler-Apps ein
    Premium-Konto des App-Besitzers.
  - **Apple Music:** öffentlicher Playlist-/Album-Link (Teilen → Link kopieren), keine Anmeldung.
  - Ausweg ohne Dienst: „Titelliste einfügen“ (eine Zeile pro Lied: `Interpret - Titel`).
  - **Eigene Musikquelle (1.2.0):** Lieder, die nicht in deiner Musik sind, holt auf Knopfdruck („Fehlende von meiner
    Musikquelle holen“) eine Datei, die du selbst hinzufügst: `musikquelle.sh` (oder .py, .js, .cmd, .ps1, .exe) in den
    AlpenMesh-Ordner legen (Playlists → Eigene Musikquelle → „Ordner öffnen“). Sie bekommt Titel, Interpret, Album, ISRC
    und legt die Dateien ab, z. B. von deinem Server. Vorlage: `vorlagen/musikquelle.sh`, Schnittstelle: `docs/MUSIKQUELLE.md`.
- **Klang:** Bass (−6…+9 dB, unter ca. 340 Hz), Höhen (−6…+6 dB, über ca. 2 kHz), Balance, Mono, Vorlagen.
- **Einstellungen:** Gerätename, Lautstärke-Grenze (Gehörschutz), Start-Lautstärke, Shuffle, Fortsetzen,
  Pieptöne, LED beim Spielen, Selbstabschaltung (nie/5–120 min), Abspielordner.
- **Gerät:** Firmware-Version, Seriennummer, Spielzeit-Statistik, Firmware-Update (eingebaut oder eigene UF2),
  Neustart, Werkseinstellungen, Protokoll des Geräts.

## 4. Mac
`app/build_all.sh` erzeugt `dist/AlpenMesh_Studio_1.0.2_Mac_AppleSilicon.zip` (M1–M5) bzw. `..._Mac_Intel.zip`. Entpacken, App nach *Programme* ziehen. Auf dem Mac selbst gebaut ist das Bundle bereits ad-hoc signiert.
Nicht von Apple beglaubigt: beim ersten Start Rechtsklick → *Öffnen*. Meldet macOS „beschädigt“:
`xattr -cr "/Applications/AlpenMesh Studio.app"` im Terminal. Das Fenster öffnet sich in Chrome/Edge (App-Modus),
sonst in Safari.

## 5. Technik
- Firmware: `firmware/AlpenMeshLight2_OS/` (`os.cpp` Gerät, `amlib.h` Protokoll/Einstellungen/Klang). Arduino-Pico 6.3.2,
  ESP8266Audio 2.4.1, 265 KB Programm, 17,9 KB RAM. Kompilieren: Mac/Linux `firmware/build.sh`, Windows `FIRMWARE_OS_KOMPILIEREN.bat`.
- USB: serielle Schnittstelle (CDC), Textprotokoll mit Prüfsumme (CRC32) für jede Datei; Datei wird erst als
  `.part` geschrieben und nach geprüfter Prüfsumme umbenannt → abgebrochene Übertragung hinterlässt nichts Halbes.
- Einstellungen im Flash (EEPROM-Bereich), geschrieben nur in der Pause oder zwischen zwei Liedern.
  Die Lautstärke aus C6 wird übernommen, alles andere startet mit Standardwerten.
- App: Go, eine Datei ohne Abhängigkeiten (Windows 7 MB, Installer 2,5 MB), Oberfläche im App-Fenster von Edge/Chrome,
  nur auf 127.0.0.1 mit Zufallsschlüssel erreichbar.

## 6. Stand
Siehe [`docs/STATUS.md`](docs/STATUS.md).
