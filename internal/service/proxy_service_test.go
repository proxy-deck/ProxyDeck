package service

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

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
