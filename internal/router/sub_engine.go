package router

import (
	"context"
	"encoding/json"
	"fmt"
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
		effectiveRules := sub.EffectiveRules()
		if len(effectiveRules) == 0 && len(sub.SubRules) == 0 && len(sub.RuleProviders) == 0 {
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
			// Never allow untrusted local file paths from subscriptions.
			delete(mapping, "path")
			rpType := strings.ToLower(strings.TrimSpace(rp.Type))
			if rawType, ok := mapping["type"].(string); ok && strings.TrimSpace(rawType) != "" {
				rpType = strings.ToLower(strings.TrimSpace(rawType))
			}
			if rpType != "http" && rpType != "inline" {
				slog.Warn("rejected unsupported subscription rule-provider type", "sub_id", sub.ID, "provider", name, "type", rpType)
				continue
			}
			mapping["type"] = rpType
			if rpType == "http" {
				if homeDir == "" {
					slog.Warn("skipped http subscription rule-provider without home dir", "sub_id", sub.ID, "provider", name)
					continue
				}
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

		// 3. Compile top-level Clash rules in priority order (upstream + user diff patch).
		for _, raw := range effectiveRules {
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
	oldProviders := t.providers
	t.providers = nextProviders
	t.mu.Unlock()
	for _, p := range oldProviders {
		if closer, ok := p.(interface{ Close() error }); ok {
			_ = closer.Close()
		}
	}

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
	return model.SplitClashRule(raw)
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
	latencyFn := e.latencyFn
	subMeta, subNodes := e.lookupSubContextLocked(r)
	e.mu.Unlock()

	return e.resolveDecision(r, idx+1, meta, subMeta, subNodes, labelFn, latencyFn)
}

// lookupSubContextLocked returns the subscription metadata and node map relevant to r.
// For subscription-policy rules it uses r.SubscriptionID; for direct or override rules
// targeting a subscription proxy-group ("sub-pg:<subId>:<group>"), it looks up that subscription.
func (e *Engine) lookupSubContextLocked(r model.RoutingRule) (model.Subscription, map[string]string) {
	subID := r.SubscriptionID
	if subID == "" {
		if sid, _, ok := parseSubProxyGroupID(r.Target); ok {
			subID = sid
		}
	}
	return e.subMeta[subID], e.subNodeIDs[subID]
}

func parseSubProxyGroupID(targetID string) (subID, groupName string, ok bool) {
	if !strings.HasPrefix(targetID, "sub-pg:") {
		return "", "", false
	}
	rest := strings.TrimPrefix(targetID, "sub-pg:")
	parts := strings.SplitN(rest, ":", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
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
	latencyFn func(string) int,
) MatchDecision {
	formatLabel := func(id string) string {
		if labelFn != nil {
			return labelFn(id)
		}
		return id
	}

	if !r.IsSubscriptionPolicy() {
		path := ""
		if sid, groupName, ok := parseSubProxyGroupID(r.Target); ok && sid == subMeta.ID {
			_, path = resolveSubFollowTarget(subMeta, subNodes, groupName, formatLabel, latencyFn, "DIRECT")
		}
		return MatchDecision{
			Matched:        true,
			Index:          idx1,
			Rule:           r,
			Target:         r.Target,
			TargetLabel:    formatLabel(r.Target),
			ResolutionPath: path,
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
		ovPath := subMeta.Name + " · " + subTarget + " → [覆写] " + ovLabel
		if sid, groupName, ok := parseSubProxyGroupID(ov); ok {
			e.mu.RLock()
			ovSub := e.subMeta[sid]
			ovNodes := e.subNodeIDs[sid]
			e.mu.RUnlock()
			if ovSub.ID == sid {
				if trail := resolveSubTargetTrail(ovSub, ovNodes, groupName, latencyFn); len(trail) > 1 {
					ovPath = subMeta.Name + " · " + subTarget + " → [覆写] " + formatSubTrail(ovSub, trail)
				}
			}
		}
		return MatchDecision{
			Matched:        true,
			Index:          idx1,
			Rule:           r,
			Target:         ov,
			TargetLabel:    ovLabel,
			SubRule:        rawSubRule,
			SubTarget:      subTarget,
			Overridden:     true,
			ResolutionPath: ovPath,
		}
	}

	// Follow mode: resolve subTarget inside the subscription's proxy-groups or nodes.
	finalTarget, path := resolveSubFollowTarget(subMeta, subNodes, subTarget, formatLabel, latencyFn, fallback)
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
	latencyFn func(string) int,
	fallback string,
) (string, string) {
	subName := sub.Name
	if subName == "" {
		subName = sub.ID
	}
	for _, g := range sub.ProxyGroups {
		if g.Name == subTarget {
			id := "sub-pg:" + sub.ID + ":" + g.Name
			trail := resolveSubTargetTrail(sub, subNodes, g.Name, latencyFn)
			return id, formatSubTrail(sub, trail)
		}
	}
	if nodeID, ok := subNodes[subTarget]; ok {
		return nodeID, subName + " · " + formatSubNodeWithLatency(subTarget, nodeID, latencyFn)
	}
	return fallback, subName + " · 未找到目标 " + subTarget + " → 兜底 " + formatLabel(fallback)
}

func formatSubTrail(sub model.Subscription, trail []string) string {
	subName := sub.Name
	if subName == "" {
		subName = sub.ID
	}
	if len(trail) == 0 {
		return subName
	}
	return subName + " · " + strings.Join(trail, " → ")
}

func formatSubNodeWithLatency(name, nodeID string, latencyFn func(string) int) string {
	if latencyFn != nil && nodeID != "" {
		if ms := latencyFn(nodeID); ms > 0 {
			return fmt.Sprintf("%s (%dms)", name, ms)
		}
	}
	return name
}

func isValidSubMember(sub model.Subscription, subNodes map[string]string, member string) bool {
	if builtinSpecialTarget(member) != "" {
		return true
	}
	if _, ok := findSubProxyGroup(sub, member); ok {
		return true
	}
	_, ok := subNodes[member]
	return ok
}

func firstValidSubMember(sub model.Subscription, subNodes map[string]string, members []string) string {
	for _, m := range members {
		m = strings.TrimSpace(m)
		if m != "" && isValidSubMember(sub, subNodes, m) {
			return m
		}
	}
	for _, m := range members {
		if m = strings.TrimSpace(m); m != "" {
			return m
		}
	}
	return ""
}

func resolveSubMemberLatency(
	sub model.Subscription,
	subNodes map[string]string,
	target string,
	latencyFn func(string) int,
	seen map[string]bool,
	depth int,
) int {
	if latencyFn == nil || target == "" || depth >= maxSubGroupResolveDepth {
		return 0
	}
	if nodeID, ok := subNodes[target]; ok {
		return latencyFn(nodeID)
	}
	if seen[target] {
		return 0
	}
	g, found := findSubProxyGroup(sub, target)
	if !found || len(g.Proxies) == 0 {
		return 0
	}
	if ms := latencyFn("sub-pg:" + sub.ID + ":" + g.Name); ms > 0 {
		return ms
	}
	seen[target] = true
	defer delete(seen, target)

	switch strings.ToLower(strings.TrimSpace(g.Type)) {
	case "url-test":
		best := 0
		for _, m := range g.Proxies {
			if ms := resolveSubMemberLatency(sub, subNodes, strings.TrimSpace(m), latencyFn, seen, depth+1); ms > 0 {
				if best == 0 || ms < best {
					best = ms
				}
			}
		}
		return best
	case "fallback":
		first := firstValidSubMember(sub, subNodes, g.Proxies)
		return resolveSubMemberLatency(sub, subNodes, first, latencyFn, seen, depth+1)
	case "select", "":
		member := strings.TrimSpace(g.Selected)
		if member == "" {
			member = firstValidSubMember(sub, subNodes, g.Proxies)
		}
		return resolveSubMemberLatency(sub, subNodes, member, latencyFn, seen, depth+1)
	default:
		return 0
	}
}

// resolveSubTargetTrail recursively resolves a subscription proxy-group chain down to
// the concrete proxy node (or built-in DIRECT/REJECT policy) that will be dialed,
// mirroring the runtime semantics of SelectorDialer, FallbackDialer, LoadBalanceDialer,
// and ChainDialer in internal/proxy.
func resolveSubTargetTrail(
	sub model.Subscription,
	subNodes map[string]string,
	target string,
	latencyFn func(string) int,
) []string {
	var trail []string
	seen := make(map[string]bool)
	cur := strings.TrimSpace(target)

	for depth := 0; depth < maxSubGroupResolveDepth && cur != ""; depth++ {
		if s := builtinSpecialTarget(cur); s != "" {
			trail = append(trail, s)
			break
		}
		g, found := findSubProxyGroup(sub, cur)
		if !found {
			if nodeID, ok := subNodes[cur]; ok {
				trail = append(trail, formatSubNodeWithLatency(cur, nodeID, latencyFn))
			} else {
				trail = append(trail, cur)
			}
			break
		}
		if seen[g.Name] {
			trail = append(trail, g.Name)
			break
		}
		seen[g.Name] = true
		trail = append(trail, g.Name)
		if len(g.Proxies) == 0 {
			break
		}

		switch strings.ToLower(strings.TrimSpace(g.Type)) {
		case "url-test":
			bestMember := ""
			bestMS := 0
			for _, raw := range g.Proxies {
				m := strings.TrimSpace(raw)
				if m == "" || !isValidSubMember(sub, subNodes, m) {
					continue
				}
				if bestMember == "" {
					bestMember = m
				}
				if latencyFn != nil {
					if ms := resolveSubMemberLatency(sub, subNodes, m, latencyFn, map[string]bool{g.Name: true}, depth+1); ms > 0 {
						if bestMS == 0 || ms < bestMS {
							bestMS = ms
							bestMember = m
						}
					}
				}
			}
			if bestMember == "" {
				bestMember = firstValidSubMember(sub, subNodes, g.Proxies)
			}
			cur = bestMember
		case "fallback":
			cur = firstValidSubMember(sub, subNodes, g.Proxies)
		case "load-balance":
			valid := make([]string, 0, len(g.Proxies))
			for _, raw := range g.Proxies {
				m := strings.TrimSpace(raw)
				if m != "" && isValidSubMember(sub, subNodes, m) {
					valid = append(valid, m)
				}
			}
			if len(valid) == 1 {
				cur = valid[0]
				continue
			}
			if len(valid) > 1 {
				trail = append(trail, fmt.Sprintf("负载均衡(%d 个节点，如 %s)", len(valid), valid[0]))
			}
			return trail
		case "relay":
			hops := make([]string, 0, len(g.Proxies))
			for _, raw := range g.Proxies {
				if m := strings.TrimSpace(raw); m != "" {
					hops = append(hops, m)
				}
			}
			if len(hops) > 0 {
				trail = append(trail, "链式("+strings.Join(hops, " → ")+")")
			}
			return trail
		default: // "select" and unknown types default to SelectorDialer
			member := strings.TrimSpace(g.Selected)
			if member == "" {
				member = firstValidSubMember(sub, subNodes, g.Proxies)
			}
			cur = member
		}
	}
	return trail
}

// Unused helper guard for context import when extending live rule-provider updates.
var _ = context.Background
