package main

// HTTP-Teil fuer "Playlist-Link": Titelliste holen, mit eigener Musik abgleichen, gefundene Dateien aufs Geraet kopieren.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

func (a *api) playlistRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/pl/state", a.auth(a.plState))
	mux.HandleFunc("/api/pl/folders", a.auth(a.plFolders))
	mux.HandleFunc("/api/pl/scan", a.auth(a.plScan))
	mux.HandleFunc("/api/pl/spotify", a.auth(a.plSpotify))
	mux.HandleFunc("/api/pl/resolve", a.auth(a.plResolve))
	mux.HandleFunc("/api/pl/copy", a.auth(a.plCopy))
	mux.HandleFunc("/api/pl/folder", a.auth(a.plFolderName))
	mux.HandleFunc("/api/pl/source", a.auth(a.plSource))
	mux.HandleFunc("/spotify/callback", a.spotifyCallback)
}

func readReq(r *http.Request, v any) error {
	if r.Method != http.MethodPost {
		return errors.New("POST erwartet")
	}
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
}

func (a *api) plState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, map[string]any{"lib": a.lib.state(), "spotify": a.sp.status(), "ffmpeg": ffmpegPath != ""})
}

func (a *api) plFolders(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Folders []string `json:"folders"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	for _, f := range req.Folders {
		if f = strings.TrimSpace(f); f != "" && !filepath.IsAbs(f) {
			writeErr(w, 200, fmt.Errorf("„%s“: bitte den vollständigen Pfad angeben (z. B. /Users/name/Music oder D:\\Musik)", f))
			return
		}
	}
	a.lib.setFolders(req.Folders)
	go a.lib.scan()
	writeJSON(w, map[string]any{"ok": true, "lib": a.lib.state()})
}

func (a *api) plScan(w http.ResponseWriter, r *http.Request) {
	go a.lib.scan()
	writeJSON(w, map[string]any{"ok": true})
}

func (a *api) plSpotify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Do       string `json:"do"`
		ClientID string `json:"clientId"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	switch req.Do {
	case "clientId":
		if err := a.sp.setClientID(req.ClientID); err != nil {
			writeErr(w, 200, err)
			return
		}
	case "login":
		u, err := a.sp.loginURL()
		if err != nil {
			writeErr(w, 200, err)
			return
		}
		openExternal(u)
		writeJSON(w, map[string]any{"ok": true, "url": u, "spotify": a.sp.status()})
		return
	case "logout":
		a.sp.logout()
	default:
		writeErr(w, 400, errors.New("unbekannte Aktion"))
		return
	}
	writeJSON(w, map[string]any{"ok": true, "spotify": a.sp.status()})
}

// Rueckleitung von accounts.spotify.com im Browser des Nutzers (ohne Token, geschuetzt ueber state + PKCE)
func (a *api) spotifyCallback(w http.ResponseWriter, r *http.Request) {
	if r.Host != listenAddr {
		http.NotFound(w, r)
		return
	}
	q := r.URL.Query()
	if err := a.sp.callback(q.Get("code"), q.Get("state"), q.Get("error")); err != nil {
		spotifyCallbackPage(w, false, err.Error())
		return
	}
	spotifyCallbackPage(w, true, "AlpenMesh kann jetzt die Lieder deiner Spotify-Playlists lesen.")
}

type plRow struct {
	plTrack
	Match *plMatch `json:"match,omitempty"`
}

