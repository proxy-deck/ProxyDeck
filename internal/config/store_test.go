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
	if len(cfg.Rules) != 2 || cfg.Rules[0].ID != model.DefaultLANRuleID || cfg.Rules[0].Target != "DIRECT" || !model.IsCatchAllRule(cfg.Rules[1]) {
		t.Fatalf("expected default LAN rule followed by catch-all rule, got %+v", cfg.Rules)
	}
	if len(cfg.DNS.DohServers) != len(DefaultDohServers()) || len(cfg.DNS.DohServers) < 100 {
		t.Fatalf("expected %d default DoH servers (>=100), got %d", len(DefaultDohServers()), len(cfg.DNS.DohServers))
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
	if len(reloaded.Rules) != 3 || !model.IsCatchAllRule(reloaded.Rules[2]) {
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

func TestDefaultFlagFontAndNormalization(t *testing.T) {
	wantDefault := "twemoji"
	if runtime.GOOS == "darwin" {
		wantDefault = "system"
	}
	if got := DefaultFlagFont(); got != wantDefault {
		t.Fatalf("DefaultFlagFont() = %q, want %q", got, wantDefault)
	}

	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	s, err := NewStore(path)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	if got := s.Get().Settings.FlagFont; got != wantDefault {
		t.Fatalf("initial FlagFont = %q, want %q", got, wantDefault)
	}

	for _, choice := range []string{"system", "twemoji"} {
		if err := s.Update(func(c *model.Config) error {
			c.Settings.FlagFont = choice
			return nil
		}); err != nil {
			t.Fatalf("Update(%q) failed: %v", choice, err)
		}
		reloaded, err := NewStore(path)
		if err != nil {
			t.Fatalf("reload NewStore(%q) failed: %v", choice, err)
		}
		if got := reloaded.Get().Settings.FlagFont; got != choice {
			t.Fatalf("reloaded FlagFont = %q, want %q", got, choice)
		}
	}

	for _, tc := range []struct {
		name string
		raw  string
	}{
		{name: "empty", raw: `{"settings":{"flagFont":""}}`},
		{name: "invalid", raw: `{"settings":{"flagFont":"unknown-font"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfgPath := filepath.Join(t.TempDir(), "config.json")
			if err := os.WriteFile(cfgPath, []byte(tc.raw), 0o600); err != nil {
				t.Fatalf("write config: %v", err)
			}
			st, err := NewStore(cfgPath)
			if err != nil {
				t.Fatalf("NewStore: %v", err)
			}
			if got := st.Get().Settings.FlagFont; got != wantDefault {
				t.Fatalf("normalized FlagFont = %q, want %q", got, wantDefault)
			}
		})
	}
}

func TestMergeDefaultDohServers(t *testing.T) {
	existing := []model.DohServer{
		{ID: "doh1", Name: "Google DNS", URL: "https://dns.google/dns-query/"},
		{ID: "custom-1", Name: "My DoH", URL: "https://my-doh.example/dns-query"},
	}
	merged := MergeDefaultDohServers(existing)
	if len(merged) != len(DefaultDohServers())+1 {
		t.Fatalf("expected %d merged servers, got %d", len(DefaultDohServers())+1, len(merged))
	}
	if merged[0].ID != "doh1" || merged[1].ID != "custom-1" {
		t.Fatalf("expected existing entries preserved first, got %+v %+v", merged[0], merged[1])
	}
}

func TestStoreSaveFailureDoesNotCorruptMemory(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	s, err := NewStore(path)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	origTheme := s.Get().Settings.ThemeMode

	// Replace config file with a directory to force saveLocked() rename/write failure.
	if err := os.Remove(path); err != nil {
		t.Fatalf("remove config: %v", err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatalf("mkdir blocking config: %v", err)
	}
	err = s.Update(func(c *model.Config) error {
		c.Settings.ThemeMode = "corrupted-theme"
		return nil
	})
	if err == nil {
		t.Fatalf("expected Update to fail when config path is a directory")
	}
	if got := s.Get().Settings.ThemeMode; got != origTheme {
		t.Fatalf("expected in-memory ThemeMode rolled back to %q, got %q", origTheme, got)
	}
}
