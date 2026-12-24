package service

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"proxydeck/internal/model"
)

func (s *ProxyService) ListGroups() []model.ProxyGroup {
	return s.store.Get().ProxyGroups
}

func (s *ProxyService) SaveGroup(grp model.ProxyGroup) (model.ProxyGroup, error) {
	if strings.TrimSpace(grp.Name) == "" {
		return grp, errors.New("请填写代理组名称")
	}
	if len(grp.Members) < 2 {
		return grp, errors.New("代理组至少需要选择 2 个节点")
	}
	if grp.Mode != "chain" {
		grp.Mode = "load-balance"
	}
	if grp.Strategy == "" {
		grp.Strategy = "round-robin"
	}
	if grp.ProbeMethod != "tcp" {
		grp.ProbeMethod = "http"
	}
	grp.ProbeURL = strings.TrimSpace(grp.ProbeURL)
	if grp.ProbeIntervalSec < 0 {
		grp.ProbeIntervalSec = 0
	}
	if grp.ToleranceMs < 0 {
		grp.ToleranceMs = 0
	}
	isNew := grp.ID == ""
	if isNew {
		grp.ID = fmt.Sprintf("grp-%d", time.Now().UnixNano())
	}
	err := s.store.Update(func(cfg *model.Config) error {
		if isNew {
			cfg.ProxyGroups = append([]model.ProxyGroup{grp}, cfg.ProxyGroups...)
			return nil
		}
		for i := range cfg.ProxyGroups {
			if cfg.ProxyGroups[i].ID == grp.ID {
				cfg.ProxyGroups[i] = grp
				return nil
			}
		}
		cfg.ProxyGroups = append([]model.ProxyGroup{grp}, cfg.ProxyGroups...)
		return nil
	})
	if err != nil {
		slog.Error("save proxy group failed", "group_id", grp.ID, "name", grp.Name, "error", err)
		return grp, err
	}
	slog.Info("proxy group saved", "group_id", grp.ID, "name", grp.Name, "mode", grp.Mode, "strategy", grp.Strategy, "members", len(grp.Members))
	_ = s.RebuildRegistry()
	return grp, nil
}

func (s *ProxyService) DeleteGroup(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		next := make([]model.ProxyGroup, 0, len(cfg.ProxyGroups))
		for _, g := range cfg.ProxyGroups {
			if g.ID != id {
				next = append(next, g)
			}
		}
		cfg.ProxyGroups = next
		return nil
	})
	if err != nil {
		slog.Error("delete proxy group failed", "group_id", id, "error", err)
		return err
	}
	slog.Info("proxy group deleted", "group_id", id)
	_ = s.RebuildRegistry()
	return nil
}
