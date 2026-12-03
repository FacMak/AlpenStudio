package main

// Verbindung zum Geraet: serielle USB-Schnittstelle (CDC), Textprotokoll aus amlib.h.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"strings"
	"sync"
	"time"

	"go.bug.st/serial"
)

const deviceName = "AlpenMesh Light 2"

type Hello struct {
	Dev   string `json:"dev"`
	Fw    string `json:"fw"`
	Proto int    `json:"proto"`
	ID    string `json:"id"`
	Name  string `json:"name"`
}

// Empfangspuffer, von einer Lese-Goroutine gefuellt
type rxBuf struct {
	mu     sync.Mutex
	buf    []byte
	err    error
	notify chan struct{}
}

func (r *rxBuf) push(b []byte) {
	r.mu.Lock()
	r.buf = append(r.buf, b...)
	r.mu.Unlock()
	select {
	case r.notify <- struct{}{}:
	default:
	}
}

func (r *rxBuf) fail(err error) {
	r.mu.Lock()
	r.err = err
	r.mu.Unlock()
	select {
	case r.notify <- struct{}{}:
	default:
	}
}

type Device struct {
	cmdMu   sync.Mutex // genau ein Befehl gleichzeitig
	port    serial.Port
	portNm  string
	rx      *rxBuf
	Hello   Hello
	logs    *LogRing
	closed  bool
	closeMu sync.Mutex
}

var errTimeout = errors.New("Gerät antwortet nicht (Zeitüberschreitung)")
var errClosed = errors.New("Verbindung getrennt")

func openDevice(name string, logs *LogRing) (*Device, error) {
	p, err := serial.Open(name, &serial.Mode{BaudRate: 115200})
	if err != nil {
		return nil, err
	}
	_ = p.SetDTR(true) // ohne DTR verwirft der RP2040 alle Ausgaben
	_ = p.SetRTS(true)
	_ = p.SetReadTimeout(100 * time.Millisecond)
	d := &Device{port: p, portNm: name, rx: &rxBuf{notify: make(chan struct{}, 1)}, logs: logs}
	go d.readLoop()
	// alte Reste verwerfen, dann Handschlag
	time.Sleep(150 * time.Millisecond)
	d.drainLogs()
	var h Hello
	raw, err := d.Cmd("HELLO", 2*time.Second)
	if err == nil {
		err = json.Unmarshal(raw, &h)
	}
	if err != nil || h.Dev != deviceName {
		d.Close()
		if err == nil {
			err = fmt.Errorf("unbekanntes Gerät %q", h.Dev)
		}
		return nil, err
	}
	d.Hello = h
	return d, nil
}

func (d *Device) readLoop() {
	tmp := make([]byte, 65536)
	for {
		n, err := d.port.Read(tmp)
		if n > 0 {
			d.rx.push(tmp[:n])
		}
		if err != nil {
			d.rx.fail(err)
			return
		}
		d.closeMu.Lock()
		c := d.closed
		d.closeMu.Unlock()
		if c {
			d.rx.fail(errClosed)
			return
		}
	}
}

func (d *Device) Close() {
	d.closeMu.Lock()
	if !d.closed {
		d.closed = true
		_ = d.port.Close()
	}
	d.closeMu.Unlock()
}

func (d *Device) isClosed() bool {
	d.closeMu.Lock()
	defer d.closeMu.Unlock()
	return d.closed
}

func (d *Device) write(b []byte) error {
	for len(b) > 0 {
		n, err := d.port.Write(b)
		if err != nil {
			return err
		}
		b = b[n:]
	}
	return nil
}

