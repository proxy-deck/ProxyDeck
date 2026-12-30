package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/dns"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/storage"
	"proxydeck/internal/subscription"
	"proxydeck/internal/tracker"
	"proxydeck/internal/tun"
)

const HelperVersion = "1.1.0"

// Server runs the privileged TUN/gVisor/DNS/proxy core and serves control requests
// over a local Unix domain socket.
type Server struct {
	socketPath string
	mu         sync.RWMutex
	applyMu    sync.Mutex
	cfg        model.Config
	applied    bool

	registry *proxy.Registry
	subs     *subscription.Manager
	router   *router.Engine
	dns      *dns.Engine
	tracker  *tracker.Tracker
	tun      *tun.Engine
	db       *storage.DB

	httpSrv   *http.Server
	listener  net.Listener
	trust     *ClientTrust
	hashCache *exeHashCache
	lastErr   string
	lastSnap  model.TelemetrySnapshot
}

// NewServer initializes a daemon server with default config.
func NewServer(socketPath string) (*Server, error) {
	if socketPath == "" {
		socketPath = DefaultSocketPath()
	}
	cfg := config.DefaultConfig()
	hooks := proxy.NewOutboundHooks()
	hooks.SetLogEnabled(true)
	reg := proxy.NewRegistry(hooks)
	s := &Server{
		socketPath: socketPath,
		cfg:        cfg,
		registry:   reg,
		subs:       subscription.NewManagerWithDialer(hooks.DialContext),
	}
	s.router = router.NewEngine(cfg.Rules, s.resolveTargetLabel)
	s.router.SetLatencyResolver(reg.LatencyOf)
	s.router.SetSubscriptionPolicies(cfg.Subscriptions, cfg.Proxies, mihomoHomeDir())
	dnsEng, err := dns.NewEngine(cfg.DNS, cfg.StaticDNS, cfg.ExcludedDomains, cfg.Settings.LogRetention, reg)
	if err != nil {
		return nil, err
	}
	s.dns = dnsEng
	s.tracker = tracker.NewTracker(cfg.Settings.LogRetention)
	dbPath := filepath.Join(filepath.Dir(socketPath), "proxydeck-helper.db")
	if db, err := storage.Open(dbPath); err == nil {
		s.db = db
		s.dns.SetDB(db)
		s.tracker.SetDB(db)
		if storedCfg, ok, err := db.LoadConfig(); err == nil && ok {
			_ = s.applyConfig(storedCfg)
		}
	}
	s.tun = tun.NewEngine(reg, s.router, s.dns, s.tracker, s.resolveTargetLabel)

	s.tracker.Start(s.tun.IsRunning, s.router.HitsSnapshot, func(snap model.TelemetrySnapshot) {
		s.mu.Lock()
		s.lastSnap = snap
		s.mu.Unlock()
	})

	mux := http.NewServeMux()
	s.registerRoutes(mux)

	s.hashCache = &exeHashCache{}
	if socketPath == DefaultSocketPath() {
		if trust, err := loadTrustFile(DefaultTrustFilePath()); err != nil {
			slog.Error("load helper trust file failed", "path", DefaultTrustFilePath(), "error", err)
			return nil, err
		} else if trust != nil {
			s.trust = trust
			slog.Info("helper client trust policy loaded", "path", DefaultTrustFilePath(), "allowed_exe", trust.AllowedExePath)
		}
	}

	s.httpSrv = &http.Server{
		Handler:           logRequestMiddleware(s.authMiddleware(mux)),
		ConnContext:       peerConnContext,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		// No fixed Read/WriteTimeout: the GUI passes per-request timeouts for
		// long-running operations (latency tests/subscription fetches), and
		// r.Context() is canceled when the client disconnects.
	}
	return s, nil
}

// Start binds the Unix domain socket and begins serving requests.
func (s *Server) Start() error {
	if err := os.MkdirAll(filepath.Dir(s.socketPath), 0o755); err != nil {
		return fmt.Errorf("create socket dir: %w", err)
	}
	_ = os.Remove(s.socketPath)

	ln, err := net.Listen("unix", s.socketPath)
	if err != nil {
		return fmt.Errorf("listen unix %s: %w", s.socketPath, err)
	}
	setSocketPermissions(s.socketPath)

	s.mu.Lock()
	s.listener = ln
	s.mu.Unlock()

	go func() {
		_ = s.httpSrv.Serve(ln)
	}()
	return nil
}

