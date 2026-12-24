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
	"runtime"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/dns"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/storage"
	"proxydeck/internal/subscription"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
	"proxydeck/internal/tun"
)

const HelperVersion = "1.0.0"

// Server runs the privileged TUN/gVisor/DNS/proxy core and serves control requests
// over a local Unix domain socket.
type Server struct {
	socketPath string
	mu         sync.RWMutex
	cfg        model.Config

	registry *proxy.Registry
	subs     *subscription.Manager
	router   *router.Engine
	dns      *dns.Engine
	tracker  *tracker.Tracker
	tun      *tun.Engine
	db       *storage.DB

	httpSrv  *http.Server
	listener net.Listener
	lastErr  string
	lastSnap model.TelemetrySnapshot
}

// NewServer initializes a daemon server with default config.
func NewServer(socketPath string) (*Server, error) {
	if socketPath == "" {
		socketPath = DefaultSocketPath()
	}
	cfg := config.DefaultConfig()
	hooks := proxy.NewOutboundHooks()
	reg := proxy.NewRegistry(hooks)
	s := &Server{
		socketPath: socketPath,
		cfg:        cfg,
		registry:   reg,
		subs:       subscription.NewManagerWithDialer(hooks.DialContext),
	}
	s.router = router.NewEngine(cfg.Rules, s.resolveTargetLabel)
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
	mux.HandleFunc("GET /v1/ping", s.handlePing)
	mux.HandleFunc("POST /v1/tun/start", s.handleTUNStart)
	mux.HandleFunc("POST /v1/tun/stop", s.handleTUNStop)
	mux.HandleFunc("POST /v1/config/sync", s.handleConfigSync)
	mux.HandleFunc("POST /v1/proxy/latency", s.handleProxyLatency)
	mux.HandleFunc("POST /v1/subscription/fetch", s.handleSubscriptionFetch)
	mux.HandleFunc("GET /v1/telemetry", s.handleTelemetry)
	mux.HandleFunc("GET /v1/traffic", s.handleTraffic)
	mux.HandleFunc("GET /v1/logs/conn", s.handleConnLogs)
	mux.HandleFunc("POST /v1/logs/conn/query", s.handleConnLogsQuery)
	mux.HandleFunc("POST /v1/logs/conn/clear", s.handleConnLogsClear)
	mux.HandleFunc("POST /v1/conn/close", s.handleConnClose)
	mux.HandleFunc("POST /v1/conn/close-all", s.handleConnCloseAll)
	mux.HandleFunc("POST /v1/conn/kill-pid", s.handleConnKillPID)
	mux.HandleFunc("GET /v1/logs/dns", s.handleDNSLogs)
	mux.HandleFunc("POST /v1/logs/dns/query", s.handleDNSLogsQuery)
	mux.HandleFunc("POST /v1/logs/dns/clear", s.handleDNSLogsClear)
	mux.HandleFunc("GET /v1/dns/cache", s.handleDNSCache)
	mux.HandleFunc("POST /v1/dns/cache/edit", s.handleDNSCacheEdit)
	mux.HandleFunc("POST /v1/dns/cache/delete", s.handleDNSCacheDelete)
	mux.HandleFunc("POST /v1/dns/cache/clear", s.handleDNSCacheClear)

	s.httpSrv = &http.Server{
		Handler: logRequestMiddleware(mux),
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
	// Allow logged-in desktop users (macOS staff group gid=20) to connect without root.
	if runtime.GOOS == "darwin" {
		_ = os.Chown(s.socketPath, 0, 20)
		_ = os.Chmod(s.socketPath, 0o660)
	} else {
		_ = os.Chmod(s.socketPath, 0o660)
	}

	s.mu.Lock()
	s.listener = ln
	s.mu.Unlock()

	go func() {
		_ = s.httpSrv.Serve(ln)
	}()
	return nil
}

// Stop stops TUN (restoring system DNS/routes), closes the socket, and cleans up resources.
func (s *Server) Stop() error {
	s.tracker.Stop()
	_ = s.tun.Stop()
	_ = s.registry.Close()
	if s.db != nil {
		_ = s.db.Close()
	}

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
	return nil
}

func (s *Server) applyConfig(cfg model.Config) error {
	s.mu.Lock()
	s.cfg = cfg
	s.mu.Unlock()

	if err := s.registry.Rebuild(cfg.Proxies, cfg.ProxyGroups, cfg.Subscriptions); err != nil {
		return err
	}
	s.router.SetRules(cfg.Rules)
	if err := s.dns.UpdateConfig(cfg.DNS); err != nil {
		return err
	}
	s.dns.SetStaticRules(cfg.StaticDNS)
	s.dns.SetExcluded(cfg.ExcludedDomains)
	s.dns.SetLogRetention(cfg.Settings.LogRetention)
	s.tracker.SetLogRetention(cfg.Settings.LogRetention)
	if s.db != nil {
		_ = s.db.SaveConfig(cfg)
	}
	return nil
}

func (s *Server) resolveTargetLabel(targetID string) string {
	s.mu.RLock()
	cfg := s.cfg
	s.mu.RUnlock()

	switch {
	case targetID == "DIRECT":
		return "DIRECT · 直连"
	case targetID == "REJECT":
		return "REJECT · 阻断"
	case strings.HasPrefix(targetID, "sub-group:"):
		subID := strings.TrimPrefix(targetID, "sub-group:")
		for _, sub := range cfg.Subscriptions {
			if sub.ID == subID {
				return "订阅 · " + sub.Name
			}
		}
		return "订阅规则组"
	}
	for _, g := range cfg.ProxyGroups {
		if g.ID == targetID {
			if g.Mode == "chain" {
				return g.Name + " (Chain)"
			}
			return g.Name + " (LB)"
		}
	}
	for _, p := range cfg.Proxies {
		if p.ID == targetID {
			return p.Name
		}
	}
	return targetID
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

func (s *Server) handlePing(w http.ResponseWriter, _ *http.Request) {
	s.mu.RLock()
	lastErr := s.lastErr
	s.mu.RUnlock()
	if lastErr == "" {
		lastErr = s.tun.LastError()
	}
	writeJSON(w, http.StatusOK, PingResponse{
		OK:         true,
		Version:    HelperVersion,
		Elevated:   sys.IsElevated(),
		TunRunning: s.tun.IsRunning(),
		LastError:  lastErr,
	})
}

func (s *Server) handleTUNStart(w http.ResponseWriter, r *http.Request) {
	var req StartTUNRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if err := s.applyConfig(req.Config); err != nil {
		slog.Error("helper TUN start applyConfig failed", "error", err)
		s.mu.Lock()
		s.lastErr = err.Error()
		s.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, ErrorResponse{Error: err.Error()})
		return
	}
	if err := s.tun.Start(context.Background(), req.Config.Settings, req.Config.DNS); err != nil {
		slog.Error("helper TUN start failed", "error", err)
		s.mu.Lock()
		s.lastErr = err.Error()
		s.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, ErrorResponse{Error: err.Error()})
		return
	}
	slog.Info("helper TUN started")
	s.mu.Lock()
	s.lastErr = ""
	s.mu.Unlock()
	s.handlePing(w, r)
}

