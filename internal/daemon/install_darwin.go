//go:build darwin

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const (
	helperLabel     = "com.proxydeck.helper"
	helperBinPath   = "/Library/PrivilegedHelperTools/com.proxydeck.helper"
	helperPlistPath = "/Library/LaunchDaemons/com.proxydeck.helper.plist"
)

// IsInstalled checks whether the LaunchDaemon plist and helper binary are installed.
func IsInstalled() bool {
	if _, err := os.Stat(helperPlistPath); err != nil {
		return false
	}
	if _, err := os.Stat(helperBinPath); err != nil {
		return false
	}
	return true
}

// Install installs proxydeck-helper as a macOS LaunchDaemon (one-time admin password prompt).
func Install(sourceBinPath string) error {
	if sourceBinPath == "" {
		var err error
		sourceBinPath, err = findSiblingHelper()
		if err != nil {
			return err
		}
	}
	if _, err := os.Stat(sourceBinPath); err != nil {
		return fmt.Errorf("未找到守护进程二进制 %s：%w", sourceBinPath, err)
	}

	plistContent := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
    <string>--socket</string>
    <string>%s</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/proxydeck-helper.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/proxydeck-helper.err</string>
</dict>
</plist>
`, helperLabel, helperBinPath, DefaultSocketPath())

	tmpPlist := filepath.Join(os.TempDir(), helperLabel+".plist")
	if err := os.WriteFile(tmpPlist, []byte(plistContent), 0o644); err != nil {
		return fmt.Errorf("写入临时 plist 失败：%w", err)
	}
	defer func() { _ = os.Remove(tmpPlist) }()

	shellCmd := fmt.Sprintf(
		`mkdir -p /Library/PrivilegedHelperTools && `+
			`launchctl bootout system/%s 2>/dev/null || true; `+
			`cp %q %q && chown root:wheel %q && chmod 755 %q && `+
			`cp %q %q && chown root:wheel %q && chmod 644 %q && `+
			`launchctl bootstrap system %q`,
		helperLabel,
		sourceBinPath, helperBinPath, helperBinPath, helperBinPath,
		tmpPlist, helperPlistPath, helperPlistPath, helperPlistPath,
		helperPlistPath,
	)

	return runWithMacAdmin(shellCmd)
}

// Uninstall stops and removes the macOS LaunchDaemon helper (one-time admin password prompt).
func Uninstall() error {
	shellCmd := fmt.Sprintf(
		`launchctl bootout system/%s 2>/dev/null || true; `+
			`rm -f %q %q %q`,
		helperLabel,
		helperPlistPath, helperBinPath, DefaultSocketPath(),
	)
	return runWithMacAdmin(shellCmd)
}

func runWithMacAdmin(shellCmd string) error {
	escaped := strings.ReplaceAll(shellCmd, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	script := fmt.Sprintf(`do shell script "%s" with administrator privileges`, escaped)
	cmd := exec.Command("osascript", "-e", script)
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
		filepath.Join(dir, "proxydeck-helper"),
		filepath.Join(dir, "..", "Resources", "proxydeck-helper"),
		filepath.Join("bin", "proxydeck-helper"),
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return filepath.Abs(c)
		}
	}
	return "", fmt.Errorf("未找到 proxydeck-helper 可执行文件（已检查 %s）", strings.Join(candidates, ", "))
}
