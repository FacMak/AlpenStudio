package main

// Titel/Interpret aus eigenen Musikdateien lesen (ohne Fremdbibliothek): ID3v2/ID3v1 (MP3), MP4-ilst (m4a), Vorbis-Kommentar (FLAC).
// Fehlt ein Tag, wird der Dateiname genutzt ("Interpret - Titel" oder "07 Titel" im Ordner Interpret/Album).

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type tagInfo struct {
	Title, Artist, Album string
	Protected            bool // DRM (Apple-Music-Abo .m4p): darf/kann nicht kopiert werden
}

func readTags(p string) tagInfo {
	var t tagInfo
	f, err := os.Open(p)
	if err == nil {
		defer f.Close()
		switch strings.ToLower(filepath.Ext(p)) {
		case ".mp3":
			t = readID3(f)
		case ".m4a", ".m4p", ".mp4", ".aac", ".alac":
			t = readMP4(f)
		case ".flac":
			t = readFLAC(f)
		}
	}
	if strings.EqualFold(filepath.Ext(p), ".m4p") {
		t.Protected = true
	}
	fromName(p, &t)
	return t
}

var reTrackNo = regexp.MustCompile(`^\s*(?:\d{1,2}-)?\d{1,3}(?:\s*[-._)]\s*|\s+)`)

// Luecken aus dem Dateinamen fuellen
func fromName(p string, t *tagInfo) {
	if t.Title != "" && t.Artist != "" {
		return
	}
	name := strings.TrimSuffix(filepath.Base(p), filepath.Ext(p))
	name = reTrackNo.ReplaceAllString(name, "")
	artist, title := "", name
	if i := strings.Index(name, " - "); i > 0 {
		artist, title = strings.TrimSpace(name[:i]), strings.TrimSpace(name[i+3:])
	}
	if t.Title == "" {
		t.Title = strings.TrimSpace(title)
	}
	if t.Artist == "" {
		if artist != "" {
			t.Artist = artist
		} else {
			// iTunes/Musik-App-Ablage: .../Interpret/Album/07 Titel.m4a
			album := filepath.Dir(p)
			a := filepath.Base(filepath.Dir(album))
			if a != "." && a != string(filepath.Separator) && !strings.EqualFold(a, "Music") && !strings.EqualFold(a, "Musik") {
				t.Artist = a
			}
		}
	}
}

// ---------------- ID3

func readID3(f io.ReadSeeker) tagInfo {
	var t tagInfo
	h := make([]byte, 10)
	if _, err := io.ReadFull(f, h); err == nil && string(h[:3]) == "ID3" && h[3] >= 2 && h[3] <= 4 {
		size := synchsafe(h[6:10])
		if size > 0 && size < 16<<20 {
			body := make([]byte, size)
			if n, _ := io.ReadFull(f, body); n > 0 {
				parseID3v2(body[:n], h[3], h[5], &t)
			}
		}
	}
	if t.Title == "" || t.Artist == "" { // ID3v1 am Dateiende
		if _, err := f.Seek(-128, io.SeekEnd); err == nil {
			b := make([]byte, 128)
			if _, err := io.ReadFull(f, b); err == nil && string(b[:3]) == "TAG" {
				if t.Title == "" {
					t.Title = latin1(trimNul(b[3:33]))
				}
				if t.Artist == "" {
					t.Artist = latin1(trimNul(b[33:63]))
				}
				if t.Album == "" {
					t.Album = latin1(trimNul(b[63:93]))
				}
			}
		}
	}
	return t
}

func synchsafe(b []byte) int {
	return int(b[0]&0x7f)<<21 | int(b[1]&0x7f)<<14 | int(b[2]&0x7f)<<7 | int(b[3]&0x7f)
}

func parseID3v2(b []byte, ver, flags byte, t *tagInfo) {
	if flags&0x80 != 0 && ver < 4 { // Unsynchronisation (ganzes Tag)
		b = bytes.ReplaceAll(b, []byte{0xff, 0x00}, []byte{0xff})
	}
	pos := 0
	if flags&0x40 != 0 && len(b) >= 4 { // erweiterter Kopf
		if ver == 4 {
			pos = synchsafe(b[:4])
		} else {
			pos = int(binary.BigEndian.Uint32(b[:4])) + 4
		}
	}
	idLen, hdrLen := 4, 10
	if ver == 2 {
		idLen, hdrLen = 3, 6
	}
	for pos+hdrLen <= len(b) {
		id := string(b[pos : pos+idLen])
		if id[0] == 0 {
			break
		}
		var size int
		switch ver {
		case 2:
			size = int(b[pos+3])<<16 | int(b[pos+4])<<8 | int(b[pos+5])
		case 3:
			size = int(binary.BigEndian.Uint32(b[pos+4 : pos+8]))
		default:
			size = synchsafe(b[pos+4 : pos+8])
		}
		pos += hdrLen
		if size < 0 || pos+size > len(b) {
			break
		}
		data := b[pos : pos+size]
		pos += size
		switch id {
		case "TIT2", "TT2":
			t.Title = id3Text(data)
		case "TPE1", "TP1":
			t.Artist = id3Text(data)
		case "TALB", "TAL":
			t.Album = id3Text(data)
		}
	}
}