func (s *Server) handleTUNStop(w http.ResponseWriter, r *http.Request) {
	if err := s.tun.Stop(); err != nil {
		slog.Error("helper TUN stop failed", "error", err)
		s.mu.Lock()
		s.lastErr = err.Error()
		s.mu.Unlock()
		writeJSON(w, http.StatusInternalServerError, ErrorResponse{Error: err.Error()})
		return
	}
	slog.Info("helper TUN stopped")
	s.mu.Lock()
	s.lastErr = ""
	s.mu.Unlock()
	s.handlePing(w, r)
}

func (s *Server) handleConfigSync(w http.ResponseWriter, r *http.Request) {
	var cfg model.Config
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if err := s.applyConfig(cfg); err != nil {
		writeJSON(w, http.StatusInternalServerError, ErrorResponse{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleProxyLatency(w http.ResponseWriter, r *http.Request) {
	var req LatencyTestRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if len(req.IDs) == 0 {
		writeJSON(w, http.StatusOK, []model.LatencyResult{})
		return
	}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	results := proxy.TestBatchWithMethod(r.Context(), s.registry, req.IDs, req.Concurrency, req.Method, req.TestURL, timeout)
	if results == nil {
		results = []model.LatencyResult{}
	}
	writeJSON(w, http.StatusOK, results)
}

func (s *Server) handleSubscriptionFetch(w http.ResponseWriter, r *http.Request) {
	var req FetchSubscriptionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if strings.TrimSpace(req.URL) == "" {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "subscription url is required"})
		return
	}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	res, err := s.subs.FetchWithTimeout(r.Context(), req.URL, req.ID, req.Name, timeout)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, ErrorResponse{Error: err.Error()})
		return
	}
	nodes := res.Nodes
	if nodes == nil {
		nodes = []model.ProxyNode{}
	}
	writeJSON(w, http.StatusOK, FetchSubscriptionResponse{
		Nodes:      nodes,
		UsedGB:     res.UserInfo.UsedGB,
		TotalGB:    res.UserInfo.TotalGB,
		ExpireDate: res.UserInfo.ExpireDate,
		FetchedAt:  res.Fetched.Unix(),
	})
}

