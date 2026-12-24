package storage

import (
	"database/sql"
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

func TestQueryConnectionLogsAggregatesByProcessAndRule(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "aggregate.db")
	db, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	seed := []model.ConnectionLog{
		{ID: "lg-1", Time: "10:00:01", Process: "claude.exe", PID: 100, Domain: "api.anthropic.com", Port: 443, Protocol: "TCP", IP: "198.18.0.128", Action: "REJECT", ReasonType: "RULE", Reason: "命中规则 #5 Claude"},
		{ID: "lg-2", Time: "10:00:02", Process: "claude.exe", PID: 101, Domain: "api.anthropic.com", Port: 443, Protocol: "TCP", IP: "198.18.0.128", Action: "REJECT", ReasonType: "RULE", Reason: "命中规则 #5 Claude"},
		{ID: "lg-3", Time: "10:00:03", Process: "claude.exe", PID: 101, Domain: "api.anthropic.com", Port: 443, Protocol: "TCP", IP: "198.18.0.128", Action: "REJECT", ReasonType: "RULE", Reason: "命中规则 #5 Claude"},
		{ID: "lg-4", Time: "10:00:04", Process: "claude.exe", PID: 100, Domain: "downloads.claude.ai", Port: 443, Protocol: "TCP", IP: "198.18.0.122", Action: "REJECT", ReasonType: "RULE", Reason: "命中规则 #5 Claude"},
		{ID: "lg-5", Time: "10:00:05", Process: "chrome.exe", PID: 200, Domain: "api.anthropic.com", Port: 443, Protocol: "TCP", IP: "198.18.0.128", Action: "REJECT", ReasonType: "RULE", Reason: "命中规则 #5 Claude"},
		{ID: "lg-6", Time: "10:00:06", Process: "claude.exe", PID: 100, Domain: "api.anthropic.com", Port: 8443, Protocol: "TCP", IP: "198.18.0.128", Action: "PROXY", ReasonType: "RULE", Reason: "命中规则 #6 默认"},
	}
	for _, entry := range seed {
		if err := db.InsertConnectionLog(entry); err != nil {
			t.Fatalf("InsertConnectionLog %s: %v", entry.ID, err)
		}
	}

	page, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs: %v", err)
	}
	if page.Total != 6 || page.AllTotal != 6 || page.GroupTotal != 3 || len(page.Items) != 3 {
		t.Fatalf("unexpected aggregation totals: %+v", page)
	}
	if page.Items[0].ID != "lg-6" || page.Items[1].ID != "lg-5" {
		t.Fatalf("unexpected first rows order: %s, %s", page.Items[0].ID, page.Items[1].ID)
	}
	group := page.Items[2]
	if group.ID != "lg-4" || group.Count != 4 || group.Time != "10:00:04" || group.FirstTime != "10:00:01" || group.PID != 100 {
		t.Fatalf("unexpected aggregated group row: %+v", group)
	}
	if len(group.Destinations) != 2 {
		t.Fatalf("expected 2 destinations in group, got %+v", group.Destinations)
	}
	top := group.Destinations[0]
	if top.Domain != "api.anthropic.com" || top.Port != 443 || top.Count != 3 || top.Time != "10:00:03" || top.FirstTime != "10:00:01" || top.Action != "REJECT" {
		t.Fatalf("unexpected top destination: %+v", top)
	}
	second := group.Destinations[1]
	if second.Domain != "downloads.claude.ai" || second.Port != 443 || second.Count != 1 || second.FirstTime != "10:00:04" {
		t.Fatalf("unexpected second destination: %+v", second)
	}
	for i := 0; i < 2; i++ {
		if page.Items[i].Count != 1 || page.Items[i].FirstTime != page.Items[i].Time {
			t.Fatalf("expected single-event group to keep count 1: %+v", page.Items[i])
		}
	}

	limited, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Limit: 2})
	if err != nil {
		t.Fatalf("QueryConnectionLogs limited: %v", err)
	}
	if limited.GroupTotal != 3 || limited.Total != 6 || len(limited.Items) != 2 {
		t.Fatalf("unexpected limited aggregation result: %+v", limited)
	}

	rejected, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Action: "REJECT", Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs rejected: %v", err)
	}
	if rejected.GroupTotal != 2 || rejected.Total != 5 {
		t.Fatalf("unexpected rejected aggregation result: %+v", rejected)
	}
}

func TestOpenMigratesLegacyDNSLogsSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy sqlite: %v", err)
	}
	legacy := []string{
		`CREATE TABLE dns_logs (
			seq        INTEGER PRIMARY KEY AUTOINCREMENT,
			id         TEXT NOT NULL,
			time       TEXT NOT NULL,
			process    TEXT NOT NULL,
			pid        INTEGER NOT NULL,
			domain     TEXT NOT NULL,
			qtype      TEXT NOT NULL,
			mode       TEXT NOT NULL,
			reply_ip   TEXT NOT NULL,
			detail     TEXT NOT NULL,
			latency_ms INTEGER NOT NULL,
			created_at INTEGER NOT NULL
		)`,
		`CREATE INDEX idx_dns_logs_process ON dns_logs(process)`,
		`INSERT INTO dns_logs (id, time, process, pid, domain, qtype, mode, reply_ip, detail, latency_ms, created_at)
		 VALUES ('dl-old', '10:00:00', 'chrome.exe', 42, 'legacy.test', 'A', 'FAKE-IP', '198.18.0.1', 'old', 3, 1)`,
	}
	for _, stmt := range legacy {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatalf("seed legacy schema: %v", err)
		}
	}
	if err := raw.Close(); err != nil {
		t.Fatalf("close legacy sqlite: %v", err)
	}

	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open legacy db: %v", err)
	}
	defer func() { _ = db.Close() }()

	page, err := db.QueryDNSLogs(model.DNSLogQuery{Search: "legacy.test", Limit: 100})
	if err != nil {
		t.Fatalf("QueryDNSLogs after migration: %v", err)
	}
	if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != "dl-old" {
		t.Fatalf("unexpected migrated dns logs: %+v", page)
	}
	if err := db.InsertDNSLog(model.DNSLogEntry{ID: "dl-new", Time: "10:00:01", Domain: "new.test", QType: "A", Mode: "FAKE-IP", ReplyIP: "198.18.0.2"}); err != nil {
		t.Fatalf("InsertDNSLog after migration: %v", err)
	}
	if has, err := db.hasColumn("dns_logs", "process"); err != nil || has {
		t.Fatalf("legacy process column should be dropped, has=%v err=%v", has, err)
	}
	if has, err := db.hasColumn("dns_logs", "pid"); err != nil || has {
		t.Fatalf("legacy pid column should be dropped, has=%v err=%v", has, err)
	}
}
