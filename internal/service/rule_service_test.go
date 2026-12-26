package service

import (
	"path/filepath"
	"testing"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/router"
)

func newTestRuleService(t *testing.T) (*config.Store, *RuleService) {
	t.Helper()
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	engine := router.NewEngine(store.Get().Rules, nil)
	return store, NewRuleService(store, engine)
}

func TestSaveRuleRejectsDuplicateCatchAll(t *testing.T) {
	store, svc := newTestRuleService(t)

	// New rule with empty processes and empty/wildcard dests must be rejected.
	if _, err := svc.SaveRule(model.RoutingRule{
		Processes: []string{},
		Dests:     []string{"*"},
		Target:    "DIRECT",
	}); err == nil {
		t.Fatal("expected error when creating a duplicate catch-all rule")
	}

	// Normal rule can be created.
	rules, err := svc.SaveRule(model.RoutingRule{
		Name:      "Chrome",
		Processes: []string{"chrome.exe"},
		Dests:     []string{"*"},
		Target:    "DIRECT",
	})
	if err != nil {
		t.Fatalf("save normal rule: %v", err)
	}
	var normalID string
	for _, r := range rules {
		if r.Name == "Chrome" {
			normalID = r.ID
			break
		}
	}
	if normalID == "" {
		t.Fatal("normal rule not found after save")
	}

	// Editing a normal rule into a catch-all rule must be rejected.
	if _, err := svc.SaveRule(model.RoutingRule{
		ID:        normalID,
		Name:      "Chrome",
		Processes: []string{},
		Dests:     []string{"*"},
		Target:    "DIRECT",
	}); err == nil {
		t.Fatal("expected error when editing a normal rule into a duplicate catch-all rule")
	}

	// Editing the existing default catch-all rule remains allowed.
	var defaultID string
	for _, r := range store.Get().Rules {
		if model.IsCatchAllRule(r) {
			defaultID = r.ID
			break
		}
	}
	if _, err := svc.SaveRule(model.RoutingRule{
		ID:     defaultID,
		Target: "DIRECT",
	}); err != nil {
		t.Fatalf("expected editing existing catch-all rule to succeed, got %v", err)
	}
}

func TestSaveRuleAllowsSubscriptionPolicyWithEmptyProcesses(t *testing.T) {
	_, svc := newTestRuleService(t)
	rules, err := svc.SaveRule(model.RoutingRule{
		Name:           "Sub Policy",
		Processes:      []string{},
		Dests:          []string{"*"},
		SubscriptionID: "sub-1",
		SubMode:        "follow",
	})
	if err != nil {
		t.Fatalf("expected subscription policy with empty processes to succeed, got %v", err)
	}
	found := false
	for _, r := range rules {
		if r.Name == "Sub Policy" {
			found = true
			if model.IsCatchAllRule(r) {
				t.Fatal("subscription policy rule must not be classified as catch-all")
			}
		}
	}
	if !found {
		t.Fatal("saved subscription policy rule not found")
	}
}

func TestDeleteRuleAllowsRemovingDuplicateCatchAll(t *testing.T) {
	store, svc := newTestRuleService(t)

	// Seed a duplicate catch-all rule alongside the existing default rule.
	if err := store.Update(func(cfg *model.Config) error {
		dup := model.RoutingRule{
			ID:        "r-dup-catchall",
			Name:      model.DefaultRuleName,
			Processes: []string{},
			Dests:     []string{"*"},
			Target:    "DIRECT",
			Enabled:   true,
		}
		cfg.Rules = append([]model.RoutingRule{dup}, cfg.Rules...)
		return nil
	}); err != nil {
		t.Fatalf("seed duplicate catch-all: %v", err)
	}

	// Deleting the duplicate catch-all rule should succeed.
	rules, err := svc.DeleteRule("r-dup-catchall")
	if err != nil {
		t.Fatalf("expected deleting duplicate catch-all to succeed, got %v", err)
	}

	var remainingCatchAll string
	for _, r := range rules {
		if model.IsCatchAllRule(r) {
			if remainingCatchAll != "" {
				t.Fatal("expected only one catch-all rule remaining")
			}
			remainingCatchAll = r.ID
		}
	}
	if remainingCatchAll == "" {
		t.Fatal("expected one catch-all rule to remain")
	}

	// Deleting the sole remaining catch-all rule must be rejected.
	if _, err := svc.DeleteRule(remainingCatchAll); err == nil {
		t.Fatal("expected error when deleting the sole catch-all rule")
	}
}

