package logger

import (
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

const (
	defaultMaxSizeBytes = 10 * 1024 * 1024 // 10 MB
	defaultMaxBackups   = 5
)

var (
	initMu        sync.Mutex
	activeFile    *rotatingWriter
	activeLogPath string
)

// Options configures the global slog logger.
type Options struct {
	// Component identifies the process (e.g. "app", "helper").
	Component string
	// FilePath is the log file path. If empty, defaults to <UserConfigDir>/ProxyDeck/logs/<component>.log.
	FilePath string
	// Level overrides PROXYDECK_LOG_LEVEL (debug, info, warn, error).
	Level string
	// MaxSizeBytes triggers rotation when exceeded (default 10MB).
	MaxSizeBytes int64
	// MaxBackups controls how many rotated backup files are kept (default 5).
	MaxBackups int
	// DisableStderr suppresses stderr output when true.
	DisableStderr bool
}

// DefaultLogPath returns the default rotating log file path for a component.
func DefaultLogPath(component string) (string, error) {
	if component == "" {
		component = "proxydeck"
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config dir: %w", err)
	}
	return filepath.Join(dir, "ProxyDeck", "logs", component+".log"), nil
}

// LogPath returns the active log file path, if file logging is enabled.
func LogPath() string {
	initMu.Lock()
	defer initMu.Unlock()
	return activeLogPath
}

// Init initializes the global slog.Default() logger with stderr and a rotating file writer.
// It returns a cleanup function that closes the active log file.
func Init(opts Options) func() {
	initMu.Lock()
	defer initMu.Unlock()

	if opts.Component == "" {
		opts.Component = "proxydeck"
	}
	if opts.MaxSizeBytes <= 0 {
		opts.MaxSizeBytes = defaultMaxSizeBytes
	}
	if opts.MaxBackups <= 0 {
		opts.MaxBackups = defaultMaxBackups
	}

	level := parseLevel(opts.Level)
	filePath := opts.FilePath
	if filePath == "" {
		if p, err := DefaultLogPath(opts.Component); err == nil {
			filePath = p
		}
	}

	var writers []io.Writer
	if !opts.DisableStderr {
		writers = append(writers, os.Stderr)
	}

	if activeFile != nil {
		_ = activeFile.Close()
		activeFile = nil
		activeLogPath = ""
	}

	var fileErr error
	if filePath != "" {
		rw, err := newRotatingWriter(filePath, opts.MaxSizeBytes, opts.MaxBackups)
		if err != nil {
			fileErr = err
		} else {
			activeFile = rw
			activeLogPath = filePath
			writers = append(writers, rw)
		}
	}

	if len(writers) == 0 {
		writers = append(writers, os.Stderr)
	}

	mw := io.MultiWriter(writers...)
	handler := slog.NewTextHandler(mw, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if a.Key == slog.TimeKey {
				if t, ok := a.Value.Any().(interface{ Format(string) string }); ok {
					a.Value = slog.StringValue(t.Format("2006-01-02 15:04:05.000"))
				}
			}
			return a
		},
	})

	slog.SetDefault(slog.New(handler).With("component", opts.Component))

	if fileErr != nil {
		slog.Warn("failed to initialize log file, falling back to stderr only", "path", filePath, "error", fileErr)
	} else if filePath != "" {
		slog.Info("logger initialized", "level", level.String(), "log_file", filePath)
	}

	return Close
}

// Close closes the active rotating log file, if any.
func Close() {
	initMu.Lock()
	defer initMu.Unlock()
	if activeFile != nil {
		_ = activeFile.Close()
		activeFile = nil
	}
}

// parseLevel resolves log level from explicit option, PROXYDECK_LOG_LEVEL env var, or defaults to INFO.
func parseLevel(raw string) slog.Level {
	if strings.TrimSpace(raw) == "" {
		raw = os.Getenv("PROXYDECK_LOG_LEVEL")
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// RedactURL removes userinfo and masks query values so tokens/passwords are not leaked in logs.
func RedactURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "[redacted-url]"
	}
	u.User = nil
	if u.RawQuery != "" {
		q := u.Query()
		for k := range q {
			q.Set(k, "***")
		}
		u.RawQuery = q.Encode()
	}
	return u.String()
}

type rotatingWriter struct {
	mu         sync.Mutex
	path       string
	maxSize    int64
	maxBackups int
	size       int64
	file       *os.File
}

func newRotatingWriter(path string, maxSize int64, maxBackups int) (*rotatingWriter, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create log dir: %w", err)
	}
	rw := &rotatingWriter{
		path:       path,
		maxSize:    maxSize,
		maxBackups: maxBackups,
	}
	if err := rw.open(); err != nil {
		return nil, err
	}
	return rw, nil
}

func (w *rotatingWriter) open() error {
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("open log file %s: %w", w.path, err)
	}
	_ = os.Chmod(w.path, 0o600)
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return err
	}
	w.file = f
	w.size = info.Size()
	return nil
}

func (w *rotatingWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.file == nil {
		if err := w.open(); err != nil {
			return 0, err
		}
	}
	if w.maxSize > 0 && w.size+int64(len(p)) > w.maxSize {
		if err := w.rotate(); err != nil {
			return 0, err
		}
	}
	if w.file == nil {
		return 0, os.ErrClosed
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *rotatingWriter) rotate() error {
	if w.file != nil {
		_ = w.file.Close()
		w.file = nil
	}
	for i := w.maxBackups; i >= 1; i-- {
		src := w.path
		if i > 1 {
			src = fmt.Sprintf("%s.%d", w.path, i-1)
		}
		dst := fmt.Sprintf("%s.%d", w.path, i)
		if _, err := os.Stat(src); err == nil {
			_ = os.Rename(src, dst)
		}
	}
	return w.open()
}

func (w *rotatingWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}
