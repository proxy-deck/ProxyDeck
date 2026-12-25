package proxy

import (
	"context"
	"net"
	"strings"
	"sync"
)

// Transport represents the Entry or Exit dialing capability flowing between graph units.
type Transport interface {
	DialTCP(ctx context.Context, addr string) (net.Conn, error)
	ListenUDP(ctx context.Context, addr string) (net.PacketConn, error)
	SupportUDP() bool
	IsDirect() bool
	poolKey() string
}

func joinPoolKey(base, seg string) string {
	if base == "" {
		return seg
	}
	if seg == "" {
		return base
	}
	return base + "|" + seg
}

type directTransport struct {
	hooks *OutboundHooks
}

func newDirectTransport(hooks *OutboundHooks) Transport {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &directTransport{hooks: hooks}
}

func (t *directTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	return t.hooks.DialContext(ctx, "tcp", addr)
}

func (t *directTransport) ListenUDP(ctx context.Context, _ string) (net.PacketConn, error) {
	return t.hooks.ListenPacket(ctx, "udp", ":0")
}

func (t *directTransport) SupportUDP() bool { return true }
func (t *directTransport) IsDirect() bool   { return true }
func (t *directTransport) poolKey() string  { return sshDirectPoolKey }

type rejectTransport struct{}

var sharedRejectTransport Transport = &rejectTransport{}

func (t *rejectTransport) DialTCP(context.Context, string) (net.Conn, error) {
	return nil, ErrRejected
}

func (t *rejectTransport) ListenUDP(context.Context, string) (net.PacketConn, error) {
	return nil, ErrRejected
}

func (t *rejectTransport) SupportUDP() bool { return false }
func (t *rejectTransport) IsDirect() bool   { return false }
func (t *rejectTransport) poolKey() string  { return "" }

type funcTransport struct {
	dial ContextDialer
	key  string
}

func newFuncTransport(dial ContextDialer) Transport {
	return &funcTransport{dial: dial}
}

func newKeyedFuncTransport(dial ContextDialer, key string) Transport {
	return &funcTransport{dial: dial, key: key}
}

func (t *funcTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	return t.dial(ctx, "tcp", addr)
}

func (t *funcTransport) ListenUDP(context.Context, string) (net.PacketConn, error) {
	return nil, ErrRejected
}

func (t *funcTransport) SupportUDP() bool { return false }
func (t *funcTransport) IsDirect() bool   { return false }
func (t *funcTransport) poolKey() string  { return t.key }

// TraceStep records one hop successfully traversed during a graph dial.
type TraceStep struct {
	GraphID   string
	GraphName string
	NodeID    string
	Label     string
}

// TraceFailure records the first (innermost) hop that failed during a graph dial.
type TraceFailure struct {
	GraphID   string
	GraphName string
	NodeID    string
	Label     string
	Error     string
}

// DialTrace collects traversed nodes and hops for a single dial attempt.
// Load-balance units fork a child trace per candidate and commit only the winning branch.
type DialTrace struct {
	mu       sync.Mutex
	steps    []TraceStep
	nodeKeys []string
	seenKeys map[string]struct{}
	failure  *TraceFailure
}

type dialTraceCtxKey struct{}
type branchOverrideCtxKey struct{}
type upstreamPoolKeyCtxKey struct{}

// WithUpstreamPoolKey attaches a stable canonical identifier for the upstream
// transport chain so stateful dialers (such as SSH) can safely pool persistent
// connections per upstream path without cross-path leakage.
func WithUpstreamPoolKey(ctx context.Context, key string) context.Context {
	return context.WithValue(ctx, upstreamPoolKeyCtxKey{}, key)
}

// UpstreamPoolKeyFromContext returns the canonical upstream pool key, or "" if none.
func UpstreamPoolKeyFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	k, _ := ctx.Value(upstreamPoolKeyCtxKey{}).(string)
	return k
}

// HasBranchOverrides reports whether ctx pins explicit load-balance branches
// (e.g. during targeted single-branch testing).
func HasBranchOverrides(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	m, _ := ctx.Value(branchOverrideCtxKey{}).(map[string]string)
	return len(m) > 0
}

// WithBranchOverrides attaches a map of "<graphId>" -> "<canvasNodeId>" pinning
// explicit branches inside load-balance graphs during targeted tests.
func WithBranchOverrides(ctx context.Context, overrides map[string]string) context.Context {
	if len(overrides) == 0 {
		return ctx
	}
	cp := make(map[string]string, len(overrides))
	for k, v := range overrides {
		if k != "" && v != "" {
			cp[k] = v
		}
	}
	if len(cp) == 0 {
		return ctx
	}
	return context.WithValue(ctx, branchOverrideCtxKey{}, cp)
}

// BranchOverrideFromContext returns the pinned canvas node ID for graphID, or "" if none.
func BranchOverrideFromContext(ctx context.Context, graphID string) string {
	if ctx == nil || graphID == "" {
		return ""
	}
	m, _ := ctx.Value(branchOverrideCtxKey{}).(map[string]string)
	return m[graphID]
}

