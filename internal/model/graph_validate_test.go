package model

import (
	"strings"
	"testing"
)

func TestMigrateLegacyProxyGroupsPreservesIDsAndLinks(t *testing.T) {
	groups := []ProxyGroup{
		{
			ID:               "grp-lb",
			Name:             "香港优选",
			Mode:             "load-balance",
			Strategy:         "lowest-latency",
			Members:          []string{"p-1", "p-2"},
			Remark:           "main",
			ProbeIntervalSec: 120,
			ProbeMethod:      "tcp",
			ProbeURL:         "http://example.com/204",
			ToleranceMs:      40,
		},
		{
			ID:      "grp-chain",
			Name:    "全球链",
			Mode:    "chain",
			Members: []string{"grp-lb", "p-3"},
		},
	}

	graphs := MigrateLegacyProxyGroups(groups)
	if len(graphs) != 2 {
		t.Fatalf("expected 2 migrated graphs, got %d", len(graphs))
	}

	lb := graphs[0]
	if lb.ID != "grp-lb" || lb.Kind != GraphKindLoadBalance || lb.LoadBalance == nil {
		t.Fatalf("unexpected lb graph: %+v", lb)
	}
	if lb.LoadBalance.Strategy != "lowest-latency" || lb.LoadBalance.ProbeIntervalSec != 120 || lb.LoadBalance.ProbeMethod != "tcp" || lb.LoadBalance.ToleranceMs != 40 {
		t.Fatalf("unexpected lb config: %+v", lb.LoadBalance)
	}
	branches, ready, reason := ExtractWiredLBBranches(lb)
	if !ready || len(branches) != 2 {
		t.Fatalf("expected ready LB with 2 branches, got ready=%v len=%d reason=%s", ready, len(branches), reason)
	}

	ch := graphs[1]
	if ch.ID != "grp-chain" || ch.Kind != GraphKindChain || ch.LoadBalance != nil {
		t.Fatalf("unexpected chain graph: %+v", ch)
	}
	hops, ready, reason := ExtractWiredChain(ch)
	if !ready || len(hops) != 2 {
		t.Fatalf("expected ready Chain with 2 hops, got ready=%v len=%d reason=%s", ready, len(hops), reason)
	}
	if hops[0].Kind != CanvasNodeKindGraph || hops[0].TargetID != "grp-lb" {
		t.Fatalf("expected cross-group reference migrated to graph node, got %+v", hops[0])
	}
	if hops[1].Kind != CanvasNodeKindProxy || hops[1].TargetID != "p-3" {
		t.Fatalf("expected proxy leaf node, got %+v", hops[1])
	}
}

func TestDetectGraphCyclesAndDiamondDAG(t *testing.T) {
	// Self loop: A -> A
	selfLoop := []ProxyGraph{
		{
			ID:    "a",
			Name:  "chainA",
			Kind:  GraphKindChain,
			Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "a"}},
		},
	}
	if err := DetectGraphCycles(selfLoop); err == nil || !strings.Contains(err.Error(), "chainA") {
		t.Fatalf("expected self-loop cycle error, got %v", err)
	}

	// 2-cycle: A -> B -> A
	twoCycle := []ProxyGraph{
		{
			ID:    "a",
			Name:  "chain0",
			Kind:  GraphKindChain,
			Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "b"}},
		},
		{
			ID:    "b",
			Name:  "lb1",
			Kind:  GraphKindLoadBalance,
			Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "a"}},
		},
	}
	if err := DetectGraphCycles(twoCycle); err == nil || !strings.Contains(err.Error(), "chain0") || !strings.Contains(err.Error(), "lb1") {
		t.Fatalf("expected 2-cycle error mentioning both graphs, got %v", err)
	}

	// 3-cycle: A -> B -> C -> A
	threeCycle := []ProxyGraph{
		{ID: "a", Name: "A", Kind: GraphKindChain, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "b"}}},
		{ID: "b", Name: "B", Kind: GraphKindLoadBalance, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "c"}}},
		{ID: "c", Name: "C", Kind: GraphKindChain, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "a"}}},
	}
	if err := DetectGraphCycles(threeCycle); err == nil {
		t.Fatalf("expected 3-cycle error, got nil")
	}

	// Valid diamond DAG: A -> B, A -> C, B -> D, C -> D
	diamond := []ProxyGraph{
		{ID: "a", Name: "A", Kind: GraphKindLoadBalance, Nodes: []GraphCanvasNode{
			{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "b"},
			{ID: "n2", Kind: CanvasNodeKindGraph, TargetID: "c"},
		}},
		{ID: "b", Name: "B", Kind: GraphKindChain, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "d"}}},
		{ID: "c", Name: "C", Kind: GraphKindChain, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "d"}}},
		{ID: "d", Name: "D", Kind: GraphKindLoadBalance, Nodes: []GraphCanvasNode{{ID: "n1", Kind: CanvasNodeKindProxy, TargetID: "p1"}}},
	}
	if err := DetectGraphCycles(diamond); err != nil {
		t.Fatalf("expected diamond DAG to pass, got %v", err)
	}
}

