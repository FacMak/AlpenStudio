package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

// ---------------- Tags

func id3v23(frames map[string]string, utf16Enc bool) []byte {
	var body []byte
	for id, v := range frames {
		var d []byte
		if utf16Enc {
			d = append(d, 1, 0xff, 0xfe)
			for _, u := range utf16.Encode([]rune(v)) {
				d = binary.LittleEndian.AppendUint16(d, u)
			}
			d = append(d, 0, 0)
		} else {
			d = append([]byte{0}, []byte(v)...)
		}
		h := []byte(id)
		h = binary.BigEndian.AppendUint32(h, uint32(len(d)))
		h = append(h, 0, 0)
		body = append(body, append(h, d...)...)
	}
	n := len(body)
	hdr := []byte{'I', 'D', '3', 3, 0, 0, byte(n >> 21 & 0x7f), byte(n >> 14 & 0x7f), byte(n >> 7 & 0x7f), byte(n & 0x7f)}
	return append(append(hdr, body...), make([]byte, 500)...)
}

func TestID3Handmade(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.mp3")
	_ = os.WriteFile(p, id3v23(map[string]string{"TIT2": "Über den Wolken", "TPE1": "Reinhard Mey"}, true), 0o644)
	tg := readTags(p)
	if tg.Title != "Über den Wolken" || tg.Artist != "Reinhard Mey" {
		t.Fatalf("UTF-16: %+v", tg)
	}
	_ = os.WriteFile(p, id3v23(map[string]string{"TIT2": "Skifoan", "TPE1": "Wolfgang Ambros"}, false), 0o644)
	if tg = readTags(p); tg.Title != "Skifoan" || tg.Artist != "Wolfgang Ambros" {
		t.Fatalf("Latin-1: %+v", tg)
	}
}

func TestFilenameFallback(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "DJ Ötzi", "Best Of", "07 Ein Stern.mp3")
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	_ = os.WriteFile(p, make([]byte, 300), 0o644)
	if tg := readTags(p); tg.Title != "Ein Stern" || tg.Artist != "DJ Ötzi" {
		t.Fatalf("Ordner-Ablage: %+v", tg)
	}
	p2 := filepath.Join(dir, "03 - Queen - Don't Stop Me Now.flac")
	_ = os.WriteFile(p2, []byte("nix"), 0o644)
	if tg := readTags(p2); tg.Title != "Don't Stop Me Now" || tg.Artist != "Queen" {
		t.Fatalf("Interpret - Titel: %+v", tg)
	}
	p3 := filepath.Join(dir, "geschuetzt.m4p")
	_ = os.WriteFile(p3, []byte("nix"), 0o644)
	if tg := readTags(p3); !tg.Protected {
		t.Fatal(".m4p muss als geschützt gelten")
	}
}

// Echte Dateien von ffmpeg (MP3 ID3v2.4, M4A, FLAC)
func TestTagsFFmpeg(t *testing.T) {
	ff := findFFmpeg()
	if ff == "" {
		t.Skip("ffmpeg fehlt")
	}
	dir := t.TempDir()
	for _, c := range []struct{ ext, codec string }{{".mp3", "libmp3lame"}, {".m4a", "aac"}, {".flac", "flac"}} {
		p := filepath.Join(dir, "a"+c.ext)
		out, err := exec.Command(ff, "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-c:a", c.codec,
			"-metadata", "title=Schifoan (Live)", "-metadata", "artist=Wolfgang Ambros & Band", "-metadata", "album=Ö3", p).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v %s", c.ext, err, out)
		}
		tg := readTags(p)
		if tg.Title != "Schifoan (Live)" || tg.Artist != "Wolfgang Ambros & Band" || tg.Album != "Ö3" || tg.Protected {
			t.Errorf("%s: %+v", c.ext, tg)
		}
	}
}

// ---------------- Abgleich

func testLib(entries ...*libEntry) *musicLib { return &musicLib{Entries: entries, ScanAt: 1} }

