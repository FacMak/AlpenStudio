package main

// Spotify-Anmeldung (Authorization Code mit PKCE, ohne Client-Secret). Der Nutzer legt einmal eine eigene App unter
// developer.spotify.com an und traegt deren Client-ID ein. Rueckleitung: http://127.0.0.1:47391/spotify/callback.
// Gespeichert wird nur das Refresh-Token im Konfigurationsordner dieses Rechners (Datei spotify.json, nur fuer den Nutzer lesbar).

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	spotifyAccounts = "https://accounts.spotify.com"
	spotifyRedirect = "http://" + listenAddr + "/spotify/callback"
	reClientID      = regexp.MustCompile(`^[0-9a-fA-F]{32}$`)
)

type spotifyAuth struct {
	mu       sync.Mutex
	file     string
	ClientID string `json:"clientId"`
	Refresh  string `json:"refresh,omitempty"`
	access   string
	expires  time.Time
	verifier string
	state    string
	lastErr  string
}

func loadSpotify(dir string) *spotifyAuth {
	s := &spotifyAuth{file: filepath.Join(dir, "spotify.json")}
	if b, err := os.ReadFile(s.file); err == nil {
		_ = json.Unmarshal(b, s)
	}
	return s
}

func (s *spotifyAuth) saveLocked() {
	b, _ := json.Marshal(s)
	_ = os.WriteFile(s.file, b, 0o600)
}

type spotifyState struct {
	ClientID  string `json:"clientId"`
	Connected bool   `json:"connected"`
	Redirect  string `json:"redirect"`
	Err       string `json:"err,omitempty"`
}

func (s *spotifyAuth) status() spotifyState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return spotifyState{ClientID: s.ClientID, Connected: s.Refresh != "", Redirect: spotifyRedirect, Err: s.lastErr}
}

func (s *spotifyAuth) setClientID(id string) error {
	id = strings.TrimSpace(id)
	if id != "" && !reClientID.MatchString(id) {
		return errors.New("Die Client-ID hat 32 Zeichen (0-9, a-f) – im Spotify-Dashboard unter „Basic Information“")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if id != s.ClientID {
		s.Refresh, s.access = "", ""
	}
	s.ClientID = id
	s.saveLocked()
	return nil
}

func (s *spotifyAuth) logout() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Refresh, s.access, s.lastErr = "", "", ""
	s.saveLocked()
}

func randB64(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// Adresse der Spotify-Anmeldeseite (im Standardbrowser zu oeffnen)
func (s *spotifyAuth) loginURL() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ClientID == "" {
		return "", errors.New("Zuerst die Client-ID deiner Spotify-App eintragen")
	}
	s.verifier, s.state, s.lastErr = randB64(48), randB64(18), ""
	sum := sha256.Sum256([]byte(s.verifier))
	q := url.Values{
		"client_id": {s.ClientID}, "response_type": {"code"}, "redirect_uri": {spotifyRedirect},
		"code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])},
		"state": {s.state}, "scope": {"playlist-read-private playlist-read-collaborative"},
	}
	return spotifyAccounts + "/authorize?" + q.Encode(), nil
}

func (s *spotifyAuth) tokenRequest(form url.Values) error {
	r, err := httpc.PostForm(spotifyAccounts+"/api/token", form)
	if err != nil {
		return fmt.Errorf("Spotify nicht erreichbar: %v", err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	var t struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
		Expires int    `json:"expires_in"`
		Err     string `json:"error"`
		Desc    string `json:"error_description"`
	}
	_ = json.Unmarshal(b, &t)
	if r.StatusCode != 200 || t.Access == "" {
		msg := t.Desc
		if msg == "" {
			msg = t.Err
		}
		return fmt.Errorf("Spotify-Anmeldung fehlgeschlagen (%d %s)", r.StatusCode, msg)
	}
	s.access, s.expires = t.Access, time.Now().Add(time.Duration(t.Expires-60)*time.Second)
	if t.Refresh != "" {
		s.Refresh = t.Refresh
	}
	s.saveLocked()
	return nil
}

// Rueckleitung von Spotify
func (s *spotifyAuth) callback(code, state, errParam string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if errParam != "" {
		s.lastErr = "Spotify: " + errParam
		return errors.New(s.lastErr)
	}
	if s.state == "" || state != s.state {
		return errors.New("ungültige Rückmeldung (Anmeldung bitte in AlpenMesh neu starten)")
	}
	s.state = ""
	err := s.tokenRequest(url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {spotifyRedirect},
		"client_id": {s.ClientID}, "code_verifier": {s.verifier}})
	if err != nil {
		s.lastErr = err.Error()
	}
	return err
}

func (s *spotifyAuth) accessToken() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.access != "" && time.Now().Before(s.expires) {
		return s.access, nil
	}
	if s.Refresh == "" {
		return "", errors.New("Für Spotify-Links bitte zuerst mit Spotify anmelden (Karte „Spotify“)")
	}
	err := s.tokenRequest(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.Refresh}, "client_id": {s.ClientID}})
	if err != nil {
		if strings.Contains(err.Error(), "invalid_grant") || strings.Contains(err.Error(), "400") {
			s.Refresh = ""
			s.saveLocked()
			return "", errors.New("Spotify-Anmeldung abgelaufen – bitte neu mit Spotify anmelden")
		}
		return "", err
	}
	return s.access, nil
}

// Standardbrowser oeffnen (Spotify-Anmeldung); Ergebnis egal - die Oberflaeche zeigt den Link zusaetzlich an
var openExternal = func(u string) {
	if os.Getenv("AM_NO_WINDOW") != "" { // Test: kein Browser
		return
	}
	openDefaultBrowser(u)
}

// Ende-zu-Ende-Test: nachgebildeter Spotify-Server (test/e2e.py)
func init() {
	if v := os.Getenv("AM_SPOTIFY_TEST"); v != "" {
		spotifyAccounts, spotifyAPI = v, v+"/v1"
	}
}

func spotifyCallbackPage(w http.ResponseWriter, ok bool, msg string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	title := "Mit Spotify verbunden"
	if !ok {
		title = "Spotify-Anmeldung fehlgeschlagen"
	}
	fmt.Fprintf(w, `<!DOCTYPE html><html lang="de"><meta charset="utf-8"><title>AlpenMesh</title>
<body style="font:16px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;text-align:center">
<div><h2>%s</h2><p>%s</p><p style="color:#777">Dieses Browserfenster kannst du schließen und in AlpenStudio weitermachen.</p></div></body></html>`,
		htmlEsc(title), htmlEsc(msg))
}

func htmlEsc(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;").Replace(s)
}