func TestValidateChainDraftAndRejectFork(t *testing.T) {
	// Unwired draft chain should be allowed on save.
	draft := NormalizeProxyGraph(ProxyGraph{
		ID:   "c1",
		Name: "chain0",
		Kind: GraphKindChain,
		Nodes: []GraphCanvasNode{
			{ID: "n1", Kind: CanvasNodeKindProxy, TargetID: "p1"},
			{ID: "n2", Kind: CanvasNodeKindProxy, TargetID: "p2"},
		},
		Edges: []GraphEdge{},
	})
	if err := ValidateGraphTopologyForSave(nil, draft); err != nil {
		t.Fatalf("expected draft chain allowed, got %v", err)
	}
	if _, ready, _ := ExtractWiredChain(draft); ready {
		t.Fatalf("expected draft chain ready=false")
	}

	// Forking chain should be rejected on save.
	forked := NormalizeProxyGraph(ProxyGraph{
		ID:   "c2",
		Name: "forked",
		Kind: GraphKindChain,
		Nodes: []GraphCanvasNode{
			{ID: "n1", Kind: CanvasNodeKindProxy, TargetID: "p1"},
			{ID: "n2", Kind: CanvasNodeKindProxy, TargetID: "p2"},
		},
		Edges: []GraphEdge{
			{ID: "e1", Source: GraphEntryNodeID, Target: "n1"},
			{ID: "e2", Source: GraphEntryNodeID, Target: "n2"},
		},
	})
	if err := ValidateGraphTopologyForSave(nil, forked); err == nil {
		t.Fatalf("expected forked chain to be rejected")
	}

	// Internal loop inside chain canvas should be rejected.
	looped := NormalizeProxyGraph(ProxyGraph{
		ID:   "c3",
		Name: "looped",
		Kind: GraphKindChain,
		Nodes: []GraphCanvasNode{
			{ID: "n1", Kind: CanvasNodeKindProxy, TargetID: "p1"},
			{ID: "n2", Kind: CanvasNodeKindProxy, TargetID: "p2"},
		},
		Edges: []GraphEdge{
			{ID: "e1", Source: "n1", Target: "n2"},
			{ID: "e2", Source: "n2", Target: "n1"},
		},
	})
	if err := ValidateGraphTopologyForSave(nil, looped); err == nil {
		t.Fatalf("expected internal chain loop to be rejected")
	}
}

func TestFindGraphReferences(t *testing.T) {
	cfg := Config{
		ProxyGraphs: []ProxyGraph{
			{ID: "lb1", Name: "LB1", Kind: GraphKindLoadBalance},
			{
				ID:   "chain0",
				Name: "Chain0",
				Kind: GraphKindChain,
				Nodes: []GraphCanvasNode{
					{ID: "n1", Kind: CanvasNodeKindGraph, TargetID: "lb1"},
				},
			},
		},
		Rules: []RoutingRule{
			{ID: "r1", Name: "RuleTarget", Target: "lb1"},
			{ID: "r2", Name: "RuleOverride", OverrideTarget: "lb1"},
			{ID: "r3", Name: "RuleFallback", FallbackTarget: "lb1"},
			{ID: "r4", Name: "Unrelated", Target: "DIRECT"},
		},
		Subscriptions: []Subscription{
			{ID: "sub-1", Name: "SubUsingLB", ProxyID: "lb1"},
			{ID: "sub-2", Name: "SubDirect", ProxyID: ""},
		},
		DNS: DNSConfig{DohProxyID: "lb1"},
	}

	refs := FindGraphReferences(cfg, "lb1")
	if !refs.HasAny() {
		t.Fatalf("expected references to be detected")
	}
	if len(refs.GraphIDs) != 1 || refs.GraphIDs[0] != "chain0" {
		t.Fatalf("unexpected graph refs: %+v", refs.GraphIDs)
	}
	if len(refs.RuleIDs) != 3 {
		t.Fatalf("expected 3 rule refs, got %+v", refs.RuleIDs)
	}
	if len(refs.SubscriptionIDs) != 1 || refs.SubscriptionIDs[0] != "sub-1" || refs.SubscriptionNames[0] != "SubUsingLB" {
		t.Fatalf("unexpected subscription refs: ids=%+v names=%+v", refs.SubscriptionIDs, refs.SubscriptionNames)
	}
	if !refs.UsedByDNS {
		t.Fatalf("expected UsedByDNS=true")
	}
	errMsg := refs.FormatError("LB1").Error()
	for _, want := range []string{"Chain0", "RuleTarget", "RuleOverride", "RuleFallback", "SubUsingLB", "DNS"} {
		if !strings.Contains(errMsg, want) {
			t.Fatalf("expected %q in error %q", want, errMsg)
		}
	}

	unreferenced := FindGraphReferences(cfg, "chain0")
	if unreferenced.HasAny() {
		t.Fatalf("expected chain0 unreferenced, got %+v", unreferenced)
	}
}

