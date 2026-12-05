// AlpenMesh Studio - PC-Programm fuer den AlpenMesh Light 2 (Windows und macOS, ein einziges Programm ohne Abhaengigkeiten).
// Oberflaeche: eingebettete Webseite. Normalfall seit 1.0.3: Bereich "AlpenMesh Player" in der AlpenStudio-App
// (AM_EMBEDDED=1, AlpenStudio startet dieses Programm unsichtbar mit). Eigenstaendig: App-Fenster (Edge/Chrome im
// App-Modus, sonst Standardbrowser).
// Geraet: serielle USB-Verbindung, Protokoll siehe firmware/AlpenMeshLight2_OS/amlib.h.
package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const appVersion = "1.1.1"
const listenAddr = "127.0.0.1:47391"

//go:embed ui/index.html ui/icon.png
var uiFS embed.FS

//go:embed fw/AlpenMeshLight2_OS.uf2
var embeddedFW []byte

//go:embed fw/version.txt
var embeddedFWVersion string

var (
	token    string
	cfgDir   string
	lastBeat time.Time
	beatMu   sync.Mutex
)

func main() {
	cfgDir = configDir()
	_ = os.MkdirAll(cfgDir, 0o755)
	lp := filepath.Join(cfgDir, "studio.log")
	if st, err := os.Stat(lp); err == nil && st.Size() > 2<<20 {
		_ = os.Rename(lp, lp+".alt")
	}
	if f, err := os.OpenFile(lp, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
		log.SetOutput(f)
	}
	embedded := os.Getenv("AM_EMBEDDED") != ""
	where := "eigenständig"
	if embedded {
		where = "in AlpenStudio"
	}
	log.Printf("AlpenMesh Studio %s (%s/%s, %s)", appVersion, runtime.GOOS, runtime.GOARCH, where)

	// nur eine Instanz: laeuft schon eine, nur deren Fenster oeffnen
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		if embedded { // AlpenStudio zeigt den Hinweis an (zweite AlpenStudio-Instanz oder eigenstaendiges AlpenMesh Studio offen)
			fmt.Println("BUSY")
			return
		}
		if os.Getenv("AM_NO_WINDOW") != "" { // Test: zweite Instanz endet still
			return
		}
		if t, e := os.ReadFile(filepath.Join(cfgDir, "token")); e == nil {
			openWindow("http://"+listenAddr+"/?t="+strings.TrimSpace(string(t)), false)
		}
		return
	}
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	token = hex.EncodeToString(b)
	_ = os.WriteFile(filepath.Join(cfgDir, "token"), []byte(token), 0o600)

	mgr := newManager()
	go mgr.run()
	srv := &http.Server{Handler: newAPI(mgr), ReadHeaderTimeout: 10 * time.Second}
	go func() { log.Println(srv.Serve(ln)) }()

	url := "http://" + listenAddr + "/?t=" + token
	if embedded {
		// Adresse an AlpenStudio melden; Ende, sobald AlpenStudio die Eingabe schliesst (auch wenn es abstuerzt)
		fmt.Println(url + "&e=1")
		_, _ = io.Copy(io.Discard, os.Stdin)
		log.Printf("AlpenStudio beendet -> Ende")
		return
	}
	if os.Getenv("AM_NO_WINDOW") != "" { // Test ohne Fenster
		fmt.Println(url)
		select {}
	}
	openWindow(url, true)
}

func configDir() string {
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "AlpenMeshStudio")
	}
	return filepath.Join(os.TempDir(), "AlpenMeshStudio")
}

// Programme, die ein App-Fenster ohne Adressleiste oeffnen koennen
func appBrowsers() []string {
	switch runtime.GOOS {
	case "windows":
		pf, pf86, la := os.Getenv("ProgramFiles"), os.Getenv("ProgramFiles(x86)"), os.Getenv("LOCALAPPDATA")
		return []string{
			filepath.Join(pf86, `Microsoft\Edge\Application\msedge.exe`), filepath.Join(pf, `Microsoft\Edge\Application\msedge.exe`),
			filepath.Join(pf, `Google\Chrome\Application\chrome.exe`), filepath.Join(pf86, `Google\Chrome\Application\chrome.exe`),
			filepath.Join(la, `Google\Chrome\Application\chrome.exe`)}
	case "darwin":
		home, _ := os.UserHomeDir()
		return []string{"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			filepath.Join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
			"/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"}
	default:
		return []string{"/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/microsoft-edge"}
	}
}

// Fenster oeffnen. wait=true: Programm endet, wenn das Fenster geschlossen wird.
func openWindow(url string, wait bool) {
	profile := filepath.Join(cfgDir, "fenster")
	for _, b := range appBrowsers() {
		if st, err := os.Stat(b); err != nil || st.IsDir() {
			continue
		}
		cmd := exec.Command(b, "--app="+url, "--user-data-dir="+profile, "--window-size=1180,840",
			"--no-first-run", "--no-default-browser-check", "--disable-features=Translate,msEdgeSidebarV2",
			"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows")
		if err := cmd.Start(); err != nil {
			log.Printf("Fenster mit %s: %v", b, err)
			continue
		}
		log.Printf("Fenster: %s", b)
		if !wait {
			return
		}
		_ = cmd.Wait()
		// Das Fenster ist zu. Kurz warten: falls ein zweiter Start dasselbe Profil weiterverwendet, kommen Herzschlaege.
		waitForSilence(20 * time.Second)
		return
	}
	// kein Chromium-Browser: Standardbrowser, Ende ueber ausbleibende Herzschlaege
	log.Printf("Standardbrowser")
	openDefaultBrowser(url)
	if wait {
		time.Sleep(90 * time.Second)
		waitForSilence(3 * time.Minute)
	}
}

func openDefaultBrowser(url string) {
	var c *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		c = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		c = exec.Command("open", url)
	default:
		c = exec.Command("xdg-open", url)
	}
	if err := c.Start(); err != nil {
		log.Printf("Browser öffnen: %v", err)
		return
	}
	go func() { _ = c.Wait() }()
}

func heartbeat() { beatMu.Lock(); lastBeat = time.Now(); beatMu.Unlock() }

// endet, wenn die Oberflaeche sich so lange nicht gemeldet hat
func waitForSilence(d time.Duration) {
	for {
		beatMu.Lock()
		since := time.Since(lastBeat)
		beatMu.Unlock()
		if since > d {
			log.Printf("Oberfläche geschlossen -> Ende")
			return
		}
		time.Sleep(2 * time.Second)
	}
}
