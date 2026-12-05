package main

// HTTP-Schnittstelle zwischen Oberflaeche (ui/index.html) und Geraet. Nur 127.0.0.1, nur mit Token.

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type api struct {
	m   *Manager
	lib *musicLib
	sp  *spotifyAuth
	src *musicSource
}

func newAPI(m *Manager) http.Handler {
	a := &api{m: m, lib: loadMusicLib(cfgDir), sp: loadSpotify(cfgDir)}
	a.src = newMusicSource(cfgDir, a.lib, m.logs)
	mux := http.NewServeMux()
	a.playlistRoutes(mux)
	mux.HandleFunc("/", a.index)
	mux.HandleFunc("/icon.png", a.icon)
	mux.HandleFunc("/api/state", a.auth(a.state))
	mux.HandleFunc("/api/hb", a.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, map[string]bool{"ok": true}) }))
	mux.HandleFunc("/api/dev", a.auth(a.devCmd))
	mux.HandleFunc("/api/upload", a.auth(a.upload))
	mux.HandleFunc("/api/download", a.auth(a.download))
	mux.HandleFunc("/api/firmware", a.auth(a.firmware))
	mux.HandleFunc("/api/logs", a.auth(a.logs))
	return mux
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "err": err.Error()})
}

// Schutz gegen fremde Webseiten: richtiger Host und Token
func (a *api) auth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Host != listenAddr || r.Header.Get("X-AM-Token") != token {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		heartbeat()
		h(w, r)
	}
}

func (a *api) index(w http.ResponseWriter, r *http.Request) {
	if r.Host != listenAddr || r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	heartbeat()
	b, _ := uiFS.ReadFile("ui/index.html")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:")
	_, _ = w.Write(b)
}

func (a *api) icon(w http.ResponseWriter, r *http.Request) {
	b, _ := uiFS.ReadFile("ui/icon.png")
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(b)
}

func (a *api) state(w http.ResponseWriter, r *http.Request) {
	m := a.m
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]any{
		"app": appVersion, "fwApp": strings.TrimSpace(embeddedFWVersion), "connected": m.dev != nil,
		"err": m.lastErr, "unknown": m.unknown, "op": m.op, "ffmpeg": ffmpegPath != "",
	}
	if m.dev != nil {
		out["hello"] = m.dev.Hello
		out["port"] = m.dev.portNm
		if m.status != nil {
			out["status"] = m.status
		}
	}
	writeJSON(w, out)
}

var ffmpegPath = findFFmpeg()

// erlaubte Geraetebefehle aus der Oberflaeche (ohne Datenuebertragung)
var allowedCmds = map[string]time.Duration{
	"GET": 5 * time.Second, "SET": 5 * time.Second, "CMD": 5 * time.Second, "TRACKS": 20 * time.Second,
	"LS": 20 * time.Second, "CARD": 60 * time.Second, "RESCAN": 60 * time.Second, "MKDIR": 10 * time.Second,
	"RM": 120 * time.Second, "MV": 10 * time.Second, "FACTORY": 5 * time.Second, "REBOOT": 5 * time.Second,
	"STATUS": 5 * time.Second,
}