func TestMatch(t *testing.T) {
	l := testLib(
		&libEntry{Path: "/m/a.m4a", Title: "Don't Stop Me Now - Remastered 2011", Artist: "Queen"},
		&libEntry{Path: "/m/b.mp3", Title: "Skifoan", Artist: "Wolfgang Ambros"},
		&libEntry{Path: "/m/c.flac", Title: "Ein Stern (der deinen Namen trägt)", Artist: "DJ Ötzi & Nik P."},
		&libEntry{Path: "/m/d.mp3", Title: "Hello", Artist: "Adele"},
		&libEntry{Path: "/m/e.mp3", Title: "Hello", Artist: "Lionel Richie"},
		&libEntry{Path: "/m/f.mp3", Title: "Titanium", Artist: ""},
		&libEntry{Path: "/m/g.m4p", Title: "Levitating", Artist: "Dua Lipa", Protected: true},
	)
	cases := []struct {
		title   string
		artists []string
		want    string
		sure    bool
	}{
		{"Don’t Stop Me Now - 2011 Remaster", []string{"Queen"}, "/m/a.m4a", true},
		{"Schifoan", []string{"Wolfgang Ambros"}, "", false}, // anderer Titel (Schreibweise) -> nicht raten
		{"Skifoan", []string{"Wolfgang Ambros"}, "/m/b.mp3", true},
		{"Ein Stern (... der deinen Namen trägt)", []string{"DJ Ötzi", "Nik P."}, "/m/c.flac", true},
		{"Hello", []string{"Lionel Richie"}, "/m/e.mp3", true},
		{"Hello", []string{"Adele"}, "/m/d.mp3", true},
		{"Hello", []string{"Unbekannt"}, "", false},
		{"Titanium (feat. Sia)", []string{"David Guetta", "Sia"}, "/m/f.mp3", false},
		{"Levitating", []string{"Dua Lipa"}, "/m/g.m4p", true},
		{"Gibt es nicht", []string{"Niemand"}, "", false},
	}
	for _, c := range cases {
		m := l.match(plTrack{Title: c.title, Artists: c.artists})
		got := ""
		if m != nil {
			got = m.Path
		}
		if got != c.want || (m != nil && m.Sure != c.sure) {
			t.Errorf("%q/%v: %+v, erwartet %q sicher=%v", c.title, c.artists, m, c.want, c.sure)
		}
	}
	if m := l.match(plTrack{Title: "Levitating", Artists: []string{"Dua Lipa"}}); m == nil || !m.Protected {
		t.Error("geschützte Datei muss als geschützt gemeldet werden")
	}
}

func TestScan(t *testing.T) {
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, "Queen", "Jazz", ".versteckt"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "Queen", "Jazz", "12 Don't Stop Me Now.mp3"), make([]byte, 400), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "Queen", "Jazz", "cover.jpg"), []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "Queen", "Jazz", ".versteckt", "x.mp3"), []byte("x"), 0o644)
	l := &musicLib{file: filepath.Join(t.TempDir(), "idx.json"), Folders: []string{dir, filepath.Join(dir, "fehlt")}}
	l.scan()
	st := l.state()
	if st.Files != 1 || !strings.Contains(st.Err, "fehlt") {
		t.Fatalf("%+v", st)
	}
	if m := l.match(plTrack{Title: "Don't Stop Me Now", Artists: []string{"Queen"}}); m == nil {
		t.Fatal("nicht gefunden")
	}
	l2 := loadMusicLib(filepath.Dir(l.file))
	_ = l2
	b, _ := os.ReadFile(l.file)
	if !strings.Contains(string(b), "Don't Stop Me Now") {
		t.Fatal("Index nicht gespeichert")
	}
}

// ---------------- Links / Text / Apple

func TestParseLink(t *testing.T) {
	ok := map[string]linkKind{
		"https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc": {"spotify", "playlist", "37i9dQZF1DXcBWIGoYBM5M"},
		"https://open.spotify.com/intl-de/album/4aawyAB9vmqN3uQ7FjRGTy":   {"spotify", "album", "4aawyAB9vmqN3uQ7FjRGTy"},
		" spotify:playlist:37i9dQZF1DXcBWIGoYBM5M ":                       {"spotify", "playlist", "37i9dQZF1DXcBWIGoYBM5M"},
		"https://music.apple.com/de/playlist/ski-hits/pl.u-abc":           {"apple", "playlist", "https://music.apple.com/de/playlist/ski-hits/pl.u-abc"},
		"https://music.apple.com/at/album/jazz/1440650428":                {"apple", "album", "https://music.apple.com/at/album/jazz/1440650428"},
	}
	for in, want := range ok {
		got, err := parseLink(in)
		if err != nil || got != want {
			t.Errorf("%q: %+v %v", in, got, err)
		}
	}
	for _, bad := range []string{"https://example.com/playlist/x", "https://spotify.link/abc", ""} {
		if _, err := parseLink(bad); err == nil {
			t.Errorf("%q müsste abgelehnt werden", bad)
		}
	}
}

