//go:build !windows

package daemon

import (
	"os"
	"runtime"
)

// setSocketPermissions allows logged-in desktop users (macOS staff group gid=20)
// to connect to the helper Unix domain socket without root.
func setSocketPermissions(socketPath string) {
	if runtime.GOOS == "darwin" {
		_ = os.Chown(socketPath, 0, 20)
	}
	_ = os.Chmod(socketPath, 0o660)
}