func TestBuildAndSyncSubscriptionGraphsFiltersSelectAndFallback(t *testing.T) {
	sub := Subscription{
		ID:   "sub-1",
		Name: "DemoSub",
		ProxyGroups: []SubscriptionProxyGroup{
			{Name: "节点选择", Type: "select", Proxies: []string{"自动选择", "HK-1"}},
			{Name: "故障转移", Type: "fallback", Proxies: []string{"HK-1", "JP-1"}},
			{Name: "自动选择", Type: "url-test", Proxies: []string{"HK-1", "JP-1", "节点选择"}, URL: "http://example.com/204", Interval: 300, Tolerance: 50},
			{Name: "均衡池", Type: "load-balance", Strategy: "consistent-hashing", Proxies: []string{"HK-1", "JP-1"}},
			{Name: "中转链", Type: "relay", Proxies: []string{"自动选择", "JP-1"}},
		},
	}
	proxies := []ProxyNode{
		{ID: "p-hk", Name: "HK-1", SubscriptionID: "sub-1", Source: "DemoSub"},
		{ID: "p-jp", Name: "JP-1", SubscriptionID: "sub-1", Source: "DemoSub"},
	}

	graphs := BuildSubscriptionGraphs(sub, proxies)
	if len(graphs) != 3 {
		t.Fatalf("expected 3 converted graphs (url-test, load-balance, relay), got %d: %+v", len(graphs), graphs)
	}

	byID := make(map[string]ProxyGraph, len(graphs))
	for _, g := range graphs {
		byID[g.ID] = g
		if g.SubscriptionID != "sub-1" || g.Source != "DemoSub" {
			t.Fatalf("missing subscription metadata on %+v", g)
		}
	}

	auto, ok := byID[SubscriptionGraphID("sub-1", "自动选择")]
	if !ok || auto.Kind != GraphKindLoadBalance || auto.LoadBalance == nil || auto.LoadBalance.Strategy != "lowest-latency" || auto.LoadBalance.ToleranceMs != 50 {
		t.Fatalf("unexpected url-test graph: %+v", auto)
	}
	if auto.Probe == nil || auto.Probe.IntervalSec != 300 || auto.LoadBalance.ProbeIntervalSec != 300 {
		t.Fatalf("expected url-test probe interval 300 preserved, got probe=%+v lb=%+v", auto.Probe, auto.LoadBalance)
	}
	// select reference inside url-test must be filtered out -> only HK-1 and JP-1 remain
	if len(auto.Nodes) != 2 {
		t.Fatalf("expected 2 nodes in url-test graph, got %d: %+v", len(auto.Nodes), auto.Nodes)
	}

	lb, ok := byID[SubscriptionGraphID("sub-1", "均衡池")]
	if !ok || lb.LoadBalance == nil || lb.LoadBalance.Strategy != "least-conn" {
		t.Fatalf("unexpected load-balance graph: %+v", lb)
	}

	relay, ok := byID[SubscriptionGraphID("sub-1", "中转链")]
	if !ok || relay.Kind != GraphKindChain || len(relay.Nodes) != 2 {
		t.Fatalf("unexpected relay graph: %+v", relay)
	}
	if relay.Nodes[0].Kind != CanvasNodeKindGraph || relay.Nodes[0].TargetID != auto.ID {
		t.Fatalf("expected relay hop 0 to reference converted url-test graph, got %+v", relay.Nodes[0])
	}

	// SyncSubscriptionGraphs must preserve custom graphs and replace subscription graphs cleanly.
	cfg := Config{
		Subscriptions: []Subscription{sub},
		Proxies:       proxies,
		ProxyGraphs: []ProxyGraph{
			{ID: "custom-1", Name: "MyGraph", Kind: GraphKindChain},
			{ID: "sub-graph:stale:old", Name: "Stale", Kind: GraphKindLoadBalance, SubscriptionID: "stale"},
		},
	}
	SyncSubscriptionGraphs(&cfg)
	if len(cfg.ProxyGraphs) != 4 {
		t.Fatalf("expected 1 custom + 3 sub graphs, got %d", len(cfg.ProxyGraphs))
	}
	if cfg.ProxyGraphs[0].ID != "custom-1" {
		t.Fatalf("expected custom graph preserved first, got %s", cfg.ProxyGraphs[0].ID)
	}
}

