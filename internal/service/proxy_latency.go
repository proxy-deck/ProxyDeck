package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
)

func (s *ProxyService) emitLatencyResult(res model.LatencyResult) {
	if s.emit != nil {
		s.emit("proxy:latency", res)
	}
}

func timeoutLatencyResult(id string, err error) model.LatencyResult {
	errText := "latency test failed"
	if err != nil {
		errText = err.Error()
	}
	return model.LatencyResult{ID: id, Latency: -1, Status: "timeout", Error: errText}
}

func (s *ProxyService) latencyTestTimeoutForProxy(id string) time.Duration {
	cfg := s.store.Get()
	for _, p := range cfg.Proxies {
		if p.ID == id && p.Extra != nil && p.Extra.TimeoutSec > 0 {
			return time.Duration(p.Extra.TimeoutSec) * time.Second
		}
	}
	timeoutSec := cfg.Settings.LatencyTestTimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = model.DefaultLatencyTestTimeoutSec
	}
	return time.Duration(timeoutSec) * time.Second
}

func (s *ProxyService) requireHelper() error {
	if s.helper == nil {
		return errors.New("后台守护服务未运行，请前往「应用设置」安装或启动后台服务后重试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	ping, err := s.helper.Ping(ctx)
	cancel()
	if err != nil || !ping.OK {
		return errors.New("后台守护服务未运行，请前往「应用设置」安装或启动后台服务后重试")
	}
	if ping.Version != daemon.HelperVersion {
		cur := ping.Version
		if cur == "" {
			cur = "未知"
		}
		return fmt.Errorf("后台守护服务版本过旧（当前 %s，需要 %s），请前往「应用设置」重新安装 / 更新后台服务", cur, daemon.HelperVersion)
	}
	return nil
}

func (s *ProxyService) latencyTargetLogAttrs(id string) []any {
	cfg := s.store.Get()
	for _, p := range cfg.Proxies {
		if p.ID == id {
			return []any{"node_id", id, "node", p.Name}
		}
	}
	for _, g := range cfg.ProxyGraphs {
		if g.ID == id {
			return []any{"graph_id", id, "graph", g.Name}
		}
	}
	return []any{"node_id", id}
}

func (s *ProxyService) testOneLatency(id string, method string, testURL string, extraAttrs ...any) model.LatencyResult {
	timeout := s.latencyTestTimeoutForProxy(id)
	ctx, cancel := context.WithTimeout(context.Background(), timeout+5*time.Second)
	defer cancel()
	attrs := s.latencyTargetLogAttrs(id)
	if len(extraAttrs) > 0 {
		attrs = append(attrs, extraAttrs...)
	}
	ctx = daemon.WithIPCLogAttrs(ctx, attrs...)
	results, err := s.helper.TestProxyLatencyWithOptions(ctx, []string{id}, 1, method, testURL, timeout)
	if err != nil || len(results) != 1 {
		return timeoutLatencyResult(id, err)
	}
	res := results[0]
	if res.LastTestedAt <= 0 {
		res.LastTestedAt = time.Now().Unix()
	}
	s.registry.SetNodeLatency(id, res.Latency, res.Error, res.LastTestedAt)
	return res
}

// TestURL probes a specific detection URL through the selected proxy (or DIRECT)
// with the requested timeout in seconds. It prefers the privileged helper daemon
// when running to avoid TUN routing loops, and falls back to the local registry.
func (s *ProxyService) TestURL(proxyID string, testURL string, timeoutSec int) model.LatencyResult {
	proxyID = strings.TrimSpace(proxyID)
	if proxyID == "" {
		proxyID = "DIRECT"
	}
	testURL = strings.TrimSpace(testURL)
	if testURL == "" {
		testURL = strings.TrimSpace(s.store.Get().Settings.LatencyTestURL)
	}
	if testURL == "" {
		testURL = proxy.DefaultTestURL
	}
	if timeoutSec <= 0 {
		timeoutSec = s.store.Get().Settings.LatencyTestTimeoutSec
	}
	if timeoutSec <= 0 {
		timeoutSec = model.DefaultLatencyTestTimeoutSec
	}
	timeout := time.Duration(timeoutSec) * time.Second

	if s.helper != nil && s.helper.IsRunning() {
		s.syncHelperOnly()
		ctx, cancel := context.WithTimeout(context.Background(), timeout+5*time.Second)
		defer cancel()
		ctx = daemon.WithIPCLogAttrs(ctx, s.latencyTargetLogAttrs(proxyID)...)
		results, err := s.helper.TestProxyLatencyWithOptions(ctx, []string{proxyID}, 1, "http", testURL, timeout)
		if err == nil && len(results) == 1 {
			return results[0]
		}
		if err != nil {
			return timeoutLatencyResult(proxyID, err)
		}
	}

	dialer, _ := s.registry.Get(proxyID)
	if dialer == nil {
		dialer, _ = s.registry.Get("DIRECT")
	}
	if dialer == nil {
		return timeoutLatencyResult(proxyID, errors.New("未找到可用的出口代理"))
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout+2*time.Second)
	defer cancel()
	return proxy.TestLatencyWithTimeout(ctx, dialer, testURL, timeout)
}

// runLatencyBatch tests each node independently so completed nodes can be
// pushed to the UI immediately instead of waiting for the whole batch.
func (s *ProxyService) runLatencyBatch(ids []string, concurrency int) ([]model.LatencyResult, error) {
	testURL := strings.TrimSpace(s.store.Get().Settings.LatencyTestURL)
	return s.runLatencyBatchWithOptions(ids, concurrency, "http", testURL)
}

func (s *ProxyService) runLatencyBatchWithOptions(ids []string, concurrency int, method string, testURL string, extraAttrs ...any) ([]model.LatencyResult, error) {
	return s.runLatencyBatchWithOptionsSem(ids, concurrency, nil, method, testURL, extraAttrs...)
}

func (s *ProxyService) runLatencyBatchWithOptionsSem(ids []string, concurrency int, sem chan struct{}, method string, testURL string, extraAttrs ...any) ([]model.LatencyResult, error) {
	if len(ids) == 0 {
		return []model.LatencyResult{}, nil
	}
	if err := s.requireHelper(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(testURL) == "" {
		testURL = strings.TrimSpace(s.store.Get().Settings.LatencyTestURL)
	}
	if testURL == "" {
		testURL = proxy.DefaultTestURL
	}
	if method != "tcp" {
		method = "http"
	}
	// Sync the latest nodes/groups once before starting the worker pool without triggering backups.
	s.syncHelperOnly()
	if concurrency <= 0 {
		concurrency = 8
	}
	if concurrency > len(ids) {
		concurrency = len(ids)
	}
	results := make([]model.LatencyResult, len(ids))
	jobs := make(chan int, len(ids))
	for i := range ids {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if sem != nil {
					sem <- struct{}{}
				}
				id := ids[idx]
				res := s.testOneLatency(id, method, testURL, extraAttrs...)
				if sem != nil {
					<-sem
				}
				res.LastTestedAt = time.Now().Unix()
				results[idx] = res
				s.registry.SetNodeLatency(res.ID, res.Latency, res.Error, res.LastTestedAt)
				s.emitLatencyResult(res)
			}
		}()
	}
	wg.Wait()
	return results, nil
}

func (s *ProxyService) graphNodeProbeSem() chan struct{} {
	s.probeMu.Lock()
	defer s.probeMu.Unlock()
	if s.nodeProbeSem == nil {
		s.nodeProbeSem = make(chan struct{}, maxGlobalGraphNodeProbes)
	}
	return s.nodeProbeSem
}

// probeGraphFull probes a ProxyGraph end-to-end. For load-balance graphs, it first
// refreshes all enabled branch nodes (bounded by a shared global semaphore) and any
// referenced sub-graphs so lowest-latency selection picks the fastest branch, then
// runs an end-to-end graph latency test. Shared by both manual card tests and the
// background scheduled prober.
func (s *ProxyService) probeGraphFull(ctx context.Context, id string, method string, probeURL string, timeout time.Duration, skipSubGraphs map[string]struct{}) (model.GraphTestResult, error) {
	cfg := s.store.Get()
	var target *model.ProxyGraph
	for i := range cfg.ProxyGraphs {
		if cfg.ProxyGraphs[i].ID == id {
			target = &cfg.ProxyGraphs[i]
			break
		}
	}
	if target == nil || target.Kind != model.GraphKindLoadBalance || target.LoadBalance == nil {
		return s.testGraphWithOptions(id, method, probeURL, timeout)
	}

	branches, ready, _ := model.ExtractWiredLBBranches(*target)
	if !ready || len(branches) == 0 {
		return s.testGraphWithOptions(id, method, probeURL, timeout)
	}

	proxySet := make(map[string]struct{}, len(cfg.Proxies))
	for _, p := range cfg.Proxies {
		proxySet[p.ID] = struct{}{}
	}

	var proxyIDs []string
	seenProxy := make(map[string]struct{})
	var subGraphIDs []string
	seenSub := make(map[string]struct{})
	seenSub[id] = struct{}{}
	for _, b := range branches {
		if b.Disabled || b.TargetID == "" || b.TargetID == "DIRECT" || b.TargetID == "REJECT" {
			continue
		}
		if b.Kind == model.CanvasNodeKindGraph {
			if _, skip := skipSubGraphs[b.TargetID]; skip {
				continue
			}
			if _, dup := seenSub[b.TargetID]; !dup {
				seenSub[b.TargetID] = struct{}{}
				subGraphIDs = append(subGraphIDs, b.TargetID)
			}
			continue
		}
		if _, ok := proxySet[b.TargetID]; !ok {
			continue
		}
		if _, dup := seenProxy[b.TargetID]; dup {
			continue
		}
		seenProxy[b.TargetID] = struct{}{}
		proxyIDs = append(proxyIDs, b.TargetID)
	}

	if len(proxyIDs) > 0 {
		_, _ = s.runLatencyBatchWithOptionsSem(proxyIDs, 4, s.graphNodeProbeSem(), method, probeURL, "graph_id", target.ID, "graph", target.Name)
		// Let the uplink/proxy settle briefly before the end-to-end probe.
		if ctx != nil {
			select {
			case <-ctx.Done():
				return model.GraphTestResult{ID: target.ID, Latency: -1, Status: "timeout", Error: ctx.Err().Error(), LastTestedAt: time.Now().Unix()}, ctx.Err()
			case <-time.After(300 * time.Millisecond):
			}
		} else {
			time.Sleep(300 * time.Millisecond)
		}
	}
	for _, sgID := range subGraphIDs {
		sgRunID := fmt.Sprintf("auto-%s-%d", sgID, time.Now().UnixNano())
		s.emitGraphTestProgress(model.GraphTestProgress{
			RunID:   sgRunID,
			GraphID: sgID,
			Phase:   "start",
		})
		_, _ = s.testGraphWithOptions(sgID, method, probeURL, timeout)
		s.emitGraphTestProgress(model.GraphTestProgress{
			RunID:   sgRunID,
			GraphID: sgID,
			Phase:   "done",
		})
	}
	// 负载均衡图刷新各分支节点延迟后，还需端到端测试图本身并记录 lastTestedAt / 推送 graph:latency。
	return s.testGraphWithOptions(target.ID, method, probeURL, timeout)
}

// StartGraphProber runs background health checks for ProxyGraphs with configured probe intervals.
func (s *ProxyService) StartGraphProber() {
	s.StopGraphProber()
	ctx, cancel := context.WithCancel(context.Background())
	s.probeMu.Lock()
	s.probeCancel = cancel
	if s.lastProbed == nil {
		s.lastProbed = make(map[string]time.Time)
	}
	s.probeMu.Unlock()

	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		// Serialize background graph probes so concurrent batch probes do not saturate
		// the network/helper and inflate end-to-end graph latency readings.
		const maxConcurrentGraphProbes = 1
		sem := make(chan struct{}, maxConcurrentGraphProbes)
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				cfg := s.store.Get()
				hasScheduledGraph := false
				for _, g := range cfg.ProxyGraphs {
					if (g.Probe != nil && g.Probe.IntervalSec > 0) ||
						(g.Kind == model.GraphKindLoadBalance && g.LoadBalance != nil && g.LoadBalance.ProbeIntervalSec > 0) {
						hasScheduledGraph = true
						break
					}
				}
				if !hasScheduledGraph {
					continue
				}

				defaultTimeoutSec := cfg.Settings.LatencyTestTimeoutSec
				if defaultTimeoutSec <= 0 {
					defaultTimeoutSec = model.DefaultLatencyTestTimeoutSec
				}
				probedGraphs := make(map[string]struct{})
				type probeJob struct {
					graphID string
					runID   string
					run     func()
				}
				var jobs []probeJob

				for _, g := range cfg.ProxyGraphs {
					intervalSec := 0
					method := "http"
					probeURL := ""
					timeoutSec := 0

					if g.Probe != nil {
						intervalSec = g.Probe.IntervalSec
						if g.Probe.Method == "tcp" {
							method = "tcp"
						}
						probeURL = strings.TrimSpace(g.Probe.URL)
						timeoutSec = g.Probe.TimeoutSec
					} else if g.Kind == model.GraphKindLoadBalance && g.LoadBalance != nil {
						intervalSec = g.LoadBalance.ProbeIntervalSec
						if g.LoadBalance.ProbeMethod == "tcp" {
							method = "tcp"
						}
						probeURL = strings.TrimSpace(g.LoadBalance.ProbeURL)
					}

					if intervalSec <= 0 {
						continue
					}

					timeout := time.Duration(defaultTimeoutSec)*time.Second + 3*time.Second
					if timeoutSec > 0 {
						timeout = time.Duration(timeoutSec) * time.Second
					}

					if g.Kind == model.GraphKindChain {
						if _, ready, _ := model.ExtractWiredChain(g); !ready {
							continue
						}
						interval := time.Duration(intervalSec) * time.Second
						s.probeMu.Lock()
						last := s.lastProbed[g.ID]
						due := last.IsZero() || now.Sub(last) >= interval
						if due {
							s.lastProbed[g.ID] = now
						}
						s.probeMu.Unlock()
						if !due {
							continue
						}
						if _, dup := probedGraphs[g.ID]; !dup {
							probedGraphs[g.ID] = struct{}{}
							gID, m, u, to := g.ID, method, probeURL, timeout
							rID := fmt.Sprintf("auto-%s-%d", gID, time.Now().UnixNano())
							jobs = append(jobs, probeJob{
								graphID: gID,
								runID:   rID,
								run: func() {
									_, _ = s.testGraphWithOptions(gID, m, u, to)
								},
							})
						}
						continue
					}

					// Load-balance graph
					if g.LoadBalance == nil {
						continue
					}
					branches, ready, _ := model.ExtractWiredLBBranches(g)
					if !ready || len(branches) == 0 {
						continue
					}
					interval := time.Duration(intervalSec) * time.Second
					s.probeMu.Lock()
					last := s.lastProbed[g.ID]
					due := last.IsZero() || now.Sub(last) >= interval
					if due {
						s.lastProbed[g.ID] = now
					}
					s.probeMu.Unlock()
					if !due {
						continue
					}

					var subSkip map[string]struct{}
					for _, b := range branches {
						if b.Disabled || b.TargetID == "" || b.TargetID == "DIRECT" || b.TargetID == "REJECT" {
							continue
						}
						if b.Kind == model.CanvasNodeKindGraph {
							if _, dup := probedGraphs[b.TargetID]; dup {
								if subSkip == nil {
									subSkip = make(map[string]struct{})
								}
								subSkip[b.TargetID] = struct{}{}
							} else {
								probedGraphs[b.TargetID] = struct{}{}
							}
						}
					}

					gID, m, u, to := g.ID, method, probeURL, timeout
					rID := fmt.Sprintf("auto-%s-%d", gID, time.Now().UnixNano())
					jobs = append(jobs, probeJob{
						graphID: gID,
						runID:   rID,
						run: func() {
							_, _ = s.probeGraphFull(ctx, gID, m, u, to, subSkip)
						},
					})
				}

				for _, job := range jobs {
					s.emitGraphTestProgress(model.GraphTestProgress{
						RunID:   job.runID,
						GraphID: job.graphID,
						Phase:   "start",
					})
				}

				for i, job := range jobs {
					j := job
					select {
					case sem <- struct{}{}:
						go func() {
							defer func() {
								s.emitGraphTestProgress(model.GraphTestProgress{
									RunID:   j.runID,
									GraphID: j.graphID,
									Phase:   "done",
								})
								<-sem
							}()
							j.run()
						}()
					case <-ctx.Done():
						for _, rem := range jobs[i:] {
							s.emitGraphTestProgress(model.GraphTestProgress{
								RunID:   rem.runID,
								GraphID: rem.graphID,
								Phase:   "done",
							})
						}
						return
					}
				}
			}
		}
	}()
}

