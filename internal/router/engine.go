package router

import (
	"fmt"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"

	"proxydeck/internal/model"
)

// Engine evaluates top-to-bottom priority routing rules safely across goroutines.
type Engine struct {
	mu          sync.RWMutex
	rules       []model.RoutingRule
	hits        map[string]int64
	labelFn     func(targetID string) string
	latencyFn   func(targetID string) int
	subPolicies map[string]*subPolicy
	subMeta     map[string]model.Subscription
	subNodeIDs  map[string]map[string]string
}

// NewEngine creates a routing engine seeded with initial rules.
func NewEngine(rules []model.RoutingRule, labelFn func(string) string) *Engine {
	e := &Engine{
		hits:    make(map[string]int64),
		labelFn: labelFn,
	}
	e.SetRules(rules)
	return e
}

// SetLabelResolver updates the callback used to format target labels for simulation.
func (e *Engine) SetLabelResolver(fn func(string) string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.labelFn = fn
}

// SetLatencyResolver updates the callback used to look up cached node latencies
// when resolving dynamic proxy groups (such as url-test) for simulation and logging.
func (e *Engine) SetLatencyResolver(fn func(string) int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.latencyFn = fn
}

// SetRules atomically replaces the rule table while keeping catch-all rules at the bottom.
func (e *Engine) SetRules(rules []model.RoutingRule) {
	var normal, catchAll []model.RoutingRule
	for _, r := range rules {
		cp := r
		if len(cp.Processes) == 0 {
			cp.Processes = []string{}
		} else {
			cp.Processes = append([]string{}, cp.Processes...)
		}
		if len(cp.Dests) == 0 {
			cp.Dests = []string{"*"}
		} else {
			cp.Dests = append([]string{}, cp.Dests...)
		}
		if model.IsCatchAllRule(cp) {
			catchAll = append(catchAll, cp)
		} else {
			normal = append(normal, cp)
		}
	}
	ordered := append(normal, catchAll...)

	e.mu.Lock()
	defer e.mu.Unlock()
	e.rules = ordered
	for _, r := range ordered {
		if _, ok := e.hits[r.ID]; !ok {
			e.hits[r.ID] = r.Hits
		}
	}
}

// Rules returns a snapshot copy of rules with live hit counts.
func (e *Engine) Rules() []model.RoutingRule {
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make([]model.RoutingRule, len(e.rules))
	for i, r := range e.rules {
		cp := r
		cp.Processes = make([]string, len(r.Processes))
		copy(cp.Processes, r.Processes)
		cp.Dests = make([]string, len(r.Dests))
		copy(cp.Dests, r.Dests)
		cp.Hits = e.hits[r.ID]
		out[i] = cp
	}
	return out
}

// HitsSnapshot returns a copy of rule hit counters.
func (e *Engine) HitsSnapshot() map[string]int64 {
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make(map[string]int64, len(e.hits))
	for k, v := range e.hits {
		out[k] = v
	}
	return out
}

// Match evaluates rules top-to-bottom and increments the matched rule's hit count.
// Returns (matchedRule, ruleIndex1Based, matched).
func (e *Engine) Match(process, domain, ip string) (model.RoutingRule, int, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	idx, ok := e.findMatchLocked(process, domain, ip)
	if !ok {
		return model.RoutingRule{}, 0, false
	}
	r := e.rules[idx]
	e.hits[r.ID]++
	r.Hits = e.hits[r.ID]
	return r, idx + 1, true
}

// MatchTest evaluates rules without mutating hit counters.
func (e *Engine) MatchTest(process, dest string) model.RuleMatchResult {
	e.mu.RLock()
	domain := dest
	ip := ""
	if addr, err := netip.ParseAddr(strings.TrimSpace(dest)); err == nil {
		ip = addr.String()
	}
	idx, ok := e.findMatchLocked(process, domain, ip)
	if !ok {
		e.mu.RUnlock()
		return model.RuleMatchResult{Matched: false}
	}
	r := e.rules[idx]
	r.Hits = e.hits[r.ID]
	labelFn := e.labelFn
	latencyFn := e.latencyFn
	subMeta, subNodes := e.lookupSubContextLocked(r)
	e.mu.RUnlock()

	dec := e.resolveDecision(r, idx+1, MatchMeta{
		Process: process,
		Domain:  domain,
		DstIP:   ip,
		Network: "tcp",
	}, subMeta, subNodes, labelFn, latencyFn)
	return model.RuleMatchResult{
		Matched:        true,
		Index:          dec.Index,
		Rule:           &r,
		TargetLabel:    dec.TargetLabel,
		SubRule:        dec.SubRule,
		SubTarget:      dec.SubTarget,
		FinalTarget:    dec.Target,
		Overridden:     dec.Overridden,
		ResolutionPath: dec.ResolutionPath,
	}
}

