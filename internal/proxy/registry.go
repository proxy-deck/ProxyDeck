package proxy

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/model"
)

// Registry manages all active Dialer instances for nodes, proxy graphs, and subscriptions.
type Registry struct {
	mu          sync.RWMutex
	hooks       *OutboundHooks
	dialers     map[string]Dialer
	graphs      map[string]*CompiledGraph
	buildErrors map[string]string
	latencies   map[string]int
	lastTested  map[string]int64
	lastErrors  map[string]string
	direct      *DirectDialer
	reject      *RejectDialer
	subMembers  map[string][]string
	nodeSpecs   map[string]string
	graphSpecs  map[string]string
}

func NewRegistry(hooks *OutboundHooks) *Registry {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	r := &Registry{
		hooks:       hooks,
		dialers:     make(map[string]Dialer),
		graphs:      make(map[string]*CompiledGraph),
		buildErrors: make(map[string]string),
		latencies:   make(map[string]int),
		lastTested:  make(map[string]int64),
		lastErrors:  make(map[string]string),
		direct:      NewDirectDialer(hooks),
		reject:      NewRejectDialer(),
		subMembers:  make(map[string][]string),
		nodeSpecs:   make(map[string]string),
		graphSpecs:  make(map[string]string),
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
// Unchanged native SSH dialers are preserved in place so established SSH sessions
// (both direct and chained) survive latency tests and unrelated config syncs.
func (r *Registry) Rebuild(nodes []model.ProxyNode, graphs []model.ProxyGraph, subs []model.Subscription) error {
	next := make(map[string]Dialer, len(nodes)+len(graphs)+len(subs)+2)
	next["DIRECT"] = r.direct
	next["REJECT"] = r.reject
	nextBuildErrors := make(map[string]string)
	nextLat := make(map[string]int, len(nodes)+len(graphs))
	nextLastTested := make(map[string]int64, len(nodes)+len(graphs))
	nextLastErrors := make(map[string]string, len(nodes))
	nextSubMembers := make(map[string][]string)

	nextNodeSpecs := make(map[string]string, len(nodes))
	for _, n := range nodes {
		nextNodeSpecs[n.ID] = nodeFunctionalFingerprint(n)
	}
	nextGraphSpecs := make(map[string]string, len(graphs))
	for _, g := range graphs {
		nextGraphSpecs[g.ID] = graphFunctionalFingerprint(g)
	}

	r.mu.RLock()
	prevLat := make(map[string]int, len(r.latencies))
	for k, v := range r.latencies {
		prevLat[k] = v
	}
	prevLastTested := make(map[string]int64, len(r.lastTested))
	for k, v := range r.lastTested {
		prevLastTested[k] = v
	}
	prevLastErrors := make(map[string]string, len(r.lastErrors))
	for k, v := range r.lastErrors {
		prevLastErrors[k] = v
	}
	prevDialers := make(map[string]Dialer, len(r.dialers))
	for k, v := range r.dialers {
		prevDialers[k] = v
	}
	prevNodeSpecs := make(map[string]string, len(r.nodeSpecs))
	for k, v := range r.nodeSpecs {
		prevNodeSpecs[k] = v
	}
	prevGraphSpecs := make(map[string]string, len(r.graphSpecs))
	for k, v := range r.graphSpecs {
		prevGraphSpecs[k] = v
	}
	r.mu.RUnlock()

	changedNodes, affectedGraphs := computeAffectedIDs(prevNodeSpecs, nextNodeSpecs, prevGraphSpecs, nextGraphSpecs, graphs)
	reused := make(map[string]bool)

	for _, n := range nodes {
		var d Dialer
		var err error
		if isNativeSSHNode(n) {
			if existing, ok := prevDialers[n.ID].(*SSHDialer); ok && existing.ConfigEqual(n) {
				existing.UpdateName(n.Name)
				existing.PrunePoolsMatching(changedNodes, affectedGraphs)
				d = existing
				reused[n.ID] = true
			}
		}
		if d == nil {
			d, err = buildNodeDialer(n, r.hooks)
			if err != nil {
				// Record unbuildable node error without breaking the rest of the registry.
				nextBuildErrors[n.ID] = err.Error()
				continue
			}
		}
		next[n.ID] = d
		if l := prevLat[n.ID]; l != 0 {
			nextLat[n.ID] = l
		} else if n.Latency != 0 {
			nextLat[n.ID] = n.Latency
		}
		if ts := prevLastTested[n.ID]; ts > 0 {
			nextLastTested[n.ID] = ts
		} else if n.LastTestedAt > 0 {
			nextLastTested[n.ID] = n.LastTestedAt
		}
		if msg := prevLastErrors[n.ID]; msg != "" && nextLat[n.ID] < 0 {
			nextLastErrors[n.ID] = msg
		} else if n.LastError != "" && nextLat[n.ID] < 0 {
			nextLastErrors[n.ID] = n.LastError
		}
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

	// Preserve existing non-zero graph latency cache across rebuilds for graphs that still exist.
	r.mu.RLock()
	for _, g := range graphs {
		if l := r.latencies[g.ID]; l != 0 {
			nextLat[g.ID] = l
		}
		if ts := r.lastTested[g.ID]; ts > 0 {
			nextLastTested[g.ID] = ts
		}
	}
	r.mu.RUnlock()

	compiledGraphs, graphErrs := compileGraphs(graphs, r)
	for id, msg := range graphErrs {
		nextBuildErrors[id] = msg
	}
	for id, cg := range compiledGraphs {
		if cg.Ready() {
			next[id] = cg
		}
	}

	r.mu.Lock()
	old := r.dialers
	r.dialers = next
	r.graphs = compiledGraphs
	r.buildErrors = nextBuildErrors
	r.latencies = nextLat
	r.lastTested = nextLastTested
	r.lastErrors = nextLastErrors
	r.subMembers = nextSubMembers
	r.nodeSpecs = nextNodeSpecs
	r.graphSpecs = nextGraphSpecs
	r.mu.Unlock()

	for id, d := range old {
		if id == "DIRECT" || id == "REJECT" || reused[id] {
			continue
		}
		_ = d.Close()
	}
	return nil
}

// ResetPooledConnections resets active persistent sessions (such as pooled SSH clients)
// without destroying dialers. Used when outbound socket binding changes (e.g. TUN start/stop).
func (r *Registry) ResetPooledConnections() {
	r.mu.RLock()
	sshDialers := make([]*SSHDialer, 0)
	for _, d := range r.dialers {
		if sd, ok := d.(*SSHDialer); ok {
			sshDialers = append(sshDialers, sd)
		}
	}
	r.mu.RUnlock()

	for _, sd := range sshDialers {
		sd.ResetPools()
	}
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

// ResolveOutboundDialer resolves targetID for an outbound HTTP request (such as subscription fetch).
// Empty targetID or "DIRECT" returns (nil, nil), indicating the caller should use its direct dialer.
func (r *Registry) ResolveOutboundDialer(targetID string) (ContextDialer, error) {
	id := strings.TrimSpace(targetID)
	if id == "" || strings.EqualFold(id, "DIRECT") {
		return nil, nil
	}
	if strings.EqualFold(id, "REJECT") {
		return nil, errors.New("订阅更新代理不能设置为 REJECT")
	}
	d, ok := r.Get(id)
	if !ok {
		if cg, isGraph := r.GetGraph(id); isGraph && !cg.Ready() {
			msg := cg.Error()
			if msg == "" {
				msg = "代理编排未完成连线"
			}
			return nil, fmt.Errorf("订阅更新所选代理编排未就绪：%s", msg)
		}
		if msg, hasErr := r.BuildError(id); hasErr {
			return nil, fmt.Errorf("订阅更新所选代理不可用：%s", msg)
		}
		return nil, fmt.Errorf("未找到订阅更新所选代理 (%s)，请重新选择更新代理或改回直连", id)
	}
	return d.DialContext, nil
}

// BuildError returns the initialization error message if id failed to build during Rebuild.
func (r *Registry) BuildError(id string) (string, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	msg, ok := r.buildErrors[id]
	return msg, ok
}

// GetGraph retrieves a CompiledGraph (including draft/unready graphs) by ID.
func (r *Registry) GetGraph(id string) (*CompiledGraph, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	cg, ok := r.graphs[id]
	return cg, ok
}

// SetGraphActiveBranch updates the active branch on a registered load-balance graph.
func (r *Registry) SetGraphActiveBranch(graphID, nodeID, targetID string) {
	if graphID == "" || nodeID == "" {
		return
	}
	r.mu.RLock()
	cg, ok := r.graphs[graphID]
	r.mu.RUnlock()
	if ok && cg != nil {
		cg.SetActiveBranch(nodeID, targetID)
	}
}

// GraphRuntimeStates returns a snapshot of runtime status for every registered ProxyGraph.
func (r *Registry) GraphRuntimeStates() map[string]model.GraphRuntimeState {
	r.mu.RLock()
	graphs := make([]*CompiledGraph, 0, len(r.graphs))
	for _, cg := range r.graphs {
		graphs = append(graphs, cg)
	}
	r.mu.RUnlock()

	out := make(map[string]model.GraphRuntimeState, len(graphs))
	for _, cg := range graphs {
		out[cg.ID()] = cg.RuntimeState(r)
	}
	return out
}

// LatencyOf returns the latest recorded latency for a node or graph ID.
func (r *Registry) LatencyOf(id string) int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.latencies[id]
}

// LastTestedOf returns the unix timestamp of the last latency probe for id.
func (r *Registry) LastTestedOf(id string) int64 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.lastTested[id]
}

// SetLatency updates the cached latency for a node or graph ID.
func (r *Registry) SetLatency(id string, ms int) {
	r.SetLatencyWithTime(id, ms, time.Now().Unix())
}

// SetLatencyWithTime updates the cached latency and probe timestamp for a node or graph ID.
func (r *Registry) SetLatencyWithTime(id string, ms int, ts int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.latencies[id] = ms
	if ts > 0 {
		r.lastTested[id] = ts
	}
	if ms > 0 {
		delete(r.lastErrors, id)
	}
}

// SetNodeLatency updates the in-memory latency, error text, and timestamp for a proxy node.
func (r *Registry) SetNodeLatency(id string, ms int, errText string, ts int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.latencies[id] = ms
	if ts > 0 {
		r.lastTested[id] = ts
	}
	if ms > 0 {
		delete(r.lastErrors, id)
	} else if errText != "" {
		r.lastErrors[id] = errText
	} else {
		delete(r.lastErrors, id)
	}
}

// ApplyNodeLatencies overlays in-memory runtime latency state onto a slice of ProxyNode copies.
func (r *Registry) ApplyNodeLatencies(nodes []model.ProxyNode) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for i := range nodes {
		id := nodes[i].ID
		lat := r.latencies[id]
		nodes[i].Latency = lat
		nodes[i].LastTestedAt = r.lastTested[id]
		if lat > 0 {
			nodes[i].Status = "online"
			nodes[i].LastError = ""
		} else if lat < 0 {
			nodes[i].Status = "timeout"
			nodes[i].LastError = r.lastErrors[id]
		} else {
			nodes[i].Status = "unknown"
			nodes[i].LastError = ""
		}
	}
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

func isNativeSSHNode(node model.ProxyNode) bool {
	return strings.EqualFold(node.Protocol, "SSH") && (node.PrivateKeyPath != "" || node.Raw == "")
}

func nodeFunctionalFingerprint(node model.ProxyNode) string {
	spec := struct {
		Protocol       string            `json:"protocol"`
		Host           string            `json:"host"`
		Port           int               `json:"port"`
		Username       string            `json:"username,omitempty"`
		Password       string            `json:"password,omitempty"`
		AuthType       string            `json:"authType,omitempty"`
		PrivateKeyPath string            `json:"privateKeyPath,omitempty"`
		UDP            bool              `json:"udp"`
		Raw            string            `json:"raw,omitempty"`
		Extra          *model.ProxyExtra `json:"extra,omitempty"`
	}{
		Protocol:       strings.ToUpper(node.Protocol),
		Host:           node.Host,
		Port:           node.Port,
		Username:       node.Username,
		Password:       node.Password,
		AuthType:       strings.ToLower(node.AuthType),
		PrivateKeyPath: node.PrivateKeyPath,
		UDP:            node.UDP,
		Raw:            node.Raw,
		Extra:          node.Extra,
	}
	b, _ := json.Marshal(spec)
	return string(b)
}

func graphFunctionalFingerprint(g model.ProxyGraph) string {
	ng := model.NormalizeProxyGraph(g)
	type nodeSpec struct {
		ID       string `json:"id"`
		Kind     string `json:"kind"`
		TargetID string `json:"targetId"`
		Weight   int    `json:"weight"`
		Disabled bool   `json:"disabled"`
	}
	type edgeSpec struct {
		Source string `json:"source"`
		Target string `json:"target"`
	}
	nodes := make([]nodeSpec, len(ng.Nodes))
	for i, n := range ng.Nodes {
		nodes[i] = nodeSpec{
			ID:       n.ID,
			Kind:     n.Kind,
			TargetID: n.TargetID,
			Weight:   n.Weight,
			Disabled: n.Disabled,
		}
	}
	sort.Slice(nodes, func(i, j int) bool { return nodes[i].ID < nodes[j].ID })
	edges := make([]edgeSpec, len(ng.Edges))
	for i, e := range ng.Edges {
		edges[i] = edgeSpec{Source: e.Source, Target: e.Target}
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].Source != edges[j].Source {
			return edges[i].Source < edges[j].Source
		}
		return edges[i].Target < edges[j].Target
	})
	var strat string
	var tol int
	if ng.LoadBalance != nil {
		strat = ng.LoadBalance.Strategy
		tol = ng.LoadBalance.ToleranceMs
	}
	spec := struct {
		Kind     string     `json:"kind"`
		Strategy string     `json:"strategy,omitempty"`
		Tol      int        `json:"tol,omitempty"`
		Nodes    []nodeSpec `json:"nodes"`
		Edges    []edgeSpec `json:"edges"`
	}{
		Kind:     ng.Kind,
		Strategy: strat,
		Tol:      tol,
		Nodes:    nodes,
		Edges:    edges,
	}
	b, _ := json.Marshal(spec)
	return string(b)
}

