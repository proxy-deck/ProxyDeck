package storage

import (
	"fmt"
	"path/filepath"
	"reflect"
	"testing"

	"proxydeck/internal/model"
)

func TestSQLiteNormalizedConfigRoundTrip(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "proxydeck.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	if _, ok, err := db.LoadConfig(); err != nil || ok {
		t.Fatalf("expected absent config, got ok=%v err=%v", ok, err)
	}

	want := model.Config{
		Subscriptions: []model.Subscription{
			{
				ID:            "sub-1",
				Name:          "Primary Sub",
				URL:           "https://example.com/sub",
				NodeCount:     2,
				UsedGB:        12.5,
				TotalGB:       100,
				ExpireDate:    "2027-01-01",
				LastUpdated:   "2026-12-24 12:00:00",
				AutoUpdate:    true,
				IntervalHours: 12,
			},
		},
		Proxies: []model.ProxyNode{
			{
				ID:             "p-1",
				Name:           "HK Trojan",
				Protocol:       "Trojan",
				Host:           "hk.example.com",
				Port:           443,
				Password:       "secret",
				UDP:            true,
				Source:         "Primary Sub",
				SubscriptionID: "sub-1",
				Latency:        45,
				LastTestedAt:   1700000000,
				Status:         "online",
				Extra: &model.ProxyExtra{
					TLS:            true,
					SNI:            "hk.example.com",
					SkipCertVerify: false,
					ALPN:           []string{"h2", "http/1.1"},
				},
			},
			{
				ID:       "p-2",
				Name:     "Local SOCKS5",
				Protocol: "SOCKS5",
				Host:     "127.0.0.1",
				Port:     1080,
				Source:   "手动添加",
				Status:   "unknown",
			},
		},
		ProxyGroups: []model.ProxyGroup{
			{
				ID:               "g-1",
				Name:             "Auto Pool",
				Mode:             "load-balance",
				Strategy:         "lowest-latency",
				Members:          []string{"p-1", "p-2"},
				Remark:           "main pool",
				ProbeIntervalSec: 60,
				ProbeMethod:      "http",
				ToleranceMs:      50,
			},
		},
		Rules: []model.RoutingRule{
			{
				ID:        "r-1",
				Name:      "Work",
				Processes: []string{"curl", "git"},
				Dests:     []string{"*.example.com", "10.0.0.0/8"},
				Target:    "g-1",
				Enabled:   true,
				Hits:      42,
				Note:      "route work traffic",
			},
			{
				ID:        "rule-catchall",
				Name:      model.DefaultRuleName,
				Processes: []string{},
				Dests:     []string{"*"},
				Target:    "DIRECT",
				Enabled:   true,
			},
		},
		DNS: model.DNSConfig{
			Mode:           "fake-ip",
			FakeIPCidr:     "198.18.0.1/16",
			FakeIPPoolSize: 65535,
			DohProxyID:     "DIRECT",
			SelectedDohID:  "doh1",
			DohServers: []model.DohServer{
				{ID: "doh1", Name: "Cloudflare", URL: "https://cloudflare-dns.com/dns-query"},
			},
			CacheDefaultTTL: 300,
			CacheMinTTL:     60,
			CacheMaxTTL:     3600,
		},
		StaticDNS: []model.StaticDNSRule{
			{ID: "sd-1", Domain: "dev.local", IP: "127.0.0.1", Enabled: true, Remark: "local dev"},
		},
		ExcludedDomains: []string{"*.lan", "localhost"},
		Settings: model.AppSettings{
			ThemeMode:       "dark",
			PrimaryColor:    "#1677ff",
			WindowPlatform:  "mac",
			AutoStart:       true,
			AutoStartTun:    false,
			StartMinimized:  true,
			CloseAction:     "tray",
			TunName:         "utun",
			TunMTU:          9000,
			LogRetention:    10000,
			LatencyTestURL:        "http://cp.cloudflare.com/generate_204",
			LatencyTestURLs:       []string{"http://cp.cloudflare.com/generate_204", "http://www.gstatic.com/generate_204"},
			LatencyTestTimeoutSec: 8,
		},
	}

	if err := db.SaveConfig(want); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}

	got, ok, err := db.LoadConfig()
	if err != nil || !ok {
		t.Fatalf("LoadConfig failed: ok=%v err=%v", ok, err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("round-trip mismatch:\ngot:  %+v\nwant: %+v", got, want)
	}
}

