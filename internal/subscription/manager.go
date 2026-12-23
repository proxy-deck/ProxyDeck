package subscription

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync"
	"time"

	"proxydeck/internal/model"
)

// FetchResult holds the parsed nodes and metadata from a subscription pull.
type FetchResult struct {
	Nodes    []model.ProxyNode
	UserInfo UserInfo
	Fetched  time.Time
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
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	fctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(fctx, http.MethodGet, subURL, nil)
	if err != nil {
		return nil, fmt.Errorf("invalid subscription url: %w", err)
	}
	req.Header.Set("User-Agent", "Clash/ProxyDeck")
	req.Header.Set("Accept", "application/yaml,text/plain,*/*")

	resp, err := m.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch subscription: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("subscription HTTP %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return nil, fmt.Errorf("read subscription body: %w", err)
	}
	nodes, err := ParseSubscription(body, subID, subName)
	if err != nil {
		return nil, err
	}
	ui := ParseUserInfo(resp.Header.Get("Subscription-Userinfo"))
	return &FetchResult{
		Nodes:    nodes,
		UserInfo: ui,
		Fetched:  time.Now(),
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
