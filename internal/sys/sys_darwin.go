//go:build darwin

package sys

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

const launchAgentLabel = "com.proxydeck.app"

// PlatformName returns the UI window platform identifier.
func PlatformName() string { return "mac" }

// IsElevated reports whether the current process has root privileges.
func IsElevated() bool {
	return os.Geteuid() == 0
}

// IsProcessAlive reports whether a process with pid currently exists.
func IsProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	if pid == os.Getpid() {
		return true
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// KillProcess terminates a user process safely (refuses PID <= 1 or self).
func KillProcess(pid int) error {
	if pid <= 1 {
		return fmt.Errorf("refusing to kill system pid %d", pid)
	}
	if pid == os.Getpid() {
		return fmt.Errorf("refusing to kill ProxyDeck itself")
	}
	return syscall.Kill(pid, syscall.SIGTERM)
}

func launchAgentPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", launchAgentLabel+".plist"), nil
}

// SetAutoStart manages a macOS LaunchAgent plist for login startup.
func SetAutoStart(enable bool, execPath string) error {
	plistPath, err := launchAgentPath()
	if err != nil {
		return err
	}
	if !enable {
		err := os.Remove(plistPath)
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if execPath == "" {
		var exeErr error
		execPath, exeErr = os.Executable()
		if exeErr != nil {
			return exeErr
		}
	}
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		return err
	}
	content := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`, launchAgentLabel, execPath)
	return os.WriteFile(plistPath, []byte(content), 0o644)
}
