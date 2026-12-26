package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
)

func (s *ProxyService) ListGraphs() []model.ProxyGraph {
	return s.store.Get().ProxyGraphs
}

func (s *ProxyService) SaveGraph(graph model.ProxyGraph) (model.ProxyGraph, error) {
	graph = model.NormalizeProxyGraph(graph)
	if strings.TrimSpace(graph.Name) == "" {
		return graph, errors.New("请填写代理图名称")
	}
	if graph.SubscriptionID != "" || strings.HasPrefix(graph.ID, "sub-graph:") {
		return graph, errors.New("订阅同步的代理图不可直接修改，请先复制为自定义画布")
	}
	isNew := graph.ID == ""
	if isNew {
		graph.ID = fmt.Sprintf("graph-%d", time.Now().UnixNano())
	}

	err := s.store.Update(func(cfg *model.Config) error {
		if !isNew {
			for _, existing := range cfg.ProxyGraphs {
				if existing.ID == graph.ID && existing.SubscriptionID != "" {
					return errors.New("订阅同步的代理图不可直接修改，请先复制为自定义画布")
				}
			}
		}
		if err := model.ValidateGraphTopologyForSave(cfg.ProxyGraphs, graph); err != nil {
			return err
		}
		if isNew {
			cfg.ProxyGraphs = append([]model.ProxyGraph{graph}, cfg.ProxyGraphs...)
			return nil
		}
		for i := range cfg.ProxyGraphs {
			if cfg.ProxyGraphs[i].ID == graph.ID {
				cfg.ProxyGraphs[i] = graph
				return nil
			}
		}
		cfg.ProxyGraphs = append([]model.ProxyGraph{graph}, cfg.ProxyGraphs...)
		return nil
	})
	if err != nil {
		slog.Error("save proxy graph failed", "graph_id", graph.ID, "name", graph.Name, "error", err)
		return graph, err
	}
	slog.Info("proxy graph saved", "graph_id", graph.ID, "name", graph.Name, "kind", graph.Kind, "nodes", len(graph.Nodes), "edges", len(graph.Edges))
	_ = s.RebuildRegistry()
	return graph, nil
}

func (s *ProxyService) GetGraphReferences(id string) model.GraphReferences {
	return model.FindGraphReferences(s.store.Get(), id)
}

func (s *ProxyService) DeleteGraph(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		var targetName string
		var targetSubID string
		found := false
		for _, g := range cfg.ProxyGraphs {
			if g.ID == id {
				targetName = g.Name
				targetSubID = g.SubscriptionID
				found = true
				break
			}
		}
		if !found {
			return nil
		}
		if targetSubID != "" {
			return errors.New("订阅同步的代理图由订阅源自动管理，无法单独删除")
		}
		if refs := model.FindGraphReferences(*cfg, id); refs.HasAny() {
			return refs.FormatError(targetName)
		}
		next := make([]model.ProxyGraph, 0, len(cfg.ProxyGraphs)-1)
		for _, g := range cfg.ProxyGraphs {
			if g.ID != id {
				next = append(next, g)
			}
		}
		cfg.ProxyGraphs = next
		return nil
	})
	if err != nil {
		slog.Error("delete proxy graph failed", "graph_id", id, "error", err)
		return err
	}
	slog.Info("proxy graph deleted", "graph_id", id)
	_ = s.RebuildRegistry()
	return nil
}

func (s *ProxyService) GetGraphRuntimeStates() map[string]model.GraphRuntimeState {
	return s.registry.GraphRuntimeStates()
}

func (s *ProxyService) emitGraphLatency(res model.GraphTestResult) {
	if s.emit != nil {
		s.emit("graph:latency", res)
	}
}

func (s *ProxyService) emitGraphTestProgress(ev model.GraphTestProgress) {
	if s.emit != nil {
		s.emit("graph:test-progress", ev)
	}
}

func (s *ProxyService) graphProbeOptions(id string) (method string, testURL string, timeout time.Duration) {
	cfg := s.store.Get()
	method = "http"
	testURL = strings.TrimSpace(cfg.Settings.LatencyTestURL)
	if testURL == "" {
		testURL = proxy.DefaultTestURL
	}
	timeoutSec := cfg.Settings.LatencyTestTimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = model.DefaultLatencyTestTimeoutSec
	}
	timeout = time.Duration(timeoutSec)*time.Second + 3*time.Second

	for _, g := range cfg.ProxyGraphs {
		if g.ID != id {
			continue
		}
		if g.Probe != nil {
			if g.Probe.Method == "tcp" {
				method = "tcp"
			}
			if u := strings.TrimSpace(g.Probe.URL); u != "" {
				testURL = u
			}
			if g.Probe.TimeoutSec > 0 {
				timeout = time.Duration(g.Probe.TimeoutSec) * time.Second
			}
		} else if g.Kind == model.GraphKindLoadBalance && g.LoadBalance != nil {
			if g.LoadBalance.ProbeMethod == "tcp" {
				method = "tcp"
			}
			if u := strings.TrimSpace(g.LoadBalance.ProbeURL); u != "" {
				testURL = u
			}
		}
		break
	}
	return method, testURL, timeout
}