// WithDialTrace attaches a fresh DialTrace to ctx.
func WithDialTrace(ctx context.Context) (context.Context, *DialTrace) {
	tr := &DialTrace{}
	return context.WithValue(ctx, dialTraceCtxKey{}, tr), tr
}

// withExistingDialTrace attaches a specific DialTrace (e.g. a forked branch trace) to ctx.
func withExistingDialTrace(ctx context.Context, tr *DialTrace) context.Context {
	if tr == nil {
		return ctx
	}
	return context.WithValue(ctx, dialTraceCtxKey{}, tr)
}

// DialTraceFromContext returns the DialTrace attached to ctx, or nil if absent.
func DialTraceFromContext(ctx context.Context) *DialTrace {
	if ctx == nil {
		return nil
	}
	tr, _ := ctx.Value(dialTraceCtxKey{}).(*DialTrace)
	return tr
}

// Fork creates an isolated child trace for a speculative branch attempt.
func (t *DialTrace) Fork() *DialTrace {
	if t == nil {
		return nil
	}
	return &DialTrace{}
}

// Commit merges steps and node keys from a winning child trace into this trace.
func (t *DialTrace) Commit(child *DialTrace) {
	if t == nil || child == nil {
		return
	}
	child.mu.Lock()
	steps := append([]TraceStep(nil), child.steps...)
	keys := append([]string(nil), child.nodeKeys...)
	child.mu.Unlock()

	t.mu.Lock()
	defer t.mu.Unlock()
	t.steps = append(t.steps, steps...)
	for _, k := range keys {
		t.addNodeKeyLocked(k)
	}
}

// RecordStep appends a traversed leaf/direct/reject hop and records its canvas node key.
func (t *DialTrace) RecordStep(graphID, graphName, nodeID, label string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.steps = append(t.steps, TraceStep{
		GraphID:   graphID,
		GraphName: graphName,
		NodeID:    nodeID,
		Label:     label,
	})
	if graphID != "" && nodeID != "" {
		t.addNodeKeyLocked(graphID + ":" + nodeID)
	}
}

// RecordNodeKey records a traversed canvas node key (e.g. a graph reference node in a parent graph).
func (t *DialTrace) RecordNodeKey(graphID, nodeID string) {
	if t == nil || graphID == "" || nodeID == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.addNodeKeyLocked(graphID + ":" + nodeID)
}

// RecordFailure records the first failure encountered on a hop during this dial.
func (t *DialTrace) RecordFailure(graphID, graphName, nodeID, label, errMsg string) {
	if t == nil || t.failure != nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.failure != nil {
		return
	}
	t.failure = &TraceFailure{
		GraphID:   graphID,
		GraphName: graphName,
		NodeID:    nodeID,
		Label:     label,
		Error:     errMsg,
	}
}

// SetFailureIfEmpty propagates an inner branch failure if no failure has been recorded yet.
func (t *DialTrace) SetFailureIfEmpty(f *TraceFailure) {
	if t == nil || f == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.failure == nil {
		cp := *f
		t.failure = &cp
	}
}

// FirstFailure returns a copy of the first recorded hop failure, or nil if none.
func (t *DialTrace) FirstFailure() *TraceFailure {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.failure == nil {
		return nil
	}
	cp := *t.failure
	return &cp
}

func (t *DialTrace) addNodeKeyLocked(key string) {
	if key == "" {
		return
	}
	if t.seenKeys == nil {
		t.seenKeys = make(map[string]struct{})
	}
	if _, exists := t.seenKeys[key]; exists {
		return
	}
	t.seenKeys[key] = struct{}{}
	t.nodeKeys = append(t.nodeKeys, key)
}

// NodeKeys returns a copy of all traversed "<graphId>:<nodeId>" keys.
func (t *DialTrace) NodeKeys() []string {
	if t == nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.nodeKeys) == 0 {
		return nil
	}
	return append([]string(nil), t.nodeKeys...)
}

// FormatPath formats traversed steps in forward order, grouping consecutive hops inside the same graph.
// Example: "lb1[SOCKS5-1] → chain1[SOCKS5-2 → HTTP-2]".
func (t *DialTrace) FormatPath() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	steps := append([]TraceStep(nil), t.steps...)
	t.mu.Unlock()
	if len(steps) == 0 {
		return ""
	}

	type group struct {
		graphID   string
		graphName string
		labels    []string
	}
	var groups []group
	for _, s := range steps {
		lbl := s.Label
		if lbl == "" {
			lbl = s.NodeID
		}
		if len(groups) > 0 && groups[len(groups)-1].graphID == s.GraphID {
			groups[len(groups)-1].labels = append(groups[len(groups)-1].labels, lbl)
		} else {
			groups = append(groups, group{
				graphID:   s.GraphID,
				graphName: s.GraphName,
				labels:    []string{lbl},
			})
		}
	}

	parts := make([]string, 0, len(groups))
	for _, g := range groups {
		inner := strings.Join(g.labels, " → ")
		if g.graphName != "" {
			parts = append(parts, g.graphName+"["+inner+"]")
		} else {
			parts = append(parts, inner)
		}
	}
	return strings.Join(parts, " → ")
}
