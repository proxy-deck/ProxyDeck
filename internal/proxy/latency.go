package proxy

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/model"
)

// DefaultTestURL is the default HTTP 204 endpoint used for proxy latency probes.
const DefaultTestURL = "http://cp.cloudflare.com/generate_204"

const defaultTCPTestAddr = "1.1.1.1:443"

// TestLatency measures HTTP 204 round-trip latency through the given dialer.
func TestLatency(ctx context.Context, d Dialer, testURL string) model.LatencyResult {
	return testLatencyWithMethod(ctx, d, "http", testURL, model.DefaultHTTPTimeout)
}

func resolveTCPTarget(testURL string) string {
	raw := strings.TrimSpace(testURL)
	if raw == "" {
		return defaultTCPTestAddr
	}
	if !strings.Contains(raw, "://") {
		if _, _, err := net.SplitHostPort(raw); err == nil {
			return raw
		}
		return net.JoinHostPort(raw, "80")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return defaultTCPTestAddr
	}
	if _, _, err := net.SplitHostPort(u.Host); err == nil {
		return u.Host
	}
	port := "80"
	if strings.EqualFold(u.Scheme, "https") {
		port = "443"
	}
	return net.JoinHostPort(u.Hostname(), port)
}

func testLatency(ctx context.Context, d Dialer, testURL string, timeout time.Duration) model.LatencyResult {
	return testLatencyWithMethod(ctx, d, "http", testURL, timeout)
}

func testLatencyWithMethod(ctx context.Context, d Dialer, method string, testURL string, timeout time.Duration) model.LatencyResult {
	if testURL == "" {
		testURL = DefaultTestURL
	}
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	if strings.EqualFold(strings.TrimSpace(method), "tcp") {
		target := resolveTCPTarget(testURL)
		start := time.Now()
		conn, err := d.DialContext(tctx, "tcp", target)
		if err != nil {
			slog.Warn("proxy latency probe failed", "method", "tcp", "proxy_id", d.ID(), "proxy_name", d.Name(), "target", target, "duration_ms", time.Since(start).Milliseconds(), "error", err)
			return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
		}
		_ = conn.Close()
		ms := int(time.Since(start).Milliseconds())
		if ms < 1 {
			ms = 1
		}
		slog.Debug("proxy latency probe ok", "method", "tcp", "proxy_id", d.ID(), "proxy_name", d.Name(), "target", target, "latency_ms", ms)
		return model.LatencyResult{ID: d.ID(), Latency: ms, Status: "online"}
	}

	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: func(c context.Context, network, addr string) (net.Conn, error) {
				return d.DialContext(c, network, addr)
			},
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: false},
			DisableKeepAlives: true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	req, err := http.NewRequestWithContext(tctx, http.MethodGet, testURL, nil)
	if err != nil {
		return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
	}

	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		slog.Warn("proxy latency probe failed", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "duration_ms", time.Since(start).Milliseconds(), "error", err)
		return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	ms := int(time.Since(start).Milliseconds())
	if ms < 1 {
		ms = 1
	}
	if resp.StatusCode >= 500 {
		slog.Warn("proxy latency probe bad status", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "status", resp.StatusCode, "duration_ms", ms)
		return model.LatencyResult{
			ID:      d.ID(),
			Latency: -1,
			Status:  "timeout",
			Error:   fmt.Sprintf("HTTP %d", resp.StatusCode),
		}
	}
	slog.Debug("proxy latency probe ok", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "status", resp.StatusCode, "latency_ms", ms)
	return model.LatencyResult{
		ID:      d.ID(),
		Latency: ms,
		Status:  "online",
	}
}

// TestBatch measures latencies concurrently using a bounded worker pool.
func TestBatch(ctx context.Context, reg *Registry, ids []string, concurrency int, testURL string) []model.LatencyResult {
	return TestBatchWithTimeout(ctx, reg, ids, concurrency, testURL, model.DefaultHTTPTimeout)
}

// TestBatchWithTimeout measures latencies concurrently with an explicit per-node timeout.
func TestBatchWithTimeout(ctx context.Context, reg *Registry, ids []string, concurrency int, testURL string, timeout time.Duration) []model.LatencyResult {
	return TestBatchWithMethod(ctx, reg, ids, concurrency, "http", testURL, timeout)
}

// TestBatchWithMethod measures latencies concurrently using either "http" or "tcp" probing.
func TestBatchWithMethod(ctx context.Context, reg *Registry, ids []string, concurrency int, method string, testURL string, timeout time.Duration) []model.LatencyResult {
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	if concurrency <= 0 {
		concurrency = 8
	}
	results := make([]model.LatencyResult, len(ids))
	jobs := make(chan int, len(ids))
	for i := range ids {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := concurrency
	if len(ids) < workers {
		workers = len(ids)
	}
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				id := ids[idx]
				d, ok := reg.Get(id)
				if !ok {
					errMsg := "node not found"
					if msg, hasErr := reg.BuildError(id); hasErr {
						errMsg = msg
					}
					results[idx] = model.LatencyResult{ID: id, Latency: -1, Status: "timeout", Error: errMsg}
					continue
				}
				res := testLatencyWithMethod(ctx, d, method, testURL, timeout)
				if res.Latency > 0 {
					reg.SetLatency(id, res.Latency)
				}
				results[idx] = res
			}
		}()
	}
	wg.Wait()
	return results
}
