//go:build windows

package sys

import (
	"os"
	"strings"
	"testing"
)

func TestBuildAutoStartTaskXML(t *testing.T) {
	xmlStr := buildAutoStartTaskXML("S-1-5-21-1-2-3-1001", `C:\Program Files\ProxyDeck\A&B.exe`, `C:\Program Files\ProxyDeck`)
	if !strings.Contains(xmlStr, "<LogonTrigger>") {
		t.Fatalf("expected LogonTrigger in XML: %s", xmlStr)
	}
	if !strings.Contains(xmlStr, "<UserId>S-1-5-21-1-2-3-1001</UserId>") {
		t.Fatalf("expected SID in XML: %s", xmlStr)
	}
	if !strings.Contains(xmlStr, `A&amp;B.exe`) {
		t.Fatalf("expected escaped command path in XML: %s", xmlStr)
	}
	if !strings.Contains(xmlStr, "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>") {
		t.Fatalf("expected battery setting false in XML")
	}
	if !strings.Contains(xmlStr, "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>") {
		t.Fatalf("expected ExecutionTimeLimit PT0S in XML")
	}
}

func TestSetAutoStartScheduledTaskRoundTrip(t *testing.T) {
	// Skip if running on a system where ProxyDeck task already exists to avoid overwriting user config.
	if taskExists(appTaskName) {
		t.Skip("ProxyDeck scheduled task already exists")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := SetAutoStart(true, exe); err != nil {
		t.Fatalf("enable autostart failed: %v", err)
	}
	t.Cleanup(func() {
		_ = SetAutoStart(false, "")
	})
	if !taskExists(appTaskName) {
		t.Fatalf("expected task %q to exist after enabling", appTaskName)
	}
	if err := SetAutoStart(false, ""); err != nil {
		t.Fatalf("disable autostart failed: %v", err)
	}
	if taskExists(appTaskName) {
		t.Fatalf("expected task %q to be deleted after disabling", appTaskName)
	}
}
