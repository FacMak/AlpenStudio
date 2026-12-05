# Eigene Musikquelle (AlpenMesh ab 1.2.0)

Die Playlists in AlpenMesh holen von Spotify/Apple Music nur die **Titelliste**. Lieder, die nicht in „Deine Musik“ liegen,
kann eine **eigene Datei des Nutzers** besorgen, z. B. von seinem Server oder NAS. AlpenMesh liefert dafür nur die
Schnittstelle. Woher die Datei die Musik nimmt, entscheidet und verantwortet der Nutzer; AlpenMesh lädt selbst nichts von
Musikdiensten und nimmt keine kopiergeschützten Dateien an.

## Einrichten
1. AlpenMesh → **Playlists** → Karte **Eigene Musikquelle** → **Ordner öffnen**
   (Mac: `~/Library/Application Support/AlpenMeshStudio`, Windows: `%APPDATA%\AlpenMeshStudio`).
2. Genau **eine** Datei `musikquelle.<endung>` hineinlegen. Ausgeführt wird sie je nach Endung mit:
   `.sh` → `/bin/sh`, `.bash`, `.zsh`, `.py` → `python3`, `.js`/`.mjs` → `node`, `.rb`, `.pl`, `.cmd`/`.bat` → `cmd /c`,
   `.ps1` → PowerShell, `.exe` oder ohne Endung → direkt (dann ausführbar machen: `chmod +x`).
3. Vorlage: [`vorlagen/musikquelle.sh`](../vorlagen/musikquelle.sh) – kopiert aus einem Ordner (Variante A) oder fragt
   einen Server per HTTP (Variante B, `SERVER=` setzen).

## Ablauf
Playlist laden → **„Fehlende von meiner Musikquelle holen (N)“**. AlpenMesh startet die Datei einmal für alle fehlenden
Lieder (Arbeitsordner = Zielordner, Abbruch über „Stopp“ oder nach 2 Stunden).

### Eingabe
- stdin, eine Zeile JSON:
  `{"version":1,"target":"<Zielordner>","tracks":[{"id":"3","title":"…","artists":["…"],"album":"…","durMs":215000,"isrc":"…"}]}`
  (`isrc` nur bei Spotify, `durMs`/`album` wenn bekannt)
- Umgebung: `AM_TARGET` (Zielordner), `AM_TRACKS_TSV` (dieselbe Liste als Tabelle
  `id<TAB>Titel<TAB>Interpreten<TAB>Album<TAB>ISRC<TAB>Dauer-ms`, Interpreten mit „, “ getrennt), `AM_SOURCE_VERSION=1`.
- Zielordner (Standard): `~/Music/AlpenMesh Musikquelle`. Er wird automatisch zu „Deine Musik“ hinzugefügt.

### Ausgabe (stdout, je Zeile)
- `<id><TAB><Pfad>` oder `{"id":"3","file":"<Pfad>"}` – Lied geliefert (Pfad absolut oder relativ zum Zielordner)
- `{"id":"3","error":"Text"}` – Lied nicht lieferbar
- `{"id":"3","progress":0.4}` – Fortschritt (optional)
- alle anderen Zeilen und stderr: Protokoll (Playlists → Eigene Musikquelle → Protokoll)

### Prüfung durch AlpenMesh
Gelieferte Dateien müssen in einem Musikordner liegen (Zielordner oder „Deine Musik“), ein abspielbares Format haben
(mp3, m4a, aac, flac, wav, ogg, opus, wma, aiff), kleiner als 512 MB und **nicht kopiergeschützt** sein (`.m4p`, MP4 mit
`drms`/`enca`). Sonst wird das Lied als Fehler markiert. Angenommene Dateien gelten für das Lied als sicherer Treffer und
werden wie alle anderen übertragen (nicht-MP3 → MP3 128 kbit/s).

Code: `app/musicsource.go`, Oberfläche `app/ui/index.html` (Abschnitt „Eigene Musikquelle“), Tests
`app/playlist_test.go` (`TestMusicSource*`) und `test/e2e.py`.
