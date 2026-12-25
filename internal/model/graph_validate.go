package model

import (
	"errors"
	"fmt"
	"strings"
)

const maxGraphNestingDepth = 16

// MigrateLegacyProxyGroup converts a legacy flat ProxyGroup into an equivalent ProxyGraph
// preserving ID, name, remark, strategy/probe settings, and generating clean canvas coordinates and edges.
func MigrateLegacyProxyGroup(g ProxyGroup) ProxyGraph {
	return migrateLegacyProxyGroupWithRefs(g, nil)
}

// MigrateLegacyProxyGroups converts a slice of legacy ProxyGroups, automatically marking
// member IDs that refer to another group in the slice as CanvasNodeKindGraph references.
func MigrateLegacyProxyGroups(groups []ProxyGroup) []ProxyGraph {
	if len(groups) == 0 {
		return []ProxyGraph{}
	}
	groupIDs := make(map[string]struct{}, len(groups))
	for _, g := range groups {
		if g.ID != "" {
			groupIDs[g.ID] = struct{}{}
		}
	}
	out := make([]ProxyGraph, 0, len(groups))
	for _, g := range groups {
		out = append(out, migrateLegacyProxyGroupWithRefs(g, groupIDs))
	}
	return out
}

func migrateLegacyProxyGroupWithRefs(g ProxyGroup, knownGroupIDs map[string]struct{}) ProxyGraph {
	kind := GraphKindLoadBalance
	if g.Mode == GraphKindChain {
		kind = GraphKindChain
	}

	pg := ProxyGraph{
		ID:     g.ID,
		Name:   g.Name,
		Kind:   kind,
		Remark: g.Remark,
		Nodes:  make([]GraphCanvasNode, 0, len(g.Members)),
		Edges:  make([]GraphEdge, 0, len(g.Members)*2),
	}

	probeMethod := g.ProbeMethod
	if probeMethod != "tcp" {
		probeMethod = "http"
	}
	probeInterval := g.ProbeIntervalSec
	if probeInterval < 0 {
		probeInterval = 0
	}
	probeURL := strings.TrimSpace(g.ProbeURL)
	pg.Probe = &GraphProbeConfig{
		Method:      probeMethod,
		URL:         probeURL,
		IntervalSec: probeInterval,
	}

	if kind == GraphKindLoadBalance {
		strat := g.Strategy
		if strat == "" || strat == "fallback" {
			strat = "round-robin"
		}
		tol := g.ToleranceMs
		if tol < 0 {
			tol = 0
		}
		pg.LoadBalance = &LoadBalanceConfig{
			Strategy:         strat,
			ProbeIntervalSec: probeInterval,
			ProbeMethod:      probeMethod,
			ProbeURL:         probeURL,
			ToleranceMs:      tol,
		}
	}

	for i, memberID := range g.Members {
		nodeKind := CanvasNodeKindProxy
		if knownGroupIDs != nil {
			if _, isGroup := knownGroupIDs[memberID]; isGroup && memberID != g.ID {
				nodeKind = CanvasNodeKindGraph
			}
		}
		nID := fmt.Sprintf("n-%d", i+1)
		var x, y float64
		if kind == GraphKindChain {
			x = 260 + float64(i)*260
			y = 140
		} else {
			x = 320
			y = 40 + float64(i)*120
		}
		pg.Nodes = append(pg.Nodes, GraphCanvasNode{
			ID:       nID,
			Kind:     nodeKind,
			TargetID: memberID,
			Weight:   1,
			X:        x,
			Y:        y,
		})
	}

	if kind == GraphKindChain {
		prev := GraphEntryNodeID
		for i, n := range pg.Nodes {
			pg.Edges = append(pg.Edges, GraphEdge{
				ID:     fmt.Sprintf("e-%d", i+1),
				Source: prev,
				Target: n.ID,
			})
			prev = n.ID
		}
		if len(pg.Nodes) > 0 {
			pg.Edges = append(pg.Edges, GraphEdge{
				ID:     fmt.Sprintf("e-%d", len(pg.Nodes)+1),
				Source: prev,
				Target: GraphExitNodeID,
			})
		}
	} else {
		edgeSeq := 1
		for _, n := range pg.Nodes {
			pg.Edges = append(pg.Edges,
				GraphEdge{
					ID:     fmt.Sprintf("e-%d", edgeSeq),
					Source: GraphEntryNodeID,
					Target: n.ID,
				},
				GraphEdge{
					ID:     fmt.Sprintf("e-%d", edgeSeq+1),
					Source: n.ID,
					Target: GraphExitNodeID,
				},
			)
			edgeSeq += 2
		}
	}

	return NormalizeProxyGraph(pg)
}

