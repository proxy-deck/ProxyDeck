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

// shellSingleQuote safely wraps a string in POSIX single quotes for /bin/sh.
func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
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

	trust, trustJSON, err := prepareInstallTrust()
	if err != nil {
		return fmt.Errorf("准备客户端信任策略失败：%w", err)
	}
	trustPath := DefaultTrustFilePath()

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

	shellCmd := fmt.Sprintf(
		`mkdir -p /Library/PrivilegedHelperTools && `+
			`launchctl bootout system/%s 2>/dev/null || true; `+
			`for i in $(seq 1 30); do launchctl print system/%s >/dev/null 2>&1 || break; sleep 0.1; done; `+
			`cp %s %s && chown root:wheel %s && chmod 755 %s && `+
			`cat <<'PROXYDECK_TRUST_EOF' > %s`+"\n"+
			`%s`+
			`PROXYDECK_TRUST_EOF`+"\n"+
			`chown root:wheel %s && chmod 600 %s && `+
			`cat <<'PROXYDECK_PLIST_EOF' > %s`+"\n"+
			`%s`+
			`PROXYDECK_PLIST_EOF`+"\n"+
			`chown root:wheel %s && chmod 644 %s && `+
			`launchctl enable system/%s 2>/dev/null || true; `+
			`launchctl bootstrap system %s`,
		helperLabel, helperLabel,
		shellSingleQuote(sourceBinPath), shellSingleQuote(helperBinPath), shellSingleQuote(helperBinPath), shellSingleQuote(helperBinPath),
		shellSingleQuote(trustPath),
		trustJSON,
		shellSingleQuote(trustPath), shellSingleQuote(trustPath),
		shellSingleQuote(helperPlistPath),
		plistContent,
		shellSingleQuote(helperPlistPath), shellSingleQuote(helperPlistPath),
		helperLabel,
		shellSingleQuote(helperPlistPath),
	)

	if err := runWithMacAdmin(shellCmd); err != nil {
		return err
	}
	return writeClientToken(trust.Token)
}

// Uninstall stops and removes the macOS LaunchDaemon helper (one-time admin password prompt).
func Uninstall() error {
	shellCmd := fmt.Sprintf(
		`launchctl bootout system/%s 2>/dev/null || true; `+
			`rm -f %s %s %s %s`,
		helperLabel,
		shellSingleQuote(helperPlistPath), shellSingleQuote(helperBinPath), shellSingleQuote(DefaultTrustFilePath()), shellSingleQuote(DefaultSocketPath()),
	)
	err := runWithMacAdmin(shellCmd)
	if err == nil {
		removeClientToken()
	}
	return err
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
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return filepath.Abs(c)
		}
	}
	return "", fmt.Errorf("未找到 proxydeck-helper 可执行文件（已检查 %s）", strings.Join(candidates, ", "))
}
