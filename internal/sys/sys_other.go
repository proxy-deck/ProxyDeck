//go:build !darwin && !windows

package sys

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

func PlatformName() string { return "mac" }

func IsElevated() bool {
	return os.Geteuid() == 0
}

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

func KillProcess(pid int) error {
	if pid <= 1 || pid == os.Getpid() {
		return fmt.Errorf("refusing to kill pid %d", pid)
	}
	return syscall.Kill(pid, syscall.SIGTERM)
}

func SetAutoStart(_ bool, _ string) error {
	return nil
}
