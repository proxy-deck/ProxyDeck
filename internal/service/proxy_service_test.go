package service

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/subscription"
)

func TestPersistLatenciesAndReload(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	reg := proxy.NewRegistry(nil)
	svc := NewProxyService(store, reg, subscription.NewManager())

	node := model.ProxyNode{
		ID:       "p1",
		Name:     "HK 1",
		Protocol: "SOCKS5",
		Host:     "1.2.3.4",
		Port:     1080,
		Source:   "手动添加",
		Status:   "unknown",
	}
	if _, err := svc.SaveProxy(node); err != nil {
		t.Fatalf("save proxy: %v", err)
	}

	svc.persistLatencies([]model.LatencyResult{
		{ID: "p1", Latency: 123, Status: "online"},
	})

	reloaded, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	proxies := reloaded.Get().Proxies
	if len(proxies) != 1 {
		t.Fatalf("expected 1 proxy, got %d", len(proxies))
	}
	if proxies[0].Latency != 123 || proxies[0].Status != "online" {
		t.Fatalf("expected latency=123 status=online, got latency=%d status=%s", proxies[0].Latency, proxies[0].Status)
	}
}

func TestSaveProxyPreservesLatencyAndStatus(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	node := model.ProxyNode{
		ID:       "p1",
		Name:     "HK 1",
		Protocol: "Trojan",
		Host:     "example.com",
		Port:     443,
		Source:   "手动添加",
		Latency:  245,
		Status:   "online",
	}
	if _, err := svc.SaveProxy(node); err != nil {
		t.Fatalf("save initial: %v", err)
	}

	edited := node
	edited.Name = "HK 1 Renamed"
	edited.Latency = 0
	edited.Status = "unknown"
	if _, err := svc.SaveProxy(edited); err != nil {
		t.Fatalf("save edited: %v", err)
	}

	got := store.Get().Proxies[0]
	if got.Latency != 245 || got.Status != "online" {
		t.Fatalf("expected preserved latency=245 status=online, got latency=%d status=%s", got.Latency, got.Status)
	}
}

func TestAddSubscriptionAutoName(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Profile-Title", "base64:"+base64.StdEncoding.EncodeToString([]byte("测试机场")))
		_, _ = w.Write([]byte("proxies:\n  - { name: HK-A, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n"))
	}))
	defer srv.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{URL: srv.URL})
	if err != nil {
		t.Fatalf("add sub without name: %v", err)
	}
	if sub.Name != "测试机场" {
		t.Fatalf("expected auto name 测试机场, got %q", sub.Name)
	}
	for _, p := range svc.ListProxies() {
		if p.Source != "测试机场" {
			t.Fatalf("expected node source to match subscription name, got %q", p.Source)
		}
	}

	second, err := svc.AddSubscription(model.AddSubscriptionRequest{URL: srv.URL})
	if err != nil {
		t.Fatalf("add second sub without name: %v", err)
	}
	if second.Name != "测试机场 (2)" {
		t.Fatalf("expected unique auto name 测试机场 (2), got %q", second.Name)
	}
}

func TestUpdateSubscriptionRenamesSourcesAndFetchesNewURL(t *testing.T) {
	firstHits := 0
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		firstHits++
		_, _ = w.Write([]byte("proxies:\n  - { name: OldNode, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n"))
	}))
	defer first.Close()
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("proxies:\n  - { name: NewNode, type: trojan, server: 2.2.2.2, port: 443, password: pw }\n"))
	}))
	defer second.Close()
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "bad gateway", http.StatusBadGateway)
	}))
	defer broken.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{Name: "Old", URL: first.URL})
	if err != nil {
		t.Fatalf("add sub: %v", err)
	}

	renamed, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed", URL: first.URL, AutoUpdate: true, IntervalHours: 6,
	})
	if err != nil {
		t.Fatalf("rename sub: %v", err)
	}
	if renamed.Name != "Renamed" || renamed.IntervalHours != 6 || !renamed.AutoUpdate {
		t.Fatalf("unexpected renamed sub: %+v", renamed)
	}
	if firstHits != 1 {
		t.Fatalf("rename should not refetch unchanged URL, hits=%d", firstHits)
	}
	for _, p := range svc.ListProxies() {
		if p.Source != "Renamed" {
			t.Fatalf("expected node source Renamed, got %q", p.Source)
		}
	}

	moved, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed 2", URL: second.URL, AutoUpdate: true, IntervalHours: 6,
	})
	if err != nil {
		t.Fatalf("update sub URL: %v", err)
	}
	if moved.Name != "Renamed 2" || moved.NodeCount != 1 {
		t.Fatalf("unexpected moved sub: %+v", moved)
	}
	proxies := svc.ListProxies()
	if len(proxies) != 1 || proxies[0].Name != "NewNode" || proxies[0].Source != "Renamed 2" {
		t.Fatalf("unexpected proxies after URL change: %+v", proxies)
	}

	if _, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed 2", URL: broken.URL, AutoUpdate: true, IntervalHours: 6,
	}); err == nil {
		t.Fatalf("expected bad URL update to fail")
	}
	subs := svc.ListSubscriptions()
	if len(subs) != 1 || subs[0].URL != second.URL {
		t.Fatalf("bad URL update should roll back: %+v", subs)
	}
	proxies = svc.ListProxies()
	if len(proxies) != 1 || proxies[0].Name != "NewNode" || proxies[0].Source != "Renamed 2" {
		t.Fatalf("bad URL update should keep existing nodes: %+v", proxies)
	}
}

