package subscription

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"proxydeck/internal/logger"
	"proxydeck/internal/model"
)

// FetchResult holds the parsed nodes, policy, and metadata from a subscription pull.
type FetchResult struct {
	Nodes         []model.ProxyNode
	ProxyGroups   []model.SubscriptionProxyGroup
	Rules         []string
	RuleProviders map[string]model.SubscriptionRuleProvider
	SubRules      map[string][]string
	UserInfo      UserInfo
	ProfileName   string
	Fetched       time.Time
}

// Manager handles HTTP subscription fetching and background auto-update scheduling.
type Manager struct {
	client *http.Client
	mu     sync.Mutex
	cancel context.CancelFunc
}

func NewManager() *Manager {
	return NewManagerWithDialer(nil)
}

// NewManagerWithDialer creates a manager whose HTTP requests dial through dial.
// Passing nil uses the default system dialer.
func NewManagerWithDialer(dial func(ctx context.Context, network, addr string) (net.Conn, error)) *Manager {
	// Per-request deadlines are applied by FetchWithTimeout so callers (GUI -> helper) control timeout.
	client := &http.Client{}
	if dial != nil {
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			tr := base.Clone()
			tr.DialContext = dial
			client.Transport = tr
		} else {
			client.Transport = &http.Transport{DialContext: dial}
		}
	}
	return &Manager{client: client}
}

// Fetch downloads and parses a Clash YAML or URI subscription URL using the default timeout.
func (m *Manager) Fetch(ctx context.Context, subURL, subID, subName string) (*FetchResult, error) {
	return m.FetchWithTimeout(ctx, subURL, subID, subName, model.DefaultHTTPTimeout)
}

// FetchWithTimeout downloads and parses a subscription with an explicit request timeout.
func (m *Manager) FetchWithTimeout(ctx context.Context, subURL, subID, subName string, timeout time.Duration) (*FetchResult, error) {
	return m.FetchWithDialer(ctx, subURL, subID, subName, timeout, nil)
}

// FetchWithDialer downloads and parses a subscription with an explicit timeout and optional outbound dialer.
// Passing nil for dial uses the manager's default client.
func (m *Manager) FetchWithDialer(
	ctx context.Context,
	subURL, subID, subName string,
	timeout time.Duration,
	dial func(ctx context.Context, network, addr string) (net.Conn, error),
) (*FetchResult, error) {
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	viaProxy := dial != nil
	client := m.client
	if viaProxy {
		var tr *http.Transport
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			tr = base.Clone()
		} else {
			tr = &http.Transport{}
		}
		tr.Proxy = nil
		tr.DialContext = dial
		tr.DisableKeepAlives = true
		defer tr.CloseIdleConnections()
		client = &http.Client{Transport: tr}
	}

	redactedURL := logger.RedactURL(subURL)
	start := time.Now()
	slog.Info("subscription fetch started", "sub_id", subID, "name", subName, "url", redactedURL, "timeout", timeout.String(), "via_proxy", viaProxy)

	fctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(fctx, http.MethodGet, subURL, nil)
	if err != nil {
		slog.Error("subscription request build failed", "sub_id", subID, "url", redactedURL, "via_proxy", viaProxy, "error", err)
		return nil, fmt.Errorf("invalid subscription url: %w", err)
	}
	req.Header.Set("User-Agent", "clash-verge/v2.6.0")
	req.Header.Set("Accept", "application/yaml,text/plain,*/*")

	resp, err := client.Do(req)
	if err != nil {
		slog.Error("subscription HTTP request failed", "sub_id", subID, "name", subName, "url", redactedURL, "via_proxy", viaProxy, "duration_ms", time.Since(start).Milliseconds(), "error", err)
		return nil, fmt.Errorf("fetch subscription: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		slog.Error("subscription HTTP bad status", "sub_id", subID, "name", subName, "url", redactedURL, "via_proxy", viaProxy, "status", resp.StatusCode, "duration_ms", time.Since(start).Milliseconds())
		return nil, fmt.Errorf("subscription HTTP %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		slog.Error("subscription body read failed", "sub_id", subID, "name", subName, "url", redactedURL, "via_proxy", viaProxy, "status", resp.StatusCode, "error", err)
		return nil, fmt.Errorf("read subscription body: %w", err)
	}
	parsed, err := ParseSubscriptionFull(body, subID, subName)
	if err != nil {
		slog.Error("subscription parse failed", "sub_id", subID, "name", subName, "url", redactedURL, "via_proxy", viaProxy, "bytes", len(body), "error", err)
		return nil, err
	}
	ui := ParseUserInfo(resp.Header.Get("Subscription-Userinfo"))
	profileName := ParseProfileName(resp.Header)
	slog.Info("subscription fetch completed", "sub_id", subID, "name", subName, "profile_name", profileName, "url", redactedURL, "via_proxy", viaProxy, "status", resp.StatusCode, "bytes", len(body), "nodes", len(parsed.Nodes), "groups", len(parsed.ProxyGroups), "rules", len(parsed.Rules), "duration_ms", time.Since(start).Milliseconds())
	return &FetchResult{
		Nodes:         parsed.Nodes,
		ProxyGroups:   parsed.ProxyGroups,
		Rules:         parsed.Rules,
		RuleProviders: parsed.RuleProviders,
		SubRules:      parsed.SubRules,
		UserInfo:      ui,
		ProfileName:   profileName,
		Fetched:       time.Now(),
	}, nil
}

// StartAutoSync periodically invokes checkFn every 15 minutes until Stop is called.
func (m *Manager) StartAutoSync(listFn func() []model.Subscription, syncFn func(id string)) {
	m.Stop()
	ctx, cancel := context.WithCancel(context.Background())
	m.mu.Lock()
	m.cancel = cancel
	m.mu.Unlock()

	go func() {
		ticker := time.NewTicker(15 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				now := time.Now()
				for _, sub := range listFn() {
					if !sub.AutoUpdate || sub.IntervalHours <= 0 {
						continue
					}
					last, err := time.ParseInLocation("2006-01-02 15:04:05", sub.LastUpdated, time.Local)
					if err != nil || now.Sub(last) >= time.Duration(sub.IntervalHours)*time.Hour {
						syncFn(sub.ID)
					}
				}
			}
		}
	}()
}

// Stop cancels the background auto-sync loop.
func (m *Manager) Stop() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cancel != nil {
		m.cancel()
		m.cancel = nil
	}
}
