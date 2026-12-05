package main

// Eigene Musikquelle: eine Datei "musikquelle.*", die der Nutzer selbst in den Konfigurationsordner legt (z. B. ein Skript,
// das Lieder von seinem eigenen Server/NAS holt). AlpenMesh ruft sie mit den fehlenden Liedern auf und uebernimmt die
// gelieferten Dateien in "Deine Musik". AlpenMesh selbst laedt nichts von Musikdiensten. Vertrag: docs/MUSIKQUELLE.md
//
// Aufruf:  <datei>   (Arbeitsordner = Zielordner, Umgebung AM_TARGET = Zielordner, AM_SOURCE_VERSION = 1)
// stdin:   {"version":1,"target":"<Zielordner>","tracks":[{"id":"3","title":"…","artists":["…"],"album":"…","durMs":215000,"isrc":"…"}]}
// stdout:  je Zeile ein JSON-Objekt:  {"id":"3","file":"<Pfad>"}  |  {"id":"3","error":"…"}  |  {"id":"3","progress":0.5}
//          oder einfach "<id><TAB><Pfad>". Andere Zeilen und stderr landen im Protokoll.
// Zusaetzlich fuer Shell-Skripte: AM_TRACKS_TSV = Datei mit Zeilen id<TAB>Titel<TAB>Interpreten<TAB>Album<TAB>ISRC<TAB>Dauer-ms

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const sourceVersion = 1

type srcTrack struct {
	ID string `json:"id"`
	plTrack
}

type srcItem struct {
	ID       string   `json:"id"`
	Status   string   `json:"status"` // wartet | läuft | fertig | fehler
	Msg      string   `json:"msg,omitempty"`
	Progress float64  `json:"progress,omitempty"`
	Match    *plMatch `json:"match,omitempty"`
}

type musicSource struct {
	mu      sync.Mutex
	dir     string // hier liegt musikquelle.*
	target  string // hierhin legt die Quelle die Lieder
	running bool
	cancel  context.CancelFunc
	items   []*srcItem
	byID    map[string]*srcItem
	tracks  map[string]plTrack
	log     []string
	started time.Time
	ended   time.Time
	err     string
	lib     *musicLib
	logs    *LogRing
}

func defaultSourceTarget() string {
	home, _ := os.UserHomeDir()
	if home == "" {
		return filepath.Join(os.TempDir(), "AlpenMesh-Musikquelle")
	}
	return filepath.Join(home, "Music", "AlpenMesh Musikquelle")
}

func newMusicSource(dir string, lib *musicLib, logs *LogRing) *musicSource {
	return &musicSource{dir: dir, target: defaultSourceTarget(), lib: lib, logs: logs}
}

// Interpreter je Endung; leer = direkt ausfuehren
var sourceRunners = map[string][]string{
	".sh": {"/bin/sh"}, ".bash": {"bash"}, ".zsh": {"zsh"}, ".py": {"python3"}, ".js": {"node"}, ".mjs": {"node"},
	".rb": {"ruby"}, ".pl": {"perl"}, ".cmd": {"cmd", "/c"}, ".bat": {"cmd", "/c"},
	".ps1": {"powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"}, ".exe": {}, "": {},
}

// gefundene Quelldatei (genau eine), sonst ""
func (s *musicSource) script() (string, error) {
	m, _ := filepath.Glob(filepath.Join(s.dir, "musikquelle*"))
	var c []string
	for _, p := range m {
		base := filepath.Base(p)
		ext := strings.ToLower(filepath.Ext(base))
		if strings.TrimSuffix(strings.ToLower(base), ext) != "musikquelle" {
			continue
		}
		if _, ok := sourceRunners[ext]; !ok {
			continue
		}
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			c = append(c, p)
		}
	}
	sort.Strings(c)
	switch len(c) {
	case 0:
		return "", nil
	case 1:
		return c[0], nil
	}
	return "", fmt.Errorf("mehrere Musikquellen gefunden (%s) – bitte nur eine Datei „musikquelle.*“ behalten", strings.Join(baseNames(c), ", "))
}

func baseNames(p []string) []string {
	out := make([]string, len(p))
	for i, x := range p {
		out[i] = filepath.Base(x)
	}
	return out
}

func (s *musicSource) command(ctx context.Context, script string) (*exec.Cmd, error) {
	ext := strings.ToLower(filepath.Ext(script))
	r := sourceRunners[ext]
	if len(r) == 0 {
		if runtime.GOOS != "windows" {
			if st, err := os.Stat(script); err == nil && st.Mode()&0o111 == 0 {
				return nil, fmt.Errorf("%s ist nicht ausführbar (Terminal: chmod +x \"%s\")", filepath.Base(script), script)
			}
		}
		return exec.CommandContext(ctx, script), nil
	}
	return exec.CommandContext(ctx, r[0], append(r[1:], script)...), nil
}