func TestParseText(t *testing.T) {
	pl := parseTextList("1. Queen - Don't Stop Me Now\r\n\nName\tInterpret\tAlbum\nSkifoan\tWolfgang Ambros\tA\nNur Titel\n")
	if len(pl.Tracks) != 3 || pl.Tracks[0].Artists[0] != "Queen" || pl.Tracks[0].Title != "Don't Stop Me Now" ||
		pl.Tracks[1].Title != "Skifoan" || pl.Tracks[1].Artists[0] != "Wolfgang Ambros" || pl.Tracks[2].Title != "Nur Titel" {
		t.Fatalf("%+v", pl.Tracks)
	}
}

// Aufbau nachgebildet (echte Apple-Seite war im Testcontainer nicht abrufbar - am Mac pruefen)
func TestParseApplePage(t *testing.T) {
	server := `<html><head><meta property="og:title" content="Ski &amp; Après – Apple Music"></head><body>
<script type="application/json" id="serialized-server-data">{"data":[{"sections":[{"items":[{"title":"Ski &amp; Après","artistName":"Markus"}]},
{"items":[{"title":"Skifoan","artistName":"Wolfgang Ambros","duration":215000},{"title":"Layla","artistName":"DJ Robin & Schürze","duration":180000,"trackNumber":1}]}]}]}</script></body></html>`
	pl := parseApplePage(server)
	if pl.Name != "Ski & Après" || len(pl.Tracks) != 2 || pl.Tracks[1].Artists[0] != "DJ Robin & Schürze" || pl.Tracks[0].DurMs != 215000 {
		t.Fatalf("server-data: %+v", pl)
	}
	ld := `<script name="schema:music-playlist" type="application/ld+json">{"@context":"http://schema.org","@type":"MusicPlaylist","name":"Hüttengaudi",
"track":[{"@type":"MusicRecording","name":"Skifoan","duration":"PT3M35S","byArtist":{"@type":"MusicGroup","name":"Wolfgang Ambros"}},
{"@type":"MusicRecording","name":"Anton aus Tirol","duration":"PT3M1S","byArtist":[{"name":"DJ Ötzi"}]}]}</script>`
	pl = parseApplePage(ld)
	if pl.Name != "Hüttengaudi" || len(pl.Tracks) != 2 || pl.Tracks[0].DurMs != 215000 || pl.Tracks[1].Artists[0] != "DJ Ötzi" {
		t.Fatalf("schema.org: %+v", pl)
	}
}

// ---------------- Spotify (Schnittstelle nachgebildet; echte Anmeldung nur am Rechner des Nutzers)

