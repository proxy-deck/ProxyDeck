package daemon

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// AuthTokenHeader carries the per-installation random IPC token on Helper requests.
const AuthTokenHeader = "X-ProxyDeck-Token"

// ClientTrust defines the trusted client identity bound during privileged helper installation.
type ClientTrust struct {
	Token            string  `json:"token"`
	AllowedExePath   string  `json:"allowedExePath,omitempty"`
	AllowedExeSHA256 string  `json:"allowedExeSha256,omitempty"`
	AllowedUID       *uint32 `json:"allowedUid,omitempty"`
}

type peerCreds struct {
	UID    uint32
	HasUID bool
	PID    int
	HasPID bool
}

// DefaultTrustFilePath returns the privileged root/SYSTEM-only path holding ClientTrust JSON.
func DefaultTrustFilePath() string {
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\ProxyDeck\helper.trust`
	}
	return "/Library/PrivilegedHelperTools/com.proxydeck.helper.trust"
}

// DefaultClientTokenPath returns the user-scoped path holding the IPC bearer token.
func DefaultClientTokenPath() (string, error) {
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "ProxyDeck", "helper.token"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", errors.New("unable to determine user config directory for helper token")
	}
	return filepath.Join(home, ".config", "ProxyDeck", "helper.token"), nil
}

func generateAuthToken() (string, error) {
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf[:]), nil
}

func canonicalExePath(p string) string {
	cleaned := filepath.Clean(strings.TrimSpace(p))
	if cleaned == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		cleaned = resolved
	}
	if abs, err := filepath.Abs(cleaned); err == nil {
		return abs
	}
	return cleaned
}

func computeFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func prepareInstallTrust() (ClientTrust, string, error) {
	tok, err := generateAuthToken()
	if err != nil {
		return ClientTrust{}, "", fmt.Errorf("generate helper auth token: %w", err)
	}
	exe, err := os.Executable()
	if err != nil {
		return ClientTrust{}, "", fmt.Errorf("resolve client executable path: %w", err)
	}
	canonExe := canonicalExePath(exe)
	exeHash, err := computeFileSHA256(canonExe)
	if err != nil {
		return ClientTrust{}, "", fmt.Errorf("hash client executable %s: %w", canonExe, err)
	}
	trust := ClientTrust{
		Token:            tok,
		AllowedExePath:   canonExe,
		AllowedExeSHA256: exeHash,
	}
	if runtime.GOOS != "windows" {
		uid := uint32(os.Getuid())
		trust.AllowedUID = &uid
	}

	raw, err := json.MarshalIndent(trust, "", "  ")
	if err != nil {
		return ClientTrust{}, "", err
	}
	return trust, string(raw) + "\n", nil
}

func writeClientToken(tok string) error {
	tokenPath, err := DefaultClientTokenPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(tokenPath), 0o700); err != nil {
		return fmt.Errorf("create helper token dir: %w", err)
	}
	if err := os.WriteFile(tokenPath, []byte(strings.TrimSpace(tok)+"\n"), 0o600); err != nil {
		return fmt.Errorf("write helper token file: %w", err)
	}
	_ = os.Chmod(tokenPath, 0o600)
	return nil
}

func loadTrustFile(path string) (*ClientTrust, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var t ClientTrust
	if err := json.Unmarshal(data, &t); err != nil {
		return nil, fmt.Errorf("parse trust file %s: %w", path, err)
	}
	t.Token = strings.TrimSpace(t.Token)
	t.AllowedExePath = canonicalExePath(t.AllowedExePath)
	t.AllowedExeSHA256 = strings.ToLower(strings.TrimSpace(t.AllowedExeSHA256))
	return &t, nil
}

func readClientToken() string {
	path, err := DefaultClientTokenPath()
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func removeClientToken() {
	if path, err := DefaultClientTokenPath(); err == nil {
		_ = os.Remove(path)
	}
}

type cachedExeHash struct {
	path  string
	size  int64
	mtime int64
	hash  string
}

type exeHashCache struct {
	mu    sync.Mutex
	entry cachedExeHash
}

func (c *exeHashCache) sha256(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	size := info.Size()
	mtime := info.ModTime().UnixNano()

	c.mu.Lock()
	if c.entry.path == path && c.entry.size == size && c.entry.mtime == mtime && c.entry.hash != "" {
		h := c.entry.hash
		c.mu.Unlock()
		return h, nil
	}
	c.mu.Unlock()

	h, err := computeFileSHA256(path)
	if err != nil {
		return "", err
	}
	c.mu.Lock()
	c.entry = cachedExeHash{path: path, size: size, mtime: mtime, hash: h}
	c.mu.Unlock()
	return h, nil
}

func exePathsEqual(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(canonicalExePath(a), canonicalExePath(b))
	}
	return canonicalExePath(a) == canonicalExePath(b)
}

// SetTrust configures the trusted client identity policy used by authMiddleware.
func (s *Server) SetTrust(trust *ClientTrust) {
	s.mu.Lock()
	if trust == nil {
		s.trust = nil
	} else {
		cp := *trust
		cp.Token = strings.TrimSpace(cp.Token)
		cp.AllowedExePath = canonicalExePath(cp.AllowedExePath)
		cp.AllowedExeSHA256 = strings.ToLower(strings.TrimSpace(cp.AllowedExeSHA256))
		if trust.AllowedUID != nil {
			u := *trust.AllowedUID
			cp.AllowedUID = &u
		}
		s.trust = &cp
	}
	s.mu.Unlock()
}

// checkClientAuth validates the request's IPC token, peer UID, and peer executable path/SHA-256.
// It returns (0, "") when authorized, or (httpStatus, errorMessage) when rejected.
func (s *Server) checkClientAuth(r *http.Request, logReject bool) (int, string) {
	s.mu.RLock()
	trust := s.trust
	cache := s.hashCache
	s.mu.RUnlock()

	if trust == nil {
		return 0, ""
	}

	reqToken := strings.TrimSpace(r.Header.Get(AuthTokenHeader))
	if trust.Token == "" || subtle.ConstantTimeCompare([]byte(reqToken), []byte(trust.Token)) != 1 {
		if logReject {
			slog.Warn("helper auth rejected: invalid token", "path", r.URL.Path)
		}
		return http.StatusUnauthorized, "HELPER_REINSTALL_REQUIRED: 未授权访问后台守护服务，请重新安装后台服务"
	}

	peer := peerCredsFromContext(r.Context())
	if trust.AllowedUID != nil && peer.HasUID && peer.UID != 0 && peer.UID != *trust.AllowedUID {
		if logReject {
			slog.Warn("helper auth rejected: uid mismatch", "path", r.URL.Path, "peer_uid", peer.UID, "allowed_uid", *trust.AllowedUID)
		}
		return http.StatusForbidden, "调用方用户无权访问后台守护服务"
	}

	if (trust.AllowedExePath != "" || trust.AllowedExeSHA256 != "") && os.Getenv("PROXYDECK_SKIP_EXE_HASH") != "1" {
		if !peer.HasPID {
			if logReject {
				slog.Warn("helper auth rejected: missing peer pid", "path", r.URL.Path)
			}
			return http.StatusForbidden, "无法验证调用方进程身份"
		}
		exePath, err := processExecutablePath(peer.PID)
		if err != nil {
			if logReject {
				slog.Warn("helper auth rejected: resolve peer exe failed", "path", r.URL.Path, "peer_pid", peer.PID, "error", err)
			}
			return http.StatusForbidden, "无法验证调用方可执行文件路径"
		}
		if trust.AllowedExePath != "" && !exePathsEqual(exePath, trust.AllowedExePath) {
			if logReject {
				slog.Warn("helper auth rejected: exe path mismatch", "path", r.URL.Path, "peer_pid", peer.PID, "peer_exe", exePath)
			}
			return http.StatusForbidden, "HELPER_REINSTALL_REQUIRED: 客户端路径校验失败，请重新安装后台服务"
		}
		if trust.AllowedExeSHA256 != "" {
			if cache == nil {
				cache = &exeHashCache{}
			}
			actualHash, err := cache.sha256(canonicalExePath(exePath))
			if err != nil || subtle.ConstantTimeCompare([]byte(actualHash), []byte(trust.AllowedExeSHA256)) != 1 {
				if logReject {
					slog.Warn("helper auth rejected: exe hash mismatch", "path", r.URL.Path, "peer_pid", peer.PID, "peer_exe", exePath, "error", err)
				}
				return http.StatusForbidden, "HELPER_REINSTALL_REQUIRED: 客户端签名校验失败，请重新安装后台服务"
			}
		}
	}

	return 0, ""
}

func (s *Server) authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/v1/ping" {
			next.ServeHTTP(w, r)
			return
		}
		if status, errMsg := s.checkClientAuth(r, true); status != 0 {
			writeJSON(w, status, ErrorResponse{Error: errMsg})
			return
		}
		next.ServeHTTP(w, r)
	})
}
