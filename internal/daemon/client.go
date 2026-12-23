package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	"proxydeck/internal/model"
)

// Client communicates with the privileged proxydeck-helper daemon over a Unix domain socket.
type Client struct {
	socketPath string
	httpClient *http.Client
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

func (c *Client) doJSONWithClient(client *http.Client, ctx context.Context, method, path string, reqBody any, respBody any) error {
	var bodyReader io.Reader
	if reqBody != nil {
		data, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://proxydeck-helper"+path, bodyReader)
	if err != nil {
		return err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var er ErrorResponse
		if err := json.NewDecoder(resp.Body).Decode(&er); err == nil && er.Error != "" {
			return errors.New(er.Error)
		}
		return fmt.Errorf("helper returned HTTP %s", resp.Status)
	}
	if respBody != nil {
		return json.NewDecoder(resp.Body).Decode(respBody)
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

func (c *Client) FetchSubscription(ctx context.Context, subURL, id, name string, timeout time.Duration) (FetchSubscriptionResponse, error) {
	var out FetchSubscriptionResponse
	req := FetchSubscriptionRequest{URL: subURL, ID: id, Name: name}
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

func (c *Client) ListConnLogs(ctx context.Context) ([]model.ConnectionLog, error) {
	var out []model.ConnectionLog
	err := c.doJSON(ctx, http.MethodGet, "/v1/logs/conn", nil, &out)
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
