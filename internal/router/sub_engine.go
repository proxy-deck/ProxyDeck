package router

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/metacubex/mihomo/common/utils"
	C "github.com/metacubex/mihomo/constant"
	P "github.com/metacubex/mihomo/constant/provider"
	MR "github.com/metacubex/mihomo/rules"
	RP "github.com/metacubex/mihomo/rules/provider"

	"proxydeck/internal/model"
)

// MatchMeta contains connection attributes passed to both Layer-1 and Layer-2 (Clash/mihomo) rules.
type MatchMeta struct {
	Process     string
	ProcessPath string
	Domain      string
	SrcIP       string
	DstIP       string
	SrcPort     uint16
	DstPort     uint16
	Network     string // "tcp" | "udp"
}

type compiledRule struct {
	raw  string
	rule C.Rule
}

type subPolicy struct {
	subID     string
	rules     []compiledRule
	providers []string // namespaced keys in global providers map
}

// subTunnel implements provider.Tunnel so mihomo RULE-SET rules can look up providers
// compiled across all subscriptions using namespaced keys.
type subTunnel struct {
	mu        sync.RWMutex
	providers map[string]P.RuleProvider
	resolveIP func(host string) (netip.Addr, error)
}

func (t *subTunnel) RuleProviders() map[string]P.RuleProvider {
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make(map[string]P.RuleProvider, len(t.providers))
	for k, v := range t.providers {
		out[k] = v
	}
	return out
}

func (t *subTunnel) Providers() map[string]P.ProxyProvider    { return nil }
func (t *subTunnel) RuleUpdateCallback() *utils.Callback[P.RuleProvider] { return nil }

var (
	tunnelOnce sync.Once
	sharedTun  = &subTunnel{providers: make(map[string]P.RuleProvider)}
)

func ensureTunnel() *subTunnel {
	tunnelOnce.Do(func() {
		RP.SetTunnel(sharedTun)
	})
	return sharedTun
}

// SetMihomoHomeDir configures mihomo's home directory so GEOIP/GEOSITE/ASN/rule-provider
// data files are stored and loaded from ProxyDeck's data directory.
func SetMihomoHomeDir(dir string) {
	if strings.TrimSpace(dir) == "" {
		return
	}
	_ = os.MkdirAll(dir, 0o755)
	C.SetHomeDir(dir)
}

