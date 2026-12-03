package main

import (
	"log"
	"sync"
	"time"
)

type LogLine struct {
	N    int    `json:"n"`
	T    string `json:"t"`
	Text string `json:"text"`
}

type LogRing struct {
	mu    sync.Mutex
	lines []LogLine
	n     int
}

func (l *LogRing) Add(s string) {
	log.Printf("| %s", s) // auch in studio.log (Diagnose)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.n++
	l.lines = append(l.lines, LogLine{l.n, time.Now().Format("15:04:05"), s})
	if len(l.lines) > 500 {
		l.lines = l.lines[len(l.lines)-500:]
	}
}

func (l *LogRing) Since(n int) []LogLine {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []LogLine{}
	for _, x := range l.lines {
		if x.N > n {
			out = append(out, x)
		}
	}
	return out
}
