package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"proxydeck/internal/model"
)

func sanitizePatchFileID(subID string) string {
	replacer := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "..", "_", " ", "_")
	clean := replacer.Replace(strings.TrimSpace(subID))
	if clean == "" {
		return "unknown"
	}
	return clean
}

// RulePatchDir returns the directory where per-subscription rule diff files are stored.
func (s *Store) RulePatchDir() string {
	return filepath.Join(filepath.Dir(s.path), "rule-patches")
}

// RulePatchPath returns the on-disk JSON diff file path for a subscription.
func (s *Store) RulePatchPath(subID string) string {
	return filepath.Join(s.RulePatchDir(), sanitizePatchFileID(subID)+".json")
}

func (s *Store) readRulePatchFile(subID string) (*model.SubscriptionRulePatch, error) {
	path := s.RulePatchPath(subID)
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("read rule patch %s: %w", path, err)
	}
	var patch model.SubscriptionRulePatch
	if err := json.Unmarshal(data, &patch); err != nil {
		return nil, fmt.Errorf("parse rule patch %s: %w", path, err)
	}
	norm := model.NormalizeSubscriptionRulePatch(subID, patch)
	if norm.IsEmpty() {
		return nil, nil
	}
	return &norm, nil
}

func (s *Store) writeRulePatchFile(subID string, patch *model.SubscriptionRulePatch) error {
	path := s.RulePatchPath(subID)
	if patch == nil || patch.IsEmpty() {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove empty rule patch %s: %w", path, err)
		}
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create rule patch dir %s: %w", dir, err)
	}
	data, err := json.MarshalIndent(patch, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal rule patch: %w", err)
	}
	data = append(data, '\n')
	tmpPath := path + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("open temp rule patch: %w", err)
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write temp rule patch: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("sync temp rule patch: %w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close temp rule patch: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename temp rule patch: %w", err)
	}
	return nil
}

// loadRulePatchesLocked hydrates Subscription.RulePatch from on-disk diff files.
func (s *Store) loadRulePatchesLocked() {
	for i := range s.cfg.Subscriptions {
		subID := s.cfg.Subscriptions[i].ID
		patch, err := s.readRulePatchFile(subID)
		if err == nil {
			s.cfg.Subscriptions[i].RulePatch = patch
		}
	}
}

// GetRulePatch returns the diff patch and on-disk file path for a subscription.
func (s *Store) GetRulePatch(subID string) (model.SubscriptionRulePatchInfo, error) {
	subID = strings.TrimSpace(subID)
	if subID == "" {
		return model.SubscriptionRulePatchInfo{}, errors.New("订阅 ID 不能为空")
	}
	s.mu.RLock()
	defer s.mu.RUnlock()

	info := model.SubscriptionRulePatchInfo{
		SubscriptionID: subID,
		FilePath:       s.RulePatchPath(subID),
		Patch: model.SubscriptionRulePatch{
			Version:        model.RulePatchVersion,
			SubscriptionID: subID,
			Overrides:      []model.SubscriptionRuleOverride{},
			Additions:      []model.SubscriptionRuleAddition{},
		},
	}
	for _, sub := range s.cfg.Subscriptions {
		if sub.ID == subID {
			if sub.RulePatch != nil {
				norm := model.NormalizeSubscriptionRulePatch(subID, *sub.RulePatch)
				info.Patch = norm
			}
			return info, nil
		}
	}
	return info, errors.New("未找到对应订阅源")
}

// SaveRulePatch persists a subscription's rule diff patch to its standalone diff file
// and updates the in-memory subscription state.
func (s *Store) SaveRulePatch(subID string, patch model.SubscriptionRulePatch) (model.SubscriptionRulePatchInfo, error) {
	subID = strings.TrimSpace(subID)
	if subID == "" {
		return model.SubscriptionRulePatchInfo{}, errors.New("订阅 ID 不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	subIdx := -1
	for i := range s.cfg.Subscriptions {
		if s.cfg.Subscriptions[i].ID == subID {
			subIdx = i
			break
		}
	}
	if subIdx == -1 {
		return model.SubscriptionRulePatchInfo{}, errors.New("未找到对应订阅源")
	}

	norm := model.NormalizeSubscriptionRulePatch(subID, patch)
	var toPersist *model.SubscriptionRulePatch
	if !norm.IsEmpty() {
		norm.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
		cp := norm
		toPersist = &cp
	} else {
		norm.UpdatedAt = ""
	}
	if err := s.writeRulePatchFile(subID, toPersist); err != nil {
		return model.SubscriptionRulePatchInfo{}, err
	}
	s.cfg.Subscriptions[subIdx].RulePatch = toPersist
	return model.SubscriptionRulePatchInfo{
		SubscriptionID: subID,
		FilePath:       s.RulePatchPath(subID),
		Patch:          norm,
	}, nil
}

// DeleteRulePatch removes a subscription's on-disk diff file and clears its in-memory patch.
func (s *Store) DeleteRulePatch(subID string) error {
	subID = strings.TrimSpace(subID)
	if subID == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.cfg.Subscriptions {
		if s.cfg.Subscriptions[i].ID == subID {
			s.cfg.Subscriptions[i].RulePatch = nil
		}
	}
	return s.writeRulePatchFile(subID, nil)
}
