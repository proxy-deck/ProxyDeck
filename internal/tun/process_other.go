//go:build !darwin && !windows

package tun

func FindProcessByPort(_ string, _ string, _ uint16) (string, int) {
	return "unknown", 0
}
