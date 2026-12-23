package router

import (
	"testing"

	"proxydeck/internal/model"
)

func TestRouterMatchingAndOrder(t *testing.T) {
	rules := []model.RoutingRule{
		{ID: "r1", Processes: []string{"chrome.exe", "brave.exe"}, Dests: []string{"*.xxx.com"}, Target: "proxy-c", Enabled: true},
		{ID: "r2", Processes: []string{"chrome.exe"}, Dests: []string{"*"}, Target: "proxy-a", Enabled: true},
		{ID: "r3", Processes: []string{}, Dests: []string{"*.cn", "192.168.0.0/16"}, Target: "DIRECT", Enabled: true},
		{ID: "r4", Processes: []string{}, Dests: []string{"*"}, Target: "REJECT", Enabled: true},
	}
	eng := NewEngine(rules, func(id string) string { return "label:" + id })

	// Higher priority specific rule wins.
	r, idx, ok := eng.Match("chrome.exe", "api.xxx.com", "")
	if !ok || r.ID != "r1" || idx != 1 || r.Hits != 1 {
		t.Fatalf("expected r1 #1 hits=1, got %+v idx=%d ok=%v", r, idx, ok)
	}

	// Fallback chrome rule.
	res := eng.MatchTest("CHROME.EXE", "github.com")
	if !res.Matched || res.Rule.ID != "r2" || res.Index != 2 {
		t.Fatalf("expected r2 #2, got %+v", res)
	}
	// MatchTest must not increment hit counter.
	if eng.HitsSnapshot()["r2"] != 0 {
		t.Fatalf("MatchTest mutated hit counter")
	}

	// CIDR rule matches IP regardless of process.
	r, idx, ok = eng.Match("curl", "", "192.168.12.5")
	if !ok || r.ID != "r3" || idx != 3 {
		t.Fatalf("expected r3 #3 for CIDR, got %+v idx=%d", r, idx)
	}

	// Reordering with catch-all passed first still pins catch-all at bottom.
	eng.SetRules([]model.RoutingRule{rules[3], rules[2], rules[0]})
	got := eng.Rules()
	if !model.IsCatchAllRule(got[len(got)-1]) {
		t.Fatalf("catch-all rule must stay at bottom: %+v", got)
	}
	if label := FormatRuleLabel(6, rules[3]); label != "#6 "+model.DefaultRuleName {
		t.Fatalf("catch-all rule label should be %q, got %q", "#6 "+model.DefaultRuleName, label)
	}
	named := model.RoutingRule{Name: "公司内网直连", Dests: []string{"*"}}
	if label := FormatRuleLabel(1, named); label != "#1 公司内网直连" {
		t.Fatalf("named rule label should include index and name, got %q", label)
	}
}
