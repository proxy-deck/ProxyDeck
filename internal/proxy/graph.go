package proxy

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"net"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"proxydeck/internal/model"
)

const (
	maxGraphHopDepth   = 32
	lbFailCooldownSecs = 15
)

type hopDepthCtxKey struct{}

func enterHopDepth(ctx context.Context) (context.Context, error) {
	depth, _ := ctx.Value(hopDepthCtxKey{}).(int)
	if depth >= maxGraphHopDepth {
		return ctx, fmt.Errorf("proxy graph exceeded maximum hop depth (%d)", maxGraphHopDepth)
	}
	return context.WithValue(ctx, hopDepthCtxKey{}, depth+1), nil
}

// GraphUnit is the unified runtime abstraction for every node inside a ProxyGraph.
// Each unit transforms an Entry Transport into an Exit Transport.
type GraphUnit interface {
	Key() string
	CanvasNodeID() string
	Label() string
	Kind() string
	Disabled() bool
	Wrap(entry Transport) Transport
	EffectiveLatency() int
}

// singleUnit wraps a single ProxyNode, DIRECT, REJECT, or Clash subscription group.
type singleUnit struct {
	graphID      string
	graphName    string
	canvasNodeID string
	targetID     string
	label        string
	disabled     bool
	registry     *Registry
}

func (u *singleUnit) Key() string          { return u.graphID + ":" + u.canvasNodeID }
func (u *singleUnit) CanvasNodeID() string { return u.canvasNodeID }
func (u *singleUnit) Label() string        { return u.resolvedLabel() }
func (u *singleUnit) Kind() string         { return model.CanvasNodeKindProxy }
func (u *singleUnit) Disabled() bool       { return u.disabled }

func (u *singleUnit) resolvedLabel() string {
	if u.label != "" {
		return u.label
	}
	if u.targetID == "DIRECT" {
		return "DIRECT"
	}
	if u.targetID == "REJECT" {
		return "REJECT"
	}
	if d, ok := u.registry.Get(u.targetID); ok && d.Name() != "" {
		return d.Name()
	}
	return u.targetID
}

func (u *singleUnit) EffectiveLatency() int {
	switch u.targetID {
	case "DIRECT":
		return 1
	case "REJECT":
		return -1
	default:
		return u.registry.LatencyOf(u.targetID)
	}
}

func (u *singleUnit) Wrap(entry Transport) Transport {
	if u.disabled {
		return entry
	}
	switch u.targetID {
	case "DIRECT":
		return &tracePassTransport{
			inner:     entry,
			graphID:   u.graphID,
			graphName: u.graphName,
			nodeID:    u.canvasNodeID,
			label:     u.resolvedLabel(),
		}
	case "REJECT":
		return &traceRejectTransport{
			graphID:   u.graphID,
			graphName: u.graphName,
			nodeID:    u.canvasNodeID,
			label:     u.resolvedLabel(),
		}
	default:
		return &singleDialTransport{
			unit:  u,
			entry: entry,
		}
	}
}

type tracePassTransport struct {
	inner     Transport
	graphID   string
	graphName string
	nodeID    string
	label     string
}

func (t *tracePassTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	conn, err := t.inner.DialTCP(ctx, addr)
	if err != nil {
		return nil, err
	}
	if tr := DialTraceFromContext(ctx); tr != nil {
		tr.RecordStep(t.graphID, t.graphName, t.nodeID, t.label)
	}
	return conn, nil
}

func (t *tracePassTransport) ListenUDP(ctx context.Context, addr string) (net.PacketConn, error) {
	return t.inner.ListenUDP(ctx, addr)
}

func (t *tracePassTransport) SupportUDP() bool { return t.inner.SupportUDP() }
func (t *tracePassTransport) IsDirect() bool   { return t.inner.IsDirect() }
func (t *tracePassTransport) poolKey() string  { return t.inner.poolKey() }

type traceRejectTransport struct {
	graphID   string
	graphName string
	nodeID    string
	label     string
}

