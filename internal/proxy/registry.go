package proxy

import (
	"strings"
	"sync"

	"proxydeck/internal/model"
)

// Registry manages all active Dialer instances for nodes, groups, and subscriptions.
type Registry struct {
	mu          sync.RWMutex
	hooks       *OutboundHooks
	dialers     map[string]Dialer
	buildErrors map[string]string
	latencies   map[string]int
	direct      *DirectDialer
	reject      *RejectDialer
	subMembers  map[string][]string
	groupLookup map[string]model.ProxyGroup
}

func NewRegistry(hooks *OutboundHooks) *Registry {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	r := &Registry{
		hooks:       hooks,
		dialers:     make(map[string]Dialer),
		buildErrors: make(map[string]string),
		latencies:   make(map[string]int),
		direct:      NewDirectDialer(hooks),
		reject:      NewRejectDialer(),
		subMembers:  make(map[string][]string),
		groupLookup: make(map[string]model.ProxyGroup),
	}
	r.dialers["DIRECT"] = r.direct
	r.dialers["REJECT"] = r.reject
	return r
}

// Hooks returns the outbound hooks used by direct and proxy dialers.
func (r *Registry) Hooks() *OutboundHooks {
	return r.hooks
}

// Rebuild atomically refreshes all dialers from the latest config snapshot.
func (r *Registry) Rebuild(nodes []model.ProxyNode, groups []model.ProxyGroup, subs []model.Subscription) error {
	next := make(map[string]Dialer, len(nodes)+len(groups)+len(subs)+2)
	next["DIRECT"] = r.direct
	next["REJECT"] = r.reject
	nextBuildErrors := make(map[string]string)
	nextLat := make(map[string]int, len(nodes))
	nextSubMembers := make(map[string][]string)
	nextGroups := make(map[string]model.ProxyGroup, len(groups))

	for _, n := range nodes {
		d, err := buildNodeDialer(n, r.hooks)
		if err != nil {
			// Record unbuildable node error without breaking the rest of the registry.
			nextBuildErrors[n.ID] = err.Error()
			continue
		}
		next[n.ID] = d
		nextLat[n.ID] = n.Latency
		if n.SubscriptionID != "" {
			nextSubMembers[n.SubscriptionID] = append(nextSubMembers[n.SubscriptionID], n.ID)
		} else if n.Source != "" && n.Source != "手动添加" {
			for _, s := range subs {
				if s.Name == n.Source {
					nextSubMembers[s.ID] = append(nextSubMembers[s.ID], n.ID)
					break
				}
			}
		}
	}

	for _, s := range subs {
		key := "sub-group:" + s.ID
		next[key] = NewLoadBalanceDialer(key, "订阅节点池 · "+s.Name, "lowest-latency", nextSubMembers[s.ID], r)

		// Build name lookup for this subscription's nodes and proxy-groups.
		nameToID := make(map[string]string, len(nextSubMembers[s.ID])+len(s.ProxyGroups)+2)
		nameToID["DIRECT"] = "DIRECT"
		nameToID["REJECT"] = "REJECT"
		nameToID["REJECT-DROP"] = "REJECT"
		for _, n := range nodes {
			if n.SubscriptionID == s.ID {
				nameToID[n.Name] = n.ID
			}
		}
		for _, g := range s.ProxyGroups {
			nameToID[g.Name] = "sub-pg:" + s.ID + ":" + g.Name
		}

		// Register each Clash proxy-group under a namespaced key so identical group names
		// across different subscriptions never collide.
		for _, g := range s.ProxyGroups {
			gKey := "sub-pg:" + s.ID + ":" + g.Name
			memberIDs := make([]string, 0, len(g.Proxies))
			for _, mName := range g.Proxies {
				if id, ok := nameToID[mName]; ok {
					memberIDs = append(memberIDs, id)
				}
			}
			label := s.Name + " · " + g.Name
			switch strings.ToLower(g.Type) {
			case "select":
				initial := ""
				if g.Selected != "" {
					if id, ok := nameToID[g.Selected]; ok {
						initial = id
					}
				}
				next[gKey] = NewSelectorDialer(gKey, label, memberIDs, initial, r)
			case "url-test":
				next[gKey] = NewLoadBalanceDialer(gKey, label, "lowest-latency", memberIDs, r)
			case "fallback":
				next[gKey] = NewFallbackDialer(gKey, label, memberIDs, r)
			case "load-balance":
				strat := "round-robin"
				if g.Strategy == "consistent-hashing" {
					strat = "least-conn"
				}
				next[gKey] = NewLoadBalanceDialer(gKey, label, strat, memberIDs, r)
			case "relay":
				next[gKey] = NewChainDialer(gKey, label, memberIDs, r)
			default:
				next[gKey] = NewSelectorDialer(gKey, label, memberIDs, "", r)
			}
		}
	}

	for _, g := range groups {
		nextGroups[g.ID] = g
		if g.Mode == "chain" {
			next[g.ID] = NewChainDialer(g.ID, g.Name, g.Members, r)
		} else {
			next[g.ID] = NewLoadBalanceDialer(g.ID, g.Name, g.Strategy, g.Members, r)
		}
	}

	r.mu.Lock()
	old := r.dialers
	r.dialers = next
	r.buildErrors = nextBuildErrors
	r.latencies = nextLat
	r.subMembers = nextSubMembers
	r.groupLookup = nextGroups
	r.mu.Unlock()

	for id, d := range old {
		if id == "DIRECT" || id == "REJECT" {
			continue
		}
		_ = d.Close()
	}
	return nil
}

