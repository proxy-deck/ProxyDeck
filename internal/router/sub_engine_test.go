package router

import (
	"testing"

	"proxydeck/internal/model"
)

func TestSplitClashRuleNested(t *testing.T) {
	tp, payload, target, params, ok := SplitClashRule("AND,((DOMAIN-SUFFIX,google.com),(DST-PORT,443)),Proxy,no-resolve")
	if !ok {
		t.Fatalf("expected SplitClashRule to succeed")
	}
	if tp != "AND" || payload != "((DOMAIN-SUFFIX,google.com),(DST-PORT,443))" || target != "Proxy" {
		t.Fatalf("unexpected parse: tp=%q payload=%q target=%q", tp, payload, target)
	}
	if len(params) != 1 || params[0] != "no-resolve" {
		t.Fatalf("unexpected params: %v", params)
	}
}

func TestTwoStageSubscriptionPolicyRouting(t *testing.T) {
	sub := model.Subscription{
		ID:   "sub-a",
		Name: "订阅A",
		ProxyGroups: []model.SubscriptionProxyGroup{
			{
				Name:     "组A",
				Type:     "select",
				Proxies:  []string{"JP-01", "SG-01"},
				Selected: "JP-01",
			},
			{
				Name:    "组B",
				Type:    "url-test",
				Proxies: []string{"US-01"},
			},
			{
				// Mirrors real airport configs: select group defaulting to its first member DIRECT.
				Name:    "🎯 全球直连",
				Type:    "select",
				Proxies: []string{"DIRECT", "JP-01"},
			},
			{
				Name:    "🛑 全球拦截",
				Type:    "select",
				Proxies: []string{"REJECT", "JP-01"},
			},
			{
				Name:     "直连转接",
				Type:     "select",
				Selected: "🎯 全球直连",
				Proxies:  []string{"🎯 全球直连", "JP-01"},
			},
			{
				Name:    "自动直连组",
				Type:    "url-test",
				Proxies: []string{"DIRECT"},
			},
			{
				Name:    "混合自动组",
				Type:    "url-test",
				Proxies: []string{"DIRECT", "JP-01"},
			},
			{
				Name:    "故障直连",
				Type:    "fallback",
				Proxies: []string{"DIRECT", "JP-01"},
			},
			{
				Name:    "故障混合",
				Type:    "fallback",
				Proxies: []string{"JP-01", "DIRECT"},
			},
			{
				Name:    "节点直连",
				Type:    "select",
				Proxies: []string{"JP-01", "DIRECT"},
			},
		},
		Rules: []string{
			"DOMAIN-SUFFIX,baidu.com,DIRECT",
			"DOMAIN-KEYWORD,doubleclick,REJECT",
			"DOMAIN-SUFFIX,github.com,组A",
			"AND,((DOMAIN-SUFFIX,openai.com),(DST-PORT,443)),组B",
			"DOMAIN-SUFFIX,qq.com,🎯 全球直连",
			"DOMAIN-SUFFIX,ads.example,🛑 全球拦截",
			"DOMAIN-SUFFIX,nested.example,直连转接",
			"DOMAIN-SUFFIX,all-dir.example,自动直连组",
			"DOMAIN-SUFFIX,mix-auto.example,混合自动组",
			"DOMAIN-SUFFIX,fallback-dir.example,故障直连",
			"DOMAIN-SUFFIX,fallback-mix.example,故障混合",
			"DOMAIN-SUFFIX,node-first.example,节点直连",
			"IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
			"MATCH,组A",
		},
	}
	nodes := []model.ProxyNode{
		{ID: "n-jp", Name: "JP-01", SubscriptionID: "sub-a"},
		{ID: "n-sg", Name: "SG-01", SubscriptionID: "sub-a"},
		{ID: "n-us", Name: "US-01", SubscriptionID: "sub-a"},
		{ID: "n-ov", Name: "我的VPS", SubscriptionID: ""},
	}
	labelFn := func(id string) string {
		switch id {
		case "DIRECT":
			return "DIRECT · 直连"
		case "REJECT":
			return "REJECT · 阻断"
		case "n-ov":
			return "我的VPS"
		case "sub-pg:sub-a:组A":
			return "订阅A · 组A"
		case "sub-pg:sub-a:组B":
			return "订阅A · 组B"
		default:
			return id
		}
	}

	rules := []model.RoutingRule{
		// Exact Layer-1 intercept rule should short-circuit before subscription rules.
		{
			ID:        "r-google",
			Name:      "Google 专线",
			Processes: []string{"chrome.exe"},
			Dests:     []string{"google.com"},
			Target:    "n-ov",
			Enabled:   true,
		},
		// Follow mode for Chrome.
		{
			ID:             "r-chrome",
			Name:           "Chrome 走订阅A",
			Processes:      []string{"chrome.exe"},
			Dests:          []string{"*"},
			Target:         "sub-policy:sub-a",
			SubscriptionID: "sub-a",
			SubMode:        "follow",
			FallbackTarget: "DIRECT",
			Enabled:        true,
		},
		// Override mode for Edge: preserve DIRECT/REJECT, override everything else to n-ov.
		{
			ID:             "r-edge",
			Name:           "Edge 覆写",
			Processes:      []string{"msedge.exe"},
			Dests:          []string{"*"},
			Target:         "sub-policy:sub-a",
			SubscriptionID: "sub-a",
			SubMode:        "override",
			OverrideTarget: "n-ov",
			FallbackTarget: "DIRECT",
			Enabled:        true,
		},
	}

	eng := NewEngine(rules, labelFn)
	eng.SetSubscriptionPolicies([]model.Subscription{sub}, nodes, t.TempDir())

	// 1. Layer-1 exact rule wins immediately.
	dec := eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "google.com", DstPort: 443, Network: "tcp"})
	if !dec.Matched || dec.Rule.ID != "r-google" || dec.Target != "n-ov" || dec.SubRule != "" {
		t.Fatalf("expected layer-1 intercept, got %+v", dec)
	}

	// 2. Follow mode -> DIRECT preserved.
	dec = eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "www.baidu.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.SubTarget != "DIRECT" {
		t.Fatalf("expected DIRECT in follow mode, got %+v", dec)
	}

	// 3. Follow mode -> REJECT preserved.
	dec = eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "ad.doubleclick.net", DstPort: 443, Network: "tcp"})
	if dec.Target != "REJECT" {
		t.Fatalf("expected REJECT in follow mode, got %+v", dec)
	}

	// 4. Follow mode -> group A (select).
	dec = eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "api.github.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "sub-pg:sub-a:组A" || dec.SubTarget != "组A" || dec.Overridden {
		t.Fatalf("expected sub-pg:sub-a:组A in follow mode, got %+v", dec)
	}

	// 5. Follow mode -> AND rule hitting group B.
	dec = eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "api.openai.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "sub-pg:sub-a:组B" || dec.SubTarget != "组B" {
		t.Fatalf("expected sub-pg:sub-a:组B from AND rule, got %+v", dec)
	}

	// 6. Override mode -> DIRECT still DIRECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "baidu.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden {
		t.Fatalf("expected DIRECT preserved in override mode, got %+v", dec)
	}

	// 7. Override mode -> REJECT still REJECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "ad.doubleclick.net", DstPort: 443, Network: "tcp"})
	if dec.Target != "REJECT" || dec.Overridden {
		t.Fatalf("expected REJECT preserved in override mode, got %+v", dec)
	}

	// 8. Override mode -> group A redirected to n-ov.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "github.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "n-ov" || !dec.Overridden || dec.SubTarget != "组A" {
		t.Fatalf("expected override to n-ov, got %+v", dec)
	}

	// 9. Override mode -> proxy-group that defaults to DIRECT stays DIRECT (not overridden).
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "www.qq.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden || dec.SubTarget != "🎯 全球直连" {
		t.Fatalf("expected group defaulting to DIRECT preserved, got %+v", dec)
	}
	if dec.ResolutionPath != "订阅A · 🎯 全球直连 → DIRECT" {
		t.Fatalf("unexpected DIRECT resolution path: %q", dec.ResolutionPath)
	}

	// 10. Override mode -> nested group resolving to DIRECT stays DIRECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "nested.example", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden {
		t.Fatalf("expected nested DIRECT group preserved, got %+v", dec)
	}

	// 11. Override mode -> proxy-group defaulting to REJECT stays REJECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "ads.example", DstPort: 443, Network: "tcp"})
	if dec.Target != "REJECT" || dec.Overridden || dec.SubTarget != "🛑 全球拦截" {
		t.Fatalf("expected group defaulting to REJECT preserved, got %+v", dec)
	}

	// 12. Dynamic group where every member resolves to DIRECT stays DIRECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "all-dir.example", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden {
		t.Fatalf("expected all-DIRECT url-test preserved, got %+v", dec)
	}

	// 13. Fallback group whose first member is DIRECT stays DIRECT.
	dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: "fallback-dir.example", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden {
		t.Fatalf("expected fallback-first-DIRECT preserved, got %+v", dec)
	}

	// 14. Ambiguous dynamic groups are still overridden.
	for _, dom := range []string{"mix-auto.example", "fallback-mix.example", "node-first.example"} {
		dec = eng.MatchFull(MatchMeta{Process: "msedge.exe", Domain: dom, DstPort: 443, Network: "tcp"})
		if dec.Target != "n-ov" || !dec.Overridden {
			t.Fatalf("expected %s overridden to n-ov, got %+v", dom, dec)
		}
	}

	// 15. Follow mode also resolves a DIRECT-defaulting group to DIRECT.
	dec = eng.MatchFull(MatchMeta{Process: "chrome.exe", Domain: "www.qq.com", DstPort: 443, Network: "tcp"})
	if dec.Target != "DIRECT" || dec.Overridden {
		t.Fatalf("expected DIRECT-defaulting group resolved to DIRECT in follow mode, got %+v", dec)
	}
}

