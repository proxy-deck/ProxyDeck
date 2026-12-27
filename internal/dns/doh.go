package dns

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	mdns "github.com/miekg/dns"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
)

type dohTransportEntry struct {
	dialer proxy.Dialer
	tr     *http.Transport
}

// DoHClient executes RFC 8484 DNS-over-HTTPS queries through a chosen proxy.Dialer.
type DoHClient struct {
	mu         sync.Mutex
	transports map[string]dohTransportEntry
}

func NewDoHClient() *DoHClient {
	return &DoHClient{
		transports: make(map[string]dohTransportEntry),
	}
}

func (c *DoHClient) getTransport(dialer proxy.Dialer) *http.Transport {
	key := "DIRECT"
	if dialer != nil {
		key = dialer.ID()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.transports[key]; ok {
		if entry.dialer == dialer {
			return entry.tr
		}
		entry.tr.CloseIdleConnections()
	}
	tr := &http.Transport{
		DisableKeepAlives: false,
		MaxIdleConns:      32,
		IdleConnTimeout:   90 * time.Second,
		ForceAttemptHTTP2: true,
	}
	if dialer != nil {
		tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, addr)
		}
	}
	c.transports[key] = dohTransportEntry{dialer: dialer, tr: tr}
	return tr
}

// Close closes idle connections on all cached transports.
func (c *DoHClient) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, entry := range c.transports {
		entry.tr.CloseIdleConnections()
		delete(c.transports, k)
	}
}

// Query sends a raw DNS wire-format query to dohURL via dialer.
func (c *DoHClient) Query(ctx context.Context, dohURL string, rawQuery []byte, dialer proxy.Dialer) (*mdns.Msg, error) {
	qctx, cancel := context.WithTimeout(ctx, model.DefaultHTTPTimeout)
	defer cancel()

	client := &http.Client{
		Transport: c.getTransport(dialer),
		Timeout:   model.DefaultHTTPTimeout,
	}
	req, err := http.NewRequestWithContext(qctx, http.MethodPost, dohURL, bytes.NewReader(rawQuery))
	if err != nil {
		return nil, fmt.Errorf("doh request build: %w", err)
	}
	req.Header.Set("Content-Type", "application/dns-message")
	req.Header.Set("Accept", "application/dns-message")

	start := time.Now()
	via := "DIRECT"
	if dialer != nil {
		via = dialer.Name()
	}
	resp, err := client.Do(req)
	if err != nil {
		slog.Warn("DoH HTTP request failed", "url", dohURL, "via", via, "duration_ms", time.Since(start).Milliseconds(), "error", err)
		return nil, fmt.Errorf("doh query %s: %w", dohURL, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		slog.Warn("DoH HTTP bad status", "url", dohURL, "via", via, "status", resp.StatusCode, "duration_ms", time.Since(start).Milliseconds())
		return nil, fmt.Errorf("doh HTTP %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		slog.Warn("DoH body read failed", "url", dohURL, "via", via, "status", resp.StatusCode, "error", err)
		return nil, fmt.Errorf("doh read body: %w", err)
	}
	var msg mdns.Msg
	if err := msg.Unpack(body); err != nil {
		slog.Warn("DoH unpack failed", "url", dohURL, "via", via, "bytes", len(body), "error", err)
		return nil, fmt.Errorf("doh unpack dns message: %w", err)
	}
	slog.Debug("DoH HTTP request completed", "url", dohURL, "via", via, "status", resp.StatusCode, "bytes", len(body), "duration_ms", time.Since(start).Milliseconds())
	return &msg, nil
}