// SetSubscriptionPolicies compiles and replaces all Clash subscription rule sets.
func (e *Engine) SetSubscriptionPolicies(subs []model.Subscription, nodes []model.ProxyNode, homeDir string) {
	t := ensureTunnel()
	if strings.TrimSpace(homeDir) != "" {
		SetMihomoHomeDir(homeDir)
	}

	nextPolicies := make(map[string]*subPolicy, len(subs))
	nextProviders := make(map[string]P.RuleProvider)
	nextSubMeta := make(map[string]model.Subscription, len(subs))
	nextSubNodeIDs := make(map[string]map[string]string, len(subs))

	for _, n := range nodes {
		if n.SubscriptionID == "" {
			continue
		}
		m := nextSubNodeIDs[n.SubscriptionID]
		if m == nil {
			m = make(map[string]string)
			nextSubNodeIDs[n.SubscriptionID] = m
		}
		m[n.Name] = n.ID
	}

	for _, sub := range subs {
		nextSubMeta[sub.ID] = sub
		if len(sub.Rules) == 0 && len(sub.SubRules) == 0 && len(sub.RuleProviders) == 0 {
			continue
		}
		pol := &subPolicy{subID: sub.ID}

		// 1. Register rule-providers under namespaced keys to avoid cross-subscription collisions.
		for name, rp := range sub.RuleProviders {
			nsKey := ruleProviderNS(sub.ID, name)
			mapping := make(map[string]any)
			if rp.RawJSON != "" {
				_ = json.Unmarshal([]byte(rp.RawJSON), &mapping)
			}
			if len(mapping) == 0 {
				mapping["type"] = rp.Type
				if rp.Behavior != "" {
					mapping["behavior"] = rp.Behavior
				}
				if rp.Format != "" {
					mapping["format"] = rp.Format
				}
				if rp.URL != "" {
					mapping["url"] = rp.URL
				}
				if rp.Interval > 0 {
					mapping["interval"] = rp.Interval
				}
			}
			if homeDir != "" && rp.Type == "http" {
				safeName := sanitizeFileName(name)
				mapping["path"] = filepath.Join(homeDir, "rule-providers", sanitizeFileName(sub.ID), safeName)
			}
			prov, err := RP.ParseRuleProvider(nsKey, mapping, MR.ParseRule, nil)
			if err != nil {
				slog.Warn("compile subscription rule-provider failed", "sub_id", sub.ID, "provider", name, "error", err)
				continue
			}
			nextProviders[nsKey] = prov
			pol.providers = append(pol.providers, nsKey)
			go func(p P.RuleProvider, sid, pname string) {
				if err := p.Initial(); err != nil {
					slog.Warn("initial subscription rule-provider load failed", "sub_id", sid, "provider", pname, "error", err)
				}
			}(prov, sub.ID, name)
		}

		// 2. Compile sub-rules first so SUB-RULE references resolve cleanly.
		compiledSubRules := make(map[string][]C.Rule, len(sub.SubRules))
		for sname, rawList := range sub.SubRules {
			for _, raw := range rawList {
				r, err := compileClashRule(sub.ID, raw, compiledSubRules)
				if err != nil {
					slog.Warn("compile subscription sub-rule skipped", "sub_id", sub.ID, "sub_rule", sname, "rule", raw, "error", err)
					continue
				}
				compiledSubRules[sname] = append(compiledSubRules[sname], r)
			}
		}

		// 3. Compile top-level Clash rules in priority order.
		for _, raw := range sub.Rules {
			r, err := compileClashRule(sub.ID, raw, compiledSubRules)
			if err != nil {
				slog.Warn("compile subscription rule skipped", "sub_id", sub.ID, "rule", raw, "error", err)
				continue
			}
			pol.rules = append(pol.rules, compiledRule{raw: raw, rule: r})
		}

		nextPolicies[sub.ID] = pol
	}

	t.mu.Lock()
	t.providers = nextProviders
	t.mu.Unlock()

	e.mu.Lock()
	e.subPolicies = nextPolicies
	e.subMeta = nextSubMeta
	e.subNodeIDs = nextSubNodeIDs
	e.mu.Unlock()
}

func ruleProviderNS(subID, name string) string {
	return subID + "::" + name
}

func sanitizeFileName(s string) string {
	replacer := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "..", "_")
	out := replacer.Replace(strings.TrimSpace(s))
	if out == "" {
		return "default"
	}
	return out
}

// compileClashRule parses a single Clash rule line using mihomo's full rule parser
// (DOMAIN*, GEOSITE, GEOIP, IP-ASN, IP-CIDR*, IP-SUFFIX, SRC-*, DST-PORT, PROCESS-*,
// NETWORK, AND, OR, NOT, SUB-RULE, RULE-SET, MATCH).
func compileClashRule(subID, raw string, subRules map[string][]C.Rule) (C.Rule, error) {
	tp, payload, target, params, ok := SplitClashRule(raw)
	if !ok {
		return MR.ParseRule("INVALID", "", "", nil, nil)
	}
	if tp == "RULE-SET" && payload != "" {
		payload = ruleProviderNS(subID, payload)
	}
	// Rewrite RULE-SET payloads inside logical AND/OR/NOT/SUB-RULE expressions isn't required
	// for standard Clash rules; top-level RULE-SET is handled directly above.
	return MR.ParseRule(tp, payload, target, params, subRules)
}

