package storage

import (
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"proxydeck/internal/model"
)

var errDBClosed = errors.New("sqlite database is closed")

const (
	// DefaultLogMaxRows is the hard cap for each SQLite log table.
	DefaultLogMaxRows = 10000
	// DefaultLogPageLimit is the default number of rows returned for UI display.
	DefaultLogPageLimit = 100
	// logPruneInterval controls how many inserts happen between automatic table prune runs.
	logPruneInterval = 100
)

type connLogCacheKey struct {
	version uint64
	action  string
	search  string
	hidden  string
	limit   int
}

// DB wraps a single-writer SQLite connection for config and log persistence.
type DB struct {
	mu                   sync.Mutex
	sqlDB                *sql.DB
	path                 string
	maxLogs              int
	connLogInserts       int
	dnsLogInserts        int
	connLogVersion       uint64
	connLogCacheKey      connLogCacheKey
	connLogCacheVal      model.ConnectionLogPage
	connLogCacheValid    bool
}

// DefaultDBPath returns the default SQLite database path under UserConfigDir.
func DefaultDBPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config dir: %w", err)
	}
	return filepath.Join(dir, "ProxyDeck", "proxydeck.db"), nil
}

// Open opens (or creates) a SQLite database at path and applies the schema.
// If path is empty, DefaultDBPath is used.
func Open(path string) (*DB, error) {
	isDefaultPath := path == ""
	if isDefaultPath {
		var err error
		path, err = DefaultDBPath()
		if err != nil {
			return nil, err
		}
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create db dir %s: %w", dir, err)
	}
	// Only tighten permissions on our own default app config dir; callers such as
	// proxydeck-helper may place the DB in a shared system dir (e.g. /var/run).
	if isDefaultPath {
		_ = os.Chmod(dir, 0o700)
	}

	// Escape special URI characters (?, #, %) while keeping path separators intact.
	uriPath := url.URL{Scheme: "file", Path: filepath.ToSlash(path)}
	if len(path) >= 2 && path[1] == ':' {
		uriPath.Path = "/" + filepath.ToSlash(path)
	}
	dsn := uriPath.String() + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)"
	sqlDB, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %s: %w", path, err)
	}
	// Serialize writes cleanly through a single connection.
	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)

	d := &DB{
		sqlDB:   sqlDB,
		path:    path,
		maxLogs: DefaultLogMaxRows,
	}
	if err := d.migrate(); err != nil {
		_ = sqlDB.Close()
		return nil, err
	}
	for _, p := range []string{path, path + "-wal", path + "-shm"} {
		_ = os.Chmod(p, 0o600)
	}
	return d, nil
}

// Path returns the filesystem path of the SQLite database.
func (d *DB) Path() string {
	return d.path
}

// SetMaxLogs sets the maximum retained rows per log table (defaults to 10000).
func (d *DB) SetMaxLogs(limit int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return
	}
	if limit <= 0 {
		limit = DefaultLogMaxRows
	}
	if limit > DefaultLogMaxRows {
		limit = DefaultLogMaxRows
	}
	d.maxLogs = limit
	d.connLogInserts = 0
	d.dnsLogInserts = 0
	d.connLogVersion++
	d.connLogCacheValid = false
	d.pruneConnLogsLocked()
	d.pruneDNSLogsLocked()
}

// Close closes the underlying SQLite connection.
func (d *DB) Close() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return nil
	}
	err := d.sqlDB.Close()
	d.sqlDB = nil
	return err
}