// StopGraphProber stops the background proxy graph health-check loop.
func (s *ProxyService) StopGraphProber() {
	s.probeMu.Lock()
	defer s.probeMu.Unlock()
	if s.probeCancel != nil {
		s.probeCancel()
		s.probeCancel = nil
	}
}

func (s *ProxyService) TestLatency(id string) (model.LatencyResult, error) {
	results, err := s.runLatencyBatch([]string{id}, 1)
	if err != nil {
		return model.LatencyResult{ID: id, Latency: -1, Status: "timeout", Error: err.Error()}, err
	}
	if len(results) == 0 {
		return model.LatencyResult{ID: id, Latency: -1, Status: "timeout"}, errors.New("测速无结果")
	}
	return results[0], nil
}

func (s *ProxyService) TestGroupLatency(source string) ([]model.LatencyResult, error) {
	var ids []string
	for _, p := range s.store.Get().Proxies {
		if p.Source == source {
			ids = append(ids, p.ID)
		}
	}
	return s.runLatencyBatch(ids, 16)
}

func (s *ProxyService) TestAllLatency() ([]model.LatencyResult, error) {
	proxies := s.store.Get().Proxies
	ids := make([]string, len(proxies))
	for i, p := range proxies {
		ids[i] = p.ID
	}
	return s.runLatencyBatch(ids, 16)
}
