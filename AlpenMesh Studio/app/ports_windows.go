//go:build windows

package main

import (
	"strings"

	"go.bug.st/serial/enumerator"
)

// nur USB-Ports mit Raspberry-Pi-Kennung (VID 2E8A) probieren
func candidatePorts() []string {
	list, err := enumerator.GetDetailedPortsList()
	if err != nil {
		return nil
	}
	var out []string
	for _, p := range list {
		if p.IsUSB && strings.EqualFold(p.VID, "2E8A") {
			out = append(out, p.Name)
		}
	}
	return out
}