// FormatRuleLabel returns a label like "#6 默认规则" shown in connection logs and connection detail.
func FormatRuleLabel(index int, r model.RoutingRule) string {
	name := model.RuleDisplayName(r)
	if index > 0 {
		return fmt.Sprintf("#%d %s", index, name)
	}
	return name
}

func (e *Engine) findMatchLocked(process, domain, ip string) (int, bool) {
	procBase := strings.TrimSpace(process)
	if procBase != "" {
		procBase = filepath.Base(procBase)
	}
	dom := strings.TrimSuffix(strings.TrimSpace(strings.ToLower(domain)), ".")
	var parsedIP netip.Addr
	if ip != "" {
		parsedIP, _ = netip.ParseAddr(strings.TrimSpace(ip))
	}

	for i, r := range e.rules {
		if !r.Enabled {
			continue
		}
		if !matchProcessList(r.Processes, procBase) {
			continue
		}
		if !matchDestList(r.Dests, dom, parsedIP) {
			continue
		}
		return i, true
	}
	return -1, false
}

func matchProcessList(patterns []string, proc string) bool {
	if len(patterns) == 0 {
		return true
	}
	if proc == "" {
		return false
	}
	for _, pat := range patterns {
		if MatchWildcard(pat, proc) {
			return true
		}
	}
	return false
}

func matchDestList(patterns []string, domain string, parsedIP netip.Addr) bool {
	if len(patterns) == 0 {
		return true
	}
	for _, rawPat := range patterns {
		pat := strings.TrimSpace(strings.ToLower(rawPat))
		if pat == "" || pat == "*" {
			return true
		}
		// CIDR check
		if strings.Contains(pat, "/") {
			if pfx, err := netip.ParsePrefix(pat); err == nil {
				if parsedIP.IsValid() && pfx.Contains(parsedIP) {
					return true
				}
				continue
			}
		}
		// Exact IP check
		if addr, err := netip.ParseAddr(pat); err == nil {
			if parsedIP.IsValid() && parsedIP == addr {
				return true
			}
			if domain == addr.String() {
				return true
			}
			continue
		}
		// Domain wildcard match
		if domain != "" && MatchWildcard(pat, domain) {
			return true
		}
		if parsedIP.IsValid() && MatchWildcard(pat, parsedIP.String()) {
			return true
		}
	}
	return false
}

// MatchWildcard matches value against a case-insensitive pattern where * matches any substring.
func MatchWildcard(pattern, value string) bool {
	p := strings.TrimSpace(strings.ToLower(pattern))
	v := strings.TrimSpace(strings.ToLower(value))
	if p == "" || p == "*" {
		return true
	}
	if v == "" {
		return false
	}
	return matchWildcardLower(p, v)
}

// matchWildcardLower matches two already-lowercased strings where '*' matches any sequence of bytes.
func matchWildcardLower(pattern, value string) bool {
	pi, vi := 0, 0
	starIdx := -1
	matchIdx := 0
	for vi < len(value) {
		if pi < len(pattern) && (pattern[pi] == value[vi]) {
			pi++
			vi++
		} else if pi < len(pattern) && pattern[pi] == '*' {
			starIdx = pi
			matchIdx = vi
			pi++
		} else if starIdx != -1 {
			pi = starIdx + 1
			matchIdx++
			vi = matchIdx
		} else {
			return false
		}
	}
	for pi < len(pattern) && pattern[pi] == '*' {
		pi++
	}
	return pi == len(pattern)
}