func id3Text(d []byte) string {
	if len(d) < 1 {
		return ""
	}
	enc, d := d[0], d[1:]
	var s string
	switch enc {
	case 0:
		s = latin1(d)
	case 1, 2:
		s = utf16Text(d, enc == 2)
	default:
		s = string(d)
	}
	// mehrere Werte sind mit NUL getrennt (v2.4): erster Wert
	if i := strings.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

func utf16Text(d []byte, be bool) string {
	if len(d) >= 2 && d[0] == 0xff && d[1] == 0xfe {
		d, be = d[2:], false
	} else if len(d) >= 2 && d[0] == 0xfe && d[1] == 0xff {
		d, be = d[2:], true
	}
	u := make([]uint16, 0, len(d)/2)
	for i := 0; i+1 < len(d); i += 2 {
		v := binary.LittleEndian.Uint16(d[i:])
		if be {
			v = binary.BigEndian.Uint16(d[i:])
		}
		if v == 0 {
			break
		}
		u = append(u, v)
	}
	return string(utf16.Decode(u))
}

func latin1(b []byte) string {
	if utf8.Valid(b) {
		return strings.TrimSpace(string(b))
	}
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return strings.TrimSpace(string(r))
}

func trimNul(b []byte) []byte {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		return b[:i]
	}
	return b
}

// ---------------- MP4 (m4a/m4p)

func readMP4(f io.ReadSeeker) tagInfo {
	var t tagInfo
	end, err := f.Seek(0, io.SeekEnd)
	if err != nil {
		return t
	}
	_ = mp4Walk(f, 0, end, 0, &t)
	return t
}

var mp4Containers = map[string]bool{"moov": true, "udta": true, "ilst": true, "trak": true, "mdia": true, "minf": true, "stbl": true}

func mp4Walk(f io.ReadSeeker, start, end int64, depth int, t *tagInfo) error {
	if depth > 8 {
		return nil
	}
	h := make([]byte, 8)
	for pos := start; pos+8 <= end; {
		if _, err := f.Seek(pos, io.SeekStart); err != nil {
			return err
		}
		if _, err := io.ReadFull(f, h); err != nil {
			return err
		}
		size, typ, hdr := int64(binary.BigEndian.Uint32(h[:4])), string(h[4:8]), int64(8)
		if size == 1 {
			ext := make([]byte, 8)
			if _, err := io.ReadFull(f, ext); err != nil {
				return err
			}
			size, hdr = int64(binary.BigEndian.Uint64(ext)), 16
		} else if size == 0 {
			size = end - pos
		}
		if size < hdr || pos+size > end {
			return errors.New("mp4: kaputtes Atom")
		}
		body, bodyEnd := pos+hdr, pos+size
		switch {
		case typ == "meta":
			_ = mp4Walk(f, body+4, bodyEnd, depth+1, t) // 4 Byte Version/Flags
		case typ == "stsd":
			// Eintraege nach 8 Byte (Version/Flags + Anzahl); geschuetzt = "drms"
			b := make([]byte, 8)
			if _, err := f.Seek(body+8+4, io.SeekStart); err == nil {
				if _, err := io.ReadFull(f, b[:4]); err == nil && (string(b[:4]) == "drms" || string(b[:4]) == "enca") {
					t.Protected = true
				}
			}
		case mp4Containers[typ]:
			_ = mp4Walk(f, body, bodyEnd, depth+1, t)
		case typ == "\xa9nam" || typ == "\xa9ART" || typ == "aART" || typ == "\xa9alb":
			if size < 1<<16 {
				b := make([]byte, size-hdr)
				if _, err := io.ReadFull(f, b); err == nil && len(b) >= 16 && string(b[4:8]) == "data" {
					v := strings.TrimSpace(string(b[16:]))
					switch typ {
					case "\xa9nam":
						t.Title = v
					case "\xa9ART":
						t.Artist = v
					case "aART":
						if t.Artist == "" {
							t.Artist = v
						}
					case "\xa9alb":
						t.Album = v
					}
				}
			}
		}
		pos = bodyEnd
	}
	return nil
}

// ---------------- FLAC

func readFLAC(f io.Reader) tagInfo {
	var t tagInfo
	h := make([]byte, 4)
	if _, err := io.ReadFull(f, h); err != nil || string(h) != "fLaC" {
		return t
	}
	for i := 0; i < 64; i++ {
		if _, err := io.ReadFull(f, h); err != nil {
			return t
		}
		last, typ, size := h[0]&0x80 != 0, h[0]&0x7f, int(h[1])<<16|int(h[2])<<8|int(h[3])
		if typ == 4 && size < 1<<20 {
			b := make([]byte, size)
			if _, err := io.ReadFull(f, b); err != nil {
				return t
			}
			parseVorbis(b, &t)
			return t
		}
		if _, err := io.CopyN(io.Discard, f, int64(size)); err != nil || last {
			return t
		}
	}
	return t
}

func parseVorbis(b []byte, t *tagInfo) {
	rd := func(n int) []byte {
		if n < 0 || n > len(b) {
			b = nil
			return nil
		}
		v := b[:n]
		b = b[n:]
		return v
	}
	u32 := func() int {
		v := rd(4)
		if v == nil {
			return -1
		}
		return int(binary.LittleEndian.Uint32(v))
	}
	rd(u32()) // Hersteller
	n := u32()
	for i := 0; i < n && b != nil; i++ {
		c := string(rd(u32()))
		k, v, ok := strings.Cut(c, "=")
		if !ok {
			continue
		}
		switch strings.ToUpper(k) {
		case "TITLE":
			if t.Title == "" {
				t.Title = strings.TrimSpace(v)
			}
		case "ARTIST":
			if t.Artist == "" {
				t.Artist = strings.TrimSpace(v)
			}
		case "ALBUM":
			if t.Album == "" {
				t.Album = strings.TrimSpace(v)
			}
		}
	}
}
