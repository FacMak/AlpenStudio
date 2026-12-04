package main

// Nicht-MP3-Dateien (m4a, flac, wav, ogg, ...) mit ffmpeg in MP3 fuer den Player umwandeln - optional.
// Gleiche Werte wie MUSIK_FUER_ALPENMESH.bat: 128 kbit/s CBR, 44,1 kHz, Joint-Stereo, Lautheit angeglichen, ohne Cover.

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

var audioExts = map[string]bool{".m4a": true, ".aac": true, ".flac": true, ".wav": true, ".ogg": true, ".opus": true,
	".wma": true, ".aiff": true, ".aif": true, ".alac": true, ".mp4": true, ".webm": true}

func findFFmpeg() string {
	exe := "ffmpeg"
	if runtime.GOOS == "windows" {
		exe = "ffmpeg.exe"
	}
	if p, err := exec.LookPath(exe); err == nil {
		return p
	}
	var cands []string
	if self, err := os.Executable(); err == nil {
		cands = append(cands, filepath.Join(filepath.Dir(self), exe))
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "windows":
		cands = append(cands, filepath.Join(home, "Downloads", "M4A_zu_MP3", exe))
		m, _ := filepath.Glob(filepath.Join(home, "Downloads", "M4A_zu_MP3", "*", exe))
		cands = append(cands, m...)
		m, _ = filepath.Glob(filepath.Join(home, "Downloads", "M4A_zu_MP3", "*", "bin", exe))
		cands = append(cands, m...)
		cands = append(cands, `C:\ffmpeg\bin\ffmpeg.exe`, filepath.Join(os.Getenv("ProgramFiles"), "ffmpeg", "bin", exe))
		m, _ = filepath.Glob(filepath.Join(os.Getenv("LOCALAPPDATA"), "Microsoft", "WinGet", "Packages", "*ffmpeg*", "*", "bin", exe))
		cands = append(cands, m...)
	case "darwin":
		cands = append(cands, "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg")
	}
	for _, c := range cands {
		if st, err := os.Stat(c); err == nil && !st.IsDir() {
			return c
		}
	}
	return ""
}

func convertToMP3(ff string, in []byte, ext string) ([]byte, error) {
	dir, err := os.MkdirTemp("", "amconv")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	src := filepath.Join(dir, "in"+ext)
	dst := filepath.Join(dir, "out.mp3")
	if err := os.WriteFile(src, in, 0o600); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, ff, "-hide_banner", "-loglevel", "error", "-y", "-i", src,
		"-map", "0:a:0", "-vn", "-map_metadata", "-1",
		"-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", "-ac", "2",
		"-c:a", "libmp3lame", "-b:a", "128k", "-joint_stereo", "1", dst)
	hideWindow(cmd)
	outp, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(outp))
		if len(msg) > 300 {
			msg = msg[len(msg)-300:]
		}
		return nil, errors.New("Umwandeln fehlgeschlagen: " + msg)
	}
	return os.ReadFile(dst)
}