func (a *api) plResolve(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL  string `json:"url"`
		Text string `json:"text"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	var pl playlist
	var err error
	if strings.TrimSpace(req.Text) != "" {
		pl = parseTextList(req.Text)
	} else {
		var k linkKind
		if k, err = parseLink(req.URL); err == nil {
			if k.Service == "spotify" {
				pl, err = spotifyResolve(a.sp, k)
			} else {
				pl, err = appleResolve(k.ID)
			}
		}
	}
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	if len(pl.Tracks) > 2000 {
		pl.Tracks = pl.Tracks[:2000]
		pl.Note = strings.TrimSpace(pl.Note + " Nur die ersten 2000 Lieder.")
	}
	if a.lib.state().ScanAt == 0 {
		a.lib.scan() // erstes Mal: eigene Musik einlesen
	}
	rows := make([]plRow, len(pl.Tracks))
	found := 0
	for i, t := range pl.Tracks {
		rows[i] = plRow{plTrack: t, Match: a.lib.match(t)}
		if rows[i].Match != nil && !rows[i].Match.Protected {
			found++
		}
	}
	writeJSON(w, map[string]any{"ok": true, "name": pl.Name, "source": pl.Source, "note": pl.Note, "tracks": rows,
		"found": found, "lib": a.lib.state()})
}

var fatBad = strings.NewReplacer("/", "-", "\\", "-", ":", " ", "*", " ", "?", "", "\"", "'", "<", "(", ">", ")", "|", "-")

// Teil eines Datei-/Ordnernamens fuer die FAT-Karte: verbotene Zeichen ersetzen, Laenge begrenzen
func fatName(s string, maxBytes int) string {
	s = fatBad.Replace(s)
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	for len(s) > maxBytes {
		_, n := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-n]
	}
	return strings.Trim(s, " .")
}

// Ziel auf der Karte: /<Ordner>/<Nr> <Interpret> - <Titel>.<ext>; Nummer mit fuehrenden Nullen, damit die
// alphabetische Wiedergabe der Playlist-Reihenfolge folgt
func plTarget(folder string, no, total int, artist, title, ext string) string {
	width := len(fmt.Sprint(total))
	if width < 2 {
		width = 2
	}
	folder = plFolder(folder)
	name := title
	if artist != "" {
		name = artist + " - " + title
	}
	prefix := fmt.Sprintf("/%s/%0*d ", folder, width, no)
	room := 180 - len(prefix) - len(ext)
	n := fatName(name, room)
	if n == "" {
		n = "Lied"
	}
	return prefix + n + strings.ToLower(ext)
}

func plFolder(f string) string {
	if f = fatName(f, 60); f == "" {
		return "Playlist"
	}
	return f
}

func (a *api) plFolderName(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Folder string `json:"folder"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "name": plFolder(req.Folder)})
}

func (a *api) plCopy(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Src    string `json:"src"`
		Folder string `json:"folder"`
		No     int    `json:"no"`
		Total  int    `json:"total"`
		Artist string `json:"artist"`
		Title  string `json:"title"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	e := a.lib.has(req.Src) // nur Dateien aus den eingestellten Musikordnern
	if e == nil {
		writeErr(w, 200, errors.New("Datei ist nicht in deiner eingelesenen Musik"))
		return
	}
	if e.Protected {
		writeErr(w, 200, errors.New("kopiergeschützt (Apple-Music-Abo) – nicht übertragbar"))
		return
	}
	if e.Size > 512<<20 {
		writeErr(w, 200, errors.New("Datei zu groß"))
		return
	}
	data, err := os.ReadFile(e.Path)
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	dst := plTarget(req.Folder, req.No, req.Total, req.Artist, req.Title, path.Ext(filepath.ToSlash(e.Path)))
	dst, size, err := a.putFile(dst, data)
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": dst, "size": size})
}

// Eigene Musikquelle (musicsource.go): Zustand lesen (GET) oder starten/stoppen/Ordner zeigen (POST)
func (a *api) plSource(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, a.src.state())
		return
	}
	var req struct {
		Do     string     `json:"do"`
		Tracks []srcTrack `json:"tracks"`
	}
	if err := readReq(r, &req); err != nil {
		writeErr(w, 400, err)
		return
	}
	switch req.Do {
	case "start":
		if len(req.Tracks) > 2000 {
			writeErr(w, 400, errors.New("zu viele Lieder"))
			return
		}
		if err := a.src.start(req.Tracks); err != nil {
			writeErr(w, 200, err)
			return
		}
	case "stop":
		a.src.stop()
	case "open": // Ordner fuer musikquelle.* im Finder/Explorer zeigen
		_ = os.MkdirAll(a.src.dir, 0o755)
		openExternal(a.src.dir)
	default:
		writeErr(w, 400, errors.New("unbekannte Aktion"))
		return
	}
	writeJSON(w, map[string]any{"ok": true, "source": a.src.state()})
}
