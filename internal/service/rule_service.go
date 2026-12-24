package service

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/router"
)

// RuleService manages priority routing rules and the match simulator.
type RuleService struct {
	store    *config.Store
	engine   *router.Engine
	onChange func()
}

func NewRuleService(store *config.Store, engine *router.Engine) *RuleService {
	return &RuleService{
		store:  store,
		engine: engine,
	}
}

func (s *RuleService) SetOnChange(fn func()) {
	s.onChange = fn
}

func (s *RuleService) applyRules() []model.RoutingRule {
	s.engine.SetRules(s.store.Get().Rules)
	if s.onChange != nil {
		s.onChange()
	}
	return s.engine.Rules()
}

func (s *RuleService) ListRules() []model.RoutingRule {
	return s.engine.Rules()
}

func (s *RuleService) SaveRule(rule model.RoutingRule) ([]model.RoutingRule, error) {
	rule.Name = strings.TrimSpace(rule.Name)
	rule.Processes = cleanUnique(rule.Processes)
	rule.Dests = cleanUnique(rule.Dests)
	if len(rule.Dests) == 0 {
		rule.Dests = []string{"*"}
	}
	if rule.Target == "" {
		rule.Target = "DIRECT"
	}
	if rule.Name == "" {
		rule.Name = model.RuleDisplayName(rule)
	}

	isNew := rule.ID == ""
	if isNew {
		rule.ID = fmt.Sprintf("r-%d", time.Now().UnixNano())
		rule.Enabled = true
	}

	err := s.store.Update(func(cfg *model.Config) error {
		if isNew {
			// Insert above bottom catch-all rule.
			lastIdx := len(cfg.Rules) - 1
			if lastIdx >= 0 && model.IsCatchAllRule(cfg.Rules[lastIdx]) {
				next := make([]model.RoutingRule, 0, len(cfg.Rules)+1)
				next = append(next, cfg.Rules[:lastIdx]...)
				next = append(next, rule)
				next = append(next, cfg.Rules[lastIdx:]...)
				cfg.Rules = next
			} else {
				cfg.Rules = append(cfg.Rules, rule)
			}
			return nil
		}
		for i := range cfg.Rules {
			if cfg.Rules[i].ID == rule.ID {
				rule.Hits = cfg.Rules[i].Hits
				cfg.Rules[i] = rule
				return nil
			}
		}
		cfg.Rules = append(cfg.Rules, rule)
		return nil
	})
	if err != nil {
		slog.Error("save rule failed", "rule_id", rule.ID, "name", rule.Name, "error", err)
		return nil, err
	}
	slog.Info("rule saved", "rule_id", rule.ID, "name", rule.Name, "target", rule.Target, "is_new", isNew)
	return s.applyRules(), nil
}

func (s *RuleService) DeleteRule(id string) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		next := make([]model.RoutingRule, 0, len(cfg.Rules))
		for _, r := range cfg.Rules {
			if r.ID == id {
				if model.IsCatchAllRule(r) {
					return errors.New("默认兜底规则不可删除")
				}
				continue
			}
			next = append(next, r)
		}
		cfg.Rules = next
		return nil
	})
	if err != nil {
		slog.Error("delete rule failed", "rule_id", id, "error", err)
		return nil, err
	}
	slog.Info("rule deleted", "rule_id", id)
	return s.applyRules(), nil
}

func (s *RuleService) ReorderRules(orderedIDs []string) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		byID := make(map[string]model.RoutingRule, len(cfg.Rules))
		for _, r := range cfg.Rules {
			byID[r.ID] = r
		}
		seen := make(map[string]bool)
		var normal, catchAll []model.RoutingRule
		for _, id := range orderedIDs {
			r, ok := byID[id]
			if !ok || seen[id] {
				continue
			}
			seen[id] = true
			if model.IsCatchAllRule(r) {
				catchAll = append(catchAll, r)
			} else {
				normal = append(normal, r)
			}
		}
		for _, r := range cfg.Rules {
			if seen[r.ID] {
				continue
			}
			if model.IsCatchAllRule(r) {
				catchAll = append(catchAll, r)
			} else {
				normal = append(normal, r)
			}
		}
		cfg.Rules = append(normal, catchAll...)
		return nil
	})
	if err != nil {
		slog.Error("reorder rules failed", "error", err)
		return nil, err
	}
	slog.Info("rules reordered", "count", len(orderedIDs))
	return s.applyRules(), nil
}

func (s *RuleService) ToggleRule(id string, enabled bool) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Rules {
			if cfg.Rules[i].ID == id {
				cfg.Rules[i].Enabled = enabled
				return nil
			}
		}
		return errors.New("未找到规则")
	})
	if err != nil {
		slog.Error("toggle rule failed", "rule_id", id, "enabled", enabled, "error", err)
		return nil, err
	}
	slog.Info("rule toggled", "rule_id", id, "enabled", enabled)
	return s.applyRules(), nil
}

func (s *RuleService) UpdateRuleTarget(id string, target string) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Rules {
			if cfg.Rules[i].ID == id {
				cfg.Rules[i].Target = target
				return nil
			}
		}
		return errors.New("未找到规则")
	})
	if err != nil {
		slog.Error("update rule target failed", "rule_id", id, "target", target, "error", err)
		return nil, err
	}
	slog.Info("rule target updated", "rule_id", id, "target", target)
	return s.applyRules(), nil
}

func (s *RuleService) TestMatch(process, domain string) model.RuleMatchResult {
	return s.engine.MatchTest(process, domain)
}

func cleanUnique(items []string) []string {
	seen := make(map[string]bool)
	out := make([]string, 0, len(items))
	for _, raw := range items {
		v := strings.TrimSpace(raw)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}
