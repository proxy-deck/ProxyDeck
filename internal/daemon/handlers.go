package daemon

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"proxydeck/internal/logger"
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
	mux.HandleFunc("POST /v1/proxy/graph-test", s.handleProxyGraphTest)
	mux.HandleFunc("POST /v1/proxy/graph-test-stream", s.handleProxyGraphTestStream)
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
	start := time.Now()
	slog.Info("helper proxy latency request", "ids", req.IDs, "concurrency", req.Concurrency, "method", req.Method, "test_url", req.TestURL, "timeout_ms", timeout.Milliseconds())
	results := proxy.TestBatchWithMethod(r.Context(), s.registry, req.IDs, req.Concurrency, req.Method, req.TestURL, timeout)
	if results == nil {
		results = []model.LatencyResult{}
	}
	online, failed := 0, 0
	for _, res := range results {
		if res.Latency > 0 {
			online++
		} else {
			failed++
		}
	}
	slog.Info("helper proxy latency done", "total", len(results), "online", online, "failed", failed, "duration_ms", time.Since(start).Milliseconds())
	writeJSON(w, http.StatusOK, results)
}

func (s *Server) handleProxyGraphTest(w http.ResponseWriter, r *http.Request) {
	var req GraphTestRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if strings.TrimSpace(req.ID) == "" {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "graph id is required"})
		return
	}
	cg, ok := s.registry.GetGraph(req.ID)
	if !ok {
		writeJSON(w, http.StatusNotFound, ErrorResponse{Error: "未找到代理编排"})
		return
	}
	if !cg.Ready() {
		msg := cg.Error()
		if msg == "" {
			msg = "代理编排未完成连线"
		}
		writeJSON(w, http.StatusOK, model.GraphTestResult{
			ID:           req.ID,
			Latency:      -1,
			Status:       "timeout",
			Error:        msg,
			LastTestedAt: time.Now().Unix(),
		})
		return
	}
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout + 3*time.Second
	}
	start := time.Now()
	slog.Info("helper graph test request", "graph_id", req.ID, "method", req.Method, "test_url", req.TestURL, "timeout_ms", timeout.Milliseconds(), "stop_at", req.Options.StopAtNodeID, "selected_nodes", req.Options.SelectedNodeIDs)
	var res model.GraphTestResult
	unrestricted := req.Options.StopAtNodeID == "" && len(req.Options.SelectedNodeIDs) == 0 && len(req.Options.BranchOverrides) == 0
	if unrestricted && !req.Options.StepByStep {
		res = proxy.TestGraphLatency(r.Context(), cg, req.Method, req.TestURL, timeout)
	} else {
		opts := req.Options
		opts.StepByStep = false
		res = proxy.TestGraphWithOptions(r.Context(), cg, opts, req.Method, req.TestURL, timeout, nil)
	}
	if unrestricted {
		s.registry.SetLatencyWithTime(req.ID, res.Latency, res.LastTestedAt)
	}
	slog.Info("helper graph test done", "graph_id", req.ID, "status", res.Status, "latency_ms", res.Latency, "failed_node", res.FailedNodeKey, "trace_path", res.TracePath, "error", res.Error, "duration_ms", time.Since(start).Milliseconds())
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleProxyGraphTestStream(w http.ResponseWriter, r *http.Request) {
	var req GraphTestRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	if strings.TrimSpace(req.ID) == "" {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: "graph id is required"})
		return
	}
	cg, ok := s.registry.GetGraph(req.ID)
	if !ok {
		writeJSON(w, http.StatusNotFound, ErrorResponse{Error: "未找到代理编排"})
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)

	emit := func(ev model.GraphTestProgress) {
		data, err := json.Marshal(ev)
		if err != nil {
			return
		}
		_, _ = w.Write(append(data, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}

	if !cg.Ready() {
		msg := cg.Error()
		if msg == "" {
			msg = "代理编排未完成连线"
		}
		res := model.GraphTestResult{
			ID:           req.ID,
			RunID:        req.Options.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        msg,
			LastTestedAt: time.Now().Unix(),
		}
		emit(model.GraphTestProgress{
			RunID:   req.Options.RunID,
			GraphID: req.ID,
			Phase:   "done",
			Result:  &res,
		})
		return
	}

	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout + 3*time.Second
	}
	start := time.Now()
	slog.Info("helper graph stream test request", "graph_id", req.ID, "run_id", req.Options.RunID, "method", req.Method, "test_url", req.TestURL, "timeout_ms", timeout.Milliseconds(), "step_by_step", req.Options.StepByStep, "stop_at", req.Options.StopAtNodeID, "selected_nodes", req.Options.SelectedNodeIDs)
	res := proxy.TestGraphWithOptions(r.Context(), cg, req.Options, req.Method, req.TestURL, timeout, emit)
	unrestricted := req.Options.StopAtNodeID == "" && len(req.Options.SelectedNodeIDs) == 0 && len(req.Options.BranchOverrides) == 0
	if unrestricted {
		s.registry.SetLatencyWithTime(req.ID, res.Latency, res.LastTestedAt)
	}
	slog.Info("helper graph stream test done", "graph_id", req.ID, "run_id", req.Options.RunID, "status", res.Status, "latency_ms", res.Latency, "failed_node", res.FailedNodeKey, "trace_path", res.TracePath, "error", res.Error, "duration_ms", time.Since(start).Milliseconds())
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
	redactedURL := logger.RedactURL(req.URL)
	start := time.Now()
	slog.Info("helper subscription fetch start", "sub_id", req.ID, "sub_name", req.Name, "url", redactedURL, "proxy_id", req.ProxyID, "timeout_ms", timeout.Milliseconds())
	dial, err := s.registry.ResolveOutboundDialer(req.ProxyID)
	if err != nil {
		slog.Warn("helper subscription fetch dialer error", "sub_id", req.ID, "sub_name", req.Name, "proxy_id", req.ProxyID, "error", err)
		writeJSON(w, http.StatusBadRequest, ErrorResponse{Error: err.Error()})
		return
	}
	res, err := s.subs.FetchWithDialer(r.Context(), req.URL, req.ID, req.Name, timeout, dial)
	if err != nil {
		slog.Warn("helper subscription fetch failed", "sub_id", req.ID, "sub_name", req.Name, "url", redactedURL, "proxy_id", req.ProxyID, "duration_ms", time.Since(start).Milliseconds(), "error", err)
		writeJSON(w, http.StatusBadGateway, ErrorResponse{Error: err.Error()})
		return
	}
	nodes := res.Nodes
	if nodes == nil {
		nodes = []model.ProxyNode{}
	}
	slog.Info("helper subscription fetch ok", "sub_id", req.ID, "sub_name", req.Name, "url", redactedURL, "proxy_id", req.ProxyID, "nodes", len(nodes), "groups", len(res.ProxyGroups), "rules", len(res.Rules), "duration_ms", time.Since(start).Milliseconds())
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
