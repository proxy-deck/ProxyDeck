//go:build windows

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const taskName = "ProxyDeckHelper"

// IsInstalled checks whether the Windows Scheduled Task for proxydeck-helper exists.
func IsInstalled() bool {
	err := exec.Command("schtasks", "/Query", "/TN", taskName).Run()
	return err == nil
}

// Install registers proxydeck-helper to run at system startup with highest privileges (one-time UAC prompt).
func Install(sourceBinPath string) error {
	if sourceBinPath == "" {
		var err error
		sourceBinPath, err = findSiblingHelper()
		if err != nil {
			return err
		}
	}
	targetDir := `C:\ProgramData\ProxyDeck`
	targetBin := filepath.Join(targetDir, "proxydeck-helper.exe")
	psScript := fmt.Sprintf(
		`New-Item -ItemType Directory -Force -Path '%s' | Out-Null; `+
			`Copy-Item -Force '%s' '%s'; `+
			`schtasks /Create /F /SC ONSTART /RL HIGHEST /TN '%s' /TR '"%s" --socket "%s"' | Out-Null; `+
			`schtasks /Run /TN '%s' | Out-Null`,
		targetDir, sourceBinPath, targetBin, taskName, targetBin, DefaultSocketPath(), taskName,
	)
	return runWithWindowsUAC(psScript)
}

// Uninstall removes the Windows Scheduled Task and helper binary (one-time UAC prompt).
func Uninstall() error {
	psScript := fmt.Sprintf(
		`schtasks /End /TN '%s' 2>$null; `+
			`schtasks /Delete /F /TN '%s' 2>$null; `+
			`Remove-Item -Force 'C:\ProgramData\ProxyDeck\proxydeck-helper.exe' -ErrorAction SilentlyContinue`,
		taskName, taskName,
	)
	return runWithWindowsUAC(psScript)
}

func runWithWindowsUAC(psCmd string) error {
	escaped := strings.ReplaceAll(psCmd, `"`, `\"`)
	cmd := exec.Command("powershell", "-NoProfile", "-Command",
		fmt.Sprintf(`Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile -Command "%s"'`, escaped),
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("管理员授权或安装失败：%s (%w)", strings.TrimSpace(string(out)), err)
	}
	return nil
}

func findSiblingHelper() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(exe)
	candidates := []string{
		filepath.Join(dir, "proxydeck-helper.exe"),
		filepath.Join("bin", "proxydeck-helper.exe"),
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return filepath.Abs(c)
		}
	}
	return "", fmt.Errorf("未找到 proxydeck-helper.exe")
}