func TestSyncSubscriptionPreservesLatency(t *testing.T) {
	yamlBody := func(includeExtra bool) string {
		extra := ""
		if includeExtra {
			extra = "  - { name: NewTop, type: trojan, server: 9.9.9.9, port: 443, password: pw }\n"
		}
		return fmt.Sprintf("proxies:\n%s  - { name: HK-A, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n  - { name: JP-A, type: trojan, server: 2.2.2.2, port: 443, password: pw }\n", extra)
	}

	includeExtra := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(yamlBody(includeExtra)))
	}))
	defer srv.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{
		Name: "TestSub",
		URL:  srv.URL,
	})
	if err != nil {
		t.Fatalf("add sub: %v", err)
	}

	var results []model.LatencyResult
	for _, p := range svc.ListProxies() {
		if p.Name == "HK-A" {
			results = append(results, model.LatencyResult{ID: p.ID, Latency: 88, Status: "online"})
		} else if p.Name == "JP-A" {
			results = append(results, model.LatencyResult{ID: p.ID, Latency: -1, Status: "timeout"})
		}
	}
	svc.persistLatencies(results)

	// Shift node indices by inserting a new node at the top.
	includeExtra = true
	if _, err := svc.SyncSubscription(sub.ID); err != nil {
		t.Fatalf("sync sub: %v", err)
	}

	reloaded, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	byName := make(map[string]model.ProxyNode)
	for _, p := range reloaded.Get().Proxies {
		byName[p.Name] = p
	}
	if byName["HK-A"].Latency != 88 || byName["HK-A"].Status != "online" {
		t.Fatalf("HK-A lost latency: %+v", byName["HK-A"])
	}
	if byName["JP-A"].Latency != -1 || byName["JP-A"].Status != "timeout" {
		t.Fatalf("JP-A lost timeout status: %+v", byName["JP-A"])
	}
	if byName["NewTop"].Latency != 0 {
		t.Fatalf("NewTop should remain untested, got latency=%d", byName["NewTop"].Latency)
	}
}

func TestLatencyTestTimeoutForProxy(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	if err := store.Update(func(cfg *model.Config) error {
		cfg.Settings.LatencyTestTimeoutSec = 8
		cfg.Proxies = []model.ProxyNode{
			{
				ID:       "with-node-timeout",
				Name:     "SSH 30s",
				Protocol: "SSH",
				Host:     "example.com",
				Port:     22,
				Extra:    &model.ProxyExtra{TimeoutSec: 30},
			},
			{
				ID:       "with-zero-timeout",
				Name:     "SSH default",
				Protocol: "SSH",
				Host:     "example.com",
				Port:     22,
				Extra:    &model.ProxyExtra{TimeoutSec: 0},
			},
			{
				ID:       "without-extra",
				Name:     "SOCKS5",
				Protocol: "SOCKS5",
				Host:     "example.com",
				Port:     1080,
			},
		}
		return nil
	}); err != nil {
		t.Fatalf("update store: %v", err)
	}

	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	cases := []struct {
		id   string
		want time.Duration
	}{
		{"with-node-timeout", 30 * time.Second},
		{"with-zero-timeout", 8 * time.Second},
		{"without-extra", 8 * time.Second},
		{"missing", 8 * time.Second},
	}
	for _, tc := range cases {
		if got := svc.latencyTestTimeoutForProxy(tc.id); got != tc.want {
			t.Fatalf("latencyTestTimeoutForProxy(%q) = %v, want %v", tc.id, got, tc.want)
		}
	}

	if err := store.Update(func(cfg *model.Config) error {
		cfg.Settings.LatencyTestTimeoutSec = 0
		return nil
	}); err != nil {
		t.Fatalf("update global timeout: %v", err)
	}
	wantDefault := time.Duration(model.DefaultLatencyTestTimeoutSec) * time.Second
	if got := svc.latencyTestTimeoutForProxy("without-extra"); got != wantDefault {
		t.Fatalf("latencyTestTimeoutForProxy fallback = %v, want %v", got, wantDefault)
	}
	if got := svc.latencyTestTimeoutForProxy("with-node-timeout"); got != 30*time.Second {
		t.Fatalf("latencyTestTimeoutForProxy node override = %v, want 30s", got)
	}
}