func computeAffectedIDs(
	prevNodeSpecs, nextNodeSpecs map[string]string,
	prevGraphSpecs, nextGraphSpecs map[string]string,
	graphs []model.ProxyGraph,
) (changedNodes map[string]bool, affectedGraphs map[string]bool) {
	changedNodes = make(map[string]bool)
	for id, oldFP := range prevNodeSpecs {
		if newFP, ok := nextNodeSpecs[id]; !ok || newFP != oldFP {
			changedNodes[id] = true
		}
	}
	affectedGraphs = make(map[string]bool)
	for id, oldFP := range prevGraphSpecs {
		if newFP, ok := nextGraphSpecs[id]; !ok || newFP != oldFP {
			affectedGraphs[id] = true
		}
	}
	// Transitively mark any graph referencing a changed node or affected child graph.
	for {
		progressed := false
		for _, g := range graphs {
			if affectedGraphs[g.ID] {
				continue
			}
			for _, n := range g.Nodes {
				if n.Disabled {
					continue
				}
				if n.Kind == model.CanvasNodeKindGraph {
					if affectedGraphs[n.TargetID] {
						affectedGraphs[g.ID] = true
						progressed = true
						break
					}
				} else if changedNodes[n.TargetID] {
					affectedGraphs[g.ID] = true
					progressed = true
					break
				}
			}
		}
		if !progressed {
			break
		}
	}
	return changedNodes, affectedGraphs
}

func buildNodeDialer(node model.ProxyNode, hooks *OutboundHooks) (Dialer, error) {
	switch strings.ToUpper(node.Protocol) {
	case "SSH":
		// Keep ProxyDeck's native SSH dialer when PrivateKeyPath or non-Clash raw is used.
		if isNativeSSHNode(node) {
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