// SplitClashRule splits a Clash rule line while respecting nested parentheses in AND/OR/NOT rules.
func SplitClashRule(raw string) (tp, payload, target string, params []string, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" || strings.HasPrefix(s, "#") {
		return "", "", "", nil, false
	}
	parts := splitRuleTokens(s)
	if len(parts) < 2 {
		return "", "", "", nil, false
	}
	tp = strings.ToUpper(strings.TrimSpace(parts[0]))
	if tp == "MATCH" {
		return tp, "", strings.TrimSpace(parts[1]), parts[2:], true
	}
	if len(parts) < 3 {
		return "", "", "", nil, false
	}
	payload = strings.TrimSpace(parts[1])
	target = strings.TrimSpace(parts[2])
	if len(parts) > 3 {
		for _, p := range parts[3:] {
			if v := strings.TrimSpace(p); v != "" {
				params = append(params, v)
			}
		}
	}
	return tp, payload, target, params, true
}

func splitRuleTokens(s string) []string {
	var parts []string
	var buf strings.Builder
	depth := 0
	for _, ch := range s {
		switch ch {
		case '(':
			depth++
			buf.WriteRune(ch)
		case ')':
			if depth > 0 {
				depth--
			}
			buf.WriteRune(ch)
		case ',':
			if depth == 0 {
				parts = append(parts, buf.String())
				buf.Reset()
				continue
			}
			buf.WriteRune(ch)
		default:
			buf.WriteRune(ch)
		}
	}
	parts = append(parts, buf.String())
	return parts
}

func buildMihomoMetadata(m MatchMeta) *C.Metadata {
	netType := C.TCP
	if strings.EqualFold(m.Network, "udp") {
		netType = C.UDP
	}
	meta := &C.Metadata{
		NetWork:     netType,
		Process:     strings.TrimSpace(m.Process),
		ProcessPath: strings.TrimSpace(m.ProcessPath),
		SrcPort:     m.SrcPort,
		DstPort:     m.DstPort,
	}
	if meta.Process != "" {
		meta.Process = filepath.Base(meta.Process)
	}
	dom := strings.TrimSuffix(strings.TrimSpace(strings.ToLower(m.Domain)), ".")
	if addr, err := netip.ParseAddr(strings.TrimSpace(m.DstIP)); err == nil {
		meta.DstIP = addr
	}
	if addr, err := netip.ParseAddr(strings.TrimSpace(m.SrcIP)); err == nil {
		meta.SrcIP = addr
	}
	if dom != "" {
		if addr, err := netip.ParseAddr(dom); err == nil {
			if !meta.DstIP.IsValid() {
				meta.DstIP = addr
			}
		} else {
			meta.Host = dom
		}
	}
	return meta
}

// MatchSubscription evaluates a subscription's compiled Clash rules against meta.
func (e *Engine) MatchSubscription(subID string, meta MatchMeta) (rawRule string, target string, matched bool) {
	e.mu.RLock()
	pol := e.subPolicies[subID]
	e.mu.RUnlock()
	if pol == nil || len(pol.rules) == 0 {
		return "", "", false
	}
	cm := buildMihomoMetadata(meta)
	helper := C.RuleMatchHelper{
		ResolveIP: func() {
			// Respect Fake-IP / no-resolve semantics; real IPs are supplied in MatchMeta.DstIP.
		},
		FindProcess: func() {
			// Process name/path is already supplied by ProxyDeck's OS process lookup.
		},
	}
	for _, cr := range pol.rules {
		if ok, adapter := cr.rule.Match(cm, helper); ok {
			if adapter == "" {
				adapter = cr.rule.Adapter()
			}
			return cr.raw, adapter, true
		}
	}
	return "", "", false
}

