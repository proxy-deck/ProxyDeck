package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/backup"
	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/storage"
)

// BackupService manages cloud backup targets (iCloud Drive & S3-compatible buckets),
// manual upload/restore operations, and debounced auto-sync.
type BackupService struct {
	mu           sync.Mutex
	store        *config.Store
	db           *storage.DB
	onRestore    func(cfg model.Config)
	eventEmitter func(name string, data any)

	syncTimer *time.Timer
	stopCh    chan struct{}
	stopped   bool
}

func NewBackupService(store *config.Store, db *storage.DB) *BackupService {
	return &BackupService{
		store:  store,
		db:     db,
		stopCh: make(chan struct{}),
	}
}

// SetOnRestore registers a callback executed after restoring a configuration snapshot.
func (s *BackupService) SetOnRestore(fn func(cfg model.Config)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onRestore = fn
}

// SetEventEmitter registers a Wails event emitter for notifying the UI after auto-sync.
func (s *BackupService) SetEventEmitter(fn func(name string, data any)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.eventEmitter = fn
}

// Stop cancels any pending debounced auto-sync timer.
func (s *BackupService) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stopped = true
	if s.syncTimer != nil {
		s.syncTimer.Stop()
		s.syncTimer = nil
	}
	select {
	case <-s.stopCh:
	default:
		close(s.stopCh)
	}
}

// GetEnvironmentInfo returns host support information for backup providers.
func (s *BackupService) GetEnvironmentInfo() model.BackupEnvironmentInfo {
	return backup.EnvironmentInfo()
}

func defaultBackupTargets() []model.BackupTarget {
	return []model.BackupTarget{
		{
			ID:           "icloud-default",
			Name:         "iCloud",
			Provider:     model.BackupProviderICloud,
			Enabled:      false,
			AutoSync:     false,
			Configured:   false,
			ICloudSubdir: backup.DefaultICloudDir,
			KeepCount:    10,
		},
		{
			ID:          "s3-default",
			Name:        "S3 兼容存储",
			Provider:    model.BackupProviderS3,
			Enabled:     false,
			AutoSync:    false,
			Configured:  false,
			S3Region:    "auto",
			S3Prefix:    backup.DefaultS3Prefix,
			S3PathStyle: true,
			KeepCount:   10,
		},
	}
}

func (s *BackupService) loadTargetsLocked() ([]model.BackupTarget, error) {
	if s.db == nil {
		return defaultBackupTargets(), nil
	}
	items, err := s.db.ListBackupTargets()
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return defaultBackupTargets(), nil
	}
	hasICloud := false
	hasS3 := false
	for _, t := range items {
		switch t.Provider {
		case model.BackupProviderICloud:
			hasICloud = true
		case model.BackupProviderS3:
			hasS3 = true
		}
	}
	defaults := defaultBackupTargets()
	if !hasICloud {
		items = append([]model.BackupTarget{defaults[0]}, items...)
	}
	if !hasS3 {
		items = append(items, defaults[1])
	}
	return items, nil
}

func isTargetConfigured(t model.BackupTarget) bool {
	switch strings.ToLower(strings.TrimSpace(t.Provider)) {
	case model.BackupProviderICloud:
		return t.Configured
	case model.BackupProviderS3:
		return strings.TrimSpace(t.S3Bucket) != "" &&
			strings.TrimSpace(t.S3AccessKey) != "" &&
			strings.TrimSpace(t.S3SecretKey) != ""
	default:
		return false
	}
}

func normalizeTarget(t model.BackupTarget) model.BackupTarget {
	t.Provider = strings.ToLower(strings.TrimSpace(t.Provider))
	if t.Provider != model.BackupProviderICloud && t.Provider != model.BackupProviderS3 {
		t.Provider = model.BackupProviderS3
	}
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" {
		if t.Provider == model.BackupProviderICloud {
			t.Name = "iCloud"
		} else {
			t.Name = "S3 兼容存储"
		}
	}
	if t.Provider == model.BackupProviderICloud {
		if strings.TrimSpace(t.ICloudSubdir) == "" {
			t.ICloudSubdir = backup.DefaultICloudDir
		}
	} else {
		t.S3Endpoint = strings.TrimSpace(t.S3Endpoint)
		t.S3Region = strings.TrimSpace(t.S3Region)
		t.S3Bucket = strings.TrimSpace(t.S3Bucket)
		t.S3Prefix = strings.TrimSpace(t.S3Prefix)
		t.S3AccessKey = strings.TrimSpace(t.S3AccessKey)
		t.S3SecretKey = strings.TrimSpace(t.S3SecretKey)
		if t.S3Region == "" {
			t.S3Region = "us-east-1"
		}
	}
	if t.KeepCount < 0 {
		t.KeepCount = 0
	}
	return t
}