func (t *traceRejectTransport) DialTCP(ctx context.Context, _ string) (net.Conn, error) {
	if tr := DialTraceFromContext(ctx); tr != nil {
		tr.RecordStep(t.graphID, t.graphName, t.nodeID, t.label)
		tr.RecordFailure(t.graphID, t.graphName, t.nodeID, t.label, ErrRejected.Error())
	}
	return nil, ErrRejected
}

func (t *traceRejectTransport) ListenUDP(context.Context, string) (net.PacketConn, error) {
	return nil, ErrRejected
}

func (t *traceRejectTransport) SupportUDP() bool { return false }
func (t *traceRejectTransport) IsDirect() bool   { return false }
func (t *traceRejectTransport) poolKey() string  { return "" }

type singleDialTransport struct {
	unit  *singleUnit
	entry Transport
}

func (t *singleDialTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	dctx, err := enterHopDepth(ctx)
	if err != nil {
		return nil, err
	}
	d, ok := t.unit.registry.Get(t.unit.targetID)
	if !ok {
		var dialErr error
		if msg, hasErr := t.unit.registry.BuildError(t.unit.targetID); hasErr {
			dialErr = fmt.Errorf("代理节点 %q 不可用: %s", t.unit.resolvedLabel(), msg)
		} else {
			dialErr = fmt.Errorf("代理节点 %q 已失效或不存在", t.unit.resolvedLabel())
		}
		if tr := DialTraceFromContext(dctx); tr != nil {
			tr.RecordFailure(t.unit.graphID, t.unit.graphName, t.unit.canvasNodeID, t.unit.resolvedLabel(), dialErr.Error())
		}
		return nil, dialErr
	}

	var conn net.Conn
	if t.entry.IsDirect() {
		conn, err = d.DialContext(dctx, "tcp", addr)
	} else {
		callCtx := dctx
		if HasBranchOverrides(dctx) {
			callCtx = WithUpstreamPoolKey(dctx, "")
		} else {
			callCtx = WithUpstreamPoolKey(dctx, t.entry.poolKey())
		}
		upstream := func(c context.Context, _, a string) (net.Conn, error) {
			return t.entry.DialTCP(c, a)
		}
		conn, err = d.DialThrough(callCtx, upstream, "tcp", addr)
	}
	if err != nil {
		if tr := DialTraceFromContext(dctx); tr != nil {
			tr.RecordFailure(t.unit.graphID, t.unit.graphName, t.unit.canvasNodeID, t.unit.resolvedLabel(), err.Error())
		}
		return nil, err
	}
	if tr := DialTraceFromContext(dctx); tr != nil {
		tr.RecordStep(t.unit.graphID, t.unit.graphName, t.unit.canvasNodeID, t.unit.resolvedLabel())
	}
	return conn, nil
}

func (t *singleDialTransport) ListenUDP(ctx context.Context, addr string) (net.PacketConn, error) {
	if !t.entry.IsDirect() {
		return nil, errors.New("chained proxy does not support UDP directly")
	}
	d, ok := t.unit.registry.Get(t.unit.targetID)
	if !ok || !d.SupportUDP() {
		return nil, fmt.Errorf("代理节点 %q 不支持 UDP", t.unit.resolvedLabel())
	}
	return d.ListenPacket(ctx, addr)
}

func (t *singleDialTransport) SupportUDP() bool {
	if !t.entry.IsDirect() {
		return false
	}
	d, ok := t.unit.registry.Get(t.unit.targetID)
	return ok && d.SupportUDP()
}

func (t *singleDialTransport) IsDirect() bool { return false }
func (t *singleDialTransport) poolKey() string {
	return joinPoolKey(t.entry.poolKey(), "node:"+t.unit.targetID)
}

// graphRefUnit delegates to another CompiledGraph asset, sharing its runtime LB state.
type graphRefUnit struct {
	parentGraphID string
	canvasNodeID  string
	targetGraphID string
	label         string
	disabled      bool
	target        *CompiledGraph
}

