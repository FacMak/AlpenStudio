package main

// Titelliste einer Playlist bzw. eines Albums holen: Spotify (offizielle Web-API mit Anmeldung des Nutzers),
// Apple Music (oeffentliche Seite music.apple.com) oder eingefuegter Text. Es werden nur Titel/Interpreten gelesen,
// keine Musik.

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type playlist struct {
	Name   string    `json:"name"`
	Source string    `json:"source"`
	Tracks []plTrack `json:"tracks"`
	Note   string    `json:"note,omitempty"`
}

var httpc = &http.Client{Timeout: 25 * time.Second}

type linkKind struct{ Service, Kind, ID string }

var (
	reSpotifyURL = regexp.MustCompile(`^https?://open\.spotify\.com/(?:intl-[a-zA-Z-]+/)?(?:embed/)?(playlist|album|track)/([A-Za-z0-9]{10,40})`)
	reSpotifyURI = regexp.MustCompile(`^spotify:(playlist|album|track):([A-Za-z0-9]{10,40})$`)
	reAppleURL   = regexp.MustCompile(`^https?://(?:music|itunes)\.apple\.com/[a-z]{2}(?:-[a-z]{2})?/(playlist|album|song)/`)
)

func parseLink(s string) (linkKind, error) {
	s = strings.TrimSpace(s)
	if m := reSpotifyURL.FindStringSubmatch(s); m != nil {
		return linkKind{"spotify", m[1], m[2]}, nil
	}
	if m := reSpotifyURI.FindStringSubmatch(s); m != nil {
		return linkKind{"spotify", m[1], m[2]}, nil
	}
	if m := reAppleURL.FindStringSubmatch(s); m != nil {
		return linkKind{"apple", m[1], s}, nil
	}
	if strings.Contains(s, "spotify.link/") || strings.Contains(s, "spoti.fi/") {
		return linkKind{}, errors.New("Kurzlink: bitte in Spotify „Teilen → Link kopieren“ verwenden (beginnt mit open.spotify.com)")
	}
	return linkKind{}, errors.New("Kein Spotify- oder Apple-Music-Link (erwartet open.spotify.com/... oder music.apple.com/...)")
}

// ---------------- Eingefuegter Text: eine Zeile pro Lied, "Interpret - Titel" (oder Titel<TAB>Interpret aus der Musik-App)

func parseTextList(s string) playlist {
	pl := playlist{Name: "Playlist", Source: "text"}
	for _, line := range strings.Split(strings.ReplaceAll(s, "\r", ""), "\n") {
		line = strings.TrimSpace(line)
		line = reTrackNo.ReplaceAllString(line, "")
		if line == "" {
			continue
		}
		var tr plTrack
		if f := strings.Split(line, "\t"); len(f) >= 2 { // Musik-App: Name, Interpret, ...
			tr = plTrack{Title: strings.TrimSpace(f[0]), Artists: []string{strings.TrimSpace(f[1])}}
			if strings.EqualFold(tr.Title, "Name") && (strings.EqualFold(tr.Artists[0], "Artist") || strings.EqualFold(tr.Artists[0], "Interpret")) {
				continue // Kopfzeile
			}
		} else if a, t, ok := cutDash(line); ok {
			tr = plTrack{Title: t, Artists: []string{a}}
		} else {
			tr = plTrack{Title: line}
		}
		pl.Tracks = append(pl.Tracks, tr)
	}
	return pl
}

func cutDash(s string) (string, string, bool) {
	for _, sep := range []string{" - ", " – ", " — "} {
		if a, t, ok := strings.Cut(s, sep); ok {
			return strings.TrimSpace(a), strings.TrimSpace(t), true
		}
	}
	return "", "", false
}

// ---------------- Apple Music: oeffentliche Seite. Sucht Lieder in den eingebetteten Daten
// (serialized-server-data: Objekte mit title + artistName; schema.org: MusicRecording).

var (
	reScriptJSON = regexp.MustCompile(`(?s)<script[^>]*type="application/(?:ld\+)?json"[^>]*>(.*?)</script>`)
	reOGTitle    = regexp.MustCompile(`<meta[^>]+property="og:title"[^>]+content="([^"]*)"`)
)

var appleGet = func(u string) ([]byte, error) {
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
	req.Header.Set("Accept-Language", "de-DE,de;q=0.9,en;q=0.5")
	r, err := httpc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Apple Music nicht erreichbar: %v", err)
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return nil, fmt.Errorf("Apple Music antwortet %d – ist die Playlist öffentlich?", r.StatusCode)
	}
	return io.ReadAll(io.LimitReader(r.Body, 20<<20))
}