func TestResolveSubProxyGroupChainToConcreteNode(t *testing.T) {
	sub := model.Subscription{
		ID:   "sub-demo",
		Name: "DemoSub",
		ProxyGroups: []model.SubscriptionProxyGroup{
			{
				// select group with empty Selected: should default to first member (nested url-test).
				Name:    "🚀 节点选择",
				Type:    "select",
				Proxies: []string{"♻️ 自动选择", "🇭🇰 香港 01"},
			},
			{
				Name:    "♻️ 自动选择",
				Type:    "url-test",
				Proxies: []string{"🇭🇰 香港 01", "🇸🇬 新加坡 01", "🇯🇵 日本 01"},
			},
			{
				Name:     "📺 流媒体",
				Type:     "select",
				Selected: "故障转移",
				Proxies:  []string{"故障转移", "🇯🇵 日本 01"},
			},
			{
				Name:    "故障转移",
				Type:    "fallback",
				Proxies: []string{"🇯🇵 日本 01", "🇭🇰 香港 01"},
			},
			{
				Name:    "均衡组",
				Type:    "load-balance",
				Proxies: []string{"🇭🇰 香港 01", "🇸🇬 新加坡 01"},
			},
			{
				Name:    "链式组",
				Type:    "relay",
				Proxies: []string{"🇭🇰 香港 01", "🇯🇵 日本 01"},
			},
			{
				Name:    "环A",
				Type:    "select",
				Proxies: []string{"环B"},
			},
			{
				Name:    "环B",
				Type:    "select",
				Proxies: []string{"环A"},
			},
		},
		Rules: []string{
			"DOMAIN-KEYWORD,google,🚀 节点选择",
			"DOMAIN-KEYWORD,netflix,📺 流媒体",
			"DOMAIN-KEYWORD,lbtest,均衡组",
			"DOMAIN-KEYWORD,relaytest,链式组",
			"DOMAIN-KEYWORD,cycletest,环A",
		},
	}
	nodes := []model.ProxyNode{
		{ID: "n-hk", Name: "🇭🇰 香港 01", SubscriptionID: "sub-demo"},
		{ID: "n-sg", Name: "🇸🇬 新加坡 01", SubscriptionID: "sub-demo"},
		{ID: "n-jp", Name: "🇯🇵 日本 01", SubscriptionID: "sub-demo"},
	}
	rules := []model.RoutingRule{
		{
			ID:             "r-sub",
			Name:           "curl",
			Processes:      []string{"curl"},
			Dests:          []string{"*"},
			Target:         "sub-policy:sub-demo",
			SubscriptionID: "sub-demo",
			SubMode:        "follow",
			FallbackTarget: "DIRECT",
			Enabled:        true,
		},
		{
			ID:        "r-direct-pg",
			Name:      "直指代理组",
			Processes: []string{"wget"},
			Dests:     []string{"*"},
			Target:    "sub-pg:sub-demo:🚀 节点选择",
			Enabled:   true,
		},
	}

	eng := NewEngine(rules, func(id string) string { return id })
	eng.SetSubscriptionPolicies([]model.Subscription{sub}, nodes, t.TempDir())

	// Without latency data, url-test falls back to first member.
	res := eng.MatchTest("curl", "www.google.com")
	if res.ResolutionPath != "DemoSub · 🚀 节点选择 → ♻️ 自动选择 → 🇭🇰 香港 01" {
		t.Fatalf("expected default select->url-test chain, got %q", res.ResolutionPath)
	}

	// With latency data, url-test picks the lowest positive latency node and displays latency.
	eng.SetLatencyResolver(func(id string) int {
		switch id {
		case "n-hk":
			return 120
		case "n-sg":
			return 38
		case "n-jp":
			return 75
		default:
			return 0
		}
	})
	res = eng.MatchTest("curl", "www.google.com")
	if res.ResolutionPath != "DemoSub · 🚀 节点选择 → ♻️ 自动选择 → 🇸🇬 新加坡 01 (38ms)" {
		t.Fatalf("expected lowest-latency node in chain, got %q", res.ResolutionPath)
	}

	// Select -> fallback -> concrete node.
	res = eng.MatchTest("curl", "www.netflix.com")
	if res.ResolutionPath != "DemoSub · 📺 流媒体 → 故障转移 → 🇯🇵 日本 01 (75ms)" {
		t.Fatalf("expected select->fallback chain, got %q", res.ResolutionPath)
	}

	// Load-balance group shows summary.
	res = eng.MatchTest("curl", "lbtest.example")
	if res.ResolutionPath != "DemoSub · 均衡组 → 负载均衡(2 个节点，如 🇭🇰 香港 01)" {
		t.Fatalf("unexpected load-balance path: %q", res.ResolutionPath)
	}

	// Relay group shows chain hops.
	res = eng.MatchTest("curl", "relaytest.example")
	if res.ResolutionPath != "DemoSub · 链式组 → 链式(🇭🇰 香港 01 → 🇯🇵 日本 01)" {
		t.Fatalf("unexpected relay path: %q", res.ResolutionPath)
	}

	// Cycle protection terminates cleanly.
	res = eng.MatchTest("curl", "cycletest.example")
	if res.ResolutionPath != "DemoSub · 环A → 环B → 环A" {
		t.Fatalf("unexpected cycle path: %q", res.ResolutionPath)
	}

	// Non-sub-policy rule targeting a subscription proxy-group directly also resolves its path.
	res = eng.MatchTest("wget", "example.com")
	if res.ResolutionPath != "DemoSub · 🚀 节点选择 → ♻️ 自动选择 → 🇸🇬 新加坡 01 (38ms)" {
		t.Fatalf("expected direct sub-pg rule to resolve path, got %q", res.ResolutionPath)
	}
}

func TestSetSubscriptionPoliciesRejectsFileRuleProvider(t *testing.T) {
	sub := model.Subscription{
		ID:   "sub-rp",
		Name: "EvilSub",
		RuleProviders: map[string]model.SubscriptionRuleProvider{
			"evil-file": {
				Name:    "evil-file",
				Type:    "file",
				Path:    "/etc/passwd",
				RawJSON: `{"type":"file","behavior":"domain","path":"/etc/passwd"}`,
			},
			"evil-mismatch": {
				Name:    "evil-mismatch",
				Type:    "http",
				Path:    "/etc/passwd",
				RawJSON: `{"type":"file","behavior":"domain","path":"/etc/passwd"}`,
			},
		},
		Rules: []string{"RULE-SET,evil-file,DIRECT"},
	}
	eng := NewEngine(nil, func(id string) string { return id })
	eng.SetSubscriptionPolicies([]model.Subscription{sub}, nil, t.TempDir())

	sharedTun.mu.RLock()
	n := len(sharedTun.providers)
	sharedTun.mu.RUnlock()
	if n != 0 {
		t.Fatalf("expected file rule-providers to be rejected, got %d loaded", n)
	}
}
