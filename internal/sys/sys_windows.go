//go:build windows

package sys

import (
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf16"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	legacyRunKeyPath = `Software\Microsoft\Windows\CurrentVersion\Run`
	appTaskName      = "ProxyDeck"
)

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

// SetAutoStart manages a Windows Scheduled Task (logon trigger) for login startup.
// It never writes to the HKCU Run registry key and cleans up any legacy Run entry.
func SetAutoStart(enable bool, execPath string) error {
	if !enable {
		_ = removeLegacyRunEntry()
		if !taskExists(appTaskName) {
			return nil
		}
		cmd := hiddenCommand("schtasks", "/Delete", "/F", "/TN", appTaskName)
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("删除开机启动计划任务失败：%s (%w)", strings.TrimSpace(string(out)), err)
		}
		return nil
	}

	if execPath == "" {
		var exeErr error
		execPath, exeErr = os.Executable()
		if exeErr != nil {
			return exeErr
		}
	}
	absExe, err := filepath.Abs(execPath)
	if err != nil {
		absExe = execPath
	}
	workDir := filepath.Dir(absExe)

	userSID, err := currentUserSID()
	if err != nil {
		return fmt.Errorf("获取当前用户 SID 失败：%w", err)
	}

	taskXML := buildAutoStartTaskXML(userSID, absExe, workDir)
	xmlBytes := encodeUTF16LEWithBOM(taskXML)

	tmpFile, err := os.CreateTemp("", "proxydeck-autostart-*.xml")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	if _, err := tmpFile.Write(xmlBytes); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}

	cmd := hiddenCommand("schtasks", "/Create", "/F", "/TN", appTaskName, "/XML", tmpPath)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("创建开机启动计划任务失败：%s (%w)", strings.TrimSpace(string(out)), err)
	}

	_ = removeLegacyRunEntry()
	return nil
}

func taskExists(name string) bool {
	return hiddenCommand("schtasks", "/Query", "/TN", name).Run() == nil
}

func hiddenCommand(name string, args ...string) *exec.Cmd {
	cmd := exec.Command(name, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd
}

func currentUserSID() (string, error) {
	tu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	return tu.User.Sid.String(), nil
}

func buildAutoStartTaskXML(userSID, execPath, workDir string) string {
	escSID := escapeXMLText(userSID)
	escExe := escapeXMLText(execPath)
	escDir := escapeXMLText(workDir)
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>%s</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>%s</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>%s</Command>
      <WorkingDirectory>%s</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`, escSID, escSID, escExe, escDir)
}

func escapeXMLText(s string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(s))
	return buf.String()
}

func encodeUTF16LEWithBOM(s string) []byte {
	u16 := utf16.Encode([]rune(s))
	buf := make([]byte, 2+len(u16)*2)
	buf[0] = 0xFF
	buf[1] = 0xFE
	for i, v := range u16 {
		binary.LittleEndian.PutUint16(buf[2+i*2:], v)
	}
	return buf
}

func removeLegacyRunEntry() error {
	k, err := registry.OpenKey(registry.CURRENT_USER, legacyRunKeyPath, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	err = k.DeleteValue(appTaskName)
	if err == registry.ErrNotExist {
		return nil
	}
	return err
}
