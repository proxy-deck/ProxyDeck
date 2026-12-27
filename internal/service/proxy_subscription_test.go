package service

import (
	"path/filepath"
	"testing"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/subscription"
)

func TestMigrateLegacyNodeIDsInRebuildRegistry(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	subID := "sub-123456"
	raw := "proxies:\n  - name: HK 01\n    type: ss\n    server: hk.example.com\n    port: 443\n    cipher: aes-256-gcm\n    password: secret\n"
	parsed, err := subscription.ParseSubscription([]byte(raw), subID, "MySub")
	if err != nil || len(parsed) != 1 {
		t.Fatalf("parse subscription: err=%v len=%d", err, len(parsed))
	}
	newID := parsed[0].ID
	legacyID := subscription.LegacyNodeID(subID, "HK 01", "hk.example.com", 443, 7)
	unrelatedMissingID := "sub-deadbe-00000000"

	err = store.Update(func(cfg *model.Config) error {
		cfg.Proxies = parsed
		cfg.Subscriptions = []model.Subscription{
			{ID: subID, Name: "MySub", URL: "https://example.com/sub", ProxyID: legacyID},
		}
		cfg.ProxyGraphs = []model.ProxyGraph{
			{
				ID:   "g1",
				Name: "HK",
				Kind: model.GraphKindLoadBalance,
				Nodes: []model.GraphCanvasNode{
					{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: legacyID},
					{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: unrelatedMissingID},
					{ID: "n3", Kind: model.CanvasNodeKindGraph, TargetID: "g2"},
					{ID: "n4", Kind: model.CanvasNodeKindProxy, TargetID: "DIRECT"},
				},
			},
		}
		cfg.Rules = []model.RoutingRule{
			{ID: "r1", Target: legacyID, FallbackTarget: legacyID},
		}
		cfg.DNS.DohProxyID = legacyID
		return nil
	})
	if err != nil {
		t.Fatalf("seed store: %v", err)
	}

	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())
	if err := svc.RebuildRegistry(); err != nil {
		t.Fatalf("rebuild registry: %v", err)
	}

	got := store.Get()
	if got.ProxyGraphs[0].Nodes[0].TargetID != newID {
		t.Fatalf("expected graph node migrated to %q, got %q", newID, got.ProxyGraphs[0].Nodes[0].TargetID)
	}
	if got.ProxyGraphs[0].Nodes[1].TargetID != unrelatedMissingID {
		t.Fatalf("expected unrelated missing node untouched, got %q", got.ProxyGraphs[0].Nodes[1].TargetID)
	}
	if got.ProxyGraphs[0].Nodes[2].TargetID != "g2" {
		t.Fatalf("expected graph reference untouched, got %q", got.ProxyGraphs[0].Nodes[2].TargetID)
	}
	if got.ProxyGraphs[0].Nodes[3].TargetID != "DIRECT" {
		t.Fatalf("expected DIRECT untouched, got %q", got.ProxyGraphs[0].Nodes[3].TargetID)
	}
	if got.Rules[0].Target != newID || got.Rules[0].FallbackTarget != newID {
		t.Fatalf("expected rule targets migrated to %q, got %+v", newID, got.Rules[0])
	}
	if got.Subscriptions[0].ProxyID != newID {
		t.Fatalf("expected subscription proxyId migrated to %q, got %q", newID, got.Subscriptions[0].ProxyID)
	}
	if got.DNS.DohProxyID != newID {
		t.Fatalf("expected DNS dohProxyId migrated to %q, got %q", newID, got.DNS.DohProxyID)
	}
}

func TestBuildSyncNodeIDRemap(t *testing.T) {
	prev := []model.ProxyNode{
		{ID: "old-exact", SubscriptionID: "s1", Name: "US 01", Host: "a.example.com", Port: 443},
		{ID: "old-rotated", SubscriptionID: "s1", Name: "US 02", Host: "old.example.com", Port: 443},
		{ID: "old-dup-a", SubscriptionID: "s1", Name: "Dup", Host: "1.1.1.1", Port: 443},
		{ID: "old-dup-b", SubscriptionID: "s1", Name: "Dup", Host: "2.2.2.2", Port: 443},
	}
	next := []model.ProxyNode{
		{ID: "new-exact", SubscriptionID: "s1", Name: "US 01", Host: "a.example.com", Port: 443},
		{ID: "new-rotated", SubscriptionID: "s1", Name: "US 02", Host: "new.example.com", Port: 8443},
		{ID: "new-dup-a", SubscriptionID: "s1", Name: "Dup", Host: "3.3.3.3", Port: 443},
		{ID: "new-dup-b", SubscriptionID: "s1", Name: "Dup", Host: "4.4.4.4", Port: 443},
	}
	remap := buildSyncNodeIDRemap(prev, next)
	if remap["old-exact"] != "new-exact" {
		t.Fatalf("expected old-exact -> new-exact, got %v", remap)
	}
	if remap["old-rotated"] != "new-rotated" {
		t.Fatalf("expected old-rotated -> new-rotated, got %v", remap)
	}
	if _, exists := remap["old-dup-a"]; exists {
		t.Fatalf("expected ambiguous dup node not remapped, got %v", remap)
	}
	if _, exists := remap["old-dup-b"]; exists {
		t.Fatalf("expected ambiguous dup node not remapped, got %v", remap)
	}
}
