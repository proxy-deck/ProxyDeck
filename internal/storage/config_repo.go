package storage

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"proxydeck/internal/model"
)

const (
	settingThemeMode             = "theme_mode"
	settingPrimaryColor          = "primary_color"
	settingWindowPlatform        = "window_platform"
	settingFlagFont              = "flag_font"
	settingAutoStart             = "auto_start"
	settingAutoStartTun          = "auto_start_tun"
	settingStartMinimized        = "start_minimized"
	settingShowTaskbarSpeed      = "show_taskbar_speed"
	settingCloseAction           = "close_action"
	settingTunName               = "tun_name"
	settingTunMTU                = "tun_mtu"
	settingLogRetention          = "log_retention"
	settingLatencyTestURL        = "latency_test_url"
	settingLatencyTestURLs       = "latency_test_urls"
	settingLatencyTestTimeoutSec = "latency_test_timeout_sec"

	settingDNSMode            = "dns.mode"
	settingDNSFakeIPCidr      = "dns.fake_ip_cidr"
	settingDNSFakeIPPoolSize  = "dns.fake_ip_pool_size"
	settingDNSDohProxyID      = "dns.doh_proxy_id"
	settingDNSSelectedDohID   = "dns.selected_doh_id"
	settingDNSCacheDefaultTTL = "dns.cache_default_ttl"
	settingDNSCacheMinTTL     = "dns.cache_min_ttl"
	settingDNSCacheMaxTTL     = "dns.cache_max_ttl"
)

// LoadConfig loads the persisted configuration from normalized SQLite tables.
// Returns (cfg, true, nil) when any config data exists, or (zero, false, nil) when empty.
func (d *DB) LoadConfig() (model.Config, bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	exists, err := d.hasConfigDataLocked()
	if err != nil {
		return model.Config{}, false, fmt.Errorf("check sqlite config: %w", err)
	}
	if !exists {
		return model.Config{}, false, nil
	}

	var cfg model.Config

	if cfg.Subscriptions, err = d.loadSubscriptionsLocked(); err != nil {
		return model.Config{}, false, err
	}
	if cfg.Proxies, err = d.loadProxiesLocked(); err != nil {
		return model.Config{}, false, err
	}
	if cfg.ProxyGraphs, err = d.loadProxyGraphsLocked(); err != nil {
		return model.Config{}, false, err
	}
	if len(cfg.ProxyGraphs) == 0 {
		legacyGroups, lgErr := d.loadProxyGroupsLocked()
		if lgErr != nil {
			return model.Config{}, false, lgErr
		}
		if len(legacyGroups) > 0 {
			cfg.ProxyGraphs = model.MigrateLegacyProxyGroups(legacyGroups)
		}
	}
	if cfg.Rules, err = d.loadRoutingRulesLocked(); err != nil {
		return model.Config{}, false, err
	}
	if cfg.DNS.DohServers, err = d.loadDohServersLocked(); err != nil {
		return model.Config{}, false, err
	}
	if cfg.StaticDNS, err = d.loadStaticDNSRulesLocked(); err != nil {
		return model.Config{}, false, err
	}
	if cfg.ExcludedDomains, err = d.loadExcludedDomainsLocked(); err != nil {
		return model.Config{}, false, err
	}
	if err = d.loadSettingsLocked(&cfg); err != nil {
		return model.Config{}, false, err
	}

	return cfg, true, nil
}

