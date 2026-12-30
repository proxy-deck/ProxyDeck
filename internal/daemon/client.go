package daemon

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"proxydeck/internal/logger"
	"proxydeck/internal/model"
)

type ipcLogAttrsKey struct{}

// WithIPCLogAttrs attaches extra structured log attributes to daemon IPC logs for this context.
func WithIPCLogAttrs(ctx context.Context, attrs ...any) context.Context {
	if ctx == nil || len(attrs) == 0 {
		return ctx
	}
	existing, _ := ctx.Value(ipcLogAttrsKey{}).([]any)
	merged := make([]any, 0, len(existing)+len(attrs))
	merged = append(merged, existing...)
	merged = append(merged, attrs...)
	return context.WithValue(ctx, ipcLogAttrsKey{}, merged)
}

func ipcLogAttrsFromContext(ctx context.Context) []any {
	if ctx == nil {
		return nil
	}
	attrs, _ := ctx.Value(ipcLogAttrsKey{}).([]any)
	return attrs
}

func hasLogKey(attrs []any, key string) bool {
	for i := 0; i+1 < len(attrs); i += 2 {
		if k, ok := attrs[i].(string); ok && k == key {
			return true
		}
	}
	return false
}

func ipcRequestAttrs(reqBody any, existing []any) []any {
	switch r := reqBody.(type) {
	case LatencyTestRequest:
		var attrs []any
		if len(r.IDs) > 0 && !hasLogKey(existing, "node_id") && !hasLogKey(existing, "ids") {
			if len(r.IDs) == 1 {
				attrs = append(attrs, "node_id", r.IDs[0])
			} else {
				attrs = append(attrs, "ids", r.IDs)
			}
		}
		if r.Method != "" {
			attrs = append(attrs, "test_method", r.Method)
		}
		if r.TestURL != "" {
			attrs = append(attrs, "test_url", logger.RedactURL(r.TestURL))
		}
		return attrs
	case GraphTestRequest:
		var attrs []any
		if r.ID != "" && !hasLogKey(existing, "graph_id") {
			attrs = append(attrs, "graph_id", r.ID)
		}
		if r.Method != "" {
			attrs = append(attrs, "test_method", r.Method)
		}
		if r.TestURL != "" {
			attrs = append(attrs, "test_url", logger.RedactURL(r.TestURL))
		}
		if r.Options.StopAtNodeID != "" {
			attrs = append(attrs, "stop_at", r.Options.StopAtNodeID)
		}
		return attrs
	default:
		return nil
	}
}

func ipcResponseAttrs(respBody any) []any {
	switch r := respBody.(type) {
	case *[]model.LatencyResult:
		if r == nil || len(*r) == 0 {
			return nil
		}
		res := *r
		if len(res) == 1 {
			attrs := []any{"latency_ms", res[0].Latency, "result_status", res[0].Status}
			if res[0].Error != "" {
				attrs = append(attrs, "result_error", res[0].Error)
			}
			return attrs
		}
		online, failed := 0, 0
		for _, item := range res {
			if item.Latency > 0 {
				online++
			} else {
				failed++
			}
		}
		return []any{"total", len(res), "online", online, "failed", failed}
	case *model.GraphTestResult:
		if r == nil {
			return nil
		}
		attrs := []any{"latency_ms", r.Latency, "result_status", r.Status}
		if r.Error != "" {
			attrs = append(attrs, "result_error", r.Error)
		}
		return attrs
	default:
		return nil
	}
}

// Client communicates with the privileged proxydeck-helper daemon over a Unix domain socket.
type Client struct {
	socketPath string
	token      string
	httpClient *http.Client
}

// SetToken overrides the IPC bearer token sent in X-ProxyDeck-Token headers.
func (c *Client) SetToken(token string) {
	c.token = strings.TrimSpace(token)
}

// CloseIdleConnections drops pooled Unix-socket connections (e.g. after helper reinstall).
func (c *Client) CloseIdleConnections() {
	if c != nil && c.httpClient != nil {
		c.httpClient.CloseIdleConnections()
	}
}

func (c *Client) resolveToken() string {
	if c.token != "" {
		return c.token
	}
	return readClientToken()
}

