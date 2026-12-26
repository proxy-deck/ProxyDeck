package config

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"proxydeck/internal/model"
)

func TestSubscriptionRulePatchPersistenceAndMerge(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "proxydeck.db")

	st, err := NewStore(dbPath)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	t.Cleanup(func() {
		if st.DB() != nil {
			_ = st.DB().Close()
		}
	})

	sub := model.Subscription{
		ID:   "sub-1",
		Name: "DemoSub",
		URL:  "https://example.com/sub.yaml",
		Rules: []string{
			"DOMAIN-SUFFIX,openai.com,香港",
			"DOMAIN-SUFFIX,ads.example.com,REJECT",
			"DOMAIN-SUFFIX,removed-later.com,香港",
			"MATCH,兜底选择",
		},
	}
	if err := st.Update(func(cfg *model.Config) error {
		cfg.Subscriptions = []model.Subscription{sub}
		return nil
	}); err != nil {
		t.Fatalf("seed subscription failed: %v", err)
	}

	patch := model.SubscriptionRulePatch{
		Version:        model.RulePatchVersion,
		SubscriptionID: "sub-1",
		Overrides: []model.SubscriptionRuleOverride{
			{
				OrigRule: "DOMAIN-SUFFIX,openai.com,香港",
				Rule:     "DOMAIN-SUFFIX,openai.com,美国",
			},
			{
				OrigRule: "DOMAIN-SUFFIX,ads.example.com,REJECT",
				Disabled: true,
			},
			{
				OrigRule: "DOMAIN-SUFFIX,removed-later.com,香港",
				Rule:     "DOMAIN-SUFFIX,removed-later.com,DIRECT",
			},
		},
		Additions: []model.SubscriptionRuleAddition{
			{ID: "add-1", Rule: "DOMAIN-SUFFIX,custom-top.dev,DIRECT", Position: model.RuleAddPosTop, Enabled: true},
			{ID: "add-2", Rule: "DOMAIN-SUFFIX,custom-mid.dev,新加坡", Position: model.RuleAddPosBeforeMatch, Enabled: true},
			{ID: "add-3", Rule: "DOMAIN-SUFFIX,disabled-add.dev,DIRECT", Position: model.RuleAddPosTop, Enabled: false},
		},
	}

	info, err := st.SaveRulePatch("sub-1", patch)
	if err != nil {
		t.Fatalf("SaveRulePatch failed: %v", err)
	}
	if _, err := os.Stat(info.FilePath); err != nil {
		t.Fatalf("expected diff file %s to exist: %v", info.FilePath, err)
	}

	// Reload store from disk and verify RulePatch is hydrated from diff file.
	_ = st.DB().Close()
	st2, err := NewStore(dbPath)
	if err != nil {
		t.Fatalf("reload NewStore failed: %v", err)
	}
	t.Cleanup(func() {
		if st2.DB() != nil {
			_ = st2.DB().Close()
		}
	})

	loaded := st2.Get()
	if len(loaded.Subscriptions) != 1 || loaded.Subscriptions[0].RulePatch == nil {
		t.Fatalf("expected hydrated RulePatch after reload, got %+v", loaded.Subscriptions)
	}

	// Simulate an upstream subscription refresh where:
	// - openai.com target changed upstream (香港 -> 日本), user edit (美国) must still win via matchKey
	// - ads.example.com unchanged, must stay disabled
	// - removed-later.com was removed upstream, user edit must be preserved before MATCH
	// - github.com is brand new upstream, must appear cleanly
	if err := st2.Update(func(cfg *model.Config) error {
		cfg.Subscriptions[0].Rules = []string{
			"DOMAIN-SUFFIX,github.com,自动选择",
			"DOMAIN-SUFFIX,openai.com,日本",
			"DOMAIN-SUFFIX,ads.example.com,REJECT",
			"MATCH,兜底选择",
		}
		return nil
	}); err != nil {
		t.Fatalf("simulate subscription sync failed: %v", err)
	}

	afterSync := st2.Get().Subscriptions[0]
	gotEffective := afterSync.EffectiveRules()
	wantEffective := []string{
		"DOMAIN-SUFFIX,custom-top.dev,DIRECT",
		"DOMAIN-SUFFIX,github.com,自动选择",
		"DOMAIN-SUFFIX,openai.com,美国",
		"DOMAIN-SUFFIX,removed-later.com,DIRECT",
		"DOMAIN-SUFFIX,custom-mid.dev,新加坡",
		"MATCH,兜底选择",
	}
	if !reflect.DeepEqual(gotEffective, wantEffective) {
		t.Fatalf("EffectiveRules mismatch after upstream sync:\ngot:  %#v\nwant: %#v", gotEffective, wantEffective)
	}

	// Saving an empty patch removes the diff file and restores pure upstream rules.
	if _, err := st2.SaveRulePatch("sub-1", model.SubscriptionRulePatch{}); err != nil {
		t.Fatalf("reset SaveRulePatch failed: %v", err)
	}
	if _, err := os.Stat(info.FilePath); !os.IsNotExist(err) {
		t.Fatalf("expected diff file %s to be deleted after reset, err=%v", info.FilePath, err)
	}
	restored := st2.Get().Subscriptions[0].EffectiveRules()
	wantRestored := []string{
		"DOMAIN-SUFFIX,github.com,自动选择",
		"DOMAIN-SUFFIX,openai.com,日本",
		"DOMAIN-SUFFIX,ads.example.com,REJECT",
		"MATCH,兜底选择",
	}
	if !reflect.DeepEqual(restored, wantRestored) {
		t.Fatalf("EffectiveRules mismatch after reset:\ngot:  %#v\nwant: %#v", restored, wantRestored)
	}
}