// SetSubscriptionGroupSelection atomically updates the active member of a Clash select proxy-group.
func (r *Registry) SetSubscriptionGroupSelection(subID, groupName, memberName string) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	gKey := "sub-pg:" + subID + ":" + groupName
	sel, ok := r.dialers[gKey].(*SelectorDialer)
	if !ok {
		return
	}
	targetID := memberName
	switch strings.ToUpper(memberName) {
	case "DIRECT":
		targetID = "DIRECT"
	case "REJECT", "REJECT-DROP":
		targetID = "REJECT"
	default:
		// Check if memberName matches a sibling proxy-group or a node in this subscription.
		pgCandidate := "sub-pg:" + subID + ":" + memberName
		if _, exists := r.dialers[pgCandidate]; exists {
			targetID = pgCandidate
		} else {
			for _, nid := range r.subMembers[subID] {
				if d, exists := r.dialers[nid]; exists && d.Name() == memberName {
					targetID = nid
					break
				}
			}
		}
	}
	sel.SetSelected(targetID)
}

// Get retrieves a Dialer by target ID.
func (r *Registry) Get(id string) (Dialer, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if id == "" || id == "DIRECT" {
		return r.direct, true
	}
	if id == "REJECT" {
		return r.reject, true
	}
	d, ok := r.dialers[id]
	return d, ok
}

// BuildError returns the initialization error message if id failed to build during Rebuild.
func (r *Registry) BuildError(id string) (string, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	msg, ok := r.buildErrors[id]
	return msg, ok
}

// LatencyOf returns the latest recorded latency for a node ID.
func (r *Registry) LatencyOf(id string) int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.latencies[id]
}

// SetLatency updates the cached latency for a node ID.
func (r *Registry) SetLatency(id string, ms int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.latencies[id] = ms
}

// Close closes all active proxy dialers.
func (r *Registry) Close() error {
	r.mu.Lock()
	old := r.dialers
	r.dialers = map[string]Dialer{
		"DIRECT": r.direct,
		"REJECT": r.reject,
	}
	r.mu.Unlock()
	for id, d := range old {
		if id == "DIRECT" || id == "REJECT" {
			continue
		}
		_ = d.Close()
	}
	return nil
}

func buildNodeDialer(node model.ProxyNode, hooks *OutboundHooks) (Dialer, error) {
	switch strings.ToUpper(node.Protocol) {
	case "SSH":
		// Keep ProxyDeck's native SSH dialer when PrivateKeyPath or non-Clash raw is used.
		if node.PrivateKeyPath != "" || node.Raw == "" {
			return NewSSHDialer(node, hooks), nil
		}
		return NewMihomoDialer(node, hooks)
	case "DIRECT":
		return NewDirectDialer(hooks), nil
	case "REJECT":
		return NewRejectDialer(), nil
	default:
		// Route all Clash/mihomo protocols (SS, SSR, VMess, VLESS, Trojan, Hysteria, Hysteria2,
		// TUIC, WireGuard, Snell, AnyTLS, Mieru, Sudoku, Masque, TrustTunnel, ShadowQuic,
		// OpenVPN, Tailscale, ZeroTier, EasyTier, GostRelay, SOCKS5, HTTP, HTTPS, ...) through mihomo.
		return NewMihomoDialer(node, hooks)
	}
}