// SaveConfig persists the full configuration atomically into normalized SQLite tables.
func (d *DB) SaveConfig(cfg model.Config) error {
	d.mu.Lock()
	defer d.mu.Unlock()

	tx, err := d.sqlDB.Begin()
	if err != nil {
		return fmt.Errorf("begin save config tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := saveConfigTx(tx, cfg); err != nil {
		return fmt.Errorf("save config to sqlite: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit save config tx: %w", err)
	}
	return nil
}

func saveConfigTx(tx *sql.Tx, cfg model.Config) error {
	// Delete child tables before parent tables (also safe with ON DELETE CASCADE).
	deleteOrder := []string{
		`DELETE FROM routing_rule_matchers`,
		`DELETE FROM routing_rules`,
		`DELETE FROM proxy_graphs`,
		`DELETE FROM proxy_group_members`,
		`DELETE FROM proxy_groups`,
		`DELETE FROM proxies`,
		`DELETE FROM subscriptions`,
		`DELETE FROM doh_servers`,
		`DELETE FROM static_dns_rules`,
		`DELETE FROM excluded_domains`,
		`DELETE FROM settings`,
	}
	for _, stmt := range deleteOrder {
		if _, err := tx.Exec(stmt); err != nil {
			return err
		}
	}

	// Track valid subscription IDs so proxies with stale subscription_id become NULL
	// instead of failing foreign key validation.
	validSubs := make(map[string]struct{}, len(cfg.Subscriptions))
	for i, sub := range cfg.Subscriptions {
		policyJSON := ""
		if len(sub.ProxyGroups) > 0 || len(sub.Rules) > 0 || len(sub.RuleProviders) > 0 || len(sub.SubRules) > 0 {
			pol := subscriptionPolicyBlob{
				ProxyGroups:   sub.ProxyGroups,
				Rules:         sub.Rules,
				RuleProviders: sub.RuleProviders,
				SubRules:      sub.SubRules,
			}
			data, err := json.Marshal(pol)
			if err != nil {
				return fmt.Errorf("marshal subscription policy %s: %w", sub.ID, err)
			}
			policyJSON = string(data)
		}
		if _, err := tx.Exec(
			`INSERT INTO subscriptions (id, name, url, node_count, used_gb, total_gb, expire_date, last_updated, auto_update, interval_hours, proxy_id, policy_json, sort_order)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			sub.ID, sub.Name, sub.URL, sub.NodeCount, sub.UsedGB, sub.TotalGB,
			sub.ExpireDate, sub.LastUpdated, boolToInt(sub.AutoUpdate), sub.IntervalHours, sub.ProxyID, policyJSON, i,
		); err != nil {
			return fmt.Errorf("insert subscription %s: %w", sub.ID, err)
		}
		validSubs[sub.ID] = struct{}{}
	}

	for i, p := range cfg.Proxies {
		var subID any
		if p.SubscriptionID != "" {
			if _, ok := validSubs[p.SubscriptionID]; ok {
				subID = p.SubscriptionID
			}
		}
		extraJSON := ""
		if p.Extra != nil {
			data, err := json.Marshal(p.Extra)
			if err != nil {
				return fmt.Errorf("marshal proxy extra %s: %w", p.ID, err)
			}
			extraJSON = string(data)
		}
		if _, err := tx.Exec(
			`INSERT INTO proxies (
				id, name, protocol, host, port, username, password, auth_type, private_key_path,
				udp, source, subscription_id, latency, last_tested_at, last_error, status, remark, raw, extra_json, sort_order
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			p.ID, p.Name, p.Protocol, p.Host, p.Port, p.Username, p.Password, p.AuthType, p.PrivateKeyPath,
			boolToInt(p.UDP), p.Source, subID, p.Latency, p.LastTestedAt, p.LastError, p.Status, p.Remark, p.Raw, extraJSON, i,
		); err != nil {
			return fmt.Errorf("insert proxy %s: %w", p.ID, err)
		}
	}

	for i, g := range cfg.ProxyGraphs {
		ng := model.NormalizeProxyGraph(g)
		blob := proxyGraphRootBlob{
			Probe:       ng.Probe,
			LoadBalance: ng.LoadBalance,
			Nodes:       ng.Nodes,
			Edges:       ng.Edges,
		}
		data, err := json.Marshal(blob)
		if err != nil {
			return fmt.Errorf("marshal proxy graph %s: %w", ng.ID, err)
		}
		if _, err := tx.Exec(
			`INSERT INTO proxy_graphs (id, name, kind, remark, source, subscription_id, root_json, sort_order)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			ng.ID, ng.Name, ng.Kind, ng.Remark, ng.Source, ng.SubscriptionID, string(data), i,
		); err != nil {
			return fmt.Errorf("insert proxy graph %s: %w", ng.ID, err)
		}
	}

	for i, r := range cfg.Rules {
		if _, err := tx.Exec(
			`INSERT INTO routing_rules (id, name, target, enabled, hits, note, subscription_id, sub_mode, override_target, fallback_target, priority)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.ID, r.Name, r.Target, boolToInt(r.Enabled), r.Hits, r.Note,
			r.SubscriptionID, r.SubMode, r.OverrideTarget, r.FallbackTarget, i,
		); err != nil {
			return fmt.Errorf("insert routing rule %s: %w", r.ID, err)
		}
		for j, proc := range r.Processes {
			if _, err := tx.Exec(
				`INSERT INTO routing_rule_matchers (rule_id, kind, value, sort_order) VALUES (?, 'process', ?, ?)`,
				r.ID, proc, j,
			); err != nil {
				return fmt.Errorf("insert rule process matcher %s[%d]: %w", r.ID, j, err)
			}
		}
		for j, dest := range r.Dests {
			if _, err := tx.Exec(
				`INSERT INTO routing_rule_matchers (rule_id, kind, value, sort_order) VALUES (?, 'dest', ?, ?)`,
				r.ID, dest, j,
			); err != nil {
				return fmt.Errorf("insert rule dest matcher %s[%d]: %w", r.ID, j, err)
			}
		}
	}

	for i, s := range cfg.DNS.DohServers {
		if _, err := tx.Exec(
			`INSERT INTO doh_servers (id, name, url, sort_order) VALUES (?, ?, ?, ?)`,
			s.ID, s.Name, s.URL, i,
		); err != nil {
			return fmt.Errorf("insert doh server %s: %w", s.ID, err)
		}
	}

	for i, r := range cfg.StaticDNS {
		if _, err := tx.Exec(
			`INSERT INTO static_dns_rules (id, domain, ip, enabled, remark, sort_order) VALUES (?, ?, ?, ?, ?, ?)`,
			r.ID, r.Domain, r.IP, boolToInt(r.Enabled), r.Remark, i,
		); err != nil {
			return fmt.Errorf("insert static dns rule %s: %w", r.ID, err)
		}
	}

	seenExcluded := make(map[string]struct{}, len(cfg.ExcludedDomains))
	order := 0
	for _, domain := range cfg.ExcludedDomains {
		if _, dup := seenExcluded[domain]; dup {
			continue
		}
		seenExcluded[domain] = struct{}{}
		if _, err := tx.Exec(
			`INSERT INTO excluded_domains (domain, sort_order) VALUES (?, ?)`,
			domain, order,
		); err != nil {
			return fmt.Errorf("insert excluded domain %s: %w", domain, err)
		}
		order++
	}

	if err := saveSettingsTx(tx, cfg); err != nil {
		return err
	}
	return nil
}

func saveSettingsTx(tx *sql.Tx, cfg model.Config) error {
	now := time.Now().Unix()
	latencyURLsJSON := "[]"
	if len(cfg.Settings.LatencyTestURLs) > 0 {
		data, err := json.Marshal(cfg.Settings.LatencyTestURLs)
		if err != nil {
			return fmt.Errorf("marshal latency_test_urls: %w", err)
		}
		latencyURLsJSON = string(data)
	}

	pairs := [][2]string{
		{settingThemeMode, cfg.Settings.ThemeMode},
		{settingPrimaryColor, cfg.Settings.PrimaryColor},
		{settingWindowPlatform, cfg.Settings.WindowPlatform},
		{settingFlagFont, cfg.Settings.FlagFont},
		{settingAutoStart, strconv.FormatBool(cfg.Settings.AutoStart)},
		{settingAutoStartTun, strconv.FormatBool(cfg.Settings.AutoStartTun)},
		{settingStartMinimized, strconv.FormatBool(cfg.Settings.StartMinimized)},
		{settingShowTaskbarSpeed, strconv.FormatBool(cfg.Settings.ShowTaskbarSpeed)},
		{settingCloseAction, cfg.Settings.CloseAction},
		{settingTunName, cfg.Settings.TunName},
		{settingTunMTU, strconv.Itoa(cfg.Settings.TunMTU)},
		{settingLogRetention, strconv.Itoa(cfg.Settings.LogRetention)},
		{settingLatencyTestURL, cfg.Settings.LatencyTestURL},
		{settingLatencyTestURLs, latencyURLsJSON},
		{settingLatencyTestTimeoutSec, strconv.Itoa(cfg.Settings.LatencyTestTimeoutSec)},

		{settingDNSMode, cfg.DNS.Mode},
		{settingDNSFakeIPCidr, cfg.DNS.FakeIPCidr},
		{settingDNSFakeIPPoolSize, strconv.Itoa(cfg.DNS.FakeIPPoolSize)},
		{settingDNSDohProxyID, cfg.DNS.DohProxyID},
		{settingDNSSelectedDohID, cfg.DNS.SelectedDohID},
		{settingDNSCacheDefaultTTL, strconv.Itoa(cfg.DNS.CacheDefaultTTL)},
		{settingDNSCacheMinTTL, strconv.Itoa(cfg.DNS.CacheMinTTL)},
		{settingDNSCacheMaxTTL, strconv.Itoa(cfg.DNS.CacheMaxTTL)},
	}

	for _, kv := range pairs {
		if _, err := tx.Exec(
			`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)`,
			kv[0], kv[1], now,
		); err != nil {
			return fmt.Errorf("insert setting %s: %w", kv[0], err)
		}
	}
	return nil
}

func (d *DB) hasConfigDataLocked() (bool, error) {
	tables := []string{
		"settings",
		"subscriptions",
		"proxies",
		"proxy_graphs",
		"proxy_groups",
		"routing_rules",
		"doh_servers",
		"static_dns_rules",
		"excluded_domains",
	}
	for _, tbl := range tables {
		var count int
		if err := d.sqlDB.QueryRow(`SELECT COUNT(*) FROM ` + tbl).Scan(&count); err != nil {
			return false, err
		}
		if count > 0 {
			return true, nil
		}
	}
	return false, nil
}

type subscriptionPolicyBlob struct {
	ProxyGroups   []model.SubscriptionProxyGroup            `json:"proxyGroups,omitempty"`
	Rules         []string                                  `json:"rules,omitempty"`
	RuleProviders map[string]model.SubscriptionRuleProvider `json:"ruleProviders,omitempty"`
	SubRules      map[string][]string                       `json:"subRules,omitempty"`
}

func (d *DB) loadSubscriptionsLocked() ([]model.Subscription, error) {
	rows, err := d.sqlDB.Query(
		`SELECT id, name, url, node_count, used_gb, total_gb, expire_date, last_updated, auto_update, interval_hours, proxy_id, policy_json
		 FROM subscriptions ORDER BY sort_order ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load subscriptions: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.Subscription, 0)
	for rows.Next() {
		var s model.Subscription
		var autoUpdate int
		var policyJSON string
		if err := rows.Scan(&s.ID, &s.Name, &s.URL, &s.NodeCount, &s.UsedGB, &s.TotalGB, &s.ExpireDate, &s.LastUpdated, &autoUpdate, &s.IntervalHours, &s.ProxyID, &policyJSON); err != nil {
			return nil, fmt.Errorf("scan subscription: %w", err)
		}
		s.AutoUpdate = autoUpdate != 0
		if policyJSON != "" {
			var pol subscriptionPolicyBlob
			if err := json.Unmarshal([]byte(policyJSON), &pol); err != nil {
				return nil, fmt.Errorf("unmarshal subscription policy %s: %w", s.ID, err)
			}
			s.ProxyGroups = pol.ProxyGroups
			s.Rules = pol.Rules
			s.RuleProviders = pol.RuleProviders
			s.SubRules = pol.SubRules
		}
		items = append(items, s)
	}
	return items, rows.Err()
}

func (d *DB) loadProxiesLocked() ([]model.ProxyNode, error) {
	rows, err := d.sqlDB.Query(
		`SELECT id, name, protocol, host, port, username, password, auth_type, private_key_path,
		        udp, source, COALESCE(subscription_id, ''), latency, last_tested_at, last_error, status, remark, raw, extra_json
		 FROM proxies ORDER BY sort_order ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load proxies: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.ProxyNode, 0)
	for rows.Next() {
		var p model.ProxyNode
		var udp int
		var extraJSON string
		if err := rows.Scan(
			&p.ID, &p.Name, &p.Protocol, &p.Host, &p.Port, &p.Username, &p.Password, &p.AuthType, &p.PrivateKeyPath,
			&udp, &p.Source, &p.SubscriptionID, &p.Latency, &p.LastTestedAt, &p.LastError, &p.Status, &p.Remark, &p.Raw, &extraJSON,
		); err != nil {
			return nil, fmt.Errorf("scan proxy: %w", err)
		}
		p.UDP = udp != 0
		if extraJSON != "" {
			var extra model.ProxyExtra
			if err := json.Unmarshal([]byte(extraJSON), &extra); err != nil {
				return nil, fmt.Errorf("unmarshal proxy extra %s: %w", p.ID, err)
			}
			p.Extra = &extra
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

type proxyGraphRootBlob struct {
	Probe       *model.GraphProbeConfig  `json:"probe,omitempty"`
	LoadBalance *model.LoadBalanceConfig `json:"loadBalance,omitempty"`
	Nodes       []model.GraphCanvasNode  `json:"nodes"`
	Edges       []model.GraphEdge        `json:"edges"`
}

func (d *DB) loadProxyGraphsLocked() ([]model.ProxyGraph, error) {
	rows, err := d.sqlDB.Query(
		`SELECT id, name, kind, remark, source, subscription_id, root_json
		 FROM proxy_graphs ORDER BY sort_order ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load proxy graphs: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.ProxyGraph, 0)
	for rows.Next() {
		var g model.ProxyGraph
		var rootJSON string
		if err := rows.Scan(&g.ID, &g.Name, &g.Kind, &g.Remark, &g.Source, &g.SubscriptionID, &rootJSON); err != nil {
			return nil, fmt.Errorf("scan proxy graph: %w", err)
		}
		if rootJSON != "" {
			var blob proxyGraphRootBlob
			if err := json.Unmarshal([]byte(rootJSON), &blob); err != nil {
				return nil, fmt.Errorf("unmarshal proxy graph %s: %w", g.ID, err)
			}
			g.Probe = blob.Probe
			g.LoadBalance = blob.LoadBalance
			g.Nodes = blob.Nodes
			g.Edges = blob.Edges
		}
		items = append(items, model.NormalizeProxyGraph(g))
	}
	return items, rows.Err()
}

func (d *DB) loadProxyGroupsLocked() ([]model.ProxyGroup, error) {
	rows, err := d.sqlDB.Query(
		`SELECT id, name, mode, strategy, remark, probe_interval_sec, probe_method, probe_url, tolerance_ms
		 FROM proxy_groups ORDER BY sort_order ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load proxy groups: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.ProxyGroup, 0)
	indexByID := make(map[string]int)
	for rows.Next() {
		var g model.ProxyGroup
		if err := rows.Scan(&g.ID, &g.Name, &g.Mode, &g.Strategy, &g.Remark, &g.ProbeIntervalSec, &g.ProbeMethod, &g.ProbeURL, &g.ToleranceMs); err != nil {
			return nil, fmt.Errorf("scan proxy group: %w", err)
		}
		g.Members = []string{}
		indexByID[g.ID] = len(items)
		items = append(items, g)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	mRows, err := d.sqlDB.Query(`SELECT group_id, member_id FROM proxy_group_members ORDER BY group_id ASC, sort_order ASC`)
	if err != nil {
		return nil, fmt.Errorf("load proxy group members: %w", err)
	}
	defer func() { _ = mRows.Close() }()

	for mRows.Next() {
		var groupID, memberID string
		if err := mRows.Scan(&groupID, &memberID); err != nil {
			return nil, fmt.Errorf("scan proxy group member: %w", err)
		}
		if idx, ok := indexByID[groupID]; ok {
			items[idx].Members = append(items[idx].Members, memberID)
		}
	}
	return items, mRows.Err()
}

func (d *DB) loadRoutingRulesLocked() ([]model.RoutingRule, error) {
	rows, err := d.sqlDB.Query(
		`SELECT id, name, target, enabled, hits, note, subscription_id, sub_mode, override_target, fallback_target
		 FROM routing_rules ORDER BY priority ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("load routing rules: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.RoutingRule, 0)
	indexByID := make(map[string]int)
	for rows.Next() {
		var r model.RoutingRule
		var enabled int
		if err := rows.Scan(&r.ID, &r.Name, &r.Target, &enabled, &r.Hits, &r.Note, &r.SubscriptionID, &r.SubMode, &r.OverrideTarget, &r.FallbackTarget); err != nil {
			return nil, fmt.Errorf("scan routing rule: %w", err)
		}
		r.Enabled = enabled != 0
		r.Processes = []string{}
		r.Dests = []string{}
		indexByID[r.ID] = len(items)
		items = append(items, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	mRows, err := d.sqlDB.Query(`SELECT rule_id, kind, value FROM routing_rule_matchers ORDER BY rule_id ASC, kind ASC, sort_order ASC`)
	if err != nil {
		return nil, fmt.Errorf("load routing rule matchers: %w", err)
	}
	defer func() { _ = mRows.Close() }()

	for mRows.Next() {
		var ruleID, kind, val string
		if err := mRows.Scan(&ruleID, &kind, &val); err != nil {
			return nil, fmt.Errorf("scan routing rule matcher: %w", err)
		}
		idx, ok := indexByID[ruleID]
		if !ok {
			continue
		}
		if kind == "process" {
			items[idx].Processes = append(items[idx].Processes, val)
		} else if kind == "dest" {
			items[idx].Dests = append(items[idx].Dests, val)
		}
	}
	return items, mRows.Err()
}

func (d *DB) loadDohServersLocked() ([]model.DohServer, error) {
	rows, err := d.sqlDB.Query(`SELECT id, name, url FROM doh_servers ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("load doh servers: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.DohServer, 0)
	for rows.Next() {
		var s model.DohServer
		if err := rows.Scan(&s.ID, &s.Name, &s.URL); err != nil {
			return nil, fmt.Errorf("scan doh server: %w", err)
		}
		items = append(items, s)
	}
	return items, rows.Err()
}

func (d *DB) loadStaticDNSRulesLocked() ([]model.StaticDNSRule, error) {
	rows, err := d.sqlDB.Query(`SELECT id, domain, ip, enabled, remark FROM static_dns_rules ORDER BY sort_order ASC, id ASC`)
	if err != nil {
		return nil, fmt.Errorf("load static dns rules: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.StaticDNSRule, 0)
	for rows.Next() {
		var r model.StaticDNSRule
		var enabled int
		if err := rows.Scan(&r.ID, &r.Domain, &r.IP, &enabled, &r.Remark); err != nil {
			return nil, fmt.Errorf("scan static dns rule: %w", err)
		}
		r.Enabled = enabled != 0
		items = append(items, r)
	}
	return items, rows.Err()
}

func (d *DB) loadExcludedDomainsLocked() ([]string, error) {
	rows, err := d.sqlDB.Query(`SELECT domain FROM excluded_domains ORDER BY sort_order ASC, domain ASC`)
	if err != nil {
		return nil, fmt.Errorf("load excluded domains: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]string, 0)
	for rows.Next() {
		var domain string
		if err := rows.Scan(&domain); err != nil {
			return nil, fmt.Errorf("scan excluded domain: %w", err)
		}
		items = append(items, domain)
	}
	return items, rows.Err()
}

func (d *DB) loadSettingsLocked(cfg *model.Config) error {
	rows, err := d.sqlDB.Query(`SELECT key, value FROM settings`)
	if err != nil {
		return fmt.Errorf("load settings: %w", err)
	}
	defer func() { _ = rows.Close() }()

	kv := make(map[string]string)
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return fmt.Errorf("scan setting: %w", err)
		}
		kv[k] = v
	}
	if err := rows.Err(); err != nil {
		return err
	}

	cfg.Settings.ThemeMode = kv[settingThemeMode]
	cfg.Settings.PrimaryColor = kv[settingPrimaryColor]
	cfg.Settings.WindowPlatform = kv[settingWindowPlatform]
	cfg.Settings.FlagFont = kv[settingFlagFont]
	cfg.Settings.AutoStart, _ = strconv.ParseBool(kv[settingAutoStart])
	cfg.Settings.AutoStartTun, _ = strconv.ParseBool(kv[settingAutoStartTun])
	cfg.Settings.StartMinimized, _ = strconv.ParseBool(kv[settingStartMinimized])
	if raw, ok := kv[settingShowTaskbarSpeed]; ok && raw != "" {
		cfg.Settings.ShowTaskbarSpeed, _ = strconv.ParseBool(raw)
	} else {
		cfg.Settings.ShowTaskbarSpeed = true
	}
	cfg.Settings.CloseAction = kv[settingCloseAction]
	cfg.Settings.TunName = kv[settingTunName]
	cfg.Settings.TunMTU, _ = strconv.Atoi(kv[settingTunMTU])
	cfg.Settings.LogRetention, _ = strconv.Atoi(kv[settingLogRetention])
	cfg.Settings.LatencyTestURL = kv[settingLatencyTestURL]
	if raw := kv[settingLatencyTestURLs]; raw != "" {
		_ = json.Unmarshal([]byte(raw), &cfg.Settings.LatencyTestURLs)
	}
	cfg.Settings.LatencyTestTimeoutSec, _ = strconv.Atoi(kv[settingLatencyTestTimeoutSec])

	cfg.DNS.Mode = kv[settingDNSMode]
	cfg.DNS.FakeIPCidr = kv[settingDNSFakeIPCidr]
	cfg.DNS.FakeIPPoolSize, _ = strconv.Atoi(kv[settingDNSFakeIPPoolSize])
	cfg.DNS.DohProxyID = kv[settingDNSDohProxyID]
	cfg.DNS.SelectedDohID = kv[settingDNSSelectedDohID]
	cfg.DNS.CacheDefaultTTL, _ = strconv.Atoi(kv[settingDNSCacheDefaultTTL])
	cfg.DNS.CacheMinTTL, _ = strconv.Atoi(kv[settingDNSCacheMinTTL])
	cfg.DNS.CacheMaxTTL, _ = strconv.Atoi(kv[settingDNSCacheMaxTTL])
	return nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