func (u *graphRefUnit) Key() string          { return u.parentGraphID + ":" + u.canvasNodeID }
func (u *graphRefUnit) CanvasNodeID() string { return u.canvasNodeID }
func (u *graphRefUnit) Label() string {
	if u.label != "" {
		return u.label
	}
	if u.target != nil {
		return u.target.Name()
	}
	return u.targetGraphID
}
func (u *graphRefUnit) Kind() string   { return model.CanvasNodeKindGraph }
func (u *graphRefUnit) Disabled() bool { return u.disabled }

func (u *graphRefUnit) EffectiveLatency() int {
	if u.target == nil || !u.target.Ready() {
		return -1
	}
	return u.target.EffectiveLatency()
}

func (u *graphRefUnit) Wrap(entry Transport) Transport {
	if u.disabled {
		return entry
	}
	return &graphRefTransport{
		unit:  u,
		entry: entry,
	}
}

type graphRefTransport struct {
	unit  *graphRefUnit
	entry Transport
}

func (t *graphRefTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	if t.unit.target == nil || !t.unit.target.Ready() {
		reason := "子代理编排不可用"
		if t.unit.target != nil && t.unit.target.errMsg != "" {
			reason = t.unit.target.errMsg
		}
		return nil, fmt.Errorf("子代理编排「%s」未就绪：%s", t.unit.Label(), reason)
	}
	dctx, err := enterHopDepth(ctx)
	if err != nil {
		return nil, err
	}
	conn, err := t.unit.target.root.Wrap(t.entry).DialTCP(dctx, addr)
	if err != nil {
		return nil, err
	}
	if tr := DialTraceFromContext(dctx); tr != nil {
		tr.RecordNodeKey(t.unit.parentGraphID, t.unit.canvasNodeID)
	}
	return conn, nil
}

func (t *graphRefTransport) ListenUDP(ctx context.Context, addr string) (net.PacketConn, error) {
	if t.unit.target == nil || !t.unit.target.Ready() {
		return nil, fmt.Errorf("子代理编排「%s」未就绪", t.unit.Label())
	}
	return t.unit.target.root.Wrap(t.entry).ListenUDP(ctx, addr)
}

func (t *graphRefTransport) SupportUDP() bool {
	if t.unit.target == nil || !t.unit.target.Ready() {
		return false
	}
	return t.unit.target.root.Wrap(t.entry).SupportUDP()
}

func (t *graphRefTransport) IsDirect() bool { return false }
func (t *graphRefTransport) poolKey() string {
	return joinPoolKey(t.entry.poolKey(), "graph:"+t.unit.targetGraphID)
}

// chainUnit composes hops sequentially: exit of hop[i] becomes entry of hop[i+1].
type chainUnit struct {
	key      string
	name     string
	hops     []GraphUnit
	registry *Registry
}

func (u *chainUnit) Key() string          { return u.key }
func (u *chainUnit) CanvasNodeID() string { return "" }
func (u *chainUnit) Label() string        { return u.name }
func (u *chainUnit) Kind() string         { return model.GraphKindChain }
func (u *chainUnit) Disabled() bool       { return false }

func (u *chainUnit) Wrap(entry Transport) Transport {
	t := entry
	active := 0
	for _, h := range u.hops {
		if h.Disabled() {
			continue
		}
		t = h.Wrap(t)
		active++
	}
	if active == 0 {
		return entry
	}
	return &chainNoUDPTransport{inner: t}
}

type chainNoUDPTransport struct {
	inner Transport
}

func (t *chainNoUDPTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	return t.inner.DialTCP(ctx, addr)
}

func (t *chainNoUDPTransport) ListenUDP(context.Context, string) (net.PacketConn, error) {
	return nil, errors.New("chain proxy graphs do not support UDP directly")
}

func (t *chainNoUDPTransport) SupportUDP() bool { return false }
func (t *chainNoUDPTransport) IsDirect() bool   { return false }
func (t *chainNoUDPTransport) poolKey() string  { return t.inner.poolKey() }

func (u *chainUnit) EffectiveLatency() int {
	if probed := u.registry.LatencyOf(u.key); probed != 0 {
		return probed
	}
	total := 0
	hasUntested := false
	hasActive := false
	for _, h := range u.hops {
		if h.Disabled() {
			continue
		}
		hasActive = true
		l := h.EffectiveLatency()
		if l < 0 {
			return -1
		}
		if l == 0 {
			hasUntested = true
			continue
		}
		total += l
	}
	if !hasActive || hasUntested {
		return 0
	}
	return total
}