func (s *ProxyService) TestGraph(id string) (model.GraphTestResult, error) {
	method, testURL, timeout := s.graphProbeOptions(id)
	return s.testGraphWithOptions(id, method, testURL, timeout)
}

func (s *ProxyService) TestGraphWithOptions(id string, opts model.GraphTestOptions) (model.GraphTestResult, error) {
	if strings.TrimSpace(opts.RunID) == "" {
		opts.RunID = fmt.Sprintf("gtest-%d", time.Now().UnixNano())
	}
	method, testURL, perStepTimeout := s.graphProbeOptions(id)
	if opts.Method == "tcp" || opts.Method == "http" {
		method = opts.Method
	}
	if u := strings.TrimSpace(opts.TestURL); u != "" {
		testURL = u
	}
	if opts.TimeoutSec > 0 {
		perStepTimeout = time.Duration(opts.TimeoutSec) * time.Second
	}

	hopCount := 1
	for _, g := range s.store.Get().ProxyGraphs {
		if g.ID == id && len(g.Nodes) > 0 {
			hopCount = len(g.Nodes)
			break
		}
	}
	totalTimeout := perStepTimeout*time.Duration(hopCount) + 10*time.Second
	if totalTimeout < 15*time.Second {
		totalTimeout = 15 * time.Second
	}
	if totalTimeout > 3*time.Minute {
		totalTimeout = 3 * time.Minute
	}

	ctx, cancel := context.WithTimeout(context.Background(), totalTimeout)
	s.graphTestMu.Lock()
	if s.graphTestCancels == nil {
		s.graphTestCancels = make(map[string]context.CancelFunc)
	}
	s.graphTestCancels[opts.RunID] = cancel
	s.graphTestMu.Unlock()
	defer func() {
		cancel()
		s.graphTestMu.Lock()
		delete(s.graphTestCancels, opts.RunID)
		s.graphTestMu.Unlock()
	}()

	if err := s.requireHelper(); err != nil {
		res := model.GraphTestResult{
			ID:           id,
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        err.Error(),
			LastTestedAt: time.Now().Unix(),
		}
		s.emitGraphTestProgress(model.GraphTestProgress{
			RunID:   opts.RunID,
			GraphID: id,
			Phase:   "done",
			Result:  &res,
		})
		return res, err
	}

	var res model.GraphTestResult
	if s.onChange != nil {
		s.onChange()
	}
	hRes, err := s.helper.TestGraphLatencyStream(ctx, id, method, testURL, perStepTimeout, opts, s.emitGraphTestProgress)
	if err != nil {
		res = model.GraphTestResult{
			ID:           id,
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        err.Error(),
			LastTestedAt: time.Now().Unix(),
		}
		s.emitGraphTestProgress(model.GraphTestProgress{
			RunID:   opts.RunID,
			GraphID: id,
			Phase:   "done",
			Result:  &res,
		})
		return res, err
	}
	res = hRes

	if res.LastTestedAt <= 0 {
		res.LastTestedAt = time.Now().Unix()
	}
	unrestricted := opts.StopAtNodeID == "" && len(opts.SelectedNodeIDs) == 0 && len(opts.BranchOverrides) == 0
	if unrestricted {
		s.registry.SetLatencyWithTime(id, res.Latency, res.LastTestedAt)
		s.emitGraphLatency(res)
	}
	return res, nil
}

func (s *ProxyService) CancelGraphTest(runID string) {
	runID = strings.TrimSpace(runID)
	if runID == "" {
		return
	}
	s.graphTestMu.Lock()
	cancel := s.graphTestCancels[runID]
	s.graphTestMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *ProxyService) testGraphWithOptions(id string, method string, testURL string, timeout time.Duration) (model.GraphTestResult, error) {
	if strings.TrimSpace(testURL) == "" {
		testURL = strings.TrimSpace(s.store.Get().Settings.LatencyTestURL)
	}
	if testURL == "" {
		testURL = proxy.DefaultTestURL
	}
	if method != "tcp" {
		method = "http"
	}
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout + 3*time.Second
	}

	if err := s.requireHelper(); err != nil {
		return model.GraphTestResult{
			ID:           id,
			Latency:      -1,
			Status:       "timeout",
			Error:        err.Error(),
			LastTestedAt: time.Now().Unix(),
		}, err
	}

	if s.onChange != nil {
		s.onChange()
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout+5*time.Second)
	defer cancel()
	graphName := ""
	for _, g := range s.store.Get().ProxyGraphs {
		if g.ID == id {
			graphName = g.Name
			break
		}
	}
	if graphName != "" {
		ctx = daemon.WithIPCLogAttrs(ctx, "graph_id", id, "graph", graphName)
	} else {
		ctx = daemon.WithIPCLogAttrs(ctx, "graph_id", id)
	}
	res, err := s.helper.TestGraphLatency(ctx, id, method, testURL, timeout)
	if err != nil {
		res = model.GraphTestResult{
			ID:           id,
			Latency:      -1,
			Status:       "timeout",
			Error:        err.Error(),
			LastTestedAt: time.Now().Unix(),
		}
		return res, err
	}

	if res.LastTestedAt <= 0 {
		res.LastTestedAt = time.Now().Unix()
	}
	s.registry.SetLatencyWithTime(id, res.Latency, res.LastTestedAt)
	s.emitGraphLatency(res)
	return res, nil
}
