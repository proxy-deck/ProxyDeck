//go:build windows

package daemon

import (
	"log/slog"
	"os/exec"
)

// setSocketPermissions grants BUILTIN\Users (SID *S-1-5-32-545) read/write access
// to the AF_UNIX socket so the non-elevated GUI can connect to the elevated helper.
func setSocketPermissions(socketPath string) {
	out, err := exec.Command("icacls", socketPath, "/grant", "*S-1-5-32-545:(R,W)").CombinedOutput()
	if err != nil {
		slog.Warn("failed to grant Users read/write permission on helper socket",
			"socket", socketPath, "output", string(out), "error", err)
	}
}
