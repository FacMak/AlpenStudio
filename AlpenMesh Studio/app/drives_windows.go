//go:build windows

package main

import "golang.org/x/sys/windows"

func windowsDrives() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var out []string
	for i := 2; i < 26; i++ { // ab C:
		if mask&(1<<uint(i)) != 0 {
			d := string(rune('A'+i)) + `:\`
			if windows.GetDriveType(windows.StringToUTF16Ptr(d)) == windows.DRIVE_REMOVABLE {
				out = append(out, d)
			}
		}
	}
	return out
}
