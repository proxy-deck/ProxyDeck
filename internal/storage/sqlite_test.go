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
				ProxyID:       "g-1",
			},
			{
				ID:            "sub-2",
				Name:          "Direct Sub",
				URL:           "https://example.com/direct",
				AutoUpdate:    false,
				IntervalHours: 24,
				ProxyID:       "",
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
		ProxyGraphs: []model.ProxyGraph{
			{
				ID:     "g-1",
				Name:   "Auto Pool",
				Kind:   model.GraphKindLoadBalance,
				Remark: "main pool",
				Probe: &model.GraphProbeConfig{
					Method:      "http",
					IntervalSec: 60,
				},
				LoadBalance: &model.LoadBalanceConfig{
					Strategy:         "lowest-latency",
					ProbeIntervalSec: 60,
					ProbeMethod:      "http",
					ToleranceMs:      50,
				},
				Nodes: []model.GraphCanvasNode{
					{ID: "n-1", Kind: model.CanvasNodeKindProxy, TargetID: "p-1", Weight: 2, X: 300, Y: 60},
					{ID: "n-2", Kind: model.CanvasNodeKindProxy, TargetID: "p-2", Weight: 1, Disabled: true, X: 300, Y: 180},
				},
				Edges: []model.GraphEdge{
					{ID: "e-1", Source: model.GraphEntryNodeID, Target: "n-1"},
					{ID: "e-2", Source: "n-1", Target: model.GraphExitNodeID},
					{ID: "e-3", Source: model.GraphEntryNodeID, Target: "n-2"},
					{ID: "e-4", Source: "n-2", Target: model.GraphExitNodeID},
				},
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
	if rejected.GroupTotal != 2 || rejected.Total != 5 || rejected.BlockedCount != 5 || rejected.ProxyCount != 1 || rejected.DirectCount != 0 {
		t.Fatalf("unexpected rejected aggregation result: %+v", rejected)
	}

	if err := db.InsertConnectionLog(model.ConnectionLog{
		ID: "lg-7", Time: "10:00:07", Process: "safari", PID: 300, Domain: "apple.com", Port: 443, Protocol: "TCP", IP: "17.253.144.10", Action: "DIRECT", ReasonType: "RULE", Reason: "命中规则 #8 默认规则",
	}); err != nil {
		t.Fatalf("InsertConnectionLog lg-7: %v", err)
	}

	proxied, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Action: "PROXY", Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs proxied: %v", err)
	}
	if proxied.Total != 1 || proxied.GroupTotal != 1 || proxied.ProxyCount != 1 || proxied.DirectCount != 1 || proxied.BlockedCount != 5 || proxied.Items[0].ID != "lg-6" {
		t.Fatalf("unexpected proxied result: %+v", proxied)
	}

	direct, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Action: "DIRECT", Limit: 100})
	if err != nil {
		t.Fatalf("QueryConnectionLogs direct: %v", err)
	}
	if direct.Total != 1 || direct.GroupTotal != 1 || direct.ProxyCount != 1 || direct.DirectCount != 1 || direct.BlockedCount != 5 || direct.Items[0].ID != "lg-7" {
		t.Fatalf("unexpected direct result: %+v", direct)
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

func TestOpenMigratesLegacyProxyGroupsToGraphs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-groups.db")
	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	// Seed legacy tables directly as an older version would have written them.
	if _, err := db.sqlDB.Exec(`INSERT INTO proxies (id, name, protocol, host, port) VALUES ('p-1', 'P1', 'SOCKS5', '1.1.1.1', 1080), ('p-2', 'P2', 'HTTP', '2.2.2.2', 8080)`); err != nil {
		t.Fatalf("seed proxies: %v", err)
	}
	if _, err := db.sqlDB.Exec(`INSERT INTO proxy_groups (id, name, mode, strategy, remark, probe_interval_sec, probe_method, tolerance_ms, sort_order) VALUES ('grp-1', 'Legacy LB', 'load-balance', 'lowest-latency', 'old', 90, 'tcp', 30, 0)`); err != nil {
		t.Fatalf("seed proxy_groups: %v", err)
	}
	if _, err := db.sqlDB.Exec(`INSERT INTO proxy_group_members (group_id, member_id, sort_order) VALUES ('grp-1', 'p-1', 0), ('grp-1', 'p-2', 1)`); err != nil {
		t.Fatalf("seed proxy_group_members: %v", err)
	}

	cfg, ok, err := db.LoadConfig()
	if err != nil || !ok {
		t.Fatalf("LoadConfig: ok=%v err=%v", ok, err)
	}
	if len(cfg.ProxyGraphs) != 1 {
		t.Fatalf("expected 1 migrated graph, got %d", len(cfg.ProxyGraphs))
	}
	g := cfg.ProxyGraphs[0]
	if g.ID != "grp-1" || g.Name != "Legacy LB" || g.Kind != model.GraphKindLoadBalance {
		t.Fatalf("unexpected migrated graph: %+v", g)
	}
	if len(g.Nodes) != 2 || len(g.Edges) != 4 {
		t.Fatalf("expected 2 nodes and 4 edges, got nodes=%d edges=%d", len(g.Nodes), len(g.Edges))
	}
	if g.LoadBalance == nil || g.LoadBalance.ProbeIntervalSec != 90 || g.LoadBalance.ProbeMethod != "tcp" || g.LoadBalance.ToleranceMs != 30 {
		t.Fatalf("unexpected migrated lb config: %+v", g.LoadBalance)
	}

	// Saving should persist proxy_graphs and clear legacy proxy_groups.
	if err := db.SaveConfig(cfg); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	var legacyCount int
	if err := db.sqlDB.QueryRow(`SELECT COUNT(*) FROM proxy_groups`).Scan(&legacyCount); err != nil || legacyCount != 0 {
		t.Fatalf("expected legacy proxy_groups cleared after save, count=%d err=%v", legacyCount, err)
	}
}

