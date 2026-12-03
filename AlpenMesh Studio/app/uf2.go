package main

// Firmware-Update: Geraet in den Bootloader schicken, Laufwerk RPI-RP2 suchen, UF2-Datei draufkopieren.

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const uf2FamilyRP2040 = 0xe48bff56

// prueft eine UF2-Datei fuer den RP2040
func checkUF2(b []byte) error {
	if len(b) < 512 || len(b)%512 != 0 {
		return errors.New("keine gültige UF2-Datei (Größe)")
	}
	n := len(b) / 512
	for i := 0; i < n; i++ {
		blk := b[i*512:]
		if binary.LittleEndian.Uint32(blk[0:]) != 0x0A324655 || binary.LittleEndian.Uint32(blk[4:]) != 0x9E5D5157 ||
			binary.LittleEndian.Uint32(blk[508:]) != 0x0AB16F30 {
			return errors.New("keine gültige UF2-Datei (Kennung)")
		}
		flags := binary.LittleEndian.Uint32(blk[8:])
		if flags&0x2000 != 0 && binary.LittleEndian.Uint32(blk[28:]) != uf2FamilyRP2040 {
			return errors.New("UF2-Datei ist nicht für den RP2040")
		}
		if int(binary.LittleEndian.Uint32(blk[24:])) != n {
			return errors.New("UF2-Datei unvollständig")
		}
	}
	return nil
}

// sucht das Bootloader-Laufwerk (enthaelt INFO_UF2.TXT mit "RP2")
func findBootDrive() string {
	var cands []string
	if d := os.Getenv("AM_UF2_DIR"); d != "" {
		cands = append(cands, d)
	}
	switch runtime.GOOS {
	case "windows":
		cands = append(cands, windowsDrives()...)
	case "darwin":
		cands = append(cands, "/Volumes/RPI-RP2")
	default:
		m1, _ := filepath.Glob("/media/*/RPI-RP2")
		m2, _ := filepath.Glob("/run/media/*/RPI-RP2")
		cands = append(cands, append(m1, m2...)...)
	}
	for _, c := range cands {
		b, err := os.ReadFile(filepath.Join(c, "INFO_UF2.TXT"))
		if err == nil && strings.Contains(string(b), "RP2") {
			return c
		}
	}
	return ""
}
