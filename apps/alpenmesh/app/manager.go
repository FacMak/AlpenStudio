package main

// Verbindungsverwaltung: Geraet suchen, Status jede Sekunde abfragen, bei Fehlern neu verbinden.

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"
)

type Op struct {
	Kind  string `json:"kind"`  // upload, download, firmware, convert
	Name  string `json:"name"`
	Done  int    `json:"done"`
	Total int    `json:"total"`
	Msg   string `json:"msg"`
	Start int64  `json:"start"`
}

type Manager struct {
	mu        sync.Mutex
	dev       *Device
	status    json.RawMessage
	lastErr   string
	unknown   []string // RP2040-Ports, die nicht antworten (alte Firmware?)
	bad       map[string]time.Time
	paused    bool
	op        *Op
	logs      *LogRing
	connectAt time.Time
	fails     int    // STATUS-Zeitueberschreitungen hintereinander
	lastUp    int64  // Laufzeit des Geraets beim letzten STATUS (Neustart erkennen)
}

func newManager() *Manager {
	return &Manager{bad: map[string]time.Time{}, logs: &LogRing{}}
}

func (m *Manager) device() *Device {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.dev
}

func (m *Manager) setOp(o *Op) { m.mu.Lock(); m.op = o; m.mu.Unlock() }
func (m *Manager) opProgress(done int) {
	m.mu.Lock()
	if m.op != nil {
		m.op.Done = done
	}
	m.mu.Unlock()
}

func (m *Manager) disconnect(reason string) {
	m.mu.Lock()
	d := m.dev
	m.dev = nil
	m.status = nil
	if reason != "" {
		m.lastErr = reason
	}
	m.mu.Unlock()
	if d != nil {
		d.Close()
		m.logs.Add("[Studio] Verbindung getrennt: " + reason)
		log.Printf("getrennt: %s", reason)
	}
}

func (m *Manager) run() {
	for {
		m.mu.Lock()
		paused, d := m.paused, m.dev
		m.mu.Unlock()
		if paused {
			time.Sleep(300 * time.Millisecond)
			continue
		}
		if d == nil {
			m.scan()
			time.Sleep(700 * time.Millisecond)
			continue
		}
		d.drainLogs()
		if d.cmdMu.TryLock() { // laeuft gerade ein Upload o. ae., Status auslassen
			raw, err := d.cmdLocked("STATUS", 4*time.Second)
			d.cmdMu.Unlock()
			if err != nil {
				var de devErr
				if errors.As(err, &de) {
					// Geraet hat geantwortet (mit Fehler) - Verbindung steht
				} else if err == errTimeout {
					// einzelne Zeitueberschreitung: nicht trennen, erst nach 3 hintereinander
					m.fails++
					m.logs.Add(fmt.Sprintf("[Studio] STATUS ohne Antwort (%d/3)", m.fails))
					if m.fails >= 3 {
						m.fails = 0
						m.disconnect(err.Error())
						continue
					}
				} else {
					m.fails = 0
					m.disconnect(err.Error())
					continue
				}
			} else {
				m.fails = 0
				m.checkStatus(raw)
				m.mu.Lock()
				m.status = raw
				m.mu.Unlock()
			}
		}
		time.Sleep(800 * time.Millisecond)
	}
}

// Diagnose: Neustart des Geraets und lange Blockaden ins Protokoll schreiben
func (m *Manager) checkStatus(raw json.RawMessage) {
	var s struct {
		Up    int64  `json:"up"`
		Rst   string `json:"rst"`
		Lag   int64  `json:"lag"`
		LagAt string `json:"lagAt"`
		Heap  int64  `json:"heap"`
	}
	if json.Unmarshal(raw, &s) != nil {
		return
	}
	if m.lastUp > 0 && s.Up+2 < m.lastUp {
		m.logs.Add(fmt.Sprintf("[Studio] GERÄT HAT NEU GESTARTET (Grund: %s, lief vorher %d s)", s.Rst, m.lastUp))
	}
	m.lastUp = s.Up
	if s.Lag > 1500 {
		m.logs.Add(fmt.Sprintf("[Studio] Gerät war %d ms blockiert (%s), freier Speicher %d", s.Lag, s.LagAt, s.Heap))
	}
}

func (m *Manager) scan() {
	var unknown []string
	for _, p := range candidatePorts() {
		if t, ok := m.bad[p]; ok && time.Since(t) < 8*time.Second {
			unknown = append(unknown, p)
			continue
		}
		d, err := openDevice(p, m.logs)
		if err != nil {
			m.bad[p] = time.Now()
			if !strings.Contains(strings.ToLower(err.Error()), "busy") && !strings.Contains(err.Error(), "denied") {
				unknown = append(unknown, p)
			}
			log.Printf("Port %s: %v", p, err)
			continue
		}
		delete(m.bad, p)
		m.mu.Lock()
		m.dev = d
		m.lastErr = ""
		m.unknown = nil
		m.connectAt = time.Now()
		m.fails = 0
		m.lastUp = 0
		m.mu.Unlock()
		m.logs.Add("[Studio] verbunden: " + p + " - " + d.Hello.Dev + " Firmware " + d.Hello.Fw)
		log.Printf("verbunden %s fw %s", p, d.Hello.Fw)
		return
	}
	m.mu.Lock()
	m.unknown = unknown
	m.mu.Unlock()
}

// Befehl an das Geraet; Verbindungsfehler trennen (der Manager verbindet neu)
func (m *Manager) cmd(line string, timeout time.Duration) (json.RawMessage, error) {
	d := m.device()
	if d == nil {
		return nil, errors.New("kein Gerät verbunden")
	}
	raw, err := d.Cmd(line, timeout)
	m.checkErr(err)
	return raw, err
}

// Verbindungsfehler trennen; eine einzelne Zeitueberschreitung nicht (verspaetete Antworten werden verworfen)
func (m *Manager) checkErr(err error) {
	if err == nil {
		return
	}
	var de devErr
	if errors.As(err, &de) {
		return
	}
	if err == errTimeout {
		m.logs.Add("[Studio] Befehl ohne Antwort (Zeitüberschreitung)")
		return
	}
	m.disconnect(err.Error())
}
