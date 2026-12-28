//go:build windows

package daemon

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
)

const taskName = "ProxyDeckHelper"

// IsInstalled checks whether the Windows Scheduled Task for proxydeck-helper exists.
func IsInstalled() bool {
	err := exec.Command("schtasks", "/Query", "/TN", taskName).Run()
	return err == nil
}

// psSingleQuote safely wraps a string in PowerShell single quotes by doubling embedded single quotes.
func psSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func tryGracefulStopHelper() {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	_, _ = NewClient(DefaultSocketPath()).StopTUN(ctx)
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
	tryGracefulStopHelper()
	trust, trustJSON, err := prepareInstallTrust()
	if err != nil {
		return fmt.Errorf("准备客户端信任策略失败：%w", err)
	}
	trustB64 := base64.StdEncoding.EncodeToString([]byte(trustJSON))
	targetDir := `C:\ProgramData\ProxyDeck`
	targetBin := filepath.Join(targetDir, "proxydeck-helper.exe")
	trustPath := DefaultTrustFilePath()
	sockPath := DefaultSocketPath()
	psScript := fmt.Sprintf(
		`schtasks /End /TN %s 2>$null; `+
			`Stop-Process -Name 'proxydeck-helper' -Force -ErrorAction SilentlyContinue; `+
			`Start-Sleep -Milliseconds 300; `+
			`New-Item -ItemType Directory -Force -Path %s | Out-Null; `+
			`icacls %s /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null; `+
			`if ($LASTEXITCODE -ne 0) { exit 1 }; `+
			`Copy-Item -Force %s %s; `+
			`[IO.File]::WriteAllBytes(%s, [Convert]::FromBase64String(%s)); `+
			`icacls %s /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null; `+
			`if ($LASTEXITCODE -ne 0) { exit 1 }; `+
			`schtasks /Create /F /SC ONSTART /RL HIGHEST /TN %s /TR %s | Out-Null; `+
			`schtasks /Run /TN %s | Out-Null`,
		psSingleQuote(taskName),
		psSingleQuote(targetDir),
		psSingleQuote(targetDir),
		psSingleQuote(sourceBinPath),
		psSingleQuote(targetBin),
		psSingleQuote(trustPath),
		psSingleQuote(trustB64),
		psSingleQuote(trustPath),
		psSingleQuote(taskName),
		psSingleQuote(fmt.Sprintf(`"%s" --socket "%s"`, targetBin, sockPath)),
		psSingleQuote(taskName),
	)
	if err := runWithWindowsUAC(psScript); err != nil {
		return err
	}
	return writeClientToken(trust.Token)
}

// Uninstall removes the Windows Scheduled Task and helper binary (one-time UAC prompt).
func Uninstall() error {
	tryGracefulStopHelper()
	psScript := fmt.Sprintf(
		`schtasks /End /TN %s 2>$null; `+
			`schtasks /Delete /F /TN %s 2>$null; `+
			`Stop-Process -Name 'proxydeck-helper' -Force -ErrorAction SilentlyContinue; `+
			`for ($i = 0; $i -lt 30; $i++) { `+
			`if (-not (Get-Process -Name 'proxydeck-helper' -ErrorAction SilentlyContinue)) { break }; `+
			`Start-Sleep -Milliseconds 100 `+
			`}; `+
			`Remove-Item -Force 'C:\ProgramData\ProxyDeck\proxydeck-helper.exe','C:\ProgramData\ProxyDeck\helper.trust' -ErrorAction SilentlyContinue`,
		psSingleQuote(taskName), psSingleQuote(taskName),
	)
	err := runWithWindowsUAC(psScript)
	if err == nil {
		removeClientToken()
	}
	return err
}

func runWithWindowsUAC(psCmd string) error {
	encoded := encodePowerShellCommand(psCmd)
	cmd := exec.Command("powershell", "-NoProfile", "-Command",
		fmt.Sprintf(`Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-EncodedCommand','%s'`, encoded),
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("管理员授权或安装失败：%s (%w)", strings.TrimSpace(string(out)), err)
	}
	return nil
}

func encodePowerShellCommand(script string) string {
	u16 := utf16.Encode([]rune(script))
	buf := make([]byte, len(u16)*2)
	for i, v := range u16 {
		binary.LittleEndian.PutUint16(buf[i*2:], v)
	}
	return base64.StdEncoding.EncodeToString(buf)
}

func findSiblingHelper() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(exe)
	candidates := []string{
		filepath.Join(dir, "proxydeck-helper.exe"),
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return filepath.Abs(c)
		}
	}
	return "", fmt.Errorf("未找到 proxydeck-helper.exe")
}
