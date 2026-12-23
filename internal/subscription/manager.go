package subscription

import (
	"context"
	"fmt"
	"io"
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
	return &Manager{
		client: &http.Client{
			Timeout: 20 * time.Second,
		},
	}
}

// Fetch downloads and parses a Clash YAML or URI subscription URL.
func (m *Manager) Fetch(ctx context.Context, subURL, subID, subName string) (*FetchResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, subURL, nil)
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
