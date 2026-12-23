//go:build darwin

package tun

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// FindProcessByPort attempts to resolve the local process owning a source TCP/UDP port on macOS.
func FindProcessByPort(network string, _ string, srcPort uint16) (string, int) {
	if srcPort == 0 {
		return "unknown", 0
	}
	protoFlag := "iTCP"
	if strings.HasPrefix(strings.ToLower(network), "udp") {
		protoFlag = "iUDP"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()

	cmd := exec.CommandContext(ctx, "lsof", "-nP", fmt.Sprintf("-%s:%d", protoFlag, srcPort), "-Fpc")
	out, err := cmd.Output()
	if err != nil || len(out) == 0 {
		return "unknown", 0
	}
	var pid int
	var name string
	for _, line := range bytes.Split(out, []byte{'\n'}) {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			if pid == 0 {
				pid, _ = strconv.Atoi(string(line[1:]))
			}
		case 'c':
			if name == "" {
				name = filepath.Base(string(line[1:]))
			}
		}
		if pid > 0 && name != "" {
			return name, pid
		}
	}
	if name == "" {
		name = "unknown"
	}
	return name, pid
}