// NewClient creates a daemon IPC client bound to socketPath.
func NewClient(socketPath string) *Client {
	if socketPath == "" {
		socketPath = DefaultSocketPath()
	}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			d.Timeout = 2 * time.Second
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
	return &Client{
		socketPath: socketPath,
		httpClient: &http.Client{
			Transport: tr,
			Timeout:   model.DefaultHTTPTimeout,
		},
	}
}

func (c *Client) doJSON(ctx context.Context, method, path string, reqBody any, respBody any) error {
	return c.doJSONWithClient(c.httpClient, ctx, method, path, reqBody, respBody)
}

func isQuietIPCPath(path string) bool {
	return path == "/v1/ping" || path == "/v1/telemetry" || strings.HasPrefix(path, "/v1/traffic") ||
		path == "/v1/logs/conn/query" || path == "/v1/logs/dns/query" ||
		path == "/v1/logs/conn" || path == "/v1/logs/dns" || path == "/v1/dns/cache"
}

func (c *Client) doJSONWithClient(client *http.Client, ctx context.Context, method, path string, reqBody any, respBody any) error {
	start := time.Now()
	quiet := isQuietIPCPath(path)
	ctxAttrs := ipcLogAttrsFromContext(ctx)
	reqAttrs := ipcRequestAttrs(reqBody, ctxAttrs)

	baseAttrs := func(extra ...any) []any {
		attrs := make([]any, 0, 4+len(extra)+len(ctxAttrs)+len(reqAttrs))
		attrs = append(attrs, "method", method, "path", path)
		attrs = append(attrs, extra...)
		attrs = append(attrs, ctxAttrs...)
		attrs = append(attrs, reqAttrs...)
		return attrs
	}

	var bodyReader io.Reader
	if reqBody != nil {
		data, err := json.Marshal(reqBody)
		if err != nil {
			slog.Error("helper ipc marshal failed", baseAttrs("error", err)...)
			return err
		}
		bodyReader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://proxydeck-helper"+path, bodyReader)
	if err != nil {
		slog.Error("helper ipc request build failed", baseAttrs("error", err)...)
		return err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if tok := c.resolveToken(); tok != "" {
		req.Header.Set(AuthTokenHeader, tok)
	}
	resp, err := client.Do(req)
	if err != nil {
		if quiet {
			slog.Debug("helper ipc failed", baseAttrs("duration_ms", time.Since(start).Milliseconds(), "error", err)...)
		} else {
			slog.Warn("helper ipc failed", baseAttrs("duration_ms", time.Since(start).Milliseconds(), "error", err)...)
		}
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var er ErrorResponse
		if err := json.NewDecoder(resp.Body).Decode(&er); err == nil && er.Error != "" {
			slog.Warn("helper ipc returned error", baseAttrs("status", resp.StatusCode, "duration_ms", time.Since(start).Milliseconds(), "error", er.Error)...)
			return errors.New(er.Error)
		}
		slog.Warn("helper ipc returned bad status", baseAttrs("status", resp.StatusCode, "duration_ms", time.Since(start).Milliseconds())...)
		return fmt.Errorf("helper returned HTTP %s", resp.Status)
	}
	if respBody != nil {
		if err := json.NewDecoder(resp.Body).Decode(respBody); err != nil {
			slog.Error("helper ipc decode failed", baseAttrs("status", resp.StatusCode, "error", err)...)
			return err
		}
	}
	okAttrs := baseAttrs("status", resp.StatusCode, "duration_ms", time.Since(start).Milliseconds())
	okAttrs = append(okAttrs, ipcResponseAttrs(respBody)...)
	if quiet {
		slog.Debug("helper ipc ok", okAttrs...)
	} else {
		slog.Info("helper ipc ok", okAttrs...)
	}
	return nil
}

func (c *Client) Ping(ctx context.Context) (PingResponse, error) {
	var out PingResponse
	err := c.doJSON(ctx, http.MethodGet, "/v1/ping", nil, &out)
	return out, err
}

func (c *Client) IsRunning() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	p, err := c.Ping(ctx)
	return err == nil && p.OK
}

func (c *Client) StartTUN(ctx context.Context, cfg model.Config) (PingResponse, error) {
	var out PingResponse
	err := c.doJSON(ctx, http.MethodPost, "/v1/tun/start", StartTUNRequest{Config: cfg}, &out)
	return out, err
}

func (c *Client) StopTUN(ctx context.Context) (PingResponse, error) {
	var out PingResponse
	err := c.doJSON(ctx, http.MethodPost, "/v1/tun/stop", nil, &out)
	return out, err
}

func (c *Client) SyncConfig(ctx context.Context, cfg model.Config) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/config/sync", cfg, nil)
}