// ListTargets returns all configured (or default placeholder) backup targets.
func (s *BackupService) ListTargets() ([]model.BackupTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadTargetsLocked()
}

// SaveTarget creates or updates a backup target and returns the updated list.
func (s *BackupService) SaveTarget(target model.BackupTarget) ([]model.BackupTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.db == nil {
		return nil, errors.New("数据库未初始化")
	}
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return nil, err
	}

	target = normalizeTarget(target)
	if target.ID == "" {
		target.ID = fmt.Sprintf("%s-%d", target.Provider, time.Now().UnixMilli())
	}
	if target.Provider == model.BackupProviderICloud {
		target.Configured = true
	} else {
		target.Configured = isTargetConfigured(target)
	}
	if !target.Configured {
		target.Enabled = false
	}

	found := false
	for i := range targets {
		if targets[i].ID == target.ID {
			// Preserve sync metadata if not overwritten by caller.
			if target.LastSyncAt == "" {
				target.LastSyncAt = targets[i].LastSyncAt
			}
			if target.LastSyncAction == "" {
				target.LastSyncAction = targets[i].LastSyncAction
			}
			if target.LastSyncError == "" {
				target.LastSyncError = targets[i].LastSyncError
			}
			targets[i] = target
			found = true
			break
		}
	}
	if !found {
		targets = append(targets, target)
	}

	if err := s.db.SaveBackupTargets(targets); err != nil {
		return nil, err
	}
	return targets, nil
}

// ToggleTarget enables or disables a configured backup target.
func (s *BackupService) ToggleTarget(id string, enabled bool) ([]model.BackupTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.db == nil {
		return nil, errors.New("数据库未初始化")
	}
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return nil, err
	}
	found := false
	for i := range targets {
		if targets[i].ID == id {
			if enabled && !targets[i].Configured {
				return nil, errors.New("请先完成该存储目标的配置后再启用")
			}
			targets[i].Enabled = enabled
			found = true
			break
		}
	}
	if !found {
		return nil, errors.New("未找到对应的备份目标")
	}
	if err := s.db.SaveBackupTargets(targets); err != nil {
		return nil, err
	}
	return targets, nil
}

// DeleteTarget removes a backup target by ID.
func (s *BackupService) DeleteTarget(id string) ([]model.BackupTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.db == nil {
		return nil, errors.New("数据库未初始化")
	}
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return nil, err
	}
	next := make([]model.BackupTarget, 0, len(targets))
	for _, t := range targets {
		if t.ID != id {
			next = append(next, t)
		}
	}
	if err := s.db.SaveBackupTargets(next); err != nil {
		return nil, err
	}
	if len(next) == 0 {
		return defaultBackupTargets(), nil
	}
	return next, nil
}

// TestTarget tests connectivity and permissions using the provided target settings.
func (s *BackupService) TestTarget(target model.BackupTarget) error {
	target = normalizeTarget(target)
	p, err := backup.NewProvider(target)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return p.Test(ctx)
}

func (s *BackupService) findTarget(id string) (model.BackupTarget, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return model.BackupTarget{}, err
	}
	for _, t := range targets {
		if t.ID == id {
			return t, nil
		}
	}
	return model.BackupTarget{}, errors.New("未找到对应的备份目标")
}

func (s *BackupService) updateTargetSyncStatus(id, action, syncErr string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db == nil {
		return
	}
	targets, err := s.loadTargetsLocked()
	if err != nil {
		return
	}
	changed := false
	for i := range targets {
		if targets[i].ID == id {
			targets[i].LastSyncAt = time.Now().UTC().Format(time.RFC3339)
			targets[i].LastSyncAction = action
			targets[i].LastSyncError = syncErr
			changed = true
			break
		}
	}
	if changed {
		if err := s.db.SaveBackupTargets(targets); err != nil {
			slog.Warn("persist backup sync status failed", "target_id", id, "error", err)
		}
		if s.eventEmitter != nil {
			s.eventEmitter("backup:updated", targets)
		}
	}
}

