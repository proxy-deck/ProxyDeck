package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"log/slog"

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

func (s *ProxyService) testOneLatency(id string, useHelper bool, method string, testURL string) model.LatencyResult {
	timeout := s.latencyTestTimeoutForProxy(id)
	if useHelper {
		ctx, cancel := context.WithTimeout(context.Background(), timeout+5*time.Second)
		defer cancel()
		results, err := s.helper.TestProxyLatencyWithOptions(ctx, []string{id}, 1, method, testURL, timeout)
		if err != nil || len(results) != 1 {
			return timeoutLatencyResult(id, err)
		}
		if results[0].Latency > 0 {
			s.registry.SetLatency(id, results[0].Latency)
		}
		return results[0]
	}
	results := proxy.TestBatchWithMethod(context.Background(), s.registry, []string{id}, 1, method, testURL, timeout)
	if len(results) != 1 {
		return timeoutLatencyResult(id, nil)
	}
	return results[0]
}

// runLatencyBatch tests each node independently so completed nodes can be
// pushed to the UI immediately instead of waiting for the whole batch.
func (s *ProxyService) runLatencyBatch(ids []string, concurrency int) []model.LatencyResult {
	testURL := strings.TrimSpace(s.store.Get().Settings.LatencyTestURL)
	return s.runLatencyBatchWithOptions(ids, concurrency, "http", testURL)
}

func (s *ProxyService) runLatencyBatchWithOptions(ids []string, concurrency int, method string, testURL string) []model.LatencyResult {
	if len(ids) == 0 {
		return []model.LatencyResult{}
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
	useHelper := s.helper != nil && s.helper.IsRunning()
	if useHelper && s.onChange != nil {
		// Sync the latest nodes/groups once before starting the worker pool.
		s.onChange()
	}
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
				id := ids[idx]
				res := s.testOneLatency(id, useHelper, method, testURL)
				res.LastTestedAt = time.Now().Unix()
				results[idx] = res
				s.persistLatencies([]model.LatencyResult{res})
				s.emitLatencyResult(res)
			}
		}()
	}
	wg.Wait()
	return results
}

// StartGroupProber runs background health checks for lowest-latency proxy groups.
func (s *ProxyService) StartGroupProber() {
	s.StopGroupProber()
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
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				groups := s.store.Get().ProxyGroups
				for _, g := range groups {
					if g.Mode != "load-balance" || g.Strategy != "lowest-latency" || g.ProbeIntervalSec <= 0 || len(g.Members) == 0 {
						continue
					}
					interval := time.Duration(g.ProbeIntervalSec) * time.Second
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
					method := g.ProbeMethod
					if method != "tcp" {
						method = "http"
					}
					s.runLatencyBatchWithOptions(g.Members, 8, method, g.ProbeURL)
				}
			}
		}
	}()
}

// StopGroupProber stops the background proxy group health-check loop.
func (s *ProxyService) StopGroupProber() {
	s.probeMu.Lock()
	defer s.probeMu.Unlock()
	if s.probeCancel != nil {
		s.probeCancel()
		s.probeCancel = nil
	}
}

func (s *ProxyService) TestLatency(id string) (model.LatencyResult, error) {
	results := s.runLatencyBatch([]string{id}, 1)
	if len(results) == 0 {
		return model.LatencyResult{ID: id, Latency: -1, Status: "timeout"}, errors.New("测速无结果")
	}
	return results[0], nil
}

func (s *ProxyService) TestGroupLatency(source string) []model.LatencyResult {
	var ids []string
	for _, p := range s.store.Get().Proxies {
		if p.Source == source {
			ids = append(ids, p.ID)
		}
	}
	return s.runLatencyBatch(ids, 16)
}

func (s *ProxyService) TestAllLatency() []model.LatencyResult {
	proxies := s.store.Get().Proxies
	ids := make([]string, len(proxies))
	for i, p := range proxies {
		ids[i] = p.ID
	}
	return s.runLatencyBatch(ids, 16)
}

func (s *ProxyService) persistLatencies(results []model.LatencyResult) {
	if len(results) == 0 {
		return
	}
	byID := make(map[string]model.LatencyResult, len(results))
	for _, r := range results {
		byID[r.ID] = r
	}
	if err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Proxies {
			if r, ok := byID[cfg.Proxies[i].ID]; ok {
				cfg.Proxies[i].Latency = r.Latency
				cfg.Proxies[i].Status = r.Status
				if r.Latency > 0 {
					cfg.Proxies[i].LastError = ""
				} else {
					cfg.Proxies[i].LastError = r.Error
				}
				if r.LastTestedAt > 0 {
					cfg.Proxies[i].LastTestedAt = r.LastTestedAt
				} else {
					cfg.Proxies[i].LastTestedAt = time.Now().Unix()
				}
			}
		}
		return nil
	}); err != nil {
		slog.Warn("persist proxy latencies failed", "error", err)
	}
}