// NormalizeProxyGraph ensures all slices, defaults, node IDs, weights, and edges are well-formed.
func NormalizeProxyGraph(g ProxyGraph) ProxyGraph {
	g.ID = strings.TrimSpace(g.ID)
	g.Name = strings.TrimSpace(g.Name)
	g.Remark = strings.TrimSpace(g.Remark)
	g.Source = strings.TrimSpace(g.Source)
	g.SubscriptionID = strings.TrimSpace(g.SubscriptionID)

	if g.Kind != GraphKindChain {
		g.Kind = GraphKindLoadBalance
	}

	// Normalize unified Probe config for all graph kinds (chain & load-balance).
	var probe GraphProbeConfig
	if g.Probe != nil {
		probe = *g.Probe
	} else if g.LoadBalance != nil {
		probe = GraphProbeConfig{
			Method:      g.LoadBalance.ProbeMethod,
			URL:         g.LoadBalance.ProbeURL,
			IntervalSec: g.LoadBalance.ProbeIntervalSec,
		}
	}
	if probe.Method != "tcp" {
		probe.Method = "http"
	}
	probe.URL = strings.TrimSpace(probe.URL)
	if probe.IntervalSec < 0 {
		probe.IntervalSec = 0
	}
	if probe.TimeoutSec < 0 {
		probe.TimeoutSec = 0
	}
	if probe.TimeoutSec > 120 {
		probe.TimeoutSec = 120
	}
	g.Probe = &probe

	if g.Kind == GraphKindLoadBalance {
		var lb LoadBalanceConfig
		if g.LoadBalance != nil {
			lb = *g.LoadBalance
		}
		switch lb.Strategy {
		case "lowest-latency", "round-robin", "least-conn", "random":
		default:
			lb.Strategy = "lowest-latency"
		}
		// Keep legacy LoadBalance.Probe* fields mirrored with g.Probe for compatibility.
		lb.ProbeMethod = probe.Method
		lb.ProbeURL = probe.URL
		lb.ProbeIntervalSec = probe.IntervalSec
		if lb.ToleranceMs < 0 {
			lb.ToleranceMs = 0
		}
		g.LoadBalance = &lb
	} else {
		g.LoadBalance = nil
	}

	if g.Nodes == nil {
		g.Nodes = []GraphCanvasNode{}
	}
	type targetKey struct{ kind, targetID string }
	validNodes := make(map[string]struct{}, len(g.Nodes))
	seenTargets := make(map[targetKey]struct{}, len(g.Nodes))
	nodes := make([]GraphCanvasNode, 0, len(g.Nodes))
	for i, n := range g.Nodes {
		if n.Kind != CanvasNodeKindGraph {
			n.Kind = CanvasNodeKindProxy
		}
		n.TargetID = strings.TrimSpace(n.TargetID)
		if n.TargetID != "" {
			tk := targetKey{n.Kind, n.TargetID}
			if _, dup := seenTargets[tk]; dup {
				continue
			}
			seenTargets[tk] = struct{}{}
		}
		n.ID = strings.TrimSpace(n.ID)
		if n.ID == "" || n.ID == GraphEntryNodeID || n.ID == GraphExitNodeID {
			n.ID = fmt.Sprintf("n-%d", i+1)
		}
		if _, dup := validNodes[n.ID]; dup {
			suffix := 2
			base := n.ID
			for {
				cand := fmt.Sprintf("%s-%d", base, suffix)
				if _, exists := validNodes[cand]; !exists {
					n.ID = cand
					break
				}
				suffix++
			}
		}
		n.Label = strings.TrimSpace(n.Label)
		if n.Weight <= 0 {
			n.Weight = 1
		}
		if n.Weight > 100 {
			n.Weight = 100
		}
		validNodes[n.ID] = struct{}{}
		nodes = append(nodes, n)
	}
	g.Nodes = nodes

	if g.Edges == nil {
		g.Edges = []GraphEdge{}
	}
	type edgeKey struct{ src, dst string }
	seenEdge := make(map[edgeKey]struct{}, len(g.Edges))
	edges := make([]GraphEdge, 0, len(g.Edges))
	validPort := func(id string, isSource bool) bool {
		if id == GraphEntryNodeID {
			return isSource
		}
		if id == GraphExitNodeID {
			return !isSource
		}
		_, ok := validNodes[id]
		return ok
	}
	for i, e := range g.Edges {
		e.Source = strings.TrimSpace(e.Source)
		e.Target = strings.TrimSpace(e.Target)
		if e.Source == "" || e.Target == "" || e.Source == e.Target {
			continue
		}
		if !validPort(e.Source, true) || !validPort(e.Target, false) {
			continue
		}
		k := edgeKey{e.Source, e.Target}
		if _, dup := seenEdge[k]; dup {
			continue
		}
		seenEdge[k] = struct{}{}
		e.ID = strings.TrimSpace(e.ID)
		if e.ID == "" {
			e.ID = fmt.Sprintf("e-%d", i+1)
		}
		edges = append(edges, e)
	}
	g.Edges = edges

	return g
}