type lbBranch struct {
	canvasNodeID string
	targetID     string
	unit         GraphUnit
	weight       int
	active       *atomic.Int64
	failUntil    atomic.Int64
}

// lbUnit distributes connections across wired parallel branches with failover,
// supporting lowest-latency (+ toleranceMs hysteresis), round-robin (weighted),
// least-conn (weighted), and random (weighted).
type lbUnit struct {
	key         string
	name        string
	strategy    string
	toleranceMs int
	branches    []*lbBranch
	registry    *Registry
	rrCounter   atomic.Uint64
	stickyMu    sync.Mutex
	stickyID    string
	activeID    atomic.Value // string (canvasNodeID)
	activeTgt   atomic.Value // string (targetID)
}

func (u *lbUnit) Key() string          { return u.key }
func (u *lbUnit) CanvasNodeID() string { return "" }
func (u *lbUnit) Label() string        { return u.name }
func (u *lbUnit) Kind() string         { return model.GraphKindLoadBalance }
func (u *lbUnit) Disabled() bool       { return false }

func (u *lbUnit) enabledBranches() []*lbBranch {
	out := make([]*lbBranch, 0, len(u.branches))
	for _, b := range u.branches {
		if b.unit.Disabled() {
			continue
		}
		out = append(out, b)
	}
	return out
}

// availableBranches returns enabled branches that are not marked timed-out (EffectiveLatency < 0).
func (u *lbUnit) availableBranches() []*lbBranch {
	out := make([]*lbBranch, 0, len(u.branches))
	for _, b := range u.branches {
		if b.unit.Disabled() {
			continue
		}
		if b.targetID != "REJECT" && b.unit.EffectiveLatency() < 0 {
			continue
		}
		out = append(out, b)
	}
	return out
}

func (u *lbUnit) EffectiveLatency() int {
	best := 0
	hasTestedFail := false
	for _, b := range u.branches {
		if b.unit.Disabled() {
			continue
		}
		l := b.unit.EffectiveLatency()
		if l > 0 && (best == 0 || l < best) {
			best = l
		} else if l < 0 {
			hasTestedFail = true
		}
	}
	if best > 0 {
		return best
	}
	if hasTestedFail {
		return -1
	}
	return 0
}

func (u *lbUnit) SetActiveBranch(nodeID, targetID string) {
	if nodeID == "" {
		return
	}
	u.activeID.Store(nodeID)
	u.activeTgt.Store(targetID)
	u.stickyMu.Lock()
	u.stickyID = nodeID
	u.stickyMu.Unlock()
}

func (u *lbUnit) ActiveBranch() (nodeID, targetID string) {
	if v, ok := u.activeID.Load().(string); ok && v != "" {
		for _, b := range u.branches {
			if b.canvasNodeID == v && !b.unit.Disabled() && b.unit.EffectiveLatency() >= 0 {
				nodeID = v
				if tv, ok := u.activeTgt.Load().(string); ok && tv != "" {
					targetID = tv
				} else {
					targetID = b.targetID
				}
				return nodeID, targetID
			}
		}
	}
	if u.strategy == "lowest-latency" {
		cands := u.orderedCandidates()
		if len(cands) > 0 && cands[0].unit.EffectiveLatency() > 0 {
			return cands[0].canvasNodeID, cands[0].targetID
		}
	}
	return "", ""
}

