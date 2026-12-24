package daemon

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/sys"
)

func (s *Server) registerRoutes(mux *http.ServeMux) {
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
		Nodes:         nodes,
		ProxyGroups:   res.ProxyGroups,
		Rules:         res.Rules,
		RuleProviders: res.RuleProviders,
		SubRules:      res.SubRules,
		UsedGB:        res.UserInfo.UsedGB,
		TotalGB:       res.UserInfo.TotalGB,
		ExpireDate:    res.UserInfo.ExpireDate,
		ProfileName:   res.ProfileName,
		FetchedAt:     res.Fetched.Unix(),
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