// naechste Protokollzeile ('=' oder '+'); andere Zeilen sind Geraeteprotokoll
func (d *Device) readLine(deadline time.Time) (string, error) {
	for {
		d.rx.mu.Lock()
		if i := bytes.IndexByte(d.rx.buf, '\n'); i >= 0 {
			line := strings.TrimRight(string(d.rx.buf[:i]), "\r")
			d.rx.buf = d.rx.buf[i+1:]
			d.rx.mu.Unlock()
			if strings.HasPrefix(line, "=") || strings.HasPrefix(line, "+") {
				return line, nil
			}
			if line != "" {
				d.logs.Add(line)
			}
			continue
		}
		err := d.rx.err
		d.rx.mu.Unlock()
		if err != nil {
			return "", errClosed
		}
		wait := time.Until(deadline)
		if wait <= 0 {
			return "", errTimeout
		}
		select {
		case <-d.rx.notify:
		case <-time.After(wait):
		}
	}
}

func (d *Device) readN(n int, deadline time.Time, progress func(int)) ([]byte, error) {
	out := make([]byte, 0, n)
	for len(out) < n {
		d.rx.mu.Lock()
		take := n - len(out)
		if take > len(d.rx.buf) {
			take = len(d.rx.buf)
		}
		out = append(out, d.rx.buf[:take]...)
		d.rx.buf = d.rx.buf[take:]
		err := d.rx.err
		d.rx.mu.Unlock()
		if take > 0 {
			deadline = time.Now().Add(5 * time.Second)
			if progress != nil {
				progress(len(out))
			}
			continue
		}
		if err != nil {
			return nil, errClosed
		}
		wait := time.Until(deadline)
		if wait <= 0 {
			return nil, errTimeout
		}
		select {
		case <-d.rx.notify:
		case <-time.After(wait):
		}
	}
	return out, nil
}

// fertige Protokollzeilen ins Log uebernehmen, wenn gerade kein Befehl laeuft
func (d *Device) drainLogs() {
	if !d.cmdMu.TryLock() {
		return
	}
	defer d.cmdMu.Unlock()
	d.rx.mu.Lock()
	defer d.rx.mu.Unlock()
	for {
		i := bytes.IndexByte(d.rx.buf, '\n')
		if i < 0 {
			return
		}
		line := strings.TrimRight(string(d.rx.buf[:i]), "\r")
		d.rx.buf = d.rx.buf[i+1:]
		if line != "" && !strings.HasPrefix(line, "=") && !strings.HasPrefix(line, "+") {
			d.logs.Add(line)
		}
	}
}

type devErr struct{ msg string }

func (e devErr) Error() string { return e.msg }

func parseReply(line string) (json.RawMessage, error) {
	if !strings.HasPrefix(line, "=") {
		return nil, fmt.Errorf("unerwartete Antwort %q", line)
	}
	raw := json.RawMessage(line[1:])
	var hdr struct {
		Ok  bool   `json:"ok"`
		Err string `json:"err"`
	}
	if err := json.Unmarshal(raw, &hdr); err != nil {
		return nil, fmt.Errorf("Antwort nicht lesbar: %v", err)
	}
	if !hdr.Ok {
		return raw, devErr{hdr.Err}
	}
	return raw, nil
}

// einfacher Befehl mit einer Antwortzeile
func (d *Device) Cmd(line string, timeout time.Duration) (json.RawMessage, error) {
	d.cmdMu.Lock()
	defer d.cmdMu.Unlock()
	return d.cmdLocked(line, timeout)
}

func (d *Device) cmdLocked(line string, timeout time.Duration) (json.RawMessage, error) {
	if d.isClosed() {
		return nil, errClosed
	}
	if strings.ContainsAny(line, "\n\r") {
		return nil, errors.New("Zeilenumbruch im Befehl")
	}
	d.dropStale()
	if err := d.write([]byte(line + "\n")); err != nil {
		return nil, err
	}
	verb := strings.ToUpper(strings.SplitN(line, " ", 2)[0])
	return d.readReply(verb, time.Now().Add(timeout))
}