// InsertConnectionLog appends a connection log entry and prunes old entries past maxLogs.
func (d *DB) InsertConnectionLog(entry model.ConnectionLog) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}
	_, err := d.sqlDB.Exec(
		`INSERT INTO connection_logs (id, time, process, pid, domain, port, protocol, ip, action, target_label, reason_type, reason, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID,
		entry.Time,
		entry.Process,
		entry.PID,
		entry.Domain,
		entry.Port,
		entry.Protocol,
		entry.IP,
		entry.Action,
		entry.TargetLabel,
		entry.ReasonType,
		entry.Reason,
		time.Now().UnixMilli(),
	)
	if err != nil {
		return fmt.Errorf("insert connection log: %w", err)
	}
	d.connLogVersion++
	d.connLogCacheValid = false
	d.connLogInserts++
	if d.connLogInserts >= d.logPruneIntervalLocked() {
		d.connLogInserts = 0
		d.pruneConnLogsLocked()
	}
	return nil
}

func (d *DB) logPruneIntervalLocked() int {
	if d.maxLogs > 0 && d.maxLogs < logPruneInterval {
		return 1
	}
	return logPruneInterval
}

func (d *DB) pruneConnLogsLocked() {
	if d.maxLogs <= 0 {
		return
	}
	_, _ = d.sqlDB.Exec(
		`DELETE FROM connection_logs WHERE seq <= (
			SELECT seq FROM connection_logs ORDER BY seq DESC LIMIT 1 OFFSET ?
		)`,
		d.maxLogs,
	)
}

// QueryConnectionLogs searches all connection logs in SQLite and returns up to Limit rows (newest first).
func (d *DB) QueryConnectionLogs(q model.ConnectionLogQuery) (model.ConnectionLogPage, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultLogPageLimit
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return model.ConnectionLogPage{}, errDBClosed
	}

	cacheKey := connLogCacheKey{
		version: d.connLogVersion,
		action:  strings.ToUpper(strings.TrimSpace(q.Action)),
		search:  strings.TrimSpace(q.Search),
		hidden:  strings.Join(q.HiddenProcesses, "\x00"),
		limit:   limit,
	}
	if d.connLogCacheValid && d.connLogCacheKey == cacheKey {
		return d.connLogCacheVal, nil
	}

	var allTotal, blockedCount, directCount, proxyCount int
	_ = d.sqlDB.QueryRow(`SELECT
		COUNT(*),
		COALESCE(SUM(CASE WHEN action = 'REJECT' THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN action = 'DIRECT' THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN action != 'REJECT' AND action != 'DIRECT' THEN 1 ELSE 0 END), 0)
		FROM connection_logs`).Scan(&allTotal, &blockedCount, &directCount, &proxyCount)

	var clauses []string
	var args []any

	switch strings.ToUpper(strings.TrimSpace(q.Action)) {
	case "REJECT":
		clauses = append(clauses, "action = 'REJECT'")
	case "DIRECT":
		clauses = append(clauses, "action = 'DIRECT'")
	case "PROXY":
		clauses = append(clauses, "action != 'REJECT' AND action != 'DIRECT'")
	case "ALLOW":
		clauses = append(clauses, "action != 'REJECT'")
	}

	if len(q.HiddenProcesses) > 0 {
		placeholders := make([]string, 0, len(q.HiddenProcesses))
		for _, proc := range q.HiddenProcesses {
			placeholders = append(placeholders, "?")
			args = append(args, proc)
		}
		clauses = append(clauses, fmt.Sprintf("process NOT IN (%s)", strings.Join(placeholders, ",")))
	}

	if search := strings.TrimSpace(q.Search); search != "" {
		like := "%" + escapeLike(search) + "%"
		clauses = append(clauses, "(process LIKE ? ESCAPE '\\' OR domain LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\')")
		args = append(args, like, like, like, like)
	}

	where := ""
	if len(clauses) > 0 {
		where = "WHERE " + strings.Join(clauses, " AND ")
	}

	var total, groupTotal int
	if where == "" {
		total = allTotal
	} else {
		if err := d.sqlDB.QueryRow("SELECT COUNT(*) FROM connection_logs "+where, args...).Scan(&total); err != nil {
			return model.ConnectionLogPage{}, fmt.Errorf("count connection logs: %w", err)
		}
	}
	if err := d.sqlDB.QueryRow(
		"SELECT COUNT(*) FROM (SELECT 1 FROM connection_logs " + where + " GROUP BY process, action, reason_type, reason)",
		args...,
	).Scan(&groupTotal); err != nil {
		return model.ConnectionLogPage{}, fmt.Errorf("count aggregated connection logs: %w", err)
	}

	// Fold repeated events from the same process matched by the same rule into one group:
	// the newest event supplies the displayed fields, alongside the folded count.
	queryArgs := append(append([]any{}, args...), limit)
	rows, err := d.sqlDB.Query(
		`WITH filtered AS (
			SELECT seq, id, time, process, pid, domain, port, protocol, ip, action, target_label, reason_type, reason
			FROM connection_logs `+where+`
		), ranked AS (
			SELECT *,
				ROW_NUMBER() OVER (PARTITION BY process, action, reason_type, reason ORDER BY seq DESC) AS rn,
				COUNT(*) OVER (PARTITION BY process, action, reason_type, reason) AS group_count,
				FIRST_VALUE(time) OVER (PARTITION BY process, action, reason_type, reason ORDER BY seq ASC) AS first_time
			FROM filtered
		)
		SELECT id, time, process, pid, domain, port, protocol, ip, action, target_label, reason_type, reason, group_count, first_time
		FROM ranked
		WHERE rn = 1
		ORDER BY seq DESC
		LIMIT ?`,
		queryArgs...,
	)
	if err != nil {
		return model.ConnectionLogPage{}, fmt.Errorf("query connection logs: %w", err)
	}

	items := make([]model.ConnectionLog, 0, limit)
	for rows.Next() {
		var e model.ConnectionLog
		if err := rows.Scan(&e.ID, &e.Time, &e.Process, &e.PID, &e.Domain, &e.Port, &e.Protocol, &e.IP, &e.Action, &e.TargetLabel, &e.ReasonType, &e.Reason, &e.Count, &e.FirstTime); err != nil {
			_ = rows.Close()
			return model.ConnectionLogPage{}, fmt.Errorf("scan connection log: %w", err)
		}
		items = append(items, e)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return model.ConnectionLogPage{}, err
	}
	if err := rows.Close(); err != nil {
		return model.ConnectionLogPage{}, err
	}

	// Per-destination breakdown for the groups on this page (used by expandable rows).
	if len(items) > 0 {
		itemByKey := make(map[model.ConnectionLogGroupKey]int, len(items))
		for i := range items {
			itemByKey[model.ConnectionLogGroupKey{
				Process:    items[i].Process,
				Action:     items[i].Action,
				ReasonType: items[i].ReasonType,
				Reason:     items[i].Reason,
			}] = i
		}
		destArgs := append([]any{}, args...)
		destRows, err := d.sqlDB.Query(
			`WITH filtered AS (
				SELECT seq, time, process, domain, port, protocol, ip, action, reason_type, reason
				FROM connection_logs `+where+`
			), ranked AS (
				SELECT *,
					ROW_NUMBER() OVER (PARTITION BY process, action, reason_type, reason, domain, port, protocol ORDER BY seq DESC) AS rn,
					COUNT(*) OVER (PARTITION BY process, action, reason_type, reason, domain, port, protocol) AS dest_count,
					FIRST_VALUE(time) OVER (PARTITION BY process, action, reason_type, reason, domain, port, protocol ORDER BY seq ASC) AS first_time
				FROM filtered
			)
			SELECT process, action, reason_type, reason, domain, port, protocol, ip, time, first_time, dest_count
			FROM ranked
			WHERE rn = 1
			ORDER BY dest_count DESC, seq DESC`,
			destArgs...,
		)
		if err != nil {
			return model.ConnectionLogPage{}, fmt.Errorf("query connection log destinations: %w", err)
		}
		for destRows.Next() {
			var key model.ConnectionLogGroupKey
			var dest model.ConnectionLogDestination
			if err := destRows.Scan(&key.Process, &key.Action, &key.ReasonType, &key.Reason, &dest.Domain, &dest.Port, &dest.Protocol, &dest.IP, &dest.Time, &dest.FirstTime, &dest.Count); err != nil {
				_ = destRows.Close()
				return model.ConnectionLogPage{}, fmt.Errorf("scan connection log destination: %w", err)
			}
			if idx, ok := itemByKey[key]; ok {
				dest.Action = key.Action
				items[idx].Destinations = append(items[idx].Destinations, dest)
			}
		}
		if err := destRows.Err(); err != nil {
			_ = destRows.Close()
			return model.ConnectionLogPage{}, err
		}
		_ = destRows.Close()
	}

	page := model.ConnectionLogPage{
		Items:        items,
		Total:        total,
		GroupTotal:   groupTotal,
		AllTotal:     allTotal,
		BlockedCount: blockedCount,
		ProxyCount:   proxyCount,
		DirectCount:  directCount,
	}
	d.connLogCacheKey = cacheKey
	d.connLogCacheVal = page
	d.connLogCacheValid = true
	return page, nil
}

// ClearConnectionLogs deletes all rows from connection_logs.
func (d *DB) ClearConnectionLogs() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}
	_, err := d.sqlDB.Exec(`DELETE FROM connection_logs`)
	if err == nil {
		d.connLogInserts = 0
		d.connLogVersion++
		d.connLogCacheValid = false
	}
	return err
}

// InsertDNSLog appends a DNS log entry and prunes old entries past maxLogs.
func (d *DB) InsertDNSLog(entry model.DNSLogEntry) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}
	_, err := d.sqlDB.Exec(
		`INSERT INTO dns_logs (id, time, domain, qtype, mode, reply_ip, detail, latency_ms, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		entry.ID,
		entry.Time,
		entry.Domain,
		entry.QType,
		entry.Mode,
		entry.ReplyIP,
		entry.Detail,
		entry.LatencyMs,
		time.Now().UnixMilli(),
	)
	if err != nil {
		return fmt.Errorf("insert dns log: %w", err)
	}
	d.dnsLogInserts++
	if d.dnsLogInserts >= d.logPruneIntervalLocked() {
		d.dnsLogInserts = 0
		d.pruneDNSLogsLocked()
	}
	return nil
}