func TestSpotifyFlow(t *testing.T) {
	var challenge string
	mux := http.NewServeMux()
	mux.HandleFunc("/api/token", func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		switch r.Form.Get("grant_type") {
		case "authorization_code":
			sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
			if base64.RawURLEncoding.EncodeToString(sum[:]) != challenge || r.Form.Get("code") != "C0DE" || r.Form.Get("redirect_uri") != spotifyRedirect {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"AT","refresh_token":"RT","expires_in":3600}`))
		case "refresh_token":
			_, _ = w.Write([]byte(`{"access_token":"AT2","expires_in":3600}`))
		}
	})
	mux.HandleFunc("/v1/playlists/PL1234567890", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"name":"Skitag"}`))
	})
	mux.HandleFunc("/v1/playlists/PL1234567890/items", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer AT" {
			w.WriteHeader(401)
			return
		}
		if r.URL.Query().Get("offset") == "" {
			_, _ = w.Write([]byte(`{"items":[{"item":{"type":"track","name":"Skifoan","duration_ms":215000,"artists":[{"name":"Wolfgang Ambros"}],"album":{"name":"A"}}},
{"item":{"type":"episode","name":"Podcast"}}],"next":"` + "http://" + r.Host + `/v1/playlists/PL1234567890/items?offset=2"}`))
			return
		}
		_, _ = w.Write([]byte(`{"items":[{"track":{"name":"Layla","artists":[{"name":"DJ Robin"},{"name":"Schürze"}]}}],"next":null}`))
	})
	mux.HandleFunc("/v1/playlists/FREMD1234567/", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(403) })
	mux.HandleFunc("/v1/playlists/FREMD1234567", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(403) })
	srv := httptest.NewServer(mux)
	defer srv.Close()
	oldA, oldAPI := spotifyAccounts, spotifyAPI
	spotifyAccounts, spotifyAPI = srv.URL, srv.URL+"/v1"
	defer func() { spotifyAccounts, spotifyAPI = oldA, oldAPI }()

	sp := &spotifyAuth{file: filepath.Join(t.TempDir(), "spotify.json")}
	if _, err := sp.loginURL(); err == nil {
		t.Fatal("ohne Client-ID darf keine Anmeldung starten")
	}
	if err := sp.setClientID("kein-gueltiger"); err == nil {
		t.Fatal("ungültige Client-ID angenommen")
	}
	if err := sp.setClientID("0123456789abcdef0123456789abcdef"); err != nil {
		t.Fatal(err)
	}
	u, err := sp.loginURL()
	if err != nil {
		t.Fatal(err)
	}
	pu, _ := url.Parse(u)
	q := pu.Query()
	challenge = q.Get("code_challenge")
	if q.Get("redirect_uri") != "http://127.0.0.1:47391/spotify/callback" || q.Get("code_challenge_method") != "S256" ||
		!strings.Contains(q.Get("scope"), "playlist-read-private") {
		t.Fatalf("Anmelde-URL: %s", u)
	}
	if err := sp.callback("C0DE", "falsch", ""); err == nil {
		t.Fatal("falscher state angenommen")
	}
	if err := sp.callback("C0DE", q.Get("state"), ""); err != nil {
		t.Fatal(err)
	}
	if st := sp.status(); !st.Connected {
		t.Fatal("nicht verbunden")
	}
	pl, err := spotifyResolve(sp, linkKind{"spotify", "playlist", "PL1234567890"})
	if err != nil {
		t.Fatal(err)
	}
	if pl.Name != "Skitag" || len(pl.Tracks) != 2 || pl.Tracks[1].Artists[1] != "Schürze" || pl.Tracks[0].DurMs != 215000 || !strings.Contains(pl.Note, "1 Einträge") {
		t.Fatalf("%+v", pl)
	}
	if _, err := spotifyResolve(sp, linkKind{"spotify", "playlist", "FREMD1234567"}); err == nil || !strings.Contains(err.Error(), "eigene oder gemeinsame") {
		t.Fatalf("fremde Playlist: %v", err)
	}
	// gespeichert: neu laden, Token erneuern
	sp2 := loadSpotify(filepath.Dir(sp.file))
	if tok, err := sp2.accessToken(); err != nil || tok != "AT2" {
		t.Fatalf("Erneuern: %q %v", tok, err)
	}
	b, _ := os.ReadFile(sp.file)
	var saved map[string]any
	_ = json.Unmarshal(b, &saved)
	if saved["refresh"] != "RT" || len(saved) != 2 {
		t.Fatalf("gespeichert wird nur Client-ID + Refresh-Token: %s", b)
	}
	if fi, _ := os.Stat(sp.file); fi.Mode().Perm() != 0o600 {
		t.Fatalf("Rechte %v", fi.Mode().Perm())
	}
}

// ---------------- Dateinamen auf der Karte

func TestPlTarget(t *testing.T) {
	if got := plTarget("Ski/Après: 2026", 3, 12, "AC/DC", "Highway to Hell?", ".M4A"); got != "/Ski-Après 2026/03 AC-DC - Highway to Hell.m4a" {
		t.Fatal(got)
	}
	if got := plTarget("", 7, 150, "", "Titel", ".mp3"); got != "/Playlist/007 Titel.mp3" {
		t.Fatal(got)
	}
	long := plTarget(strings.Repeat("ä", 100), 1, 2, strings.Repeat("ö", 200), "x", ".mp3")
	if len(long) > 190 || !strings.HasSuffix(long, ".mp3") || !strings.Contains(long, "/01 ") {
		t.Fatalf("%d %q", len(long), long)
	}
}
