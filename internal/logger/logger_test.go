package logger

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitAndRotate(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "test.log")
	cleanup := Init(Options{
		Component:     "test",
		FilePath:      logPath,
		Level:         "debug",
		MaxSizeBytes:  256,
		MaxBackups:    2,
		DisableStderr: true,
	})
	defer cleanup()

	if got := LogPath(); got != logPath {
		t.Fatalf("expected LogPath %q, got %q", logPath, got)
	}

	for i := 0; i < 10; i++ {
		slog.Info("hello rotating log", "iter", i, "payload", strings.Repeat("x", 40))
	}

	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read active log: %v", err)
	}
	if !strings.Contains(string(data), "hello rotating log") {
		t.Fatalf("active log missing expected message: %s", string(data))
	}
	if _, err := os.Stat(logPath + ".1"); err != nil {
		t.Fatalf("expected rotated backup %s.1 to exist: %v", logPath, err)
	}
}

func TestRedactURL(t *testing.T) {
	got := RedactURL("https://user:pass@example.com/sub/path?token=secret123&flag=1")
	if strings.Contains(got, "secret123") || strings.Contains(got, "pass") {
		t.Fatalf("expected secrets to be redacted, got %q", got)
	}
	if !strings.Contains(got, "example.com/sub/path") {
		t.Fatalf("expected host and path preserved, got %q", got)
	}
}