func (d *DB) pruneDNSLogsLocked() {
	if d.maxLogs <= 0 {
		return
	}
	_, _ = d.sqlDB.Exec(
		`DELETE FROM dns_logs WHERE seq <= (
			SELECT seq FROM dns_logs ORDER BY seq DESC LIMIT 1 OFFSET ?
		)`,
		d.maxLogs,
	)
}

// QueryDNSLogs searches all DNS logs in SQLite and returns up to Limit rows (newest first).
func (d *DB) QueryDNSLogs(q model.DNSLogQuery) (model.DNSLogPage, error) {
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultLogPageLimit
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return model.DNSLogPage{}, errDBClosed
	}

	var allTotal int
	_ = d.sqlDB.QueryRow(`SELECT COUNT(*) FROM dns_logs`).Scan(&allTotal)

	var clauses []string
	var args []any

	switch strings.ToUpper(strings.TrimSpace(q.Mode)) {
	case "FAKE-IP":
		clauses = append(clauses, "mode = 'FAKE-IP'")
	case "DOH":
		clauses = append(clauses, "mode IN ('DOH_CACHE', 'DOH_UPSTREAM')")
	case "STATIC":
		clauses = append(clauses, "mode = 'STATIC'")
	case "EXCLUDED":
		clauses = append(clauses, "mode = 'EXCLUDED'")
	}

	if search := strings.TrimSpace(q.Search); search != "" {
		like := "%" + escapeLike(search) + "%"
		clauses = append(clauses, "(domain LIKE ? ESCAPE '\\' OR reply_ip LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')")
		args = append(args, like, like, like)
	}

	where := ""
	if len(clauses) > 0 {
		where = "WHERE " + strings.Join(clauses, " AND ")
	}

	var total int
	if where == "" {
		total = allTotal
	} else {
		if err := d.sqlDB.QueryRow("SELECT COUNT(*) FROM dns_logs "+where, args...).Scan(&total); err != nil {
			return model.DNSLogPage{}, fmt.Errorf("count dns logs: %w", err)
		}
	}

	queryArgs := append(append([]any{}, args...), limit)
	rows, err := d.sqlDB.Query(
		`SELECT id, time, domain, qtype, mode, reply_ip, detail, latency_ms
		 FROM dns_logs `+where+` ORDER BY seq DESC LIMIT ?`,
		queryArgs...,
	)
	if err != nil {
		return model.DNSLogPage{}, fmt.Errorf("query dns logs: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.DNSLogEntry, 0, limit)
	for rows.Next() {
		var e model.DNSLogEntry
		if err := rows.Scan(&e.ID, &e.Time, &e.Domain, &e.QType, &e.Mode, &e.ReplyIP, &e.Detail, &e.LatencyMs); err != nil {
			return model.DNSLogPage{}, fmt.Errorf("scan dns log: %w", err)
		}
		items = append(items, e)
	}
	if err := rows.Err(); err != nil {
		return model.DNSLogPage{}, err
	}
	return model.DNSLogPage{
		Items:    items,
		Total:    total,
		AllTotal: allTotal,
	}, nil
}

// ClearDNSLogs deletes all rows from dns_logs.
func (d *DB) ClearDNSLogs() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}
	_, err := d.sqlDB.Exec(`DELETE FROM dns_logs`)
	return err
}

