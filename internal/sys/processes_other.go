//go:build !darwin && !windows

package sys

import (
	"bytes"
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ListProcEntries snapshots all currently running processes on POSIX systems.
func ListProcEntries() []ProcEntry {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	out, err := exec.CommandContext(ctx, "ps", "-eo", "pid=,ppid=,comm=").Output()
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
		comm = strings.TrimPrefix(comm, "-")
		name := strings.TrimSpace(filepath.Base(comm))
		if name == "" {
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
