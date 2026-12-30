package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/router"
	"proxydeck/internal/sys"
)

// RuleService manages priority routing rules and the match simulator.
type RuleService struct {
	store    *config.Store
	engine   *router.Engine
	dialer        func(ctx context.Context, network, addr string) (net.Conn, error)
	onChange      func()
	onRulesChange func()
	emit          func(name string, data any)
	geoMu    sync.Mutex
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

// SetOnRulesChange wires a lightweight callback for rule-only changes (toggle/reorder/edit/delete).
// When unset, rule-only changes fall back to SetOnChange.
func (s *RuleService) SetOnRulesChange(fn func()) {
	s.onRulesChange = fn
}

// SetDialer wires a TUN-safe outbound dialer used when downloading GeoDB files.
func (s *RuleService) SetDialer(fn func(ctx context.Context, network, addr string) (net.Conn, error)) {
	s.dialer = fn
}

// GetGeoDBStatus returns the readiness and file sizes of mihomo GeoIP/GeoSite/ASN databases.
func (s *RuleService) GetGeoDBStatus() model.GeoDBStatus {
	return router.GetGeoDBStatus(defaultMihomoHomeDir())
}

// SetEventEmitter wires the frontend event emitter used for live GeoDB download progress.
func (s *RuleService) SetEventEmitter(emit func(name string, data any)) {
	s.emit = emit
}

// UpdateGeoDB downloads or refreshes mihomo GeoIP/GeoSite/ASN databases and recompiles subscription rules.
func (s *RuleService) UpdateGeoDB() (model.GeoDBStatus, error) {
	s.geoMu.Lock()
	defer s.geoMu.Unlock()
	onProgress := func(p model.GeoDBProgress) {
		if s.emit != nil {
			s.emit("geodb:progress", p)
		}
	}
	st, err := router.UpdateGeoDB(context.Background(), defaultMihomoHomeDir(), s.dialer, onProgress)
	cfg := s.store.Get()
	s.engine.SetSubscriptionPolicies(cfg.Subscriptions, cfg.Proxies, defaultMihomoHomeDir())
	if s.onChange != nil {
		s.onChange()
	}
	return st, err
}

func (s *RuleService) applyRules() []model.RoutingRule {
	cfg := s.store.Get()
	s.engine.SetRules(cfg.Rules)
	s.engine.SetSubscriptionPolicies(cfg.Subscriptions, cfg.Proxies, defaultMihomoHomeDir())
	if s.onChange != nil {
		s.onChange()
	}
	return s.engine.Rules()
}

func (s *RuleService) applyRulesOnly() []model.RoutingRule {
	cfg := s.store.Get()
	s.engine.SetRules(cfg.Rules)
	if s.onRulesChange != nil {
		s.onRulesChange()
	} else if s.onChange != nil {
		s.onChange()
	}
	return s.engine.Rules()
}

func defaultMihomoHomeDir() string {
	if base, err := os.UserConfigDir(); err == nil && base != "" {
		return filepath.Join(base, "ProxyDeck", "mihomo")
	}
	return ""
}

func (s *RuleService) ListRules() []model.RoutingRule {
	return s.engine.Rules()
}

// ListRunningProcesses returns deduplicated running OS processes for rule autocomplete.
func (s *RuleService) ListRunningProcesses() []model.SystemProcess {
	return sys.ListRunningProcesses()
}

// ExpandRelatedProcesses expands seed process names across the live parent/child process tree.
func (s *RuleService) ExpandRelatedProcesses(processes []string) model.RelatedProcessesResult {
	return sys.ExpandRelatedProcesses(processes)
}

func (s *RuleService) SaveRule(rule model.RoutingRule) ([]model.RoutingRule, error) {
	rule.Name = strings.TrimSpace(rule.Name)
	rule.Processes = cleanUnique(rule.Processes)
	rule.Dests = cleanUnique(rule.Dests)
	rule.SubscriptionID = strings.TrimSpace(rule.SubscriptionID)
	rule.SubMode = strings.TrimSpace(rule.SubMode)
	rule.OverrideTarget = strings.TrimSpace(rule.OverrideTarget)
	rule.FallbackTarget = strings.TrimSpace(rule.FallbackTarget)
	if len(rule.Dests) == 0 {
		rule.Dests = []string{"*"}
	}
	if (rule.SubMode == "follow" || rule.SubMode == "override") && rule.SubscriptionID != "" {
		rule.Target = "sub-policy:" + rule.SubscriptionID
		if rule.SubMode != "override" {
			rule.OverrideTarget = ""
		}
		if rule.FallbackTarget == "" {
			rule.FallbackTarget = "DIRECT"
		}
	} else {
		rule.SubscriptionID = ""
		rule.SubMode = ""
		rule.OverrideTarget = ""
		rule.FallbackTarget = ""
		if rule.Target == "" || strings.HasPrefix(rule.Target, "sub-policy:") {
			rule.Target = "DIRECT"
		}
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
		hasCatchAllExcluding := func(excludeID string) bool {
			for _, existing := range cfg.Rules {
				if excludeID != "" && existing.ID == excludeID {
					continue
				}
				if model.IsCatchAllRule(existing) {
					return true
				}
			}
			return false
		}
		hasRuleID := func(id string) bool {
			for _, existing := range cfg.Rules {
				if existing.ID == id {
					return true
				}
			}
			return false
		}
		if isNew {
			if model.IsCatchAllRule(rule) && hasCatchAllExcluding("") {
				return errors.New("已存在默认兜底规则，请至少填写适用进程或访问目标")
			}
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
				if model.IsCatchAllRule(cfg.Rules[i]) {
					rule.Processes = []string{}
					rule.Dests = []string{"*"}
					if rule.IsSubscriptionPolicy() {
						rule.Target = "sub-policy:" + rule.SubscriptionID
						if rule.SubMode != "override" {
							rule.OverrideTarget = ""
						}
						if rule.FallbackTarget == "" {
							rule.FallbackTarget = "DIRECT"
						}
						if cfg.Rules[i].ID != model.DefaultRuleID && !hasRuleID(model.DefaultRuleID) {
							rule.ID = model.DefaultRuleID
						}
					} else {
						rule.SubscriptionID = ""
						rule.SubMode = ""
						rule.OverrideTarget = ""
						rule.FallbackTarget = ""
						if rule.Target == "" || strings.HasPrefix(rule.Target, "sub-policy:") {
							rule.Target = cfg.Rules[i].Target
							if rule.Target == "" || strings.HasPrefix(rule.Target, "sub-policy:") {
								rule.Target = "DIRECT"
							}
						}
					}
					if rule.Name == "" {
						rule.Name = model.DefaultRuleName
					}
				} else if model.IsCatchAllRule(rule) && hasCatchAllExcluding(rule.ID) {
					return errors.New("已存在默认兜底规则，请至少填写适用进程或访问目标")
				}
				rule.Hits = cfg.Rules[i].Hits
				cfg.Rules[i] = rule
				return nil
			}
		}
		if model.IsCatchAllRule(rule) && hasCatchAllExcluding("") {
			return errors.New("已存在默认兜底规则，请至少填写适用进程或访问目标")
		}
		cfg.Rules = append(cfg.Rules, rule)
		return nil
	})
	if err != nil {
		slog.Error("save rule failed", "rule_id", rule.ID, "name", rule.Name, "error", err)
		return nil, err
	}
	slog.Info("rule saved", "rule_id", rule.ID, "name", rule.Name, "target", rule.Target, "is_new", isNew)
	return s.applyRulesOnly(), nil
}