// LoadTrafficStats loads the persisted cumulative upload/download byte counters.
func (d *DB) LoadTrafficStats() (upBytes, downBytes int64, err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return 0, 0, errDBClosed
	}
	err = d.sqlDB.QueryRow(
		`SELECT total_up_bytes, total_down_bytes FROM traffic_stats WHERE id = 1`,
	).Scan(&upBytes, &downBytes)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, nil
	}
	if err != nil {
		return 0, 0, fmt.Errorf("load traffic stats: %w", err)
	}
	return upBytes, downBytes, nil
}

// SaveTrafficStats upserts the cumulative upload/download byte counters.
func (d *DB) SaveTrafficStats(upBytes, downBytes int64) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}
	if upBytes < 0 {
		upBytes = 0
	}
	if downBytes < 0 {
		downBytes = 0
	}
	_, err := d.sqlDB.Exec(
		`INSERT INTO traffic_stats (id, total_up_bytes, total_down_bytes, updated_at)
		 VALUES (1, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   total_up_bytes = excluded.total_up_bytes,
		   total_down_bytes = excluded.total_down_bytes,
		   updated_at = excluded.updated_at`,
		upBytes, downBytes, time.Now().Unix(),
	)
	if err != nil {
		return fmt.Errorf("save traffic stats: %w", err)
	}
	return nil
}

func escapeLike(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}