func (u *lbUnit) orderedCandidates() []*lbBranch {
	candidates := u.availableBranches()
	if len(candidates) <= 1 {
		return candidates
	}
	now := time.Now().Unix()
	isCooling := func(b *lbBranch) bool {
		return b.failUntil.Load() > now
	}

	switch u.strategy {
	case "least-conn":
		sort.SliceStable(candidates, func(i, j int) bool {
			ci, cj := isCooling(candidates[i]), isCooling(candidates[j])
			if ci != cj {
				return !ci
			}
			ri := float64(candidates[i].active.Load()) / float64(candidates[i].weight)
			rj := float64(candidates[j].active.Load()) / float64(candidates[j].weight)
			return ri < rj
		})
	case "lowest-latency":
		rankVal := func(b *lbBranch) int {
			if isCooling(b) {
				return 2_000_000
			}
			l := b.unit.EffectiveLatency()
			if l > 0 {
				return l
			}
			if l == 0 {
				return 999_999
			}
			return 1_500_000
		}
		sort.SliceStable(candidates, func(i, j int) bool {
			return rankVal(candidates[i]) < rankVal(candidates[j])
		})
		if u.toleranceMs > 0 && len(candidates) > 1 {
			best := candidates[0]
			bestLat := best.unit.EffectiveLatency()
			u.stickyMu.Lock()
			sticky := u.stickyID
			if sticky != "" && sticky != best.canvasNodeID {
				for idx := 1; idx < len(candidates); idx++ {
					cand := candidates[idx]
					if cand.canvasNodeID != sticky {
						continue
					}
					candLat := cand.unit.EffectiveLatency()
					if !isCooling(cand) && candLat > 0 && bestLat > 0 && bestLat+u.toleranceMs >= candLat {
						// Keep sticky best at front to avoid flapping.
						copy(candidates[1:idx+1], candidates[0:idx])
						candidates[0] = cand
					}
					break
				}
			}
			u.stickyID = candidates[0].canvasNodeID
			u.stickyMu.Unlock()
		} else {
			u.stickyMu.Lock()
			u.stickyID = candidates[0].canvasNodeID
			u.stickyMu.Unlock()
		}
	case "random":
		// Weighted random ordering without replacement; cooling branches pushed to the back.
		healthy := make([]*lbBranch, 0, len(candidates))
		cooling := make([]*lbBranch, 0)
		for _, b := range candidates {
			if isCooling(b) {
				cooling = append(cooling, b)
			} else {
				healthy = append(healthy, b)
			}
		}
		order := make([]*lbBranch, 0, len(candidates))
		order = append(order, weightedShuffle(healthy)...)
		order = append(order, weightedShuffle(cooling)...)
		candidates = order
	default: // weighted round-robin
		var slots []*lbBranch
		for _, b := range candidates {
			w := b.weight
			if w < 1 {
				w = 1
			} else if w > 100 {
				w = 100
			}
			for k := 0; k < w; k++ {
				slots = append(slots, b)
			}
		}
		if len(slots) == 0 {
			return candidates
		}
		start := int((u.rrCounter.Add(1) - 1) % uint64(len(slots)))
		seen := make(map[string]bool, len(candidates))
		order := make([]*lbBranch, 0, len(candidates))
		// First pass: healthy branches starting from rotated weighted slot.
		for i := 0; i < len(slots); i++ {
			b := slots[(start+i)%len(slots)]
			if seen[b.canvasNodeID] || isCooling(b) {
				continue
			}
			seen[b.canvasNodeID] = true
			order = append(order, b)
		}
		// Second pass: append cooling branches for failover.
		for _, b := range candidates {
			if !seen[b.canvasNodeID] {
				order = append(order, b)
			}
		}
		candidates = order
	}
	return candidates
}

func weightedShuffle(items []*lbBranch) []*lbBranch {
	pool := append([]*lbBranch(nil), items...)
	out := make([]*lbBranch, 0, len(pool))
	for len(pool) > 0 {
		totalW := 0
		for _, b := range pool {
			totalW += b.weight
		}
		if totalW <= 0 {
			out = append(out, pool...)
			break
		}
		pick := rand.Intn(totalW)
		acc := 0
		idx := 0
		for i, b := range pool {
			acc += b.weight
			if pick < acc {
				idx = i
				break
			}
		}
		out = append(out, pool[idx])
		pool = append(pool[:idx], pool[idx+1:]...)
	}
	return out
}

func (u *lbUnit) Wrap(entry Transport) Transport {
	return &lbTransport{
		unit:  u,
		entry: entry,
	}
}

type lbTransport struct {
	unit  *lbUnit
	entry Transport
}

