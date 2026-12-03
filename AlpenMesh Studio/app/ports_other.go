//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func candidatePorts() []string {
	if p := os.Getenv("AM_PORT"); p != "" { // Test/Sonderfall: Port fest vorgeben
		return strings.Split(p, ",")
	}
	pat := "/dev/ttyACM*"
	if runtime.GOOS == "darwin" {
		pat = "/dev/cu.usbmodem*"
	}
	m, _ := filepath.Glob(pat)
	return m
}