// ExtractWiredChain validates a chain canvas's single-line edge constraints and extracts
// the ordered nodes connecting __entry__ -> ... -> __exit__.
// Returns ready=false with a human-readable reason if the chain is still an incomplete draft.
func ExtractWiredChain(g ProxyGraph) (ordered []GraphCanvasNode, ready bool, reason string) {
	nodeByID := make(map[string]GraphCanvasNode, len(g.Nodes))
	for _, n := range g.Nodes {
		nodeByID[n.ID] = n
	}
	outMap := make(map[string][]string)
	inCount := make(map[string]int)
	for _, e := range g.Edges {
		outMap[e.Source] = append(outMap[e.Source], e.Target)
		inCount[e.Target]++
	}
	for src, dsts := range outMap {
		if len(dsts) > 1 {
			label := src
			if src == GraphEntryNodeID {
				label = "入口"
			} else if n, ok := nodeByID[src]; ok && n.Label != "" {
				label = n.Label
			}
			return nil, false, fmt.Sprintf("链式画布不支持分叉：节点「%s」存在多条输出连线", label)
		}
	}
	for dst, cnt := range inCount {
		if cnt > 1 {
			label := dst
			if dst == GraphExitNodeID {
				label = "出口"
			} else if n, ok := nodeByID[dst]; ok && n.Label != "" {
				label = n.Label
			}
			return nil, false, fmt.Sprintf("链式画布不支持汇合：节点「%s」存在多条输入连线", label)
		}
	}
	if err := detectChainCanvasLoop(g); err != nil {
		return nil, false, err.Error()
	}

	starts := outMap[GraphEntryNodeID]
	if len(starts) == 0 {
		return nil, false, "尚未从「入口」连出任何节点"
	}
	visited := make(map[string]bool)
	cur := starts[0]
	for {
		if cur == GraphExitNodeID {
			break
		}
		if visited[cur] {
			return nil, false, "链式画布内部存在环路"
		}
		visited[cur] = true
		n, ok := nodeByID[cur]
		if !ok {
			return nil, false, "连线指向不存在的节点"
		}
		ordered = append(ordered, n)
		nexts := outMap[cur]
		if len(nexts) == 0 {
			return ordered, false, "尚未完成从「入口」到「出口」的连线"
		}
		cur = nexts[0]
	}

	enabledCount := 0
	for _, n := range ordered {
		if !n.Disabled {
			enabledCount++
		}
	}
	if enabledCount == 0 {
		return ordered, false, "链路中没有已启用的节点"
	}
	return ordered, true, ""
}