func TestSaveRuleAllowsCatchAllSubscriptionPolicy(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	engine := router.NewEngine(store.Get().Rules, nil)
	svc := NewRuleService(store, engine)

	// Add a normal rule above the default catch-all.
	if _, err := svc.SaveRule(model.RoutingRule{
		Name:      "Claude",
		Processes: []string{"claude"},
		Dests:     []string{"*"},
		Target:    "DIRECT",
	}); err != nil {
		t.Fatalf("save normal rule: %v", err)
	}

	// Switch the default catch-all rule to follow a Clash subscription's policy.
	rules, err := svc.SaveRule(model.RoutingRule{
		ID:             model.DefaultRuleID,
		Name:           model.DefaultRuleName,
		Processes:      []string{"should-be-ignored"},
		Dests:          []string{"example.com"},
		SubscriptionID: "sub-clash",
		SubMode:        "follow",
		Note:           "走订阅分流",
	})
	if err != nil {
		t.Fatalf("save catch-all with subscription policy: %v", err)
	}
	if len(rules) != 2 {
		t.Fatalf("expected 2 rules, got %d", len(rules))
	}
	last := rules[len(rules)-1]
	if last.ID != model.DefaultRuleID {
		t.Fatalf("expected catch-all at bottom with ID %q, got %q", model.DefaultRuleID, last.ID)
	}
	if !model.IsCatchAllRule(last) {
		t.Fatalf("expected catch-all with subscription policy to remain IsCatchAllRule: %+v", last)
	}
	if !last.IsSubscriptionPolicy() || last.SubscriptionID != "sub-clash" || last.SubMode != "follow" {
		t.Fatalf("unexpected subscription policy fields: %+v", last)
	}
	if last.Target != "sub-policy:sub-clash" {
		t.Fatalf("expected target sub-policy:sub-clash, got %q", last.Target)
	}
	if len(last.Processes) != 0 || len(last.Dests) != 1 || last.Dests[0] != "*" {
		t.Fatalf("expected catch-all matchers to remain wildcard, got processes=%v dests=%v", last.Processes, last.Dests)
	}

	// Catch-all with subscription policy must still be undeletable.
	if _, err := svc.DeleteRule(model.DefaultRuleID); err == nil {
		t.Fatal("expected deleting catch-all subscription policy rule to fail")
	}

	// Reloading store from disk must keep the single catch-all rule at the bottom without duplicating it.
	reloadedStore, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	reloadedRules := reloadedStore.Get().Rules
	if len(reloadedRules) != 2 {
		t.Fatalf("expected 2 rules after reload, got %d: %+v", len(reloadedRules), reloadedRules)
	}
	if reloadedRules[1].ID != model.DefaultRuleID || !reloadedRules[1].IsSubscriptionPolicy() {
		t.Fatalf("expected subscription-policy catch-all preserved at bottom after reload, got %+v", reloadedRules[1])
	}

	// Switching catch-all to override mode and then back to a fixed target must work cleanly.
	rules, err = svc.SaveRule(model.RoutingRule{
		ID:             model.DefaultRuleID,
		Name:           model.DefaultRuleName,
		SubscriptionID: "sub-clash",
		SubMode:        "override",
		OverrideTarget: "grp-jp",
	})
	if err != nil {
		t.Fatalf("save catch-all override mode: %v", err)
	}
	last = rules[len(rules)-1]
	if last.SubMode != "override" || last.OverrideTarget != "grp-jp" {
		t.Fatalf("unexpected override catch-all: %+v", last)
	}

	rules, err = svc.SaveRule(model.RoutingRule{
		ID:     model.DefaultRuleID,
		Name:   model.DefaultRuleName,
		Target: "DIRECT",
	})
	if err != nil {
		t.Fatalf("switch catch-all back to DIRECT: %v", err)
	}
	last = rules[len(rules)-1]
	if last.IsSubscriptionPolicy() || last.Target != "DIRECT" || last.SubscriptionID != "" || last.SubMode != "" {
		t.Fatalf("expected catch-all reset to DIRECT, got %+v", last)
	}
}