type srcState struct {
	Script  string     `json:"script"`
	Dir     string     `json:"dir"`
	Target  string     `json:"target"`
	Running bool       `json:"running"`
	Items   []*srcItem `json:"items"`
	Log     []string   `json:"log"`
	Err     string     `json:"err,omitempty"`
	Started int64      `json:"started,omitempty"`
	Ended   int64      `json:"ended,omitempty"`
}

func (s *musicSource) state() srcState {
	sc, err := s.script()
	s.mu.Lock()
	defer s.mu.Unlock()
	st := srcState{Script: sc, Dir: s.dir, Target: s.target, Running: s.running, Log: append([]string{}, s.log...), Err: s.err}
	if err != nil && !s.running {
		st.Err = err.Error()
	}
	for _, it := range s.items {
		c := *it
		st.Items = append(st.Items, &c)
	}
	if !s.started.IsZero() {
		st.Started = s.started.UnixMilli()
	}
	if !s.ended.IsZero() {
		st.Ended = s.ended.UnixMilli()
	}
	return st
}

func (s *musicSource) addLog(line string) {
	line = strings.TrimRight(line, "\r\n")
	if line == "" {
		return
	}
	if len(line) > 300 {
		line = line[:300] + " …"
	}
	s.mu.Lock()
	s.log = append(s.log, line)
	if len(s.log) > 200 {
		s.log = s.log[len(s.log)-200:]
	}
	s.mu.Unlock()
	if s.logs != nil {
		s.logs.Add("[Musikquelle] " + line)
	}
}

// Startet die Quelle im Hintergrund fuer die angegebenen Lieder.
func (s *musicSource) start(tracks []srcTrack) error {
	script, err := s.script()
	if err != nil {
		return err
	}
	if script == "" {
		return fmt.Errorf("keine Musikquelle: Datei „musikquelle.sh“ (oder .py, .js, .cmd, .ps1, .exe) in %s ablegen", s.dir)
	}
	if len(tracks) == 0 {
		return errors.New("keine Lieder ausgewählt")
	}
	if err := os.MkdirAll(s.target, 0o755); err != nil {
		return fmt.Errorf("Zielordner %s: %v", s.target, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	cmd, err := s.command(ctx, script)
	if err != nil {
		cancel()
		return err
	}
	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		cancel()
		return errors.New("die Musikquelle läuft schon")
	}
	s.running, s.cancel, s.err, s.log = true, cancel, "", nil
	s.started, s.ended = time.Now(), time.Time{}
	s.items, s.byID, s.tracks = nil, map[string]*srcItem{}, map[string]plTrack{}
	for _, t := range tracks {
		it := &srcItem{ID: t.ID, Status: "wartet"}
		s.items = append(s.items, it)
		s.byID[t.ID] = it
		s.tracks[t.ID] = t.plTrack
	}
	s.mu.Unlock()

	// Zielordner gehoert ab jetzt zu "Deine Musik"
	s.lib.addFolder(s.target)

	in, _ := json.Marshal(map[string]any{"version": sourceVersion, "target": s.target, "tracks": tracks})
	// dieselbe Liste als Tabelle (fuer einfache Shell-Skripte ohne JSON): id, Titel, Interpreten, Album, ISRC, Dauer ms
	tsv := filepath.Join(s.target, ".alpenmesh-lieder.tsv")
	var b strings.Builder
	clean := strings.NewReplacer("\t", " ", "\n", " ", "\r", " ")
	for _, t := range tracks {
		fmt.Fprintf(&b, "%s\t%s\t%s\t%s\t%s\t%d\n", clean.Replace(t.ID), clean.Replace(t.Title), clean.Replace(strings.Join(t.Artists, ", ")),
			clean.Replace(t.Album), clean.Replace(t.ISRC), t.DurMs)
	}
	_ = os.WriteFile(tsv, []byte(b.String()), 0o644)
	cmd.Dir = s.target
	cmd.Env = append(os.Environ(), "AM_TARGET="+s.target, "AM_TRACKS_TSV="+tsv, fmt.Sprintf("AM_SOURCE_VERSION=%d", sourceVersion))
	cmd.Stdin = strings.NewReader(string(in) + "\n")
	hideWindow(cmd)
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		s.finish(fmt.Sprintf("Musikquelle startet nicht: %v", err))
		cancel()
		return errors.New(s.state().Err)
	}
	s.addLog(fmt.Sprintf("gestartet: %s (%d Lieder)", filepath.Base(script), len(tracks)))
	go func() {
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		for sc.Scan() {
			s.addLog(sc.Text())
		}
	}()
	go func() {
		s.readResults(stdout)
		err := cmd.Wait()
		msg := ""
		switch {
		case ctx.Err() == context.DeadlineExceeded:
			msg = "nach 2 Stunden abgebrochen"
		case ctx.Err() == context.Canceled:
			msg = "gestoppt"
		case err != nil:
			msg = "Musikquelle beendet mit Fehler: " + err.Error()
		}
		s.finish(msg)
		cancel()
	}()
	return nil
}