// Antwortzeile zu verb lesen. Ab Firmware 2.0.1 traegt jede Antwort "re":"<BEFEHL>"; passt sie nicht, ist sie
// eine verspaetete Antwort auf einen frueheren Befehl und wird verworfen.
func (d *Device) readReply(verb string, deadline time.Time) (json.RawMessage, error) {
	for {
		l, err := d.readLine(deadline)
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(l, "=") {
			var re struct {
				Re string `json:"re"`
			}
			if json.Unmarshal([]byte(l[1:]), &re) == nil && re.Re != "" && re.Re != verb {
				d.logs.Add("[Studio] verspätete Antwort auf " + re.Re + " verworfen")
				continue
			}
		}
		return parseReply(l)
	}
}

// Reste frueherer Befehle aus dem Empfangspuffer entfernen (Protokollzeilen verwerfen, Geraetelog behalten)
func (d *Device) dropStale() {
	d.rx.mu.Lock()
	defer d.rx.mu.Unlock()
	for {
		i := bytes.IndexByte(d.rx.buf, '\n')
		if i < 0 {
			return
		}
		line := strings.TrimRight(string(d.rx.buf[:i]), "\r")
		d.rx.buf = d.rx.buf[i+1:]
		if strings.HasPrefix(line, "=") || strings.HasPrefix(line, "+") {
			d.logs.Add("[Studio] alte Antwort verworfen")
		} else if line != "" {
			d.logs.Add(line)
		}
	}
}

// Datei aufs Geraet schreiben. progress(bytes) wird nach jedem bestaetigten Block aufgerufen.
func (d *Device) Put(path string, data []byte, progress func(int)) error {
	if strings.ContainsAny(path, "\n\r\t") {
		return errors.New("ungültiges Zeichen im Dateinamen")
	}
	d.cmdMu.Lock()
	defer d.cmdMu.Unlock()
	crc := crc32.ChecksumIEEE(data)
	raw, err := d.cmdLocked(fmt.Sprintf("PUT %d %08x %s", len(data), crc, path), 10*time.Second)
	if err != nil {
		return err
	}
	var r struct {
		Chunk int `json:"chunk"`
	}
	if err := json.Unmarshal(raw, &r); err != nil || r.Chunk <= 0 {
		return errors.New("Gerät meldet keine Blockgröße")
	}
	off := 0
	for off < len(data) {
		end := off + r.Chunk
		if end > len(data) {
			end = len(data)
		}
		if err := d.write(data[off:end]); err != nil {
			return err
		}
		off = end
		l, err := d.readLine(time.Now().Add(15 * time.Second))
		if err != nil {
			return err
		}
		if strings.HasPrefix(l, "=") { // Fehler mitten in der Uebertragung
			_, perr := parseReply(l)
			if perr == nil {
				perr = errors.New("Übertragung vorzeitig beendet")
			}
			return perr
		}
		if l != fmt.Sprintf("+%d", off) {
			return fmt.Errorf("Bestätigung passt nicht (%s statt +%d)", l, off)
		}
		if progress != nil {
			progress(off)
		}
	}
	l, err := d.readLine(time.Now().Add(15 * time.Second))
	if err != nil {
		return err
	}
	_, err = parseReply(l)
	return err
}

// Datei vom Geraet lesen
func (d *Device) GetF(path string, progress func(int)) ([]byte, error) {
	d.cmdMu.Lock()
	defer d.cmdMu.Unlock()
	raw, err := d.cmdLocked("GETF "+path, 10*time.Second)
	if err != nil {
		return nil, err
	}
	var r struct {
		Size int `json:"size"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return nil, err
	}
	data, err := d.readN(r.Size, time.Now().Add(10*time.Second), progress)
	if err != nil {
		return nil, err
	}
	raw, err = d.readReply("GETF", time.Now().Add(10*time.Second))
	if err != nil {
		return nil, err
	}
	var c struct {
		Crc string `json:"crc"`
	}
	_ = json.Unmarshal(raw, &c)
	if c.Crc != fmt.Sprintf("%08x", crc32.ChecksumIEEE(data)) {
		return nil, errors.New("Prüfsumme beim Herunterladen falsch")
	}
	return data, nil
}
