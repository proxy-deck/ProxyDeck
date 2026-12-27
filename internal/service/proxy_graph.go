package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
)

func (s *ProxyService) ListGraphs() []model.ProxyGraph {
	return s.store.Get().ProxyGraphs
}

func (s *ProxyService) SaveGraph(graph model.ProxyGraph) (model.ProxyGraph, error) {
	graph = model.NormalizeProxyGraph(graph)
	if strings.TrimSpace(graph.Name) == "" {
		return graph, errors.New("请填写代理编排名称")
	}
	if graph.SubscriptionID != "" || strings.HasPrefix(graph.ID, "sub-graph:") {
		return graph, errors.New("订阅同步的代理编排不可直接修改，请先复制为自定义画布")
	}
	isNew := graph.ID == ""
	if isNew {
		graph.ID = fmt.Sprintf("graph-%d", time.Now().UnixNano())
	}

	err := s.store.Update(func(cfg *model.Config) error {
		if !isNew {
			for _, existing := range cfg.ProxyGraphs {
				if existing.ID == graph.ID && existing.SubscriptionID != "" {
					return errors.New("订阅同步的代理编排不可直接修改，请先复制为自定义画布")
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
			return errors.New("订阅同步的代理编排由订阅源自动管理，无法单独删除")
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

func (s *ProxyService) graphProbeOptions(id string) (method string, testURL string, timeout time.Duration, concurrency int) {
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
	concurrency = 8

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
			if g.Probe.Concurrency > 0 {
				concurrency = g.Probe.Concurrency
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
	return method, testURL, timeout, concurrency
}

func (s *ProxyService) TestGraph(id string) (model.GraphTestResult, error) {
	return s.testGraph(context.Background(), id, model.GraphTestOptions{}, false)
}

func (s *ProxyService) TestGraphWithOptions(id string, opts model.GraphTestOptions) (model.GraphTestResult, error) {
	return s.testGraph(context.Background(), id, opts, true)
}

func (s *ProxyService) testGraph(parentCtx context.Context, id string, opts model.GraphTestOptions, emitProgress bool) (model.GraphTestResult, error) {
	if strings.TrimSpace(opts.RunID) == "" {
		opts.RunID = fmt.Sprintf("gtest-%d", time.Now().UnixNano())
	}
	method, testURL, perStepTimeout, concurrency := s.graphProbeOptions(id)
	if opts.Method == "tcp" || opts.Method == "http" {
		method = opts.Method
	}
	if u := strings.TrimSpace(opts.TestURL); u != "" {
		testURL = u
	}
	if opts.TimeoutSec > 0 {
		perStepTimeout = time.Duration(opts.TimeoutSec) * time.Second
	}
	if opts.Concurrency > 0 {
		concurrency = opts.Concurrency
	}
	if concurrency <= 0 {
		concurrency = 8
	}
	opts.Concurrency = concurrency

	hopCount := 1
	isLB := false
	for _, g := range s.store.Get().ProxyGraphs {
		if g.ID == id {
			if len(g.Nodes) > 0 {
				hopCount = len(g.Nodes)
			}
			isLB = g.Kind == model.GraphKindLoadBalance
			break
		}
	}
	var totalTimeout time.Duration
	if isLB {
		batches := (hopCount + concurrency - 1) / concurrency
		if batches < 1 {
			batches = 1
		}
		totalTimeout = perStepTimeout*time.Duration(batches) + 15*time.Second
	} else {
		totalTimeout = perStepTimeout*time.Duration(hopCount) + 10*time.Second
	}
	if totalTimeout < 15*time.Second {
		totalTimeout = 15 * time.Second
	}
	if totalTimeout > 3*time.Minute {
		totalTimeout = 3 * time.Minute
	}

	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, totalTimeout)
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
		if emitProgress {
			s.emitGraphTestProgress(model.GraphTestProgress{
				RunID:   opts.RunID,
				GraphID: id,
				Phase:   "done",
				Result:  &res,
			})
		}
		return res, err
	}

	unrestricted := opts.StopAtNodeID == "" && len(opts.SelectedNodeIDs) == 0 && len(opts.BranchOverrides) == 0
	syncedNodes := make(map[string]string) // targetId -> "passed:<ms>" or "failed:<err>"
	syncNodeStatuses := func(nodes []model.GraphNodeTestStatus, ts int64) {
		if !unrestricted {
			return
		}
		for _, st := range nodes {
			tid := strings.TrimSpace(st.TargetID)
			if tid == "" || tid == "DIRECT" || tid == "REJECT" {
				continue
			}
			if st.Status != "passed" && st.Status != "failed" {
				continue
			}
			lat := st.Latency
			errText := st.Error
			status := "online"
			if st.Status == "failed" || lat <= 0 {
				lat = -1
				status = "timeout"
				if errText == "" {
					errText = "连接超时"
				}
			} else {
				errText = ""
			}
			sig := fmt.Sprintf("%s:%d:%s", status, lat, errText)
			if syncedNodes[tid] == sig {
				continue
			}
			syncedNodes[tid] = sig
			s.registry.SetNodeLatency(tid, lat, errText, ts)
			s.emitLatencyResult(model.LatencyResult{
				ID:           tid,
				Latency:      lat,
				Status:       status,
				Error:        errText,
				LastTestedAt: ts,
			})
		}
	}

	onProgress := func(ev model.GraphTestProgress) {
		if len(ev.Nodes) > 0 {
			syncNodeStatuses(ev.Nodes, time.Now().Unix())
		}
		if emitProgress {
			s.emitGraphTestProgress(ev)
		}
	}

	var res model.GraphTestResult
	s.syncHelperOnly()
	hRes, err := s.helper.TestGraphLatencyStream(ctx, id, method, testURL, perStepTimeout, opts, onProgress)
	if err != nil {
		res = model.GraphTestResult{
			ID:           id,
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        err.Error(),
			LastTestedAt: time.Now().Unix(),
		}
		if emitProgress {
			s.emitGraphTestProgress(model.GraphTestProgress{
				RunID:   opts.RunID,
				GraphID: id,
				Phase:   "done",
				Result:  &res,
			})
		}
		return res, err
	}
	res = hRes

	if res.LastTestedAt <= 0 {
		res.LastTestedAt = time.Now().Unix()
	}
	if unrestricted {
		syncNodeStatuses(res.NodeResults, res.LastTestedAt)
		if res.ActiveNodeID != "" {
			s.registry.SetGraphActiveBranch(id, res.ActiveNodeID, res.ActiveTargetID)
		}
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