func (s *musicSource) readResults(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		var res struct {
			ID       string   `json:"id"`
			File     string   `json:"file"`
			Error    string   `json:"error"`
			Progress *float64 `json:"progress"`
		}
		if f := strings.Split(line, "\t"); len(f) == 2 && !strings.HasPrefix(line, "{") { // einfache Form: id<TAB>Datei
			res.ID, res.File = strings.TrimSpace(f[0]), strings.TrimSpace(f[1])
			s.mu.Lock()
			known := s.byID[res.ID] != nil
			s.mu.Unlock()
			if !known {
				res.ID = ""
			}
		} else if !strings.HasPrefix(line, "{") || json.Unmarshal([]byte(line), &res) != nil {
			res.ID = ""
		}
		if res.ID == "" {
			s.addLog(line)
			continue
		}
		s.mu.Lock()
		it := s.byID[res.ID]
		tr := s.tracks[res.ID]
		s.mu.Unlock()
		if it == nil {
			s.addLog("unbekannte id: " + line)
			continue
		}
		switch {
		case res.Error != "":
			s.set(it, "fehler", res.Error, nil)
		case res.File != "":
			m, err := s.accept(res.File, tr)
			if err != nil {
				s.set(it, "fehler", err.Error(), nil)
			} else {
				s.set(it, "fertig", "", m)
			}
		case res.Progress != nil:
			s.mu.Lock()
			it.Status, it.Progress = "läuft", *res.Progress
			s.mu.Unlock()
		}
	}
}

func (s *musicSource) set(it *srcItem, status, msg string, m *plMatch) {
	s.mu.Lock()
	it.Status, it.Msg, it.Match = status, msg, m
	if status == "fertig" {
		it.Progress = 1
	}
	s.mu.Unlock()
}

// gelieferte Datei pruefen und in "Deine Musik" aufnehmen
func (s *musicSource) accept(file string, tr plTrack) (*plMatch, error) {
	if !filepath.IsAbs(file) {
		file = filepath.Join(s.target, file)
	}
	file = filepath.Clean(file)
	if !s.lib.inFolders(file) {
		return nil, fmt.Errorf("Datei liegt außerhalb deiner Musikordner: %s", file)
	}
	st, err := os.Stat(file)
	if err != nil || st.IsDir() {
		return nil, fmt.Errorf("Datei fehlt: %s", file)
	}
	if !playableExts[strings.ToLower(filepath.Ext(file))] {
		return nil, fmt.Errorf("kein Audioformat für den Player: %s", filepath.Base(file))
	}
	if st.Size() > 512<<20 {
		return nil, errors.New("Datei zu groß")
	}
	t := readTags(file)
	if t.Protected {
		return nil, fmt.Errorf("kopiergeschützt (DRM): %s", filepath.Base(file))
	}
	e := &libEntry{Path: file, Size: st.Size(), Mod: st.ModTime().Unix(), Title: t.Title, Artist: t.Artist, Album: t.Album}
	s.lib.addEntry(e)
	artist := e.Artist
	if artist == "" {
		artist = strings.Join(tr.Artists, ", ")
	}
	// die Quelle hat die Datei ausdruecklich fuer dieses Lied geliefert
	return &plMatch{Path: file, Name: filepath.Base(file), Title: e.Title, Artist: artist, Sure: true}, nil
}

func (s *musicSource) finish(msg string) {
	s.mu.Lock()
	s.running, s.ended, s.cancel = false, time.Now(), nil
	for _, it := range s.items {
		if it.Status == "wartet" || it.Status == "läuft" {
			it.Status = "fehler"
			if it.Msg == "" {
				it.Msg = "keine Datei geliefert"
			}
		}
	}
	if msg != "" {
		s.err = msg
	}
	s.mu.Unlock()
	if msg != "" {
		s.addLog(msg)
	} else {
		s.addLog("fertig")
	}
}

func (s *musicSource) stop() {
	s.mu.Lock()
	c := s.cancel
	s.mu.Unlock()
	if c != nil {
		c()
	}
}

// ---------------- Ergaenzungen an "Deine Musik"

func (l *musicLib) inFolders(p string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, f := range l.Folders {
		if rel, err := filepath.Rel(f, p); err == nil && rel != "." && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel) {
			return true
		}
	}
	return false
}

func (l *musicLib) addFolder(f string) {
	l.mu.Lock()
	for _, x := range l.Folders {
		if x == f {
			l.mu.Unlock()
			return
		}
	}
	l.Folders = append(l.Folders, f)
	l.saveLocked()
	l.mu.Unlock()
}

func (l *musicLib) addEntry(e *libEntry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for i, x := range l.Entries {
		if x.Path == e.Path {
			l.Entries[i] = e
			l.saveLocked()
			return
		}
	}
	l.Entries = append(l.Entries, e)
	if l.ScanAt == 0 {
		l.ScanAt = time.Now().Unix()
	}
	l.saveLocked()
}