func TestOpenMigratesLegacySubscriptionsWithoutProxyID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy-subs.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("open legacy sqlite: %v", err)
	}
	legacy := []string{
		`CREATE TABLE subscriptions (
			id             TEXT PRIMARY KEY,
			name           TEXT NOT NULL,
			url            TEXT NOT NULL,
			node_count     INTEGER NOT NULL DEFAULT 0,
			used_gb        REAL NOT NULL DEFAULT 0,
			total_gb       REAL NOT NULL DEFAULT 0,
			expire_date    TEXT NOT NULL DEFAULT '',
			last_updated   TEXT NOT NULL DEFAULT '',
			auto_update    INTEGER NOT NULL DEFAULT 0,
			interval_hours INTEGER NOT NULL DEFAULT 24,
			sort_order     INTEGER NOT NULL DEFAULT 0
		)`,
		`INSERT INTO subscriptions (id, name, url, node_count, auto_update, interval_hours, sort_order)
		 VALUES ('sub-old', 'Old Sub', 'https://example.com/sub', 1, 1, 12, 0)`,
	}
	for _, stmt := range legacy {
		if _, err := raw.Exec(stmt); err != nil {
			t.Fatalf("seed legacy subscriptions: %v", err)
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

	if has, err := db.hasColumn("subscriptions", "proxy_id"); err != nil || !has {
		t.Fatalf("expected proxy_id column added on migration, has=%v err=%v", has, err)
	}
	cfg, ok, err := db.LoadConfig()
	if err != nil || !ok || len(cfg.Subscriptions) != 1 {
		t.Fatalf("LoadConfig failed: ok=%v err=%v subs=%+v", ok, err, cfg.Subscriptions)
	}
	if cfg.Subscriptions[0].ID != "sub-old" || cfg.Subscriptions[0].ProxyID != "" {
		t.Fatalf("unexpected migrated subscription: %+v", cfg.Subscriptions[0])
	}
}

func TestSaveAndLoadGraphProbeConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "probe.db")
	db, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	cfg := model.Config{
		ProxyGraphs: []model.ProxyGraph{
			{
				ID:   "ch-1",
				Name: "Chain 1",
				Kind: model.GraphKindChain,
				Probe: &model.GraphProbeConfig{
					Method:      "tcp",
					URL:         "https://example.com:443",
					IntervalSec: 180,
					TimeoutSec:  12,
				},
			},
			{
				ID:   "lb-1",
				Name: "LB 1",
				Kind: model.GraphKindLoadBalance,
				Probe: &model.GraphProbeConfig{
					Method:      "http",
					URL:         "http://cp.cloudflare.com/generate_204",
					IntervalSec: 60,
					TimeoutSec:  8,
				},
			},
		},
	}
	if err := db.SaveConfig(cfg); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	loaded, ok, err := db.LoadConfig()
	if err != nil || !ok || len(loaded.ProxyGraphs) != 2 {
		t.Fatalf("LoadConfig: ok=%v err=%v graphs=%+v", ok, err, loaded.ProxyGraphs)
	}
	ch := loaded.ProxyGraphs[0]
	if ch.Probe == nil || ch.Probe.Method != "tcp" || ch.Probe.URL != "https://example.com:443" || ch.Probe.IntervalSec != 180 || ch.Probe.TimeoutSec != 12 {
		t.Fatalf("unexpected chain probe after reload: %+v", ch.Probe)
	}
	lb := loaded.ProxyGraphs[1]
	if lb.Probe == nil || lb.Probe.IntervalSec != 60 || lb.Probe.TimeoutSec != 8 || lb.LoadBalance == nil || lb.LoadBalance.ProbeIntervalSec != 60 {
		t.Fatalf("unexpected lb probe after reload: probe=%+v lb=%+v", lb.Probe, lb.LoadBalance)
	}
}