func (a *api) devCmd(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Cmd string `json:"cmd"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req); err != nil {
		writeErr(w, 400, err)
		return
	}
	verb := strings.ToUpper(strings.SplitN(req.Cmd, " ", 2)[0])
	to, ok := allowedCmds[verb]
	if !ok || strings.ContainsAny(req.Cmd, "\r\n") {
		writeErr(w, 400, errors.New("Befehl nicht erlaubt"))
		return
	}
	raw, err := a.m.cmd(req.Cmd, to)
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	if verb == "REBOOT" {
		go func() { time.Sleep(300 * time.Millisecond); a.m.disconnect("Neustart") }()
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(raw)
}

// Datei hochladen: Rohdaten im Body, Zielpfad im Parameter path. Nicht-MP3 wird (falls ffmpeg da ist) umgewandelt.
func (a *api) upload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, 405, errors.New("POST erwartet"))
		return
	}
	dst := r.URL.Query().Get("path")
	if !strings.HasPrefix(dst, "/") || strings.ContainsAny(dst, "\r\n\t") || len(dst) > 190 {
		writeErr(w, 400, errors.New("ungültiger Zielpfad (max. 190 Zeichen)"))
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, 512<<20))
	if err != nil {
		writeErr(w, 400, err)
		return
	}
	dst, size, err := a.putFile(dst, data)
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": dst, "size": size})
}

// Datei aufs Geraet schreiben; Nicht-MP3 vorher umwandeln (Ziel bekommt dann .mp3)
func (a *api) putFile(dst string, data []byte) (string, int, error) {
	ext := strings.ToLower(path.Ext(dst))
	if ext != ".mp3" {
		if !audioExts[ext] {
			return dst, 0, fmt.Errorf("%s: kein Audioformat, das der Player abspielen kann", path.Base(dst))
		}
		if ffmpegPath == "" {
			return dst, 0, fmt.Errorf("%s: nur MP3 möglich - ffmpeg zum Umwandeln nicht gefunden", path.Base(dst))
		}
		a.m.setOp(&Op{Kind: "convert", Name: path.Base(dst), Total: len(data), Start: time.Now().UnixMilli()})
		var err error
		data, err = convertToMP3(ffmpegPath, data, ext)
		if err != nil {
			a.m.setOp(nil)
			return dst, 0, err
		}
		dst = strings.TrimSuffix(dst, path.Ext(dst)) + ".mp3"
	}
	d := a.m.device()
	if d == nil {
		a.m.setOp(nil)
		return dst, 0, errors.New("kein Gerät verbunden")
	}
	a.m.setOp(&Op{Kind: "upload", Name: path.Base(dst), Total: len(data), Start: time.Now().UnixMilli()})
	err := d.Put(dst, data, a.m.opProgress)
	a.m.setOp(nil)
	a.m.checkErr(err)
	return dst, len(data), err
}

func (a *api) download(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Query().Get("path")
	d := a.m.device()
	if d == nil {
		writeErr(w, 200, errors.New("kein Gerät verbunden"))
		return
	}
	a.m.setOp(&Op{Kind: "download", Name: path.Base(p), Start: time.Now().UnixMilli()})
	data, err := d.GetF(p, a.m.opProgress)
	a.m.setOp(nil)
	a.m.checkErr(err)
	if err != nil {
		writeErr(w, 200, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(path.Base(p)))
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
}

func (a *api) logs(w http.ResponseWriter, r *http.Request) {
	n, _ := strconv.Atoi(r.URL.Query().Get("since"))
	writeJSON(w, a.m.logs.Since(n))
}

// Firmware-Update. Body leer = eingebaute Firmware, sonst eine UF2-Datei.
func (a *api) firmware(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, 405, errors.New("POST erwartet"))
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		writeErr(w, 400, err)
		return
	}
	name := "eingebaute Firmware " + strings.TrimSpace(embeddedFWVersion)
	if len(data) == 0 {
		data = embeddedFW
	} else {
		name = "UF2-Datei"
	}
	if err := checkUF2(data); err != nil {
		writeErr(w, 200, err)
		return
	}
	m := a.m
	m.mu.Lock()
	if m.op != nil {
		m.mu.Unlock()
		writeErr(w, 200, errors.New("es läuft schon ein Vorgang"))
		return
	}
	m.paused = true
	m.op = &Op{Kind: "firmware", Name: name, Total: len(data), Start: time.Now().UnixMilli(), Msg: "Bootloader wird gestartet ..."}
	m.mu.Unlock()
	go a.flash(data)
	writeJSON(w, map[string]any{"ok": true})
}

func (a *api) fwMsg(s string) {
	a.m.mu.Lock()
	if a.m.op != nil {
		a.m.op.Msg = s
	}
	a.m.mu.Unlock()
	a.m.logs.Add("[Studio] Firmware: " + s)
}

func (a *api) flash(data []byte) {
	m := a.m
	finish := func(msg string) {
		a.fwMsg(msg)
		time.Sleep(6 * time.Second) // Meldung in der Oberflaeche stehen lassen
		m.mu.Lock()
		m.op = nil
		m.paused = false
		m.mu.Unlock()
	}
	drive := findBootDrive()
	if drive == "" {
		if d := m.device(); d != nil {
			_, _ = d.Cmd("BOOTSEL", 3*time.Second)
			m.disconnect("Firmware-Update")
			a.fwMsg("Warte auf das Laufwerk RPI-RP2 ...")
		} else {
			a.fwMsg("Bitte am Gerät + und - gleichzeitig 3 s halten (USB steckt) - warte auf das Laufwerk RPI-RP2 ...")
		}
		limit := time.Now().Add(120 * time.Second)
		for drive == "" && time.Now().Before(limit) {
			time.Sleep(500 * time.Millisecond)
			drive = findBootDrive()
		}
	}
	if drive == "" {
		finish("FEHLER: Laufwerk RPI-RP2 nicht gefunden. Notfall: USB ab, Pads BOOT + GND verbinden, USB an, dann nochmal.")
		return
	}
	a.fwMsg("Kopiere Firmware nach " + drive + " ...")
	time.Sleep(700 * time.Millisecond) // Laufwerk fertig einhaengen lassen
	target := filepath.Join(drive, "AlpenMeshLight2_OS.uf2")
	err := os.WriteFile(target, data, 0o644)
	if err != nil && findBootDrive() != "" {
		finish("FEHLER beim Kopieren: " + err.Error())
		return
	}
	// Das Laufwerk verschwindet, das Geraet startet neu
	m.mu.Lock()
	m.paused = false
	m.mu.Unlock()
	a.fwMsg("Kopiert - Gerät startet neu ...")
	limit := time.Now().Add(25 * time.Second)
	for time.Now().Before(limit) {
		if d := m.device(); d != nil {
			finish("FERTIG: Firmware " + d.Hello.Fw + " läuft.")
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
	log.Printf("nach Update nicht wieder verbunden")
	finish("Kopiert. Das Gerät hat sich noch nicht gemeldet - einmal ab- und anstecken.")
}