func TestNormalizeProxyGraphProbeConfig(t *testing.T) {
	// Chain graph keeps its own Probe settings (method, url, interval, clamped timeout).
	ch := NormalizeProxyGraph(ProxyGraph{
		ID:   "ch-probe",
		Name: "ChainProbe",
		Kind: GraphKindChain,
		Probe: &GraphProbeConfig{
			Method:      "tcp",
			URL:         "  https://example.com:443  ",
			IntervalSec: 120,
			TimeoutSec:  999,
		},
	})
	if ch.Probe == nil || ch.Probe.Method != "tcp" || ch.Probe.URL != "https://example.com:443" || ch.Probe.IntervalSec != 120 || ch.Probe.TimeoutSec != 120 {
		t.Fatalf("unexpected chain probe config: %+v", ch.Probe)
	}

	// Legacy LB graph without Probe hydrates Probe from LoadBalance.
	lbLegacy := NormalizeProxyGraph(ProxyGraph{
		ID:   "lb-legacy",
		Name: "LBLegacy",
		Kind: GraphKindLoadBalance,
		LoadBalance: &LoadBalanceConfig{
			Strategy:         "lowest-latency",
			ProbeMethod:      "tcp",
			ProbeURL:         "http://1.1.1.1/204",
			ProbeIntervalSec: 45,
		},
	})
	if lbLegacy.Probe == nil || lbLegacy.Probe.Method != "tcp" || lbLegacy.Probe.URL != "http://1.1.1.1/204" || lbLegacy.Probe.IntervalSec != 45 {
		t.Fatalf("expected hydrated probe from legacy LB config, got %+v", lbLegacy.Probe)
	}

	// LB graph with Probe mirrors back onto LoadBalance.
	lbMirrored := NormalizeProxyGraph(ProxyGraph{
		ID:   "lb-mirror",
		Name: "LBMirror",
		Kind: GraphKindLoadBalance,
		Probe: &GraphProbeConfig{
			Method:      "tcp",
			URL:         "http://custom.test/204",
			IntervalSec: 90,
			TimeoutSec:  15,
		},
	})
	if lbMirrored.LoadBalance == nil || lbMirrored.LoadBalance.ProbeMethod != "tcp" || lbMirrored.LoadBalance.ProbeURL != "http://custom.test/204" || lbMirrored.LoadBalance.ProbeIntervalSec != 90 {
		t.Fatalf("expected LB fields mirrored from Probe, got %+v", lbMirrored.LoadBalance)
	}
}

func TestNoDuplicateCanvasNodes(t *testing.T) {
	// NormalizeProxyGraph deduplicates repeated (Kind, TargetID) nodes and prunes their edges.
	raw := ProxyGraph{
		ID:   "lb-dup",
		Name: "LBDup",
		Kind: GraphKindLoadBalance,
		Nodes: []GraphCanvasNode{
			{ID: "n1", Kind: CanvasNodeKindProxy, TargetID: "p1"},
			{ID: "n2", Kind: CanvasNodeKindProxy, TargetID: "p1"},
			{ID: "n3", Kind: CanvasNodeKindGraph, TargetID: "g1"},
			{ID: "n4", Kind: CanvasNodeKindGraph, TargetID: "g1"},
			{ID: "n5", Kind: CanvasNodeKindProxy, TargetID: "g1"}, // different kind, allowed
		},
		Edges: []GraphEdge{
			{ID: "e1", Source: GraphEntryNodeID, Target: "n1"},
			{ID: "e2", Source: "n1", Target: GraphExitNodeID},
			{ID: "e3", Source: GraphEntryNodeID, Target: "n2"},
			{ID: "e4", Source: "n2", Target: GraphExitNodeID},
		},
	}
	norm := NormalizeProxyGraph(raw)
	if len(norm.Nodes) != 3 {
		t.Fatalf("expected 3 unique nodes after normalize, got %d: %+v", len(norm.Nodes), norm.Nodes)
	}
	if len(norm.Edges) != 2 {
		t.Fatalf("expected edges of dropped duplicate node to be pruned, got %d: %+v", len(norm.Edges), norm.Edges)
	}

	// ValidateGraphTopologyForSave rejects un-normalized duplicate nodes.
	if err := ValidateGraphTopologyForSave(nil, raw); err == nil {
		t.Fatalf("expected ValidateGraphTopologyForSave to reject duplicate canvas nodes")
	}
	if err := ValidateGraphTopologyForSave(nil, norm); err != nil {
		t.Fatalf("expected normalized graph to pass validation, got %v", err)
	}
}