func appleResolve(u string) (playlist, error) {
	b, err := appleGet(u)
	if err != nil {
		return playlist{}, err
	}
	pl := parseApplePage(string(b))
	if len(pl.Tracks) == 0 {
		return pl, errors.New("Auf der Apple-Music-Seite wurden keine Lieder gefunden (Seitenaufbau unbekannt oder Playlist privat). Ausweg: Titelliste einfügen")
	}
	return pl, nil
}

func parseApplePage(page string) playlist {
	pl := playlist{Source: "apple"}
	if m := reOGTitle.FindStringSubmatch(page); m != nil {
		pl.Name = cleanAppleTitle(html.UnescapeString(m[1]))
	}
	var server, schema []plTrack
	for _, m := range reScriptJSON.FindAllStringSubmatch(page, -1) {
		var v any
		if json.Unmarshal([]byte(html.UnescapeString(m[1])), &v) != nil && json.Unmarshal([]byte(m[1]), &v) != nil {
			continue
		}
		seen := map[string]bool{}
		walkJSON(v, func(o map[string]any) {
			// serialized-server-data: Liedzeilen haben title + artistName
			if t, ok := o["title"].(string); ok {
				if a, ok := o["artistName"].(string); ok && t != "" && looksLikeSong(o) {
					tr := plTrack{Title: t, Artists: []string{a}}
					if d, ok := o["duration"].(float64); ok {
						tr.DurMs = int(d)
					}
					k := strings.ToLower(t + "\x00" + a)
					if !seen[k] {
						seen[k] = true
						server = append(server, tr)
					}
				}
			}
			// schema.org
			if typ, _ := o["@type"].(string); typ == "MusicRecording" {
				if n, ok := o["name"].(string); ok && n != "" {
					tr := plTrack{Title: n, Artists: ldArtists(o["byArtist"])}
					tr.DurMs = isoDurMs(o["duration"])
					schema = append(schema, tr)
				}
			}
			if typ, _ := o["@type"].(string); (typ == "MusicPlaylist" || typ == "MusicAlbum") && pl.Name == "" {
				pl.Name, _ = o["name"].(string)
			}
		})
	}
	// die Quelle mit mehr Liedern nehmen; schema.org ohne Interpreten nur als Ersatz
	pl.Tracks = server
	if len(schema) > len(server) {
		pl.Tracks = schema
	}
	if pl.Name == "" {
		pl.Name = "Apple-Music-Playlist"
	}
	return pl
}

// Kopfzeile (Album/Playlist) hat auch title + artistName; Liedzeilen haben eine Dauer, Liednummer oder Art "song"
func looksLikeSong(o map[string]any) bool {
	if _, ok := o["duration"].(float64); ok {
		return true
	}
	if _, ok := o["trackNumber"].(float64); ok {
		return true
	}
	if cd, ok := o["contentDescriptor"].(map[string]any); ok {
		if k, _ := cd["kind"].(string); k == "song" {
			return true
		}
	}
	return false
}

func cleanAppleTitle(s string) string {
	for _, suf := range []string{" – Apple Music", " - Apple Music", " auf Apple Music", " on Apple Music"} {
		s = strings.TrimSuffix(s, suf)
	}
	return strings.TrimSpace(s)
}

func walkJSON(v any, fn func(map[string]any)) {
	switch x := v.(type) {
	case map[string]any:
		fn(x)
		for _, c := range x {
			walkJSON(c, fn)
		}
	case []any:
		for _, c := range x {
			walkJSON(c, fn)
		}
	}
}

func ldArtists(v any) []string {
	var out []string
	walk := func(o any) {
		switch a := o.(type) {
		case map[string]any:
			if n, ok := a["name"].(string); ok {
				out = append(out, n)
			}
		case string:
			out = append(out, a)
		}
	}
	if arr, ok := v.([]any); ok {
		for _, x := range arr {
			walk(x)
		}
	} else {
		walk(v)
	}
	return out
}

var reISODur = regexp.MustCompile(`^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$`)

func isoDurMs(v any) int {
	s, _ := v.(string)
	m := reISODur.FindStringSubmatch(s)
	if m == nil {
		return 0
	}
	h, _ := strconv.Atoi(m[1])
	mi, _ := strconv.Atoi(m[2])
	sec, _ := strconv.ParseFloat(m[3], 64)
	return int((float64(h*3600+mi*60) + sec) * 1000)
}

// ---------------- Spotify: Titel ueber die offizielle Web-API mit dem Zugang des Nutzers (spotify.go)

var spotifyAPI = "https://api.spotify.com/v1"