// detectChainCanvasLoop checks whether any subgraph of edges inside a chain canvas forms a cycle.
func detectChainCanvasLoop(g ProxyGraph) error {
	outMap := make(map[string][]string, len(g.Edges))
	for _, e := range g.Edges {
		outMap[e.Source] = append(outMap[e.Source], e.Target)
	}
	// 0 = unvisited, 1 = visiting, 2 = done
	state := make(map[string]int, len(g.Nodes)+2)
	var dfs func(u string) bool
	dfs = func(u string) bool {
		state[u] = 1
		for _, v := range outMap[u] {
			if state[v] == 1 {
				return true
			}
			if state[v] == 0 && dfs(v) {
				return true
			}
		}
		state[u] = 2
		return false
	}
	for _, n := range g.Nodes {
		if state[n.ID] == 0 && dfs(n.ID) {
			return errors.New("链式画布内部存在循环连线")
		}
	}
	if state[GraphEntryNodeID] == 0 && dfs(GraphEntryNodeID) {
		return errors.New("链式画布内部存在循环连线")
	}
	return nil
}

// ExtractWiredLBBranches extracts all nodes wired as __entry__ -> node -> __exit__
// preserving their order in g.Nodes.
func ExtractWiredLBBranches(g ProxyGraph) (branches []GraphCanvasNode, ready bool, reason string) {
	fromEntry := make(map[string]bool, len(g.Edges))
	toExit := make(map[string]bool, len(g.Edges))
	for _, e := range g.Edges {
		if e.Source == GraphEntryNodeID {
			fromEntry[e.Target] = true
		}
		if e.Target == GraphExitNodeID {
			toExit[e.Source] = true
		}
	}
	enabledCount := 0
	for _, n := range g.Nodes {
		if fromEntry[n.ID] && toExit[n.ID] {
			branches = append(branches, n)
			if !n.Disabled {
				enabledCount++
			}
		}
	}
	if len(branches) == 0 {
		return nil, false, "尚未将任何节点同时连接到「入口」和「出口」"
	}
	if enabledCount == 0 {
		return branches, false, "负载均衡画布中没有已启用的分支节点"
	}
	return branches, true, ""
}

