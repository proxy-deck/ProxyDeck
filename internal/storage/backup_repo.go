package storage

import (
	"encoding/json"
	"fmt"
	"time"

	"proxydeck/internal/model"
)

// ListBackupTargets returns all persisted cloud backup targets in sort order.
func (d *DB) ListBackupTargets() ([]model.BackupTarget, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return nil, errDBClosed
	}

	rows, err := d.sqlDB.Query(
		`SELECT config_json FROM backup_targets ORDER BY sort_order ASC, id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list backup targets: %w", err)
	}
	defer func() { _ = rows.Close() }()

	items := make([]model.BackupTarget, 0)
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("scan backup target: %w", err)
		}
		var t model.BackupTarget
		if err := json.Unmarshal([]byte(raw), &t); err != nil {
			return nil, fmt.Errorf("unmarshal backup target: %w", err)
		}
		items = append(items, t)
	}
	return items, rows.Err()
}

// SaveBackupTargets replaces all persisted backup targets atomically.
func (d *DB) SaveBackupTargets(targets []model.BackupTarget) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sqlDB == nil {
		return errDBClosed
	}

	tx, err := d.sqlDB.Begin()
	if err != nil {
		return fmt.Errorf("begin save backup targets tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM backup_targets`); err != nil {
		return fmt.Errorf("clear backup targets: %w", err)
	}
	now := time.Now().Unix()
	for i, t := range targets {
		data, err := json.Marshal(t)
		if err != nil {
			return fmt.Errorf("marshal backup target %s: %w", t.ID, err)
		}
		if _, err := tx.Exec(
			`INSERT INTO backup_targets (id, config_json, sort_order, updated_at) VALUES (?, ?, ?, ?)`,
			t.ID, string(data), i, now,
		); err != nil {
			return fmt.Errorf("insert backup target %s: %w", t.ID, err)
		}
	}
	return tx.Commit()
}