func (c *Client) SyncRules(ctx context.Context, rules []model.RoutingRule) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/rules/sync", rules, nil)
}

func (c *Client) clientForTimeout(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		return c.httpClient
	}
	// Allow the helper to reach its own request timeout and return a structured error first.
	clone := *c.httpClient
	clone.Timeout = timeout + 5*time.Second
	return &clone
}

func (c *Client) TestProxyLatency(ctx context.Context, ids []string, concurrency int, timeout time.Duration) ([]model.LatencyResult, error) {
	return c.TestProxyLatencyWithOptions(ctx, ids, concurrency, "http", "", timeout)
}

func (c *Client) TestProxyLatencyWithOptions(ctx context.Context, ids []string, concurrency int, method string, testURL string, timeout time.Duration) ([]model.LatencyResult, error) {
	var out []model.LatencyResult
	req := LatencyTestRequest{
		IDs:         ids,
		Concurrency: concurrency,
		Method:      method,
		TestURL:     testURL,
	}
	if timeout > 0 {
		req.TimeoutMs = timeout.Milliseconds()
	}
	err := c.doJSONWithClient(c.clientForTimeout(timeout), ctx, http.MethodPost, "/v1/proxy/latency", req, &out)
	return out, err
}

func (c *Client) TestGraphLatencyStream(
	ctx context.Context,
	id string,
	method string,
	testURL string,
	timeout time.Duration,
	opts model.GraphTestOptions,
	onProgress func(model.GraphTestProgress),
) (model.GraphTestResult, error) {
	payload := GraphTestRequest{
		ID:      id,
		Method:  method,
		TestURL: testURL,
		Options: opts,
	}
	if timeout > 0 {
		payload.TimeoutMs = timeout.Milliseconds()
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return model.GraphTestResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://proxydeck-helper/v1/proxy/graph-test-stream", bytes.NewReader(data))
	if err != nil {
		return model.GraphTestResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if tok := c.resolveToken(); tok != "" {
		req.Header.Set(AuthTokenHeader, tok)
	}

	// Disable fixed client timeout so multi-hop progressive tests rely on ctx deadline/cancellation.
	streamClient := *c.httpClient
	streamClient.Timeout = 0

	resp, err := streamClient.Do(req)
	if err != nil {
		return model.GraphTestResult{}, err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode == http.StatusNotFound {
		return model.GraphTestResult{}, errors.New("后台守护服务版本过旧，不支持流式链路测试，请前往「应用设置」重新安装 / 更新后台服务")
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var er ErrorResponse
		if err := json.NewDecoder(resp.Body).Decode(&er); err == nil && er.Error != "" {
			return model.GraphTestResult{}, errors.New(er.Error)
		}
		return model.GraphTestResult{}, fmt.Errorf("helper returned HTTP %s", resp.Status)
	}

	var finalRes *model.GraphTestResult
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var ev model.GraphTestProgress
		if err := json.Unmarshal(line, &ev); err != nil {
			continue
		}
		if ev.Result != nil {
			cp := *ev.Result
			finalRes = &cp
		}
		if onProgress != nil {
			onProgress(ev)
		}
	}
	if err := scanner.Err(); err != nil {
		if finalRes != nil {
			return *finalRes, nil
		}
		return model.GraphTestResult{}, err
	}
	if finalRes == nil {
		return model.GraphTestResult{
			ID:           id,
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "链路测试流意外中断",
			LastTestedAt: time.Now().Unix(),
		}, nil
	}
	return *finalRes, nil
}

func (c *Client) FetchSubscription(ctx context.Context, subURL, id, name, proxyID string, timeout time.Duration) (FetchSubscriptionResponse, error) {
	var out FetchSubscriptionResponse
	req := FetchSubscriptionRequest{URL: subURL, ID: id, Name: name, ProxyID: proxyID}
	if timeout > 0 {
		req.TimeoutMs = timeout.Milliseconds()
	}
	err := c.doJSONWithClient(c.clientForTimeout(timeout), ctx, http.MethodPost, "/v1/subscription/fetch", req, &out)
	return out, err
}

func (c *Client) GetTelemetry(ctx context.Context) (model.TelemetrySnapshot, error) {
	var out model.TelemetrySnapshot
	err := c.doJSON(ctx, http.MethodGet, "/v1/telemetry", nil, &out)
	return out, err
}

func (c *Client) GetTrafficHistory(ctx context.Context, rangeKey string) ([]model.TrafficPoint, error) {
	var out []model.TrafficPoint
	err := c.doJSON(ctx, http.MethodGet, "/v1/traffic?range="+rangeKey, nil, &out)
	return out, err
}

func (c *Client) ResetTrafficStats(ctx context.Context) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/traffic/reset", nil, nil)
}

func (c *Client) ListConnLogs(ctx context.Context) ([]model.ConnectionLog, error) {
	var out []model.ConnectionLog
	err := c.doJSON(ctx, http.MethodGet, "/v1/logs/conn", nil, &out)
	return out, err
}

func (c *Client) QueryConnLogs(ctx context.Context, q model.ConnectionLogQuery) (model.ConnectionLogPage, error) {
	var out model.ConnectionLogPage
	err := c.doJSON(ctx, http.MethodPost, "/v1/logs/conn/query", q, &out)
	return out, err
}

func (c *Client) ClearConnLogs(ctx context.Context) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/logs/conn/clear", nil, nil)
}