// MatchFull evaluates Layer-1 (ProxyDeck process+dest rules) and, when a subscription policy
// rule matches, Layer-2 (Clash subscription rules) with follow or override semantics.
func (e *Engine) MatchFull(meta MatchMeta) MatchDecision {
	e.mu.Lock()
	idx, ok := e.findMatchLocked(meta.Process, meta.Domain, meta.DstIP)
	if !ok {
		e.mu.Unlock()
		return MatchDecision{
			Matched: false,
			Target:  "DIRECT",
		}
	}
	r := e.rules[idx]
	e.hits[r.ID]++
	r.Hits = e.hits[r.ID]
	labelFn := e.labelFn
	subMeta := e.subMeta[r.SubscriptionID]
	subNodes := e.subNodeIDs[r.SubscriptionID]
	e.mu.Unlock()

	return e.resolveDecision(r, idx+1, meta, subMeta, subNodes, labelFn)
}

// MatchDecision is the complete outcome of evaluating Layer-1 + Layer-2 routing rules.
type MatchDecision struct {
	Matched        bool
	Index          int
	Rule           model.RoutingRule
	Target         string // final dialer ID (DIRECT | REJECT | nodeId | groupId | sub-pg:<subId>:<group>)
	TargetLabel    string
	SubRule        string
	SubTarget      string
	Overridden     bool
	ResolutionPath string
}

func (e *Engine) resolveDecision(
	r model.RoutingRule,
	idx1 int,
	meta MatchMeta,
	subMeta model.Subscription,
	subNodes map[string]string,
	labelFn func(string) string,
) MatchDecision {
	formatLabel := func(id string) string {
		if labelFn != nil {
			return labelFn(id)
		}
		return id
	}

	if !r.IsSubscriptionPolicy() {
		return MatchDecision{
			Matched:     true,
			Index:       idx1,
			Rule:        r,
			Target:      r.Target,
			TargetLabel: formatLabel(r.Target),
		}
	}

	fallback := r.FallbackTarget
	if fallback == "" {
		fallback = "DIRECT"
	}

	rawSubRule, subTarget, subMatched := e.MatchSubscription(r.SubscriptionID, meta)
	if !subMatched {
		return MatchDecision{
			Matched:        true,
			Index:          idx1,
			Rule:           r,
			Target:         fallback,
			TargetLabel:    formatLabel(fallback),
			ResolutionPath: "订阅未命中规则 → 兜底 " + formatLabel(fallback),
		}
	}

	// Preserve DIRECT / REJECT semantics in both follow and override modes.
	// A matched target can be a Clash proxy-group that itself resolves to DIRECT/REJECT
	// (e.g. "全球直连" defaults to DIRECT, "全球拦截" defaults to REJECT); resolve the
	// group chain so those keep their built-in semantics instead of being overridden.
	if special, via, ok := resolveSubSpecialTarget(subMeta, subTarget); ok {
		path := subMeta.Name + " · " + special
		if len(via) > 0 {
			path = subMeta.Name + " · " + strings.Join(via, " → ") + " → " + special
		}
		return MatchDecision{
			Matched:        true,
			Index:          idx1,
			Rule:           r,
			Target:         special,
			TargetLabel:    formatLabel(special),
			SubRule:        rawSubRule,
			SubTarget:      subTarget,
			ResolutionPath: path,
		}
	}

	// Override mode: redirect all non-DIRECT/REJECT matches to the user-specified target.
	if r.SubMode == "override" && strings.TrimSpace(r.OverrideTarget) != "" {
		ov := strings.TrimSpace(r.OverrideTarget)
		ovLabel := formatLabel(ov)
		return MatchDecision{
			Matched:        true,
			Index:          idx1,
			Rule:           r,
			Target:         ov,
			TargetLabel:    ovLabel,
			SubRule:        rawSubRule,
			SubTarget:      subTarget,
			Overridden:     true,
			ResolutionPath: subMeta.Name + " · " + subTarget + " → [覆写] " + ovLabel,
		}
	}

	// Follow mode: resolve subTarget inside the subscription's proxy-groups or nodes.
	finalTarget, path := resolveSubFollowTarget(subMeta, subNodes, subTarget, formatLabel, fallback)
	return MatchDecision{
		Matched:        true,
		Index:          idx1,
		Rule:           r,
		Target:         finalTarget,
		TargetLabel:    formatLabel(finalTarget),
		SubRule:        rawSubRule,
		SubTarget:      subTarget,
		ResolutionPath: path,
	}
}

