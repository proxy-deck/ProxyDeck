//go:build darwin

package sys

import (
	"bytes"
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ListProcEntries snapshots all currently running macOS processes with PID, PPID, and executable path.
func ListProcEntries() []ProcEntry {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	out, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,comm=").Output()
	if err != nil || len(out) == 0 {
		return nil
	}

	lines := bytes.Split(out, []byte{'\n'})
	entries := make([]ProcEntry, 0, len(lines))
	for _, rawLine := range lines {
		pid, ppid, comm, ok := parsePSLine(string(rawLine))
		if !ok {
			continue
		}
		// Strip login shell prefix (e.g. "-zsh" -> "zsh").
		comm = strings.TrimPrefix(comm, "-")
		name := strings.TrimSpace(filepath.Base(comm))
		if name == "" || name == "kernel_task" {
			continue
		}
		appPath, appName := ExtractAppBundle(comm)
		entries = append(entries, ProcEntry{
			PID:     pid,
			PPID:    ppid,
			Name:    name,
			Path:    comm,
			AppPath: appPath,
			AppName: appName,
		})
	}
	return entries
}