// DetectGraphCycles checks for cross-graph reference cycles (including unwired draft nodes)
// using 3-color DFS and returns a descriptive Chinese error including the cycle path.
func DetectGraphCycles(graphs []ProxyGraph) error {
	byID := make(map[string]ProxyGraph, len(graphs))
	for _, g := range graphs {
		byID[g.ID] = g
	}
	nameOf := func(id string) string {
		if g, ok := byID[id]; ok && g.Name != "" {
			return g.Name
		}
		return id
	}

	const (
		unvisited = 0
		visiting  = 1
		done      = 2
	)
	state := make(map[string]int, len(graphs))
	stack := make([]string, 0, len(graphs))
	stackIdx := make(map[string]int, len(graphs))

	var dfs func(id string) error
	dfs = func(id string) error {
		state[id] = visiting
		stackIdx[id] = len(stack)
		stack = append(stack, id)

		g, ok := byID[id]
		if ok {
			for _, n := range g.Nodes {
				if n.Kind != CanvasNodeKindGraph || n.TargetID == "" {
					continue
				}
				target := n.TargetID
				if state[target] == visiting {
					start := stackIdx[target]
					parts := make([]string, 0, len(stack)-start+1)
					for _, sid := range stack[start:] {
						parts = append(parts, nameOf(sid))
					}
					parts = append(parts, nameOf(target))
					return fmt.Errorf("检测到代理图循环引用：%s", strings.Join(parts, " → "))
				}
				if _, exists := byID[target]; exists && state[target] == unvisited {
					if err := dfs(target); err != nil {
						return err
					}
				}
			}
		}

		stack = stack[:len(stack)-1]
		delete(stackIdx, id)
		state[id] = done
		return nil
	}

	for _, g := range graphs {
		if state[g.ID] == unvisited {
			if err := dfs(g.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

// maxGraphDepth computes the maximum nesting depth of the DAG rooted at id.
// Assumes DetectGraphCycles has already passed.
func maxGraphDepth(byID map[string]ProxyGraph, memo map[string]int, id string) int {
	if d, ok := memo[id]; ok {
		return d
	}
	g, ok := byID[id]
	if !ok {
		return 0
	}
	best := 1
	for _, n := range g.Nodes {
		if n.Kind == CanvasNodeKindGraph && n.TargetID != "" {
			sub := 1 + maxGraphDepth(byID, memo, n.TargetID)
			if sub > best {
				best = sub
			}
		}
	}
	memo[id] = best
	return best
}

// ValidateGraphTopologyForSave validates a candidate ProxyGraph merged into allGraphs.
// Unwired draft graphs are allowed; cycles, excessive nesting depth, and invalid chain forks/loops are rejected.
func ValidateGraphTopologyForSave(allGraphs []ProxyGraph, candidate ProxyGraph) error {
	if strings.TrimSpace(candidate.Name) == "" {
		return errors.New("请填写代理图名称")
	}
	if candidate.Kind != GraphKindChain && candidate.Kind != GraphKindLoadBalance {
		return fmt.Errorf("不支持的代理图类型：%s", candidate.Kind)
	}

	type targetKey struct{ kind, targetID string }
	seenTargets := make(map[targetKey]struct{}, len(candidate.Nodes))
	for _, n := range candidate.Nodes {
		tid := strings.TrimSpace(n.TargetID)
		if tid == "" {
			continue
		}
		kind := n.Kind
		if kind != CanvasNodeKindGraph {
			kind = CanvasNodeKindProxy
		}
		tk := targetKey{kind, tid}
		if _, dup := seenTargets[tk]; dup {
			return errors.New("画布中不能重复添加相同节点")
		}
		seenTargets[tk] = struct{}{}
	}

	merged := make([]ProxyGraph, 0, len(allGraphs)+1)
	replaced := false
	for _, g := range allGraphs {
		if g.ID == candidate.ID {
			merged = append(merged, candidate)
			replaced = true
		} else {
			merged = append(merged, g)
		}
	}
	if !replaced {
		merged = append(merged, candidate)
	}

	if err := DetectGraphCycles(merged); err != nil {
		return err
	}

	byID := make(map[string]ProxyGraph, len(merged))
	for _, g := range merged {
		byID[g.ID] = g
	}
	memo := make(map[string]int, len(merged))
	for _, g := range merged {
		if d := maxGraphDepth(byID, memo, g.ID); d > maxGraphNestingDepth {
			return fmt.Errorf("代理图嵌套层级过深（当前 %d 层，最多支持 %d 层）", d, maxGraphNestingDepth)
		}
	}

	if candidate.Kind == GraphKindChain {
		nodeByID := make(map[string]GraphCanvasNode, len(candidate.Nodes))
		for _, n := range candidate.Nodes {
			nodeByID[n.ID] = n
		}
		outCount := make(map[string]int)
		inCount := make(map[string]int)
		for _, e := range candidate.Edges {
			outCount[e.Source]++
			inCount[e.Target]++
		}
		for src, cnt := range outCount {
			if cnt > 1 {
				label := src
				if src == GraphEntryNodeID {
					label = "入口"
				} else if n, ok := nodeByID[src]; ok && n.Label != "" {
					label = n.Label
				}
				return fmt.Errorf("链式画布只能单线串联：节点「%s」不能有多条输出连线", label)
			}
		}
		for dst, cnt := range inCount {
			if cnt > 1 {
				label := dst
				if dst == GraphExitNodeID {
					label = "出口"
				} else if n, ok := nodeByID[dst]; ok && n.Label != "" {
					label = n.Label
				}
				return fmt.Errorf("链式画布只能单线串联：节点「%s」不能有多条输入连线", label)
			}
		}
		if err := detectChainCanvasLoop(candidate); err != nil {
			return err
		}
	}

	return nil
}

// FindGraphReferences returns all graphs, routing rules, and DNS settings that reference targetGraphID.
func FindGraphReferences(cfg Config, targetGraphID string) GraphReferences {
	refs := GraphReferences{
		GraphIDs:          []string{},
		GraphNames:        []string{},
		RuleIDs:           []string{},
		RuleNames:         []string{},
		SubscriptionIDs:   []string{},
		SubscriptionNames: []string{},
	}
	for _, g := range cfg.ProxyGraphs {
		if g.ID == targetGraphID {
			continue
		}
		for _, n := range g.Nodes {
			if n.Kind == CanvasNodeKindGraph && n.TargetID == targetGraphID {
				refs.GraphIDs = append(refs.GraphIDs, g.ID)
				refs.GraphNames = append(refs.GraphNames, g.Name)
				break
			}
		}
	}
	for _, r := range cfg.Rules {
		if r.Target == targetGraphID || r.OverrideTarget == targetGraphID || r.FallbackTarget == targetGraphID {
			refs.RuleIDs = append(refs.RuleIDs, r.ID)
			refs.RuleNames = append(refs.RuleNames, RuleDisplayName(r))
		}
	}
	for _, sub := range cfg.Subscriptions {
		if sub.ProxyID == targetGraphID {
			refs.SubscriptionIDs = append(refs.SubscriptionIDs, sub.ID)
			refs.SubscriptionNames = append(refs.SubscriptionNames, sub.Name)
		}
	}
	if cfg.DNS.DohProxyID == targetGraphID {
		refs.UsedByDNS = true
	}
	return refs
}

// HasAny reports whether any graph, rule, subscription, or DNS setting references this ProxyGraph.
func (r GraphReferences) HasAny() bool {
	return len(r.GraphIDs) > 0 || len(r.RuleIDs) > 0 || len(r.SubscriptionIDs) > 0 || r.UsedByDNS
}

// FormatError formats a human-readable deletion-blocked error listing all referrers.
func (r GraphReferences) FormatError(graphName string) error {
	var parts []string
	if len(r.GraphNames) > 0 {
		parts = append(parts, fmt.Sprintf("代理图：%s", strings.Join(r.GraphNames, "、")))
	}
	if len(r.RuleNames) > 0 {
		parts = append(parts, fmt.Sprintf("分流规则：%s", strings.Join(r.RuleNames, "、")))
	}
	if len(r.SubscriptionNames) > 0 {
		parts = append(parts, fmt.Sprintf("订阅更新代理：%s", strings.Join(r.SubscriptionNames, "、")))
	}
	if r.UsedByDNS {
		parts = append(parts, "DNS DoH 代理设置")
	}
	return fmt.Errorf("无法删除代理图「%s」，它正被以下项目引用：%s", graphName, strings.Join(parts, "；"))
}

// SubscriptionGraphID returns the deterministic ProxyGraph ID for a converted subscription proxy group.
func SubscriptionGraphID(subID, groupName string) string {
	return "sub-graph:" + subID + ":" + groupName
}

// isConvertibleSubscriptionGroupType reports whether a Clash proxy-group type maps
// cleanly into ProxyGraph (url-test, load-balance, relay). select and fallback are filtered out.
func isConvertibleSubscriptionGroupType(groupType string) bool {
	switch strings.ToLower(strings.TrimSpace(groupType)) {
	case "url-test", "load-balance", "relay":
		return true
	default:
		return false
	}
}

// BuildSubscriptionGraphs converts eligible proxy-groups (url-test, load-balance, relay)
// from a subscription into read-only ProxyGraph canvases, filtering out select and fallback groups.
func BuildSubscriptionGraphs(sub Subscription, allProxies []ProxyNode) []ProxyGraph {
	if len(sub.ProxyGroups) == 0 {
		return nil
	}

	// Build proxy name -> ID lookup for nodes belonging to this subscription.
	proxyNameToID := make(map[string]string)
	for _, p := range allProxies {
		if p.SubscriptionID == sub.ID || (p.SubscriptionID == "" && sub.Name != "" && p.Source == sub.Name) {
			if _, exists := proxyNameToID[p.Name]; !exists {
				proxyNameToID[p.Name] = p.ID
			}
		}
	}

	// First pass: collect convertible group names so cross-group references resolve cleanly.
	convertibleGroups := make([]SubscriptionProxyGroup, 0, len(sub.ProxyGroups))
	groupNameToID := make(map[string]string)
	for _, sg := range sub.ProxyGroups {
		if !isConvertibleSubscriptionGroupType(sg.Type) {
			continue
		}
		name := strings.TrimSpace(sg.Name)
		if name == "" {
			continue
		}
		if _, dup := groupNameToID[name]; dup {
			continue
		}
		gid := SubscriptionGraphID(sub.ID, name)
		groupNameToID[name] = gid
		convertibleGroups = append(convertibleGroups, sg)
	}
	if len(convertibleGroups) == 0 {
		return nil
	}

	rawGraphs := make([]ProxyGraph, 0, len(convertibleGroups))
	for _, sg := range convertibleGroups {
		gType := strings.ToLower(strings.TrimSpace(sg.Type))
		kind := GraphKindLoadBalance
		if gType == "relay" {
			kind = GraphKindChain
		}

		gid := groupNameToID[strings.TrimSpace(sg.Name)]
		displayName := strings.TrimSpace(sg.Name)
		if sub.Name != "" {
			displayName = sub.Name + " · " + displayName
		}

		pg := ProxyGraph{
			ID:             gid,
			Name:           displayName,
			Kind:           kind,
			Remark:         fmt.Sprintf("来自订阅 %s (%s)", sub.Name, sg.Type),
			Source:         sub.Name,
			SubscriptionID: sub.ID,
			Nodes:          make([]GraphCanvasNode, 0, len(sg.Proxies)),
			Edges:          make([]GraphEdge, 0, len(sg.Proxies)*2),
		}

		pg.Probe = &GraphProbeConfig{
			Method:      "http",
			URL:         strings.TrimSpace(sg.URL),
			IntervalSec: 0,
		}
		if kind == GraphKindLoadBalance {
			strat := "lowest-latency"
			if gType == "load-balance" {
				if strings.EqualFold(sg.Strategy, "consistent-hashing") {
					strat = "least-conn"
				} else {
					strat = "round-robin"
				}
			}
			tol := sg.Tolerance
			if tol < 0 {
				tol = 0
			}
			pg.LoadBalance = &LoadBalanceConfig{
				Strategy:         strat,
				ProbeIntervalSec: 0, // manual/reuse node latencies to avoid unintended background bursts across large subscriptions
				ProbeMethod:      "http",
				ProbeURL:         strings.TrimSpace(sg.URL),
				ToleranceMs:      tol,
			}
		}

		for _, memberName := range sg.Proxies {
			mName := strings.TrimSpace(memberName)
			if mName == "" {
				continue
			}
			var nodeKind, targetID string
			switch strings.ToUpper(mName) {
			case "DIRECT":
				nodeKind = CanvasNodeKindProxy
				targetID = "DIRECT"
			case "REJECT", "REJECT-DROP":
				nodeKind = CanvasNodeKindProxy
				targetID = "REJECT"
			default:
				if refGraphID, isGraph := groupNameToID[mName]; isGraph && refGraphID != gid {
					nodeKind = CanvasNodeKindGraph
					targetID = refGraphID
				} else if pid, isProxy := proxyNameToID[mName]; isProxy {
					nodeKind = CanvasNodeKindProxy
					targetID = pid
				} else {
					// Filtered-out select/fallback group or unknown member -> skip.
					continue
				}
			}

			idx := len(pg.Nodes)
			nID := fmt.Sprintf("n-%d", idx+1)
			var x, y float64
			if kind == GraphKindChain {
				x = 240 + float64(idx)*260
				y = 150
			} else {
				cols := 1
				if len(sg.Proxies) > 24 {
					cols = 4
				} else if len(sg.Proxies) > 8 {
					cols = 2
				}
				col := idx % cols
				row := idx / cols
				x = 260 + float64(col)*260
				y = 50 + float64(row)*108
			}
			pg.Nodes = append(pg.Nodes, GraphCanvasNode{
				ID:       nID,
				Kind:     nodeKind,
				TargetID: targetID,
				Weight:   1,
				X:        x,
				Y:        y,
			})
		}

		if len(pg.Nodes) == 0 {
			continue
		}

		if kind == GraphKindChain {
			prev := GraphEntryNodeID
			for i, n := range pg.Nodes {
				pg.Edges = append(pg.Edges, GraphEdge{
					ID:     fmt.Sprintf("e-%d", i+1),
					Source: prev,
					Target: n.ID,
				})
				prev = n.ID
			}
			pg.Edges = append(pg.Edges, GraphEdge{
				ID:     fmt.Sprintf("e-%d", len(pg.Nodes)+1),
				Source: prev,
				Target: GraphExitNodeID,
			})
		} else {
			edgeSeq := 1
			for _, n := range pg.Nodes {
				pg.Edges = append(pg.Edges,
					GraphEdge{ID: fmt.Sprintf("e-%d", edgeSeq), Source: GraphEntryNodeID, Target: n.ID},
					GraphEdge{ID: fmt.Sprintf("e-%d", edgeSeq+1), Source: n.ID, Target: GraphExitNodeID},
				)
				edgeSeq += 2
			}
		}

		rawGraphs = append(rawGraphs, NormalizeProxyGraph(pg))
	}

	// Prune any dangling graph refs (e.g. a group that ended up empty and was skipped) and break malformed cycles.
	validIDs := make(map[string]struct{}, len(rawGraphs))
	for _, g := range rawGraphs {
		validIDs[g.ID] = struct{}{}
	}
	cleaned := make([]ProxyGraph, 0, len(rawGraphs))
	for _, g := range rawGraphs {
		keptNodes := make([]GraphCanvasNode, 0, len(g.Nodes))
		for _, n := range g.Nodes {
			if n.Kind == CanvasNodeKindGraph {
				if _, ok := validIDs[n.TargetID]; !ok {
					continue
				}
			}
			keptNodes = append(keptNodes, n)
		}
		if len(keptNodes) == 0 {
			continue
		}
		g.Nodes = keptNodes
		g = rebuildCleanEdges(g)
		cleaned = append(cleaned, NormalizeProxyGraph(g))
	}

	if err := DetectGraphCycles(cleaned); err != nil {
		// Malformed upstream subscription with mutual relay/url-test cycles: drop graph refs to keep acyclic.
		for i := range cleaned {
			kept := make([]GraphCanvasNode, 0, len(cleaned[i].Nodes))
			for _, n := range cleaned[i].Nodes {
				if n.Kind != CanvasNodeKindGraph {
					kept = append(kept, n)
				}
			}
			cleaned[i].Nodes = kept
			cleaned[i] = NormalizeProxyGraph(rebuildCleanEdges(cleaned[i]))
		}
		nonEmpty := make([]ProxyGraph, 0, len(cleaned))
		for _, g := range cleaned {
			if len(g.Nodes) > 0 {
				nonEmpty = append(nonEmpty, g)
			}
		}
		cleaned = nonEmpty
	}

	return cleaned
}

func rebuildCleanEdges(g ProxyGraph) ProxyGraph {
	g.Edges = make([]GraphEdge, 0, len(g.Nodes)*2)
	if len(g.Nodes) == 0 {
		return g
	}
	if g.Kind == GraphKindChain {
		prev := GraphEntryNodeID
		for i, n := range g.Nodes {
			g.Edges = append(g.Edges, GraphEdge{ID: fmt.Sprintf("e-%d", i+1), Source: prev, Target: n.ID})
			prev = n.ID
		}
		g.Edges = append(g.Edges, GraphEdge{ID: fmt.Sprintf("e-%d", len(g.Nodes)+1), Source: prev, Target: GraphExitNodeID})
		return g
	}
	seq := 1
	for _, n := range g.Nodes {
		g.Edges = append(g.Edges,
			GraphEdge{ID: fmt.Sprintf("e-%d", seq), Source: GraphEntryNodeID, Target: n.ID},
			GraphEdge{ID: fmt.Sprintf("e-%d", seq+1), Source: n.ID, Target: GraphExitNodeID},
		)
		seq += 2
	}
	return g
}

// SyncSubscriptionGraphs reconciles subscription-derived ProxyGraphs inside cfg.ProxyGraphs,
// preserving all user-defined graphs intact and regenerating read-only graphs for all subscriptions.
func SyncSubscriptionGraphs(cfg *Config) {
	if cfg == nil {
		return
	}
	custom := make([]ProxyGraph, 0, len(cfg.ProxyGraphs))
	for _, g := range cfg.ProxyGraphs {
		if g.SubscriptionID == "" {
			custom = append(custom, g)
		}
	}
	for _, sub := range cfg.Subscriptions {
		converted := BuildSubscriptionGraphs(sub, cfg.Proxies)
		custom = append(custom, converted...)
	}
	cfg.ProxyGraphs = custom
}