func (s *Server) handleTelemetry(w http.ResponseWriter, _ *http.Request) {
	s.mu.RLock()
	snap := s.lastSnap
	s.mu.RUnlock()
	snap.TunRunning = s.tun.IsRunning()
	if snap.Connections == nil {
		snap.Connections = s.tracker.ActiveList()
	}
	if snap.RuleHits == nil {
		snap.RuleHits = s.router.HitsSnapshot()
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleTraffic(w http.ResponseWriter, r *http.Request) {
	rangeKey := r.URL.Query().Get("range")
	if rangeKey == "" {
		rangeKey = "1m"
	}
	writeJSON(w, http.StatusOK, s.tracker.GetTrafficHistory(rangeKey))
}

func (s *Server) handleConnLogs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.tracker.ListLogs())
}

func (s *Server) handleConnLogsQuery(w http.ResponseWriter, r *http.Request) {
	var q model.ConnectionLogQuery
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, s.tracker.QueryLogs(q))
}

func (s *Server) handleConnLogsClear(w http.ResponseWriter, _ *http.Request) {
	s.tracker.ClearLogs()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleConnClose(w http.ResponseWriter, r *http.Request) {
	var req IDRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	ok := s.tracker.Close(req.ID)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": ok})
}

func (s *Server) handleConnCloseAll(w http.ResponseWriter, _ *http.Request) {
	n := s.tracker.CloseAll()
	writeJSON(w, http.StatusOK, CloseCountResponse{Closed: n})
}

func (s *Server) handleConnKillPID(w http.ResponseWriter, r *http.Request) {
	var req PIDRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	n := s.tracker.CloseByPID(req.PID)
	if req.PID > 0 {
		if err := sys.KillProcess(req.PID); err != nil {
			writeJSON(w, http.StatusInternalServerError, ErrorResponse{Error: err.Error()})
			return
		}
	}
	writeJSON(w, http.StatusOK, CloseCountResponse{Closed: n})
}

func (s *Server) handleDNSLogs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.dns.ListLogs())
}

func (s *Server) handleDNSLogsQuery(w http.ResponseWriter, r *http.Request) {
	var q model.DNSLogQuery
	if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, s.dns.QueryLogs(q))
}

func (s *Server) handleDNSLogsClear(w http.ResponseWriter, _ *http.Request) {
	s.dns.ClearLogs()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDNSCache(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.dns.ListCache())
}

func (s *Server) handleDNSCacheEdit(w http.ResponseWriter, r *http.Request) {
	var req EditCacheRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	ok := s.dns.EditCacheEntry(req.Domain, req.IP, req.TTL)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": ok})
}

func (s *Server) handleDNSCacheDelete(w http.ResponseWriter, r *http.Request) {
	var req DomainRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	s.dns.DeleteCacheEntry(req.Domain)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDNSCacheClear(w http.ResponseWriter, _ *http.Request) {
	s.dns.ClearCache()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