// UploadBackup uploads the current configuration snapshot to the specified target.
func (s *BackupService) UploadBackup(targetID string) (model.BackupSnapshotInfo, error) {
	target, err := s.findTarget(targetID)
	if err != nil {
		return model.BackupSnapshotInfo{}, err
	}
	p, err := backup.NewProvider(target)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.BackupSnapshotInfo{}, err
	}

	now := time.Now()
	data, err := backup.EncodeEnvelope(s.store.Get(), now)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.BackupSnapshotInfo{}, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	snap, err := p.Upload(ctx, backup.SnapshotFileName(now), data)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.BackupSnapshotInfo{}, err
	}
	if target.KeepCount > 0 {
		backup.PruneSnapshots(ctx, p, target.KeepCount)
	}
	s.updateTargetSyncStatus(targetID, "uploaded", "")
	slog.Info("config backup uploaded", "target", target.Name, "provider", target.Provider, "key", snap.Key, "bytes", snap.SizeBytes)
	return snap, nil
}

// ListSnapshots lists remote backup snapshots available on the target.
func (s *BackupService) ListSnapshots(targetID string) ([]model.BackupSnapshotInfo, error) {
	target, err := s.findTarget(targetID)
	if err != nil {
		return nil, err
	}
	p, err := backup.NewProvider(target)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return p.List(ctx)
}

// RestoreBackup downloads the given snapshot (or latest if key is empty) and replaces the active config.
func (s *BackupService) RestoreBackup(targetID string, key string) (model.Config, error) {
	target, err := s.findTarget(targetID)
	if err != nil {
		return model.Config{}, err
	}
	p, err := backup.NewProvider(target)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.Config{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if strings.TrimSpace(key) == "" {
		items, err := p.List(ctx)
		if err != nil {
			s.updateTargetSyncStatus(targetID, "error", err.Error())
			return model.Config{}, err
		}
		if len(items) == 0 {
			return model.Config{}, errors.New("云端没有可还原的备份快照")
		}
		key = items[0].Key
	}

	raw, err := p.Download(ctx, key)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.Config{}, err
	}
	env, err := backup.DecodeEnvelope(raw)
	if err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.Config{}, err
	}
	if err := s.store.Save(env.Config); err != nil {
		s.updateTargetSyncStatus(targetID, "error", err.Error())
		return model.Config{}, err
	}
	restored := s.store.Get()

	s.mu.Lock()
	cb := s.onRestore
	s.mu.Unlock()
	if cb != nil {
		cb(restored)
	}
	s.updateTargetSyncStatus(targetID, "restored", "")
	slog.Info("config backup restored", "target", target.Name, "provider", target.Provider, "key", key)
	return restored, nil
}

// DeleteSnapshot deletes a single snapshot from the remote target.
func (s *BackupService) DeleteSnapshot(targetID string, key string) error {
	target, err := s.findTarget(targetID)
	if err != nil {
		return err
	}
	p, err := backup.NewProvider(target)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return p.Delete(ctx, key)
}

// TriggerAutoSync schedules a debounced upload to all enabled auto-sync targets.
func (s *BackupService) TriggerAutoSync() {
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	if s.syncTimer != nil {
		s.syncTimer.Stop()
	}
	s.syncTimer = time.AfterFunc(15*time.Second, func() {
		s.runAutoSync()
	})
	s.mu.Unlock()
}

func (s *BackupService) runAutoSync() {
	s.mu.Lock()
	if s.stopped {
		s.mu.Unlock()
		return
	}
	targets, err := s.loadTargetsLocked()
	s.mu.Unlock()
	if err != nil {
		return
	}
	for _, t := range targets {
		if t.Enabled && t.Configured && t.AutoSync {
			if _, err := s.UploadBackup(t.ID); err != nil {
				slog.Warn("auto-sync backup failed", "target", t.Name, "error", err)
			}
		}
	}
}
