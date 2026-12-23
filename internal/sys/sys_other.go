//go:build !darwin && !windows

package sys

import (
	"fmt"
	"os"
	"syscall"
)

func PlatformName() string { return "mac" }

func IsElevated() bool {
	return os.Geteuid() == 0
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
