#!/bin/sh
# Vorlage „Eigene Musikquelle“ für AlpenMesh (Playlists → „Fehlende von meiner Musikquelle holen“).
# Einrichten: diese Datei als „musikquelle.sh“ in den AlpenMesh-Ordner kopieren (in AlpenMesh: Playlists → Eigene Musikquelle →
# „Ordner öffnen“; Mac: ~/Library/Application Support/AlpenMeshStudio) und unten QUELLE bzw. SERVER anpassen.
# Beschreibung der Schnittstelle: apps/alpenmesh/docs/MUSIKQUELLE.md
#
# AlpenMesh übergibt:  AM_TRACKS_TSV  Tabelle der fehlenden Lieder: id<TAB>Titel<TAB>Interpreten<TAB>Album<TAB>ISRC<TAB>Dauer-ms
#                      AM_TARGET      Ordner, in den die Lieder gelegt werden (gehört danach zu „Deine Musik“)
# Rückmeldung je Lied auf stdout:  <id><TAB><Pfad der abgelegten Datei>.  Alles auf stderr erscheint im Protokoll.
# Nur eigene, ungeschützte Dateien (MP3, M4A ohne DRM, FLAC …); geschützte Dateien lehnt AlpenMesh ab.

QUELLE="${QUELLE:-/Volumes/Musik}"        # Variante A: Ordner, z. B. Freigabe deines Servers/NAS
SERVER="${SERVER:-}"                     # Variante B: Adresse deines Servers, z. B. https://mein-server.local/lied

TAB="$(printf '\t')"
sauber() { printf '%s' "$1" | tr '/:\\' '---' | cut -c1-120; }

while IFS="$TAB" read -r id titel interpreten album isrc dauer; do
  [ -n "$id" ] || continue
  name="$(sauber "$interpreten - $titel")"
  if [ -n "$SERVER" ]; then
    # Variante B: dein Server liefert die Datei zu Interpret/Titel/ISRC (Antwort = Audiodatei)
    ziel="$AM_TARGET/$name.mp3"
    if curl -fsS -G --data-urlencode "artist=$interpreten" --data-urlencode "title=$titel" --data-urlencode "isrc=$isrc" \
         "$SERVER" -o "$ziel"; then
      printf '%s\t%s\n' "$id" "$ziel"
    else
      rm -f "$ziel"; echo "nicht geliefert: $interpreten - $titel" >&2
    fi
  else
    # Variante A: im Ordner QUELLE nach einer Datei suchen, deren Name den Titel enthält
    treffer="$(find "$QUELLE" -type f \( -iname "*$titel*.mp3" -o -iname "*$titel*.m4a" -o -iname "*$titel*.flac" \) 2>/dev/null | head -n 1)"
    if [ -n "$treffer" ]; then
      ext="${treffer##*.}"; ziel="$AM_TARGET/$name.$ext"
      cp "$treffer" "$ziel" && printf '%s\t%s\n' "$id" "$ziel"
    else
      echo "nicht gefunden in $QUELLE: $interpreten - $titel" >&2
    fi
  fi
done < "$AM_TRACKS_TSV"