func TestSQLiteForeignKeyAndLogPruning(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "proxydeck.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	// Verify foreign key cascade / set null works directly in SQLite.
	err = db.SaveConfig(model.Config{
		Subscriptions: []model.Subscription{{ID: "sub-1", Name: "Sub", URL: "https://example.com"}},
		Proxies:       []model.ProxyNode{{ID: "p-1", Name: "P1", Protocol: "SOCKS5", Host: "1.2.3.4", Port: 1080, SubscriptionID: "sub-1"}},
		ProxyGroups:   []model.ProxyGroup{{ID: "g-1", Name: "G1", Mode: "load-balance", Strategy: "round-robin", Members: []string{"p-1"}}},
		Rules:         []model.RoutingRule{{ID: "r-1", Name: "R1", Processes: []string{"curl"}, Dests: []string{"*"}, Target: "g-1", Enabled: true}},
	})
	if err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}

	if _, err := db.sqlDB.Exec(`DELETE FROM subscriptions WHERE id = 'sub-1'`); err != nil {
		t.Fatalf("delete subscription: %v", err)
	}
	if _, err := db.sqlDB.Exec(`DELETE FROM proxy_groups WHERE id = 'g-1'`); err != nil {
		t.Fatalf("delete group: %v", err)
	}
	if _, err := db.sqlDB.Exec(`DELETE FROM routing_rules WHERE id = 'r-1'`); err != nil {
		t.Fatalf("delete rule: %v", err)
	}

	var subID any
	if err := db.sqlDB.QueryRow(`SELECT subscription_id FROM proxies WHERE id = 'p-1'`).Scan(&subID); err != nil {
		t.Fatalf("query proxy subscription_id: %v", err)
	}
	if subID != nil {
		t.Fatalf("expected subscription_id SET NULL, got %v", subID)
	}
	var count int
	if err := db.sqlDB.QueryRow(`SELECT COUNT(*) FROM proxy_group_members`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expected cascaded delete on proxy_group_members, got count=%d err=%v", count, err)
	}
	if err := db.sqlDB.QueryRow(`SELECT COUNT(*) FROM routing_rule_matchers`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("expected cascaded delete on routing_rule_matchers, got count=%d err=%v", count, err)
	}

	// Test retention cap pruning.
	db.SetMaxLogs(5)
	for i := 1; i <= 8; i++ {
		err := db.InsertConnectionLog(model.ConnectionLog{
			ID:      fmt.Sprintf("lg-%d", i),
			Process: fmt.Sprintf("proc-%d", i),
			Domain:  fmt.Sprintf("example-%d.com", i),
			Action:  map[bool]string{true: "REJECT", false: "PROXY"}[i%2 == 0],
			Reason:  "rule",
		})
		if err != nil {
			t.Fatalf("InsertConnectionLog %d: %v", i, err)
		}
	}
	page, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs: %v", err)
	}
	if page.AllTotal != 5 || len(page.Items) != 5 {
		t.Fatalf("expected 5 retained rows, got allTotal=%d len=%d", page.AllTotal, len(page.Items))
	}
	if page.Items[0].ID != "lg-8" || page.Items[4].ID != "lg-4" {
		t.Fatalf("unexpected ordering/pruning: first=%s last=%s", page.Items[0].ID, page.Items[4].ID)
	}

	filtered, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Search: "example-4", Action: "REJECT", Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs filtered: %v", err)
	}
	if filtered.Total != 1 || filtered.Items[0].ID != "lg-4" {
		t.Fatalf("unexpected filtered result: %+v", filtered)
	}

	for i := 1; i <= 7; i++ {
		err := db.InsertDNSLog(model.DNSLogEntry{
			ID:      fmt.Sprintf("dl-%d", i),
			Process: "chrome",
			Domain:  fmt.Sprintf("dns-%d.test", i),
			Mode:    "FAKE-IP",
			ReplyIP: "198.18.0.1",
		})
		if err != nil {
			t.Fatalf("InsertDNSLog %d: %v", i, err)
		}
	}
	dnsPage, err := db.QueryDNSLogs(model.DNSLogQuery{Search: "dns-3", Limit: 100})
	if err != nil {
		t.Fatalf("QueryDNSLogs: %v", err)
	}
	if dnsPage.AllTotal != 5 || dnsPage.Total != 1 || dnsPage.Items[0].ID != "dl-3" {
		t.Fatalf("unexpected dns query result: %+v", dnsPage)
	}
}