const maxSubGroupResolveDepth = 16

func builtinSpecialTarget(name string) string {
	switch strings.ToUpper(strings.TrimSpace(name)) {
	case "DIRECT":
		return "DIRECT"
	case "REJECT", "REJECT-DROP":
		return "REJECT"
	}
	return ""
}

func findSubProxyGroup(sub model.Subscription, name string) (model.SubscriptionProxyGroup, bool) {
	for _, g := range sub.ProxyGroups {
		if g.Name == name {
			return g, true
		}
	}
	return model.SubscriptionProxyGroup{}, false
}

// resolveSubSpecialTarget reports whether target, as evaluated by subscription sub,
// deterministically resolves to the built-in DIRECT or REJECT policy.
// It mirrors the registry's dialer semantics: select groups default to their first
// member (or the explicit selection), fallback groups use their first member, and
// dynamic groups (url-test / load-balance) only resolve statically when every member
// resolves to the same built-in policy. Nested group references are followed.
func resolveSubSpecialTarget(sub model.Subscription, target string) (special string, via []string, ok bool) {
	return resolveSubSpecialTargetRec(sub, strings.TrimSpace(target), map[string]bool{}, nil)
}

func resolveSubSpecialTargetRec(
	sub model.Subscription,
	target string,
	seen map[string]bool,
	trail []string,
) (string, []string, bool) {
	if s := builtinSpecialTarget(target); s != "" {
		return s, trail, true
	}
	if target == "" || seen[target] || len(trail) >= maxSubGroupResolveDepth {
		return "", nil, false
	}
	g, found := findSubProxyGroup(sub, target)
	if !found || len(g.Proxies) == 0 {
		return "", nil, false
	}
	seen[target] = true
	defer delete(seen, target)
	trail = append(trail, g.Name)

	switch strings.ToLower(strings.TrimSpace(g.Type)) {
	case "select":
		member := strings.TrimSpace(g.Selected)
		if member == "" {
			member = g.Proxies[0]
		}
		return resolveSubSpecialTargetRec(sub, member, seen, trail)
	case "fallback":
		// FallbackDialer returns on the first successful member, so only the first
		// member can deterministically decide the built-in result.
		return resolveSubSpecialTargetRec(sub, g.Proxies[0], seen, trail)
	case "url-test", "load-balance":
		all := ""
		for _, member := range g.Proxies {
			s, _, memberOK := resolveSubSpecialTargetRec(sub, member, seen, trail)
			if !memberOK {
				return "", nil, false
			}
			if all == "" {
				all = s
			} else if all != s {
				return "", nil, false
			}
		}
		if all != "" {
			return all, trail, true
		}
		return "", nil, false
	default:
		// Unknown dynamic group types (relay/chain, etc.) are not statically resolvable.
		return "", nil, false
	}
}

func resolveSubFollowTarget(
	sub model.Subscription,
	subNodes map[string]string,
	subTarget string,
	formatLabel func(string) string,
	fallback string,
) (string, string) {
	subName := sub.Name
	if subName == "" {
		subName = sub.ID
	}
	for _, g := range sub.ProxyGroups {
		if g.Name == subTarget {
			id := "sub-pg:" + sub.ID + ":" + g.Name
			if g.Type == "select" && g.Selected != "" {
				return id, subName + " · " + g.Name + " → " + g.Selected
			}
			return id, subName + " · " + g.Name
		}
	}
	if nodeID, ok := subNodes[subTarget]; ok {
		return nodeID, subName + " · " + subTarget
	}
	return fallback, subName + " · 未找到目标 " + subTarget + " → 兜底 " + formatLabel(fallback)
}

// Unused helper guard for context import when extending live rule-provider updates.
var _ = context.Background