func (s *RuleService) DeleteRule(id string) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		catchAllCount := 0
		for _, r := range cfg.Rules {
			if model.IsCatchAllRule(r) {
				catchAllCount++
			}
		}
		next := make([]model.RoutingRule, 0, len(cfg.Rules))
		for _, r := range cfg.Rules {
			if r.ID == id {
				if model.IsCatchAllRule(r) && catchAllCount <= 1 {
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
	return s.applyRulesOnly(), nil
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
	return s.applyRulesOnly(), nil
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
	return s.applyRulesOnly(), nil
}

func (s *RuleService) UpdateRuleTarget(id string, target string) ([]model.RoutingRule, error) {
	err := s.store.Update(func(cfg *model.Config) error {
		for i := range cfg.Rules {
			if cfg.Rules[i].ID == id {
				cfg.Rules[i].Target = target
				if !strings.HasPrefix(target, "sub-policy:") {
					cfg.Rules[i].SubscriptionID = ""
					cfg.Rules[i].SubMode = ""
					cfg.Rules[i].OverrideTarget = ""
					cfg.Rules[i].FallbackTarget = ""
				}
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
	return s.applyRulesOnly(), nil
}

func (s *RuleService) TestMatch(process, domain string) model.RuleMatchResult {
	return s.engine.MatchTest(process, domain)
}

// GetSubscriptionRulePatch returns the diff patch and on-disk diff file path for a subscription.
func (s *RuleService) GetSubscriptionRulePatch(subID string) (model.SubscriptionRulePatchInfo, error) {
	return s.store.GetRulePatch(subID)
}

// SaveSubscriptionRulePatch validates and saves a subscription's rule diff file, then hot-reloads the router.
func (s *RuleService) SaveSubscriptionRulePatch(subID string, patch model.SubscriptionRulePatch) (model.SubscriptionRulePatchInfo, error) {
	norm := model.NormalizeSubscriptionRulePatch(subID, patch)
	for _, ov := range norm.Overrides {
		if ov.Disabled || ov.Rule == "" {
			continue
		}
		if _, _, _, _, ok := model.SplitClashRule(ov.Rule); !ok {
			return model.SubscriptionRulePatchInfo{}, fmt.Errorf("规则格式无效：%s", ov.Rule)
		}
	}
	for _, add := range norm.Additions {
		if _, _, _, _, ok := model.SplitClashRule(add.Rule); !ok {
			return model.SubscriptionRulePatchInfo{}, fmt.Errorf("新增规则格式无效：%s", add.Rule)
		}
	}
	info, err := s.store.SaveRulePatch(subID, norm)
	if err != nil {
		slog.Error("save subscription rule patch failed", "sub_id", subID, "error", err)
		return info, err
	}
	slog.Info(
		"subscription rule patch saved",
		"sub_id", subID,
		"file", info.FilePath,
		"overrides", len(info.Patch.Overrides),
		"additions", len(info.Patch.Additions),
	)
	s.applyRules()
	return info, nil
}

// ResetSubscriptionRulePatch deletes a subscription's rule diff file and restores pure upstream rules.
func (s *RuleService) ResetSubscriptionRulePatch(subID string) (model.SubscriptionRulePatchInfo, error) {
	return s.SaveSubscriptionRulePatch(subID, model.SubscriptionRulePatch{
		Version:        model.RulePatchVersion,
		SubscriptionID: subID,
	})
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