func (t *lbTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	var candidates []*lbBranch
	pinned := false
	if overrideID := BranchOverrideFromContext(ctx, t.unit.key); overrideID != "" {
		pinned = true
		var found *lbBranch
		for _, b := range t.unit.branches {
			if b.canvasNodeID == overrideID {
				found = b
				break
			}
		}
		if found == nil {
			return nil, fmt.Errorf("代理编排「%s」中未找到指定节点", t.unit.name)
		}
		if found.unit.Disabled() {
			return nil, fmt.Errorf("节点「%s」已被禁用", found.unit.Label())
		}
		candidates = []*lbBranch{found}
	} else {
		candidates = t.unit.orderedCandidates()
	}
	if len(candidates) == 0 {
		return nil, fmt.Errorf("代理编排「%s」没有可用的分支节点", t.unit.name)
	}
	parentTrace := DialTraceFromContext(ctx)
	var lastErr error
	var lastChildTrace *DialTrace
	for _, b := range candidates {
		b.active.Add(1)
		childTrace := parentTrace.Fork()
		bCtx := withExistingDialTrace(ctx, childTrace)
		conn, err := b.unit.Wrap(t.entry).DialTCP(bCtx, addr)
		if err == nil {
			b.failUntil.Store(0)
			if !pinned {
				t.unit.activeID.Store(b.canvasNodeID)
				t.unit.activeTgt.Store(b.targetID)
			}
			if parentTrace != nil {
				parentTrace.Commit(childTrace)
				parentTrace.RecordNodeKey(t.unit.key, b.canvasNodeID)
			}
			return &countedConn{Conn: conn, counter: b.active}, nil
		}
		b.active.Add(-1)
		lastChildTrace = childTrace
		if errors.Is(err, ErrRejected) {
			if parentTrace != nil {
				parentTrace.Commit(childTrace)
				parentTrace.RecordNodeKey(t.unit.key, b.canvasNodeID)
				parentTrace.SetFailureIfEmpty(childTrace.FirstFailure())
			}
			return nil, ErrRejected
		}
		if ctx.Err() != nil {
			return nil, err
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return nil, err
		}
		if !pinned {
			b.failUntil.Store(time.Now().Unix() + lbFailCooldownSecs)
		}
		lastErr = err
	}
	if parentTrace != nil && lastChildTrace != nil {
		parentTrace.SetFailureIfEmpty(lastChildTrace.FirstFailure())
	}
	if lastErr == nil {
		lastErr = errors.New("all load-balance branches failed")
	}
	return nil, lastErr
}

func (t *lbTransport) ListenUDP(ctx context.Context, addr string) (net.PacketConn, error) {
	if !t.entry.IsDirect() {
		return nil, errors.New("chained load-balance does not support UDP directly")
	}
	candidates := t.unit.orderedCandidates()
	var lastErr error
	for _, b := range candidates {
		ut := b.unit.Wrap(t.entry)
		if !ut.SupportUDP() {
			continue
		}
		pc, err := ut.ListenUDP(ctx, addr)
		if err == nil {
			b.failUntil.Store(0)
			t.unit.activeID.Store(b.canvasNodeID)
			t.unit.activeTgt.Store(b.targetID)
			return pc, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("代理编排「%s」没有支持 UDP 的分支节点", t.unit.name)
	}
	return nil, lastErr
}

func (t *lbTransport) SupportUDP() bool {
	if !t.entry.IsDirect() {
		return false
	}
	for _, b := range t.unit.enabledBranches() {
		if b.unit.Wrap(t.entry).SupportUDP() {
			return true
		}
	}
	return false
}

func (t *lbTransport) IsDirect() bool { return false }
func (t *lbTransport) poolKey() string {
	return joinPoolKey(t.entry.poolKey(), "lb:"+t.unit.key)
}

// CompiledGraph implements proxy.Dialer for a compiled ProxyGraph asset.
type CompiledGraph struct {
	graph    model.ProxyGraph
	root     GraphUnit
	registry *Registry
	ready    bool
	errMsg   string
}

func (g *CompiledGraph) ID() string              { return g.graph.ID }
func (g *CompiledGraph) Name() string            { return g.graph.Name }
func (g *CompiledGraph) Kind() string            { return g.graph.Kind }
func (g *CompiledGraph) Ready() bool             { return g.ready }
func (g *CompiledGraph) Error() string           { return g.errMsg }
func (g *CompiledGraph) Graph() model.ProxyGraph { return g.graph }
func (g *CompiledGraph) Close() error            { return nil }

func (g *CompiledGraph) Protocol() string {
	if g.graph.Kind == model.GraphKindChain {
		return "Chain"
	}
	return "LB"
}

func (g *CompiledGraph) SupportUDP() bool {
	if !g.ready || g.root == nil {
		return false
	}
	return g.root.Wrap(newDirectTransport(g.registry.hooks)).SupportUDP()
}

func (g *CompiledGraph) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if !g.ready || g.root == nil {
		return nil, fmt.Errorf("代理编排「%s」未就绪：%s", g.graph.Name, g.errMsg)
	}
	if network == "udp" || network == "udp4" || network == "udp6" {
		return nil, errors.New("use ListenPacket for UDP")
	}
	return g.root.Wrap(newDirectTransport(g.registry.hooks)).DialTCP(ctx, addr)
}

