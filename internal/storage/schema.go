package storage

import (
	"fmt"
)

const schemaVersion = 5

var schemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS subscriptions (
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
		proxy_id       TEXT NOT NULL DEFAULT '',
		policy_json    TEXT NOT NULL DEFAULT '',
		sort_order     INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS proxies (
		id               TEXT PRIMARY KEY,
		name             TEXT NOT NULL,
		protocol         TEXT NOT NULL,
		host             TEXT NOT NULL,
		port             INTEGER NOT NULL,
		username         TEXT NOT NULL DEFAULT '',
		password         TEXT NOT NULL DEFAULT '',
		auth_type        TEXT NOT NULL DEFAULT '',
		private_key_path TEXT NOT NULL DEFAULT '',
		udp              INTEGER NOT NULL DEFAULT 0,
		source           TEXT NOT NULL DEFAULT '',
		subscription_id  TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
		latency          INTEGER NOT NULL DEFAULT 0,
		last_tested_at   INTEGER NOT NULL DEFAULT 0,
		last_error       TEXT NOT NULL DEFAULT '',
		status           TEXT NOT NULL DEFAULT 'unknown',
		remark           TEXT NOT NULL DEFAULT '',
		raw              TEXT NOT NULL DEFAULT '',
		extra_json       TEXT NOT NULL DEFAULT '',
		sort_order       INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_proxies_subscription_id ON proxies(subscription_id)`,
	`CREATE INDEX IF NOT EXISTS idx_proxies_protocol ON proxies(protocol)`,
	`CREATE TABLE IF NOT EXISTS proxy_groups (
		id                 TEXT PRIMARY KEY,
		name               TEXT NOT NULL,
		mode               TEXT NOT NULL,
		strategy           TEXT NOT NULL,
		remark             TEXT NOT NULL DEFAULT '',
		probe_interval_sec INTEGER NOT NULL DEFAULT 0,
		probe_method       TEXT NOT NULL DEFAULT '',
		probe_url          TEXT NOT NULL DEFAULT '',
		tolerance_ms       INTEGER NOT NULL DEFAULT 0,
		sort_order         INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS proxy_group_members (
		group_id   TEXT NOT NULL REFERENCES proxy_groups(id) ON DELETE CASCADE,
		member_id  TEXT NOT NULL,
		sort_order INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (group_id, sort_order)
	)`,
	`CREATE INDEX IF NOT EXISTS idx_proxy_group_members_member_id ON proxy_group_members(member_id)`,
	`CREATE TABLE IF NOT EXISTS proxy_graphs (
		id              TEXT PRIMARY KEY,
		name            TEXT NOT NULL,
		kind            TEXT NOT NULL,
		remark          TEXT NOT NULL DEFAULT '',
		source          TEXT NOT NULL DEFAULT '',
		subscription_id TEXT NOT NULL DEFAULT '',
		root_json       TEXT NOT NULL,
		sort_order      INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS routing_rules (
		id              TEXT PRIMARY KEY,
		name            TEXT NOT NULL DEFAULT '',
		target          TEXT NOT NULL,
		enabled         INTEGER NOT NULL DEFAULT 1,
		hits            INTEGER NOT NULL DEFAULT 0,
		note            TEXT NOT NULL DEFAULT '',
		subscription_id TEXT NOT NULL DEFAULT '',
		sub_mode        TEXT NOT NULL DEFAULT '',
		override_target TEXT NOT NULL DEFAULT '',
		fallback_target TEXT NOT NULL DEFAULT '',
		priority        INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_routing_rules_enabled_priority ON routing_rules(enabled, priority)`,
	`CREATE TABLE IF NOT EXISTS routing_rule_matchers (
		rule_id    TEXT NOT NULL REFERENCES routing_rules(id) ON DELETE CASCADE,
		kind       TEXT NOT NULL CHECK (kind IN ('process', 'dest')),
		value      TEXT NOT NULL,
		sort_order INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (rule_id, kind, sort_order)
	)`,
	`CREATE TABLE IF NOT EXISTS doh_servers (
		id         TEXT PRIMARY KEY,
		name       TEXT NOT NULL,
		url        TEXT NOT NULL,
		sort_order INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS static_dns_rules (
		id         TEXT PRIMARY KEY,
		domain     TEXT NOT NULL,
		ip         TEXT NOT NULL,
		enabled    INTEGER NOT NULL DEFAULT 1,
		remark     TEXT NOT NULL DEFAULT '',
		sort_order INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_static_dns_rules_domain ON static_dns_rules(domain)`,
	`CREATE TABLE IF NOT EXISTS excluded_domains (
		domain     TEXT PRIMARY KEY,
		sort_order INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS settings (
		key        TEXT PRIMARY KEY,
		value      TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS connection_logs (
		seq          INTEGER PRIMARY KEY AUTOINCREMENT,
		id           TEXT NOT NULL,
		time         TEXT NOT NULL,
		process      TEXT NOT NULL,
		pid          INTEGER NOT NULL,
		domain       TEXT NOT NULL,
		port         INTEGER NOT NULL,
		protocol     TEXT NOT NULL,
		ip           TEXT NOT NULL,
		action       TEXT NOT NULL,
		target_label TEXT NOT NULL DEFAULT '',
		reason_type  TEXT NOT NULL DEFAULT '',
		reason       TEXT NOT NULL DEFAULT '',
		created_at   INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_connection_logs_action ON connection_logs(action)`,
	`CREATE INDEX IF NOT EXISTS idx_connection_logs_process ON connection_logs(process)`,
	`CREATE INDEX IF NOT EXISTS idx_connection_logs_domain ON connection_logs(domain)`,
	`CREATE INDEX IF NOT EXISTS idx_connection_logs_created_at ON connection_logs(created_at DESC)`,
	`CREATE TABLE IF NOT EXISTS dns_logs (
		seq        INTEGER PRIMARY KEY AUTOINCREMENT,
		id         TEXT NOT NULL,
		time       TEXT NOT NULL,
		domain     TEXT NOT NULL,
		qtype      TEXT NOT NULL,
		mode       TEXT NOT NULL,
		reply_ip   TEXT NOT NULL,
		detail     TEXT NOT NULL,
		latency_ms INTEGER NOT NULL,
		created_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_dns_logs_mode ON dns_logs(mode)`,
	`CREATE INDEX IF NOT EXISTS idx_dns_logs_domain ON dns_logs(domain)`,
	`CREATE INDEX IF NOT EXISTS idx_dns_logs_created_at ON dns_logs(created_at DESC)`,
	`CREATE TABLE IF NOT EXISTS backup_targets (
		id          TEXT PRIMARY KEY,
		config_json TEXT NOT NULL,
		sort_order  INTEGER NOT NULL DEFAULT 0,
		updated_at  INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS traffic_stats (
		id               INTEGER PRIMARY KEY CHECK (id = 1),
		total_up_bytes   INTEGER NOT NULL DEFAULT 0,
		total_down_bytes INTEGER NOT NULL DEFAULT 0,
		updated_at       INTEGER NOT NULL DEFAULT 0
	)`,
}

func (d *DB) migrate() error {
	for _, stmt := range schemaStatements {
		if _, err := d.sqlDB.Exec(stmt); err != nil {
			return fmt.Errorf("migrate sqlite: %w", err)
		}
	}
	// Additive column migrations for existing databases.
	alterColumns := []struct {
		table  string
		column string
		def    string
	}{
		{"subscriptions", "proxy_id", "TEXT NOT NULL DEFAULT ''"},
		{"subscriptions", "policy_json", "TEXT NOT NULL DEFAULT ''"},
		{"routing_rules", "subscription_id", "TEXT NOT NULL DEFAULT ''"},
		{"routing_rules", "sub_mode", "TEXT NOT NULL DEFAULT ''"},
		{"routing_rules", "override_target", "TEXT NOT NULL DEFAULT ''"},
		{"routing_rules", "fallback_target", "TEXT NOT NULL DEFAULT ''"},
		{"proxy_graphs", "source", "TEXT NOT NULL DEFAULT ''"},
		{"proxy_graphs", "subscription_id", "TEXT NOT NULL DEFAULT ''"},
	}
	for _, c := range alterColumns {
		if err := d.ensureColumn(c.table, c.column, c.def); err != nil {
			return fmt.Errorf("migrate sqlite column %s.%s: %w", c.table, c.column, err)
		}
	}
	if err := d.dropLegacyDNSLogProcessColumns(); err != nil {
		return fmt.Errorf("migrate sqlite dns_logs columns: %w", err)
	}
	if _, err := d.sqlDB.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, schemaVersion)); err != nil {
		return fmt.Errorf("set sqlite user_version: %w", err)
	}
	return nil
}

func (d *DB) hasColumn(table, column string) (bool, error) {
	rows, err := d.sqlDB.Query(fmt.Sprintf(`PRAGMA table_info(%s)`, table))
	if err != nil {
		return false, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt any
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == column {
			return true, nil
		}
	}
	return false, rows.Err()
}

// dropLegacyDNSLogProcessColumns removes the obsolete process/pid columns from
// dns_logs tables created before DNS request logs stopped attributing processes.
func (d *DB) dropLegacyDNSLogProcessColumns() error {
	hasProcess, err := d.hasColumn("dns_logs", "process")
	if err != nil || !hasProcess {
		return err
	}
	if _, err := d.sqlDB.Exec(`DROP INDEX IF EXISTS idx_dns_logs_process`); err != nil {
		return err
	}
	if _, err := d.sqlDB.Exec(`ALTER TABLE dns_logs DROP COLUMN process`); err != nil {
		return err
	}
	hasPID, err := d.hasColumn("dns_logs", "pid")
	if err != nil || !hasPID {
		return err
	}
	_, err = d.sqlDB.Exec(`ALTER TABLE dns_logs DROP COLUMN pid`)
	return err
}

func (d *DB) ensureColumn(table, column, def string) error {
	exists, err := d.hasColumn(table, column)
	if err != nil {
		return err
	}
	if exists {
		return nil
	}
	_, err = d.sqlDB.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s`, table, column, def))
	return err
}
