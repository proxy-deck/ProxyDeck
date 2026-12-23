//go:build windows

package sys

import (
	"fmt"
	"os"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const runKeyPath = `Software\Microsoft\Windows\CurrentVersion\Run`
const appRunName = "ProxyDeck"

// PlatformName returns the UI window platform identifier.
func PlatformName() string { return "win" }

// IsElevated reports whether the current process holds an elevated Administrator token.
func IsElevated() bool {
	return windows.GetCurrentProcessToken().IsElevated()
}

// IsProcessAlive reports whether a process with pid currently exists.
func IsProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == 259 // STILL_ACTIVE
}

// KillProcess terminates a user process safely (refuses PID <= 4 or self).
func KillProcess(pid int) error {
	if pid <= 4 {
		return fmt.Errorf("refusing to kill system pid %d", pid)
	}
	if pid == os.Getpid() {
		return fmt.Errorf("refusing to kill ProxyDeck itself")
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	return proc.Kill()
}

// SetAutoStart manages the HKCU Run registry entry for Windows login startup.
func SetAutoStart(enable bool, execPath string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKeyPath, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !enable {
		err := k.DeleteValue(appRunName)
		if err == registry.ErrNotExist {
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
	return k.SetStringValue(appRunName, fmt.Sprintf(`"%s"`, execPath))
}