func (g *CompiledGraph) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if !g.ready || g.root == nil {
		return nil, fmt.Errorf("代理编排「%s」未就绪：%s", g.graph.Name, g.errMsg)
	}
	if upstream == nil {
		return g.DialContext(ctx, network, addr)
	}
	return g.root.Wrap(newKeyedFuncTransport(upstream, UpstreamPoolKeyFromContext(ctx))).DialTCP(ctx, addr)
}

func (g *CompiledGraph) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	if !g.ready || g.root == nil {
		return nil, fmt.Errorf("代理编排「%s」未就绪：%s", g.graph.Name, g.errMsg)
	}
	return g.root.Wrap(newDirectTransport(g.registry.hooks)).ListenUDP(ctx, addr)
}

func (g *CompiledGraph) EffectiveLatency() int {
	if !g.ready || g.root == nil {
		return 0
	}
	return g.root.EffectiveLatency()
}

func (g *CompiledGraph) SetActiveBranch(nodeID, targetID string) {
	if g == nil || g.root == nil {
		return
	}
	if lb, ok := g.root.(*lbUnit); ok {
		lb.SetActiveBranch(nodeID, targetID)
	}
}

func (g *CompiledGraph) RuntimeState(reg *Registry) model.GraphRuntimeState {
	st := model.GraphRuntimeState{
		ID:           g.graph.ID,
		Ready:        g.ready,
		Error:        g.errMsg,
		Latency:      g.EffectiveLatency(),
		LastTestedAt: reg.LastTestedOf(g.graph.ID),
	}
	if g.ready {
		if lb, ok := g.root.(*lbUnit); ok {
			st.ActiveNodeID, st.ActiveTargetID = lb.ActiveBranch()
		}
	}
	return st
}

// compileGraphs validates cross-graph acyclicity, topologically sorts graphs,
// and compiles each ProxyGraph into a CompiledGraph runtime tree.
func compileGraphs(graphs []model.ProxyGraph, reg *Registry) (map[string]*CompiledGraph, map[string]string) {
	compiled := make(map[string]*CompiledGraph, len(graphs))
	buildErrs := make(map[string]string)

	if len(graphs) == 0 {
		return compiled, buildErrs
	}

	normGraphs := make([]model.ProxyGraph, len(graphs))
	byID := make(map[string]model.ProxyGraph, len(graphs))
	for i, g := range graphs {
		ng := model.NormalizeProxyGraph(g)
		normGraphs[i] = ng
		byID[ng.ID] = ng
	}

	if err := model.DetectGraphCycles(normGraphs); err != nil {
		for _, g := range normGraphs {
			compiled[g.ID] = &CompiledGraph{
				graph:    g,
				registry: reg,
				ready:    false,
				errMsg:   err.Error(),
			}
			buildErrs[g.ID] = err.Error()
		}
		return compiled, buildErrs
	}

	// Topological post-order DFS (dependencies compiled before parents).
	visited := make(map[string]bool, len(normGraphs))
	order := make([]model.ProxyGraph, 0, len(normGraphs))
	var visit func(id string)
	visit = func(id string) {
		if visited[id] {
			return
		}
		g, ok := byID[id]
		if !ok {
			return
		}
		visited[id] = true
		for _, n := range g.Nodes {
			if n.Kind == model.CanvasNodeKindGraph && n.TargetID != "" {
				visit(n.TargetID)
			}
		}
		order = append(order, g)
	}
	for _, g := range normGraphs {
		visit(g.ID)
	}

	for _, g := range order {
		cg := compileSingleGraph(g, compiled, reg)
		compiled[g.ID] = cg
		if !cg.ready && cg.errMsg != "" {
			buildErrs[g.ID] = cg.errMsg
		}
	}
	return compiled, buildErrs
}