func (c *Client) CloseConnection(ctx context.Context, id string) (bool, error) {
	var out struct {
		OK bool `json:"ok"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/v1/conn/close", IDRequest{ID: id}, &out)
	return out.OK, err
}

func (c *Client) CloseAllConnections(ctx context.Context) (int, error) {
	var out CloseCountResponse
	err := c.doJSON(ctx, http.MethodPost, "/v1/conn/close-all", nil, &out)
	return out.Closed, err
}

func (c *Client) KillProcess(ctx context.Context, pid int) (int, error) {
	var out CloseCountResponse
	err := c.doJSON(ctx, http.MethodPost, "/v1/conn/kill-pid", PIDRequest{PID: pid}, &out)
	return out.Closed, err
}

func (c *Client) ListDNSLogs(ctx context.Context) ([]model.DNSLogEntry, error) {
	var out []model.DNSLogEntry
	err := c.doJSON(ctx, http.MethodGet, "/v1/logs/dns", nil, &out)
	return out, err
}

func (c *Client) QueryDNSLogs(ctx context.Context, q model.DNSLogQuery) (model.DNSLogPage, error) {
	var out model.DNSLogPage
	err := c.doJSON(ctx, http.MethodPost, "/v1/logs/dns/query", q, &out)
	return out, err
}

func (c *Client) ClearDNSLogs(ctx context.Context) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/logs/dns/clear", nil, nil)
}

func (c *Client) ListDNSCache(ctx context.Context) ([]model.DNSCacheEntry, error) {
	var out []model.DNSCacheEntry
	err := c.doJSON(ctx, http.MethodGet, "/v1/dns/cache", nil, &out)
	return out, err
}

func (c *Client) EditDNSCache(ctx context.Context, domain, ip string, ttl int) (bool, error) {
	var out struct {
		OK bool `json:"ok"`
	}
	err := c.doJSON(ctx, http.MethodPost, "/v1/dns/cache/edit", EditCacheRequest{Domain: domain, IP: ip, TTL: ttl}, &out)
	return out.OK, err
}

func (c *Client) DeleteDNSCache(ctx context.Context, domain string) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/dns/cache/delete", DomainRequest{Domain: domain}, nil)
}

func (c *Client) ClearDNSCache(ctx context.Context) error {
	return c.doJSON(ctx, http.MethodPost, "/v1/dns/cache/clear", nil, nil)
}