// Stop stops the HTTP server first (preventing in-flight requests from restarting TUN),
// then stops TUN (restoring system DNS/routes), closes the socket, and cleans up resources.
func (s *Server) Stop() error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = s.httpSrv.Shutdown(ctx)

	s.mu.Lock()
	if s.listener != nil {
		_ = s.listener.Close()
		s.listener = nil
	}
	s.mu.Unlock()
	_ = os.Remove(s.socketPath)

	s.tracker.Stop()
	_ = s.tun.Stop()
	_ = s.registry.Close()
	if s.db != nil {
		_ = s.db.Close()
	}
	return nil
}

func (s *Server) applyConfig(cfg model.Config) error {
	s.applyMu.Lock()
	defer s.applyMu.Unlock()

	s.mu.Lock()
	prev := s.cfg
	firstApply := !s.applied
	s.cfg = cfg
	s.applied = true
	s.mu.Unlock()

	subsChanged := firstApply || !reflect.DeepEqual(prev.Subscriptions, cfg.Subscriptions)
	nodeMetaChanged := firstApply || !proxyMetaEqual(prev.Proxies, cfg.Proxies)
	proxiesChanged := firstApply || subsChanged || !reflect.DeepEqual(prev.Proxies, cfg.Proxies) || !reflect.DeepEqual(prev.ProxyGraphs, cfg.ProxyGraphs)
	rulesChanged := firstApply || !reflect.DeepEqual(prev.Rules, cfg.Rules)
	subPoliciesChanged := firstApply || subsChanged || nodeMetaChanged
	dnsChanged := firstApply || !reflect.DeepEqual(prev.DNS, cfg.DNS)
	staticDNSChanged := firstApply || !reflect.DeepEqual(prev.StaticDNS, cfg.StaticDNS)
	excludedChanged := firstApply || !reflect.DeepEqual(prev.ExcludedDomains, cfg.ExcludedDomains)
	retentionChanged := firstApply || prev.Settings.LogRetention != cfg.Settings.LogRetention
	settingsChanged := firstApply || !reflect.DeepEqual(prev.Settings, cfg.Settings)

	if proxiesChanged {
		if err := s.registry.Rebuild(cfg.Proxies, cfg.ProxyGraphs, cfg.Subscriptions); err != nil {
			return err
		}
	}
	if rulesChanged {
		s.router.SetRules(cfg.Rules)
	}
	if subPoliciesChanged {
		s.router.SetSubscriptionPolicies(cfg.Subscriptions, cfg.Proxies, mihomoHomeDir())
	}
	if dnsChanged {
		if err := s.dns.UpdateConfig(cfg.DNS); err != nil {
			return err
		}
	}
	if staticDNSChanged {
		s.dns.SetStaticRules(cfg.StaticDNS)
	}
	if excludedChanged {
		s.dns.SetExcluded(cfg.ExcludedDomains)
	}
	if retentionChanged {
		s.dns.SetLogRetention(cfg.Settings.LogRetention)
		s.tracker.SetLogRetention(cfg.Settings.LogRetention)
	}
	anyChanged := proxiesChanged || rulesChanged || subPoliciesChanged || dnsChanged || staticDNSChanged || excludedChanged || settingsChanged
	if anyChanged && s.db != nil {
		_ = s.db.SaveConfig(cfg)
	}
	return nil
}

// proxyMetaEqual compares only proxy fields used when compiling subscription policies,
// ignoring transient latency/last-tested updates.
func proxyMetaEqual(a, b []model.ProxyNode) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].ID != b[i].ID || a[i].Name != b[i].Name || a[i].SubscriptionID != b[i].SubscriptionID || a[i].Source != b[i].Source {
			return false
		}
	}
	return true
}

func mihomoHomeDir() string {
	if base, err := os.UserConfigDir(); err == nil && base != "" {
		return base + "/ProxyDeck/mihomo"
	}
	return ""
}

func (s *Server) resolveTargetLabel(targetID string) string {
	s.mu.RLock()
	cfg := s.cfg
	s.mu.RUnlock()
	return model.ResolveTargetLabel(cfg, targetID)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func logRequestMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		dur := time.Since(start).Milliseconds()
		switch {
		case rec.status >= 400:
			slog.Warn("helper http request failed", "method", r.Method, "path", r.URL.Path, "status", rec.status, "duration_ms", dur)
		case isQuietIPCPath(r.URL.Path):
			slog.Debug("helper http request", "method", r.Method, "path", r.URL.Path, "status", rec.status, "duration_ms", dur)
		default:
			slog.Info("helper http request", "method", r.Method, "path", r.URL.Path, "status", rec.status, "duration_ms", dur)
		}
	})
}