func spotifyResolve(sp *spotifyAuth, k linkKind) (playlist, error) {
	tok, err := sp.accessToken()
	if err != nil {
		return playlist{}, err
	}
	get := func(u string, v any) error {
		req, _ := http.NewRequest("GET", u, nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		r, err := httpc.Do(req)
		if err != nil {
			return fmt.Errorf("Spotify nicht erreichbar: %v", err)
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(r.Body, 8<<20))
		switch {
		case r.StatusCode == 401:
			return errors.New("Spotify-Anmeldung abgelaufen – bitte neu mit Spotify anmelden")
		case r.StatusCode == 403 || r.StatusCode == 404:
			if k.Kind == "playlist" {
				return errors.New("Spotify gibt die Lieder nur für eigene oder gemeinsame Playlists heraus. Tipp: In Spotify alle Lieder der Playlist markieren → „Zu Playlist hinzufügen“ → „Neue Playlist“ und deren Link verwenden")
			}
			return fmt.Errorf("Spotify antwortet %d", r.StatusCode)
		case r.StatusCode != 200:
			return fmt.Errorf("Spotify antwortet %d: %s", r.StatusCode, strings.TrimSpace(string(b[:min(len(b), 200)])))
		}
		return json.Unmarshal(b, v)
	}
	type spTrack struct {
		Type    string `json:"type"`
		Name    string `json:"name"`
		Dur     int    `json:"duration_ms"`
		IsLocal bool   `json:"is_local"`
		Artists []struct {
			Name string `json:"name"`
		} `json:"artists"`
		Album struct {
			Name string `json:"name"`
		} `json:"album"`
		ExternalIDs struct {
			ISRC string `json:"isrc"`
		} `json:"external_ids"`
	}
	conv := func(t *spTrack) (plTrack, bool) {
		if t == nil || t.Name == "" || (t.Type != "" && t.Type != "track") {
			return plTrack{}, false
		}
		tr := plTrack{Title: t.Name, Album: t.Album.Name, DurMs: t.Dur, ISRC: t.ExternalIDs.ISRC}
		for _, a := range t.Artists {
			tr.Artists = append(tr.Artists, a.Name)
		}
		return tr, true
	}
	pl := playlist{Source: "spotify"}
	switch k.Kind {
	case "track":
		var t spTrack
		if err := get(spotifyAPI+"/tracks/"+k.ID, &t); err != nil {
			return pl, err
		}
		if tr, ok := conv(&t); ok {
			pl.Name, pl.Tracks = tr.Title, []plTrack{tr}
		}
	case "album":
		var a struct {
			Name string `json:"name"`
		}
		if err := get(spotifyAPI+"/albums/"+k.ID, &a); err != nil {
			return pl, err
		}
		pl.Name = a.Name
		for u := spotifyAPI + "/albums/" + k.ID + "/tracks?limit=50"; u != ""; {
			var page struct {
				Items []spTrack `json:"items"`
				Next  string    `json:"next"`
			}
			if err := get(u, &page); err != nil {
				return pl, err
			}
			for i := range page.Items {
				page.Items[i].Album.Name = a.Name
				if tr, ok := conv(&page.Items[i]); ok {
					pl.Tracks = append(pl.Tracks, tr)
				}
			}
			u = page.Next
		}
	case "playlist":
		var p struct {
			Name string `json:"name"`
		}
		if err := get(spotifyAPI+"/playlists/"+k.ID+"?fields=name", &p); err != nil {
			return pl, err
		}
		pl.Name = p.Name
		skipped := 0
		// seit Februar 2026: /items, Eintrag in "item" (vorher /tracks mit "track") - beides lesen
		for u := spotifyAPI + "/playlists/" + k.ID + "/items?limit=50"; u != ""; {
			var page struct {
				Items []struct {
					Item  *spTrack `json:"item"`
					Track *spTrack `json:"track"`
				} `json:"items"`
				Next string `json:"next"`
			}
			if err := get(u, &page); err != nil {
				return pl, err
			}
			for _, it := range page.Items {
				t := it.Item
				if t == nil {
					t = it.Track
				}
				if tr, ok := conv(t); ok {
					pl.Tracks = append(pl.Tracks, tr)
				} else {
					skipped++
				}
			}
			u = page.Next
		}
		if skipped > 0 {
			pl.Note = fmt.Sprintf("%d Einträge übersprungen (Podcast-Folgen oder nicht verfügbar)", skipped)
		}
	}
	if len(pl.Tracks) == 0 {
		return pl, errors.New("Spotify hat keine Lieder geliefert")
	}
	return pl, nil
}
