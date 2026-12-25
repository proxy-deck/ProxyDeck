package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"proxydeck/internal/model"
)

func TestStoreCreateUpdateReload(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "ProxyDeck", "config.json")

	s, err := NewStore(path)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}

	cfg := s.Get()
	if len(cfg.Rules) != 1 || !model.IsCatchAllRule(cfg.Rules[0]) {
		t.Fatalf("expected default catch-all rule, got %+v", cfg.Rules)
	}
	if len(cfg.DNS.DohServers) != 4 {
		t.Fatalf("expected 4 default DoH servers, got %d", len(cfg.DNS.DohServers))
	}
	if cfg.Settings.LatencyTestTimeoutSec != 5 {
		t.Fatalf("expected default latency test timeout 5s, got %d", cfg.Settings.LatencyTestTimeoutSec)
	}

	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("stat config: %v", err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("expected 0600 perms, got %o", info.Mode().Perm())
		}
	}

	err = s.Update(func(c *model.Config) error {
		c.Proxies = append(c.Proxies, model.ProxyNode{
			ID:       "p1",
			Name:     "Test SOCKS5",
			Protocol: "SOCKS5",
			Host:     "127.0.0.1",
			Port:     1080,
			Source:   "手动添加",
			Status:   "online",
		})
		// Insert rule after catch-all to confirm normalization moves catch-all back to bottom.
		c.Rules = append(c.Rules, model.RoutingRule{
			ID:        "r1",
			Processes: []string{"curl"},
			Dests:     []string{"*.example.com"},
			Target:    "p1",
			Enabled:   true,
		})
		c.Settings.ThemeMode = "dark"
		c.Settings.LatencyTestTimeoutSec = 12
		return nil
	})
	if err != nil {
		t.Fatalf("Update failed: %v", err)
	}

	s2, err := NewStore(path)
	if err != nil {
		t.Fatalf("reload NewStore failed: %v", err)
	}
	reloaded := s2.Get()
	if len(reloaded.Proxies) != 1 || reloaded.Proxies[0].ID != "p1" {
		t.Fatalf("proxy not persisted: %+v", reloaded.Proxies)
	}
	if reloaded.Settings.ThemeMode != "dark" {
		t.Fatalf("settings not persisted: %+v", reloaded.Settings)
	}
	if reloaded.Settings.LatencyTestTimeoutSec != 12 {
		t.Fatalf("latencyTestTimeoutSec not persisted: %+v", reloaded.Settings)
	}
	if len(reloaded.Rules) != 2 || !model.IsCatchAllRule(reloaded.Rules[1]) {
		t.Fatalf("catch-all rule not kept at bottom: %+v", reloaded.Rules)
	}
}

func TestStoreMigratesLegacyProxyGroupsJSON(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	legacyJSON := `{
		"proxies": [{"id":"p1","name":"P1","protocol":"SOCKS5","host":"1.1.1.1","port":1080,"source":"手动添加","status":"unknown"}],
		"proxyGroups": [{"id":"grp-old","name":"OldChain","mode":"chain","strategy":"round-robin","members":["p1"]}],
		"rules": [{"id":"r1","name":"R1","processes":[],"dests":["*"],"target":"grp-old","enabled":true}]
	}`
	if err := os.WriteFile(path, []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("write legacy json: %v", err)
	}
	s, err := NewStore(path)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	cfg := s.Get()
	if len(cfg.ProxyGraphs) != 1 || cfg.ProxyGraphs[0].ID != "grp-old" || cfg.ProxyGraphs[0].Kind != model.GraphKindChain {
		t.Fatalf("expected migrated chain graph grp-old, got %+v", cfg.ProxyGraphs)
	}
	if len(cfg.ProxyGroups) != 0 {
		t.Fatalf("expected legacy ProxyGroups cleared, got %+v", cfg.ProxyGroups)
	}
}
