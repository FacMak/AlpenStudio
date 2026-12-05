package main

// Eigene Musik auf diesem Rechner: Ordner durchsuchen, Titel/Interpret lesen (Zwischenspeicher im Konfigurationsordner)
// und Lieder einer Playlist darin wiederfinden. Es wird nichts heruntergeladen und an den Musikdateien nichts veraendert.

import (
	"encoding/json"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

var playableExts = map[string]bool{".mp3": true, ".m4a": true, ".m4p": true, ".aac": true, ".flac": true, ".wav": true,
	".ogg": true, ".opus": true, ".wma": true, ".aiff": true, ".aif": true, ".alac": true}

type libEntry struct {
	Path      string `json:"p"`
	Size      int64  `json:"s"`
	Mod       int64  `json:"m"`
	Title     string `json:"t"`
	Artist    string `json:"a"`
	Album     string `json:"al,omitempty"`
	Protected bool   `json:"x,omitempty"`
}

type musicLib struct {
	mu       sync.Mutex
	file     string
	Folders  []string    `json:"folders"`
	Entries  []*libEntry `json:"entries"`
	ScanAt   int64       `json:"scanAt"`
	scanning bool
	scanned  int
	scanErr  string
}

func defaultMusicFolders() []string {
	home, _ := os.UserHomeDir()
	if home == "" {
		return nil
	}
	var c []string
	switch runtime.GOOS {
	case "darwin":
		c = []string{filepath.Join(home, "Music")}
	case "windows":
		c = []string{filepath.Join(home, "Music"), filepath.Join(home, "Musik")}
	default:
		c = []string{filepath.Join(home, "Music"), filepath.Join(home, "Musik")}
	}
	var out []string
	for _, d := range c {
		if st, err := os.Stat(d); err == nil && st.IsDir() {
			out = append(out, d)
		}
	}
	return out
}

func loadMusicLib(dir string) *musicLib {
	l := &musicLib{file: filepath.Join(dir, "musikindex.json")}
	if b, err := os.ReadFile(l.file); err == nil {
		_ = json.Unmarshal(b, l)
	} else {
		l.Folders = defaultMusicFolders()
	}
	return l
}

func (l *musicLib) saveLocked() {
	b, err := json.Marshal(l)
	if err == nil {
		tmp := l.file + ".tmp"
		if os.WriteFile(tmp, b, 0o600) == nil {
			_ = os.Rename(tmp, l.file)
		}
	}
}

type libState struct {
	Folders  []string `json:"folders"`
	Files    int      `json:"files"`
	Locked   int      `json:"locked"`
	ScanAt   int64    `json:"scanAt"`
	Scanning bool     `json:"scanning"`
	Scanned  int      `json:"scanned"`
	Err      string   `json:"err,omitempty"`
}

func (l *musicLib) state() libState {
	l.mu.Lock()
	defer l.mu.Unlock()
	s := libState{Folders: append([]string{}, l.Folders...), Files: len(l.Entries), ScanAt: l.ScanAt, Scanning: l.scanning, Scanned: l.scanned, Err: l.scanErr}
	for _, e := range l.Entries {
		if e.Protected {
			s.Locked++
		}
	}
	return s
}

func (l *musicLib) setFolders(f []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var out []string
	seen := map[string]bool{}
	for _, d := range f {
		d = strings.TrimSpace(d)
		if d == "" || seen[d] {
			continue
		}
		seen[d] = true
		out = append(out, filepath.Clean(d))
	}
	l.Folders = out
	l.saveLocked()
}

// Ordner neu durchsuchen; unveraenderte Dateien (Groesse + Zeit) werden nicht neu gelesen. Blockiert bis fertig.
func (l *musicLib) scan() {
	l.mu.Lock()
	if l.scanning {
		l.mu.Unlock()
		return
	}
	l.scanning, l.scanned, l.scanErr = true, 0, ""
	folders := append([]string{}, l.Folders...)
	old := map[string]*libEntry{}
	for _, e := range l.Entries {
		old[e.Path] = e
	}
	l.mu.Unlock()

	var out []*libEntry
	var missing []string
	for _, root := range folders {
		if st, err := os.Stat(root); err != nil || !st.IsDir() {
			missing = append(missing, root)
			continue
		}
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != root && strings.HasPrefix(d.Name(), ".") {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasPrefix(d.Name(), ".") || !playableExts[strings.ToLower(filepath.Ext(p))] {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			e := old[p]
			if e == nil || e.Size != info.Size() || e.Mod != info.ModTime().Unix() {
				t := readTags(p)
				e = &libEntry{Path: p, Size: info.Size(), Mod: info.ModTime().Unix(), Title: t.Title, Artist: t.Artist, Album: t.Album, Protected: t.Protected}
			}
			out = append(out, e)
			l.mu.Lock()
			l.scanned++
			l.mu.Unlock()
			return nil
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	l.mu.Lock()
	l.Entries, l.ScanAt, l.scanning = out, time.Now().Unix(), false
	if len(missing) > 0 {
		l.scanErr = "Ordner nicht gefunden: " + strings.Join(missing, ", ")
	}
	l.saveLocked()
	l.mu.Unlock()
	log.Printf("Musik eingelesen: %d Dateien", len(out))
}

func (l *musicLib) has(p string) *libEntry {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, e := range l.Entries {
		if e.Path == p {
			return e
		}
	}
	return nil
}

// ---------------- Abgleich

type plTrack struct {
	Title   string   `json:"title"`
	Artists []string `json:"artists"`
	Album   string   `json:"album,omitempty"`
	DurMs   int      `json:"durMs,omitempty"`
	ISRC    string   `json:"isrc,omitempty"` // internationale Aufnahme-Kennung (Spotify), hilft der eigenen Musikquelle
}

type plMatch struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	Title     string `json:"title"`
	Artist    string `json:"artist"`
	Sure      bool   `json:"sure"`
	Protected bool   `json:"protected,omitempty"`
}

var (
	reBrackets = regexp.MustCompile(`\s*[\(\[][^\)\]]*[\)\]]`)
	reSuffix   = regexp.MustCompile(`\s+-\s+.*$`)
	reFeat     = regexp.MustCompile(`(?i)\s+(feat\.?|ft\.?|featuring|with)\s+.*$`)
	reNonWord  = regexp.MustCompile(`[^\p{L}\p{N}]+`)
)

var foldRepl = strings.NewReplacer("ä", "a", "ö", "o", "ü", "u", "ß", "ss", "á", "a", "à", "a", "â", "a", "ã", "a", "å", "a",
	"é", "e", "è", "e", "ê", "e", "ë", "e", "í", "i", "ì", "i", "î", "i", "ï", "i", "ó", "o", "ò", "o", "ô", "o", "õ", "o", "ø", "o",
	"ú", "u", "ù", "u", "û", "u", "ñ", "n", "ç", "c", "ý", "y", "&", " and ", "+", " and ", "’", "", "'", "", "`", "")

func normText(s string) string {
	s = foldRepl.Replace(strings.ToLower(s))
	s = reNonWord.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimPrefix(s, "the ")
}

// Kern eines Liedtitels: ohne (feat. ...), [Remastered], " - Radio Edit"
func coreTitle(s string) string {
	c := reSuffix.ReplaceAllString(reBrackets.ReplaceAllString(s, ""), "")
	c = reFeat.ReplaceAllString(c, "")
	if n := normText(c); n != "" {
		return n
	}
	return normText(s)
}

func tokens(s string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(s) {
		m[w] = true
	}
	return m
}

func jaccard(a, b string) float64 {
	ta, tb := tokens(a), tokens(b)
	if len(ta) == 0 || len(tb) == 0 {
		return 0
	}
	n := 0
	for w := range ta {
		if tb[w] {
			n++
		}
	}
	return float64(n) / float64(len(ta)+len(tb)-n)
}

func artistScore(want []string, have string) float64 {
	h := normText(have)
	if h == "" {
		return -1 // unbekannt
	}
	best := 0.0
	for _, a := range want {
		w := normText(a)
		if w == "" {
			continue
		}
		if w == h || strings.Contains(" "+h+" ", " "+w+" ") || strings.Contains(" "+w+" ", " "+h+" ") {
			return 1
		}
		if j := jaccard(w, h); j > best {
			best = j
		}
	}
	return best
}

// Bestes passendes Lied in der eigenen Musik suchen. nil = nicht gefunden.
func (l *musicLib) match(tr plTrack) *plMatch {
	l.mu.Lock()
	entries := l.Entries
	l.mu.Unlock()
	want := coreTitle(tr.Title)
	if want == "" {
		return nil
	}
	var best *libEntry
	bestScore, bestSure := 0.0, false
	for _, e := range entries {
		got := coreTitle(e.Title)
		ts := 0.0
		if got == want {
			ts = 1
		} else if j := jaccard(got, want); j >= 0.75 {
			ts = j
		} else {
			continue
		}
		as := artistScore(tr.Artists, e.Artist)
		var score float64
		sure := false
		switch {
		case as < 0: // Interpret der Datei unbekannt: nur bei exaktem Titel, als unsicher
			if ts < 1 {
				continue
			}
			score = 0.5
		case ts == 1 && as >= 0.5:
			score, sure = 2+as, true
		case ts >= 0.75 && as == 1:
			score, sure = 1+ts, ts >= 0.85
		default:
			continue
		}
		if !e.Protected {
			score += 0.05 // ungeschuetzte Datei bevorzugen
		}
		if strings.EqualFold(filepath.Ext(e.Path), ".mp3") {
			score += 0.02 // MP3 muss nicht umgewandelt werden
		}
		if score > bestScore {
			best, bestScore, bestSure = e, score, sure
		}
	}
	if best == nil {
		return nil
	}
	return &plMatch{Path: best.Path, Name: filepath.Base(best.Path), Title: best.Title, Artist: best.Artist, Sure: bestSure, Protected: best.Protected}
}