func compileSingleGraph(g model.ProxyGraph, compiled map[string]*CompiledGraph, reg *Registry) *CompiledGraph {
	makeUnit := func(n model.GraphCanvasNode) GraphUnit {
		if n.Kind == model.CanvasNodeKindGraph {
			return &graphRefUnit{
				parentGraphID: g.ID,
				canvasNodeID:  n.ID,
				targetGraphID: n.TargetID,
				label:         n.Label,
				disabled:      n.Disabled,
				target:        compiled[n.TargetID],
			}
		}
		return &singleUnit{
			graphID:      g.ID,
			graphName:    g.Name,
			canvasNodeID: n.ID,
			targetID:     n.TargetID,
			label:        n.Label,
			disabled:     n.Disabled,
			registry:     reg,
		}
	}

	if g.Kind == model.GraphKindChain {
		ordered, ready, reason := model.ExtractWiredChain(g)
		if !ready {
			return &CompiledGraph{
				graph:    g,
				registry: reg,
				ready:    false,
				errMsg:   reason,
			}
		}
		hops := make([]GraphUnit, 0, len(ordered))
		for _, n := range ordered {
			if !n.Disabled && n.Kind == model.CanvasNodeKindGraph {
				sub := compiled[n.TargetID]
				if sub == nil {
					return &CompiledGraph{
						graph:    g,
						registry: reg,
						ready:    false,
						errMsg:   fmt.Sprintf("引用的子代理编排不存在（%s）", n.TargetID),
					}
				}
				if !sub.Ready() {
					return &CompiledGraph{
						graph:    g,
						registry: reg,
						ready:    false,
						errMsg:   fmt.Sprintf("引用的子代理编排「%s」未就绪：%s", sub.Name(), sub.errMsg),
					}
				}
			}
			hops = append(hops, makeUnit(n))
		}
		return &CompiledGraph{
			graph:    g,
			registry: reg,
			ready:    true,
			root: &chainUnit{
				key:      g.ID,
				name:     g.Name,
				hops:     hops,
				registry: reg,
			},
		}
	}

	// Load-balance graph
	wired, ready, reason := model.ExtractWiredLBBranches(g)
	if !ready {
		return &CompiledGraph{
			graph:    g,
			registry: reg,
			ready:    false,
			errMsg:   reason,
		}
	}
	strat := "lowest-latency"
	tol := 0
	if g.LoadBalance != nil {
		if g.LoadBalance.Strategy != "" {
			strat = g.LoadBalance.Strategy
		}
		tol = g.LoadBalance.ToleranceMs
	}
	branches := make([]*lbBranch, 0, len(wired))
	for _, n := range wired {
		w := n.Weight
		if w < 1 {
			w = 1
		} else if w > 100 {
			w = 100
		}
		branches = append(branches, &lbBranch{
			canvasNodeID: n.ID,
			targetID:     n.TargetID,
			unit:         makeUnit(n),
			weight:       w,
			active:       &atomic.Int64{},
		})
	}
	return &CompiledGraph{
		graph:    g,
		registry: reg,
		ready:    true,
		root: &lbUnit{
			key:         g.ID,
			name:        g.Name,
			strategy:    strat,
			toleranceMs: tol,
			branches:    branches,
			registry:    reg,
		},
	}
}
