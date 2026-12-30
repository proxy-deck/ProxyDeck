package proxy

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/model"
)

// DefaultTestURL is the default HTTP 204 endpoint used for proxy latency probes.
const DefaultTestURL = "http://cp.cloudflare.com/generate_204"

const defaultTCPTestAddr = "1.1.1.1:443"

// TestLatency measures HTTP 204 round-trip latency through the given dialer.
func TestLatency(ctx context.Context, d Dialer, testURL string) model.LatencyResult {
	return testLatencyWithMethod(ctx, d, "http", testURL, model.DefaultHTTPTimeout)
}

// TestLatencyWithTimeout measures HTTP round-trip latency through the given dialer with a custom timeout.
func TestLatencyWithTimeout(ctx context.Context, d Dialer, testURL string, timeout time.Duration) model.LatencyResult {
	return testLatencyWithMethod(ctx, d, "http", testURL, timeout)
}

func resolveTCPTarget(testURL string) string {
	raw := strings.TrimSpace(testURL)
	if raw == "" {
		return defaultTCPTestAddr
	}
	if !strings.Contains(raw, "://") {
		if _, _, err := net.SplitHostPort(raw); err == nil {
			return raw
		}
		return net.JoinHostPort(raw, "80")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return defaultTCPTestAddr
	}
	if _, _, err := net.SplitHostPort(u.Host); err == nil {
		return u.Host
	}
	port := "80"
	if strings.EqualFold(u.Scheme, "https") {
		port = "443"
	}
	return net.JoinHostPort(u.Hostname(), port)
}

func testLatency(ctx context.Context, d Dialer, testURL string, timeout time.Duration) model.LatencyResult {
	return testLatencyWithMethod(ctx, d, "http", testURL, timeout)
}

func testLatencyWithMethod(ctx context.Context, d Dialer, method string, testURL string, timeout time.Duration) model.LatencyResult {
	if testURL == "" {
		testURL = DefaultTestURL
	}
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	tctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	if strings.EqualFold(strings.TrimSpace(method), "tcp") {
		target := resolveTCPTarget(testURL)
		slog.Info("proxy latency probe start", "method", "tcp", "proxy_id", d.ID(), "proxy_name", d.Name(), "target", target, "timeout_ms", timeout.Milliseconds())
		start := time.Now()
		conn, err := d.DialContext(tctx, "tcp", target)
		if err != nil {
			slog.Warn("proxy latency probe failed", "method", "tcp", "proxy_id", d.ID(), "proxy_name", d.Name(), "target", target, "duration_ms", time.Since(start).Milliseconds(), "error", err)
			return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
		}
		_ = conn.Close()
		ms := int(time.Since(start).Milliseconds())
		if ms < 1 {
			ms = 1
		}
		slog.Info("proxy latency probe ok", "method", "tcp", "proxy_id", d.ID(), "proxy_name", d.Name(), "target", target, "latency_ms", ms)
		return model.LatencyResult{ID: d.ID(), Latency: ms, Status: "online"}
	}

	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: func(c context.Context, network, addr string) (net.Conn, error) {
				return d.DialContext(c, network, addr)
			},
			TLSClientConfig:   &tls.Config{InsecureSkipVerify: false},
			DisableKeepAlives: true,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	req, err := http.NewRequestWithContext(tctx, http.MethodGet, testURL, nil)
	if err != nil {
		return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
	}

	slog.Info("proxy latency probe start", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "timeout_ms", timeout.Milliseconds())
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		slog.Warn("proxy latency probe failed", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "duration_ms", time.Since(start).Milliseconds(), "error", err)
		return model.LatencyResult{ID: d.ID(), Latency: -1, Status: "timeout", Error: err.Error()}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64*1024))
	_ = resp.Body.Close()

	ms := int(time.Since(start).Milliseconds())
	if ms < 1 {
		ms = 1
	}
	if resp.StatusCode >= 500 {
		slog.Warn("proxy latency probe bad status", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "status", resp.StatusCode, "duration_ms", ms)
		return model.LatencyResult{
			ID:      d.ID(),
			Latency: -1,
			Status:  "timeout",
			Error:   fmt.Sprintf("HTTP %d", resp.StatusCode),
		}
	}
	slog.Info("proxy latency probe ok", "method", "http", "proxy_id", d.ID(), "proxy_name", d.Name(), "url", testURL, "status", resp.StatusCode, "latency_ms", ms)
	return model.LatencyResult{
		ID:      d.ID(),
		Latency: ms,
		Status:  "online",
	}
}

type unitDialer struct {
	id    string
	name  string
	unit  GraphUnit
	hooks *OutboundHooks
}

func (d *unitDialer) ID() string       { return d.id }
func (d *unitDialer) Name() string     { return d.name }
func (d *unitDialer) Protocol() string { return d.unit.Kind() }
func (d *unitDialer) SupportUDP() bool { return false }
func (d *unitDialer) Close() error     { return nil }
func (d *unitDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.unit.Wrap(newDirectTransport(d.hooks)).DialTCP(ctx, addr)
}
func (d *unitDialer) DialThrough(ctx context.Context, upstream ContextDialer, _ string, addr string) (net.Conn, error) {
	return d.unit.Wrap(newFuncTransport(upstream)).DialTCP(ctx, addr)
}
func (d *unitDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	return d.unit.Wrap(newDirectTransport(d.hooks)).ListenUDP(ctx, addr)
}

func cloneNodeStatuses(base []model.GraphNodeTestStatus, nested map[string]model.GraphNodeTestStatus) []model.GraphNodeTestStatus {
	out := make([]model.GraphNodeTestStatus, 0, len(base)+len(nested))
	out = append(out, base...)
	for _, st := range nested {
		out = append(out, st)
	}
	return out
}

func cloneEdgeStatuses(base []model.GraphEdgeTestStatus) []model.GraphEdgeTestStatus {
	if len(base) == 0 {
		return nil
	}
	out := make([]model.GraphEdgeTestStatus, len(base))
	copy(out, base)
	return out
}

func makeEdgeKey(graphID, source, target string) string {
	return graphID + ":" + source + "->" + target
}

// probeDirectTransport intercepts the very first outbound TCP dial from Entry -> Hop0
// so progressive graph tests can time and report the Entry edge separately from Hop0 -> Next.
// IsDirect() intentionally returns false so singleDialTransport uses DialThrough(upstream).
type probeDirectTransport struct {
	hooks     *OutboundHooks
	onStart   func()
	onSuccess func(latencyMs int)
	onError   func(err error)
}

func (t *probeDirectTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	if t.onStart != nil {
		t.onStart()
	}
	start := time.Now()
	conn, err := t.hooks.DialContext(ctx, "tcp", addr)
	if err != nil {
		if t.onError != nil {
			t.onError(err)
		}
		return nil, err
	}
	ms := int(time.Since(start).Milliseconds())
	if ms < 1 {
		ms = 1
	}
	if t.onSuccess != nil {
		t.onSuccess(ms)
	}
	return conn, nil
}

func (t *probeDirectTransport) ListenUDP(ctx context.Context, _ string) (net.PacketConn, error) {
	return t.hooks.ListenPacket(ctx, "udp", ":0")
}

func (t *probeDirectTransport) SupportUDP() bool { return true }
func (t *probeDirectTransport) IsDirect() bool   { return false }
func (t *probeDirectTransport) poolKey() string  { return sshDirectPoolKey }

// probeHopTransport wraps one hop in a chain to observe when that hop finishes
// dialing the next hop (or Exit target) during a single real chained connection.
type probeHopTransport struct {
	inner     Transport
	onSuccess func()
	onError   func(err error)
}

func (t *probeHopTransport) DialTCP(ctx context.Context, addr string) (net.Conn, error) {
	conn, err := t.inner.DialTCP(ctx, addr)
	if err != nil {
		if t.onError != nil {
			t.onError(err)
		}
		return nil, err
	}
	if t.onSuccess != nil {
		t.onSuccess()
	}
	return conn, nil
}

func (t *probeHopTransport) ListenUDP(ctx context.Context, addr string) (net.PacketConn, error) {
	return t.inner.ListenUDP(ctx, addr)
}

func (t *probeHopTransport) SupportUDP() bool { return t.inner.SupportUDP() }
func (t *probeHopTransport) IsDirect() bool   { return false }
func (t *probeHopTransport) poolKey() string  { return t.inner.poolKey() }

type transportDialer struct {
	id        string
	name      string
	protocol  string
	transport Transport
}

func (d *transportDialer) ID() string       { return d.id }
func (d *transportDialer) Name() string     { return d.name }
func (d *transportDialer) Protocol() string { return d.protocol }
func (d *transportDialer) SupportUDP() bool { return false }
func (d *transportDialer) Close() error     { return nil }
func (d *transportDialer) DialContext(ctx context.Context, _ string, addr string) (net.Conn, error) {
	return d.transport.DialTCP(ctx, addr)
}
func (d *transportDialer) DialThrough(ctx context.Context, _ ContextDialer, _ string, addr string) (net.Conn, error) {
	return d.transport.DialTCP(ctx, addr)
}
func (d *transportDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	return d.transport.ListenUDP(ctx, addr)
}

func splitNodeKey(key string) (graphID, nodeID string, ok bool) {
	idx := strings.IndexByte(key, ':')
	if idx <= 0 || idx >= len(key)-1 {
		return "", "", false
	}
	return key[:idx], key[idx+1:], true
}

func isLBUnitRef(u GraphUnit) *lbUnit {
	ref, ok := u.(*graphRefUnit)
	if !ok || ref.target == nil {
		return nil
	}
	lb, _ := ref.target.root.(*lbUnit)
	return lb
}

// TestGraphWithOptions runs a targeted or progressive step-by-step test on a compiled ProxyGraph,
// streaming per-node status updates through onProgress.
func TestGraphWithOptions(
	ctx context.Context,
	cg *CompiledGraph,
	opts model.GraphTestOptions,
	method string,
	testURL string,
	timeout time.Duration,
	onProgress func(model.GraphTestProgress),
) model.GraphTestResult {
	emit := func(ev model.GraphTestProgress) {
		if onProgress == nil {
			return
		}
		if ev.Nodes != nil {
			cp := make([]model.GraphNodeTestStatus, len(ev.Nodes))
			copy(cp, ev.Nodes)
			ev.Nodes = cp
		}
		if ev.Edges != nil {
			cp := make([]model.GraphEdgeTestStatus, len(ev.Edges))
			copy(cp, ev.Edges)
			ev.Edges = cp
		}
		onProgress(ev)
	}

	now := time.Now().Unix()
	if cg == nil || !cg.Ready() || cg.root == nil {
		msg := "代理编排未就绪"
		id := ""
		if cg != nil {
			id = cg.ID()
			if cg.Error() != "" {
				msg = cg.Error()
			}
		}
		res := model.GraphTestResult{
			ID:           id,
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        msg,
			LastTestedAt: now,
		}
		emit(model.GraphTestProgress{
			RunID:   opts.RunID,
			GraphID: id,
			Phase:   "done",
			Result:  &res,
		})
		return res
	}

	if cg.graph.Kind == model.GraphKindChain {
		return testChainGraph(ctx, cg, opts, method, testURL, timeout, emit)
	}
	return testLBGraph(ctx, cg, opts, method, testURL, timeout, emit)
}

func testChainGraph(
	ctx context.Context,
	cg *CompiledGraph,
	opts model.GraphTestOptions,
	method string,
	testURL string,
	timeout time.Duration,
	emit func(model.GraphTestProgress),
) model.GraphTestResult {
	cu, ok := cg.root.(*chainUnit)
	if !ok {
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "链式代理编排未就绪",
			LastTestedAt: time.Now().Unix(),
		}
		emit(model.GraphTestProgress{RunID: opts.RunID, GraphID: cg.ID(), Phase: "done", Result: &res})
		return res
	}

	selectedSet := make(map[string]bool, len(opts.SelectedNodeIDs))
	for _, id := range opts.SelectedNodeIDs {
		if id != "" {
			selectedSet[id] = true
		}
	}

	statuses := make([]model.GraphNodeTestStatus, len(cu.hops))
	statusIdxByHop := make(map[int]int, len(cu.hops))
	var activeHopIdx []int
	var activeHops []GraphUnit
	stopped := false

	for i, h := range cu.hops {
		nid := h.CanvasNodeID()
		st := model.GraphNodeTestStatus{
			GraphID: cg.ID(),
			NodeID:  nid,
			NodeKey: cg.ID() + ":" + nid,
			Label:   h.Label(),
			Status:  "pending",
		}
		if h.Disabled() || stopped || (len(selectedSet) > 0 && !selectedSet[nid]) {
			st.Status = "skipped"
		} else {
			activeHopIdx = append(activeHopIdx, len(activeHops))
			statusIdxByHop[len(activeHops)] = i
			activeHops = append(activeHops, h)
			if opts.StopAtNodeID != "" && nid == opts.StopAtNodeID {
				stopped = true
			}
		}
		statuses[i] = st
	}
	_ = activeHopIdx

	if len(activeHops) == 0 {
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "没有可测试的已启用节点",
			NodeResults:  statuses,
			LastTestedAt: time.Now().Unix(),
		}
		emit(model.GraphTestProgress{
			RunID:   opts.RunID,
			GraphID: cg.ID(),
			Phase:   "done",
			Nodes:   statuses,
			Result:  &res,
		})
		return res
	}

	// Non-progressive quick test.
	if !opts.StepByStep {
		fullChain := &chainUnit{key: cg.ID(), name: cg.Name(), hops: activeHops, registry: cg.registry}
		ud := &unitDialer{id: cg.ID(), name: cg.Name(), unit: fullChain, hooks: cg.registry.hooks}
		dCtx, trace := WithDialTrace(WithBranchOverrides(ctx, opts.BranchOverrides))
		res := testLatencyWithMethod(dCtx, ud, method, testURL, timeout)
		nested := make(map[string]model.GraphNodeTestStatus)
		out := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      res.Latency,
			Status:       res.Status,
			Error:        res.Error,
			TracePath:    trace.FormatPath(),
			TraceNodes:   trace.NodeKeys(),
			LastTestedAt: time.Now().Unix(),
		}
		if res.Latency > 0 {
			for k := range statusIdxByHop {
				statuses[statusIdxByHop[k]].Status = "passed"
				statuses[statusIdxByHop[k]].Latency = res.Latency
			}
			for _, nk := range out.TraceNodes {
				gid, nid, ok := splitNodeKey(nk)
				if ok && gid != cg.ID() {
					nested[nk] = model.GraphNodeTestStatus{GraphID: gid, NodeID: nid, NodeKey: nk, Status: "passed", Latency: res.Latency}
				}
			}
		} else if f := trace.FirstFailure(); f != nil {
			out.FailedNodeID = f.NodeID
			out.FailedNodeKey = f.GraphID + ":" + f.NodeID
			for i := range statuses {
				if statuses[i].NodeID == f.NodeID && f.GraphID == cg.ID() {
					statuses[i].Status = "failed"
					statuses[i].Latency = -1
					statuses[i].Error = f.Error
				}
			}
			if f.GraphID != cg.ID() {
				nested[out.FailedNodeKey] = model.GraphNodeTestStatus{
					GraphID: f.GraphID,
					NodeID:  f.NodeID,
					NodeKey: out.FailedNodeKey,
					Label:   f.Label,
					Status:  "failed",
					Latency: -1,
					Error:   f.Error,
				}
			}
		}
		out.NodeResults = cloneNodeStatuses(statuses, nested)
		emit(model.GraphTestProgress{
			RunID:      opts.RunID,
			GraphID:    cg.ID(),
			Phase:      "done",
			StepIndex:  len(activeHops),
			TotalSteps: len(activeHops),
			Nodes:      out.NodeResults,
			Result:     &out,
		})
		return out
	}

	// Real single-connection hop-by-hop chain test:
	// Entry -> hop[0] -> hop[1] -> ... -> hop[N-1] -> Exit (testURL).
	// Intermediate nodes only dial the next hop's address, never testURL.
	nestedStatuses := make(map[string]model.GraphNodeTestStatus)
	nHops := len(activeHops)
	totalSteps := nHops + 1 // Entry->H0, H0->H1, ..., H_{N-1}->Exit

	edgeStatuses := make([]model.GraphEdgeTestStatus, totalSteps)
	for i := 0; i < totalSteps; i++ {
		var src, dst string
		if i == 0 {
			src = model.GraphEntryNodeID
			dst = activeHops[0].CanvasNodeID()
		} else if i < nHops {
			src = activeHops[i-1].CanvasNodeID()
			dst = activeHops[i].CanvasNodeID()
		} else {
			src = activeHops[nHops-1].CanvasNodeID()
			dst = model.GraphExitNodeID
		}
		edgeStatuses[i] = model.GraphEdgeTestStatus{
			GraphID: cg.ID(),
			Source:  src,
			Target:  dst,
			EdgeKey: makeEdgeKey(cg.ID(), src, dst),
			Status:  "pending",
		}
	}

	var mu sync.Mutex
	entryDialPassed := false
	hopStart := make([]time.Time, nHops)
	chainStart := time.Now()

	failedRecorded := false
	failedEdgeIdx := -1
	failedHopIdx := -1
	failedErr := ""

	chainDone := false
	emitLocked := func(phase string, activeNodeID string, activeEdge string, stepIdx int, res *model.GraphTestResult) {
		if chainDone && phase != "done" {
			return
		}
		ev := model.GraphTestProgress{
			RunID:        opts.RunID,
			GraphID:      cg.ID(),
			Phase:        phase,
			ActiveNodeID: activeNodeID,
			ActiveEdge:   activeEdge,
			StepIndex:    stepIdx,
			TotalSteps:   totalSteps,
			Nodes:        cloneNodeStatuses(statuses, nestedStatuses),
			Edges:        cloneEdgeStatuses(edgeStatuses),
			Result:       res,
		}
		emit(ev)
	}

	emit(model.GraphTestProgress{
		RunID:      opts.RunID,
		GraphID:    cg.ID(),
		Phase:      "start",
		StepIndex:  0,
		TotalSteps: totalSteps,
		Nodes:      cloneNodeStatuses(statuses, nestedStatuses),
		Edges:      cloneEdgeStatuses(edgeStatuses),
	})

	if err := ctx.Err(); err != nil {
		for k := 0; k < nHops; k++ {
			statuses[statusIdxByHop[k]].Status = "skipped"
		}
		for k := range edgeStatuses {
			edgeStatuses[k].Status = "skipped"
		}
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "测试已取消",
			NodeResults:  cloneNodeStatuses(statuses, nestedStatuses),
			EdgeResults:  cloneEdgeStatuses(edgeStatuses),
			LastTestedAt: time.Now().Unix(),
		}
		emitLocked("done", "", "", 0, &res)
		return res
	}

	// Mark Edge 0 (Entry -> H0) and Node H0 as testing before starting the dial.
	mu.Lock()
	edgeStatuses[0].Status = "testing"
	statuses[statusIdxByHop[0]].Status = "testing"
	emitLocked("step", activeHops[0].CanvasNodeID(), edgeStatuses[0].EdgeKey, 1, nil)
	mu.Unlock()

	hooks := cg.registry.hooks
	if hooks == nil {
		hooks = NewOutboundHooks()
	}

	var currentTransport Transport = &probeDirectTransport{
		hooks: hooks,
		onSuccess: func(ms int) {
			mu.Lock()
			defer mu.Unlock()
			if chainDone || ctx.Err() != nil {
				return
			}
			entryDialPassed = true
			edgeStatuses[0].Status = "passed"
			edgeStatuses[0].Latency = ms
			edgeStatuses[0].Error = ""
			statuses[statusIdxByHop[0]].Status = "passed"
			statuses[statusIdxByHop[0]].Latency = ms
			statuses[statusIdxByHop[0]].Error = ""

			hopStart[0] = time.Now()
			edgeStatuses[1].Status = "testing"
			nextNodeID := model.GraphExitNodeID
			if nHops > 1 {
				statuses[statusIdxByHop[1]].Status = "testing"
				nextNodeID = activeHops[1].CanvasNodeID()
			}
			emitLocked("step", nextNodeID, edgeStatuses[1].EdgeKey, 2, nil)
		},
	}

	for hopIdx, hop := range activeHops {
		idx := hopIdx
		wrapped := hop.Wrap(currentTransport)
		currentTransport = &probeHopTransport{
			inner: wrapped,
			onSuccess: func() {
				mu.Lock()
				defer mu.Unlock()
				if chainDone || ctx.Err() != nil {
					return
				}
				if !entryDialPassed {
					// Hop succeeded without dialing raw Entry TCP (e.g., UDP/QUIC proxy like Hysteria2/TUIC,
					// or a downstream hop reused a persistent pooled tunnel such as SSH).
					ms := int(time.Since(chainStart).Milliseconds())
					if ms < 1 {
						ms = 1
					}
					entryDialPassed = true
					edgeStatuses[0].Status = "passed"
					if idx == 0 {
						edgeStatuses[0].Latency = ms
					}
					edgeStatuses[0].Error = ""
					statuses[statusIdxByHop[0]].Status = "passed"
					if idx == 0 {
						statuses[statusIdxByHop[0]].Latency = ms
					}
					statuses[statusIdxByHop[0]].Error = ""
					hopStart[0] = chainStart
				}
				// If a downstream hop reused a persistent pooled connection (e.g., SSH),
				// earlier edges/nodes 0..idx-1 were already satisfied by the persistent tunnel.
				for prev := 0; prev < idx; prev++ {
					if edgeStatuses[prev+1].Status != "passed" {
						edgeStatuses[prev+1].Status = "passed"
						edgeStatuses[prev+1].Error = ""
					}
					if statuses[statusIdxByHop[prev+1]].Status != "passed" {
						statuses[statusIdxByHop[prev+1]].Status = "passed"
						statuses[statusIdxByHop[prev+1]].Error = ""
					}
					if hopStart[prev+1].IsZero() {
						hopStart[prev+1] = chainStart
					}
				}
				if idx < nHops-1 {
					start := hopStart[idx]
					if start.IsZero() {
						start = chainStart
					}
					ms := int(time.Since(start).Milliseconds())
					if ms < 1 {
						ms = 1
					}
					edgeStatuses[idx+1].Status = "passed"
					edgeStatuses[idx+1].Latency = ms
					edgeStatuses[idx+1].Error = ""
					statuses[statusIdxByHop[idx+1]].Status = "passed"
					statuses[statusIdxByHop[idx+1]].Latency = ms
					statuses[statusIdxByHop[idx+1]].Error = ""

					hopStart[idx+1] = time.Now()
					edgeStatuses[idx+2].Status = "testing"
					nextNodeID := model.GraphExitNodeID
					if idx+2 < nHops {
						statuses[statusIdxByHop[idx+2]].Status = "testing"
						nextNodeID = activeHops[idx+2].CanvasNodeID()
					}
					emitLocked("step", nextNodeID, edgeStatuses[idx+2].EdgeKey, idx+3, nil)
				}
			},
			onError: func(err error) {
				mu.Lock()
				defer mu.Unlock()
				if failedRecorded {
					return
				}
				failedRecorded = true
				failedHopIdx = idx
				if idx == 0 && !entryDialPassed {
					failedEdgeIdx = 0
				} else {
					failedEdgeIdx = idx + 1
				}
				if err != nil {
					failedErr = err.Error()
				}
			},
		}
	}

	chainTimeout := timeout
	if chainTimeout <= 0 {
		chainTimeout = model.DefaultHTTPTimeout
	}
	if nHops > 1 {
		chainTimeout = chainTimeout * time.Duration(nHops)
		if chainTimeout > 2*time.Minute {
			chainTimeout = 2 * time.Minute
		}
	}

	td := &transportDialer{
		id:        cg.ID(),
		name:      cg.Name(),
		protocol:  model.GraphKindChain,
		transport: currentTransport,
	}
	dCtx, trace := WithDialTrace(WithBranchOverrides(ctx, opts.BranchOverrides))
	probeRes := testLatencyWithMethod(dCtx, td, method, testURL, chainTimeout)

	mu.Lock()
	defer mu.Unlock()
	chainDone = true

	if probeRes.Latency > 0 {
		exitStart := hopStart[nHops-1]
		if exitStart.IsZero() {
			exitStart = chainStart
		}
		exitMs := int(time.Since(exitStart).Milliseconds())
		if exitMs < 1 {
			exitMs = 1
		}
		statuses[statusIdxByHop[nHops-1]].Status = "passed"
		statuses[statusIdxByHop[nHops-1]].Latency = exitMs
		statuses[statusIdxByHop[nHops-1]].Error = ""
		edgeStatuses[nHops].Status = "passed"
		edgeStatuses[nHops].Latency = exitMs
		edgeStatuses[nHops].Error = ""

		keys := trace.NodeKeys()
		for _, nk := range keys {
			gid, nid, ok := splitNodeKey(nk)
			if !ok || gid == cg.ID() {
				continue
			}
			nestedStatuses[nk] = model.GraphNodeTestStatus{
				GraphID: gid,
				NodeID:  nid,
				NodeKey: nk,
				Status:  "passed",
				Latency: probeRes.Latency,
			}
		}

		allStatuses := cloneNodeStatuses(statuses, nestedStatuses)
		allEdges := cloneEdgeStatuses(edgeStatuses)
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      probeRes.Latency,
			Status:       "online",
			TracePath:    trace.FormatPath(),
			TraceNodes:   keys,
			NodeResults:  allStatuses,
			EdgeResults:  allEdges,
			LastTestedAt: time.Now().Unix(),
		}
		emitLocked("done", "", "", totalSteps, &res)
		return res
	}

	// Probe failed or was canceled.
	errMsg := failedErr
	if errMsg == "" {
		errMsg = probeRes.Error
	}
	if ctx.Err() != nil {
		errMsg = "测试已取消"
	} else if errMsg == "" {
		errMsg = "连接超时"
	}

	if !failedRecorded {
		if !entryDialPassed {
			failedEdgeIdx = 0
			failedHopIdx = 0
		} else {
			failedEdgeIdx = nHops
			failedHopIdx = nHops - 1
		}
	}

	if failedEdgeIdx >= 0 && failedEdgeIdx < len(edgeStatuses) {
		for k := 0; k < failedEdgeIdx; k++ {
			if edgeStatuses[k].Status == "pending" || edgeStatuses[k].Status == "testing" {
				edgeStatuses[k].Status = "passed"
				edgeStatuses[k].Error = ""
			}
		}
		edgeStatuses[failedEdgeIdx].Status = "failed"
		edgeStatuses[failedEdgeIdx].Latency = -1
		edgeStatuses[failedEdgeIdx].Error = errMsg
		for k := failedEdgeIdx + 1; k < len(edgeStatuses); k++ {
			edgeStatuses[k].Status = "skipped"
		}
	}

	failedNodeID := ""
	failedNodeKey := ""
	failedLabel := ""
	if failedHopIdx >= 0 && failedHopIdx < nHops {
		for k := 0; k < failedHopIdx; k++ {
			st := &statuses[statusIdxByHop[k]]
			if st.Status == "pending" || st.Status == "testing" {
				st.Status = "passed"
				st.Error = ""
			}
		}
		sIdx := statusIdxByHop[failedHopIdx]
		statuses[sIdx].Status = "failed"
		statuses[sIdx].Latency = -1
		statuses[sIdx].Error = errMsg
		failedNodeID = activeHops[failedHopIdx].CanvasNodeID()
		failedNodeKey = cg.ID() + ":" + failedNodeID
		failedLabel = activeHops[failedHopIdx].Label()
		for k := failedHopIdx + 1; k < nHops; k++ {
			statuses[statusIdxByHop[k]].Status = "skipped"
		}
	}

	if f := trace.FirstFailure(); f != nil && f.GraphID != "" && f.NodeID != "" && f.GraphID != cg.ID() {
		fKey := f.GraphID + ":" + f.NodeID
		nestedStatuses[fKey] = model.GraphNodeTestStatus{
			GraphID: f.GraphID,
			NodeID:  f.NodeID,
			NodeKey: fKey,
			Label:   f.Label,
			Status:  "failed",
			Latency: -1,
			Error:   f.Error,
		}
	}

	allStatuses := cloneNodeStatuses(statuses, nestedStatuses)
	allEdges := cloneEdgeStatuses(edgeStatuses)
	fullErr := errMsg
	if ctx.Err() == nil && failedHopIdx >= 0 && failedLabel != "" {
		fullErr = fmt.Sprintf("第 %d 跳「%s」连接失败: %s", failedHopIdx+1, failedLabel, errMsg)
	}
	res := model.GraphTestResult{
		ID:            cg.ID(),
		RunID:         opts.RunID,
		Latency:       -1,
		Status:        "timeout",
		Error:         fullErr,
		TracePath:     trace.FormatPath(),
		TraceNodes:    trace.NodeKeys(),
		FailedNodeID:  failedNodeID,
		FailedNodeKey: failedNodeKey,
		NodeResults:   allStatuses,
		EdgeResults:   allEdges,
		LastTestedAt:  time.Now().Unix(),
	}
	stepDone := failedEdgeIdx + 1
	if stepDone < 0 {
		stepDone = 0
	}
	activeEdge := ""
	if failedEdgeIdx >= 0 && failedEdgeIdx < len(edgeStatuses) {
		activeEdge = edgeStatuses[failedEdgeIdx].EdgeKey
	}
	emitLocked("done", failedNodeID, activeEdge, stepDone, &res)
	return res
}

func testLBGraph(
	ctx context.Context,
	cg *CompiledGraph,
	opts model.GraphTestOptions,
	method string,
	testURL string,
	timeout time.Duration,
	emit func(model.GraphTestProgress),
) model.GraphTestResult {
	lb, ok := cg.root.(*lbUnit)
	if !ok {
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "负载均衡编排未就绪",
			LastTestedAt: time.Now().Unix(),
		}
		emit(model.GraphTestProgress{RunID: opts.RunID, GraphID: cg.ID(), Phase: "done", Result: &res})
		return res
	}

	selectedSet := make(map[string]bool, len(opts.SelectedNodeIDs))
	for _, id := range opts.SelectedNodeIDs {
		if id != "" {
			selectedSet[id] = true
		}
	}
	overrideID := ""
	if opts.BranchOverrides != nil {
		overrideID = opts.BranchOverrides[cg.ID()]
	}

	hasSelectedSet := len(selectedSet) > 0
	var candidates []*lbBranch
	if hasSelectedSet {
		for _, b := range lb.branches {
			if !b.unit.Disabled() && selectedSet[b.canvasNodeID] {
				candidates = append(candidates, b)
			}
		}
	} else if overrideID != "" {
		for _, b := range lb.branches {
			if b.canvasNodeID == overrideID && !b.unit.Disabled() {
				candidates = []*lbBranch{b}
				break
			}
		}
	} else {
		candidates = lb.enabledBranches()
	}
	unrestrictedLB := !hasSelectedSet && overrideID == ""

	candidateSet := make(map[string]bool, len(candidates))
	for _, b := range candidates {
		candidateSet[b.canvasNodeID] = true
	}

	statuses := make([]model.GraphNodeTestStatus, len(lb.branches))
	statusIdxByID := make(map[string]int, len(lb.branches))
	edgeStatuses := make([]model.GraphEdgeTestStatus, 0, len(lb.branches)*2)
	inEdgeIdxByID := make(map[string]int, len(lb.branches))
	outEdgeIdxByID := make(map[string]int, len(lb.branches))
	for i, b := range lb.branches {
		status := "pending"
		if b.unit.Disabled() || !candidateSet[b.canvasNodeID] {
			status = "skipped"
		}
		targetID := ""
		if b.unit.Kind() == model.CanvasNodeKindProxy {
			targetID = b.targetID
		}
		statuses[i] = model.GraphNodeTestStatus{
			GraphID:  cg.ID(),
			NodeID:   b.canvasNodeID,
			NodeKey:  cg.ID() + ":" + b.canvasNodeID,
			TargetID: targetID,
			Label:    b.unit.Label(),
			Status:   status,
		}
		statusIdxByID[b.canvasNodeID] = i

		inIdx := len(edgeStatuses)
		edgeStatuses = append(edgeStatuses, model.GraphEdgeTestStatus{
			GraphID: cg.ID(),
			Source:  model.GraphEntryNodeID,
			Target:  b.canvasNodeID,
			EdgeKey: makeEdgeKey(cg.ID(), model.GraphEntryNodeID, b.canvasNodeID),
			Status:  status,
		})
		inEdgeIdxByID[b.canvasNodeID] = inIdx

		outIdx := len(edgeStatuses)
		edgeStatuses = append(edgeStatuses, model.GraphEdgeTestStatus{
			GraphID: cg.ID(),
			Source:  b.canvasNodeID,
			Target:  model.GraphExitNodeID,
			EdgeKey: makeEdgeKey(cg.ID(), b.canvasNodeID, model.GraphExitNodeID),
			Status:  status,
		})
		outEdgeIdxByID[b.canvasNodeID] = outIdx
	}

	if len(candidates) == 0 {
		res := model.GraphTestResult{
			ID:           cg.ID(),
			RunID:        opts.RunID,
			Latency:      -1,
			Status:       "timeout",
			Error:        "没有可测试的已启用分支节点",
			NodeResults:  statuses,
			EdgeResults:  edgeStatuses,
			LastTestedAt: time.Now().Unix(),
		}
		emit(model.GraphTestProgress{
			RunID:   opts.RunID,
			GraphID: cg.ID(),
			Phase:   "done",
			Nodes:   statuses,
			Edges:   edgeStatuses,
			Result:  &res,
		})
		return res
	}

	nestedStatuses := make(map[string]model.GraphNodeTestStatus)
	totalSteps := len(candidates) * 2
	emit(model.GraphTestProgress{
		RunID:      opts.RunID,
		GraphID:    cg.ID(),
		Phase:      "start",
		StepIndex:  0,
		TotalSteps: totalSteps,
		Nodes:      cloneNodeStatuses(statuses, nestedStatuses),
		Edges:      cloneEdgeStatuses(edgeStatuses),
	})

	hooks := cg.registry.hooks
	if hooks == nil {
		hooks = NewOutboundHooks()
	}

	concurrency := opts.Concurrency
	if concurrency <= 0 {
		concurrency = 8
	}
	if concurrency > 64 {
		concurrency = 64
	}
	if concurrency > len(candidates) {
		concurrency = len(candidates)
	}

	var mu sync.Mutex
	completedSteps := 0
	bestLatency := 0
	var bestBranch *lbBranch
	bestTracePath := ""
	bestTraceKeys := []string(nil)
	firstFailID := ""
	firstFailKey := ""
	firstFailErr := ""

	jobs := make(chan int, len(candidates))
	for i := range candidates {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				b := candidates[idx]
				sIdx := statusIdxByID[b.canvasNodeID]
				inIdx := inEdgeIdxByID[b.canvasNodeID]
				outIdx := outEdgeIdxByID[b.canvasNodeID]

				if err := ctx.Err(); err != nil {
					mu.Lock()
					if statuses[sIdx].Status == "pending" {
						statuses[sIdx].Status = "skipped"
						edgeStatuses[inIdx].Status = "skipped"
						edgeStatuses[outIdx].Status = "skipped"
					}
					if firstFailErr == "" {
						firstFailErr = "测试已取消"
					}
					mu.Unlock()
					continue
				}

				entryDialPassed := false
				branchDone := false
				var outStart time.Time
				var branchMu sync.Mutex

				mu.Lock()
				statuses[sIdx].Status = "testing"
				edgeStatuses[inIdx].Status = "testing"
				emit(model.GraphTestProgress{
					RunID:        opts.RunID,
					GraphID:      cg.ID(),
					Phase:        "step",
					ActiveNodeID: b.canvasNodeID,
					ActiveEdge:   edgeStatuses[inIdx].EdgeKey,
					StepIndex:    completedSteps + 1,
					TotalSteps:   totalSteps,
					Nodes:        cloneNodeStatuses(statuses, nestedStatuses),
					Edges:        cloneEdgeStatuses(edgeStatuses),
				})
				mu.Unlock()

				probeEntry := &probeDirectTransport{
					hooks: hooks,
					onSuccess: func(ms int) {
						branchMu.Lock()
						if branchDone || ctx.Err() != nil {
							branchMu.Unlock()
							return
						}
						entryDialPassed = true
						outStart = time.Now()
						branchMu.Unlock()

						mu.Lock()
						branchMu.Lock()
						if branchDone || ctx.Err() != nil {
							branchMu.Unlock()
							mu.Unlock()
							return
						}
						branchMu.Unlock()
						edgeStatuses[inIdx].Status = "passed"
						edgeStatuses[inIdx].Latency = ms
						edgeStatuses[inIdx].Error = ""
						statuses[sIdx].Status = "passed"
						statuses[sIdx].Latency = ms
						statuses[sIdx].Error = ""
						edgeStatuses[outIdx].Status = "testing"
						completedSteps++
						emit(model.GraphTestProgress{
							RunID:        opts.RunID,
							GraphID:      cg.ID(),
							Phase:        "step",
							ActiveNodeID: model.GraphExitNodeID,
							ActiveEdge:   edgeStatuses[outIdx].EdgeKey,
							StepIndex:    completedSteps,
							TotalSteps:   totalSteps,
							Nodes:        cloneNodeStatuses(statuses, nestedStatuses),
							Edges:        cloneEdgeStatuses(edgeStatuses),
						})
						mu.Unlock()
					},
				}

				td := &transportDialer{
					id:        cg.ID(),
					name:      cg.Name(),
					protocol:  b.unit.Kind(),
					transport: b.unit.Wrap(probeEntry),
				}
				bCtx, bTrace := WithDialTrace(WithBranchOverrides(ctx, opts.BranchOverrides))
				bRes := testLatencyWithMethod(bCtx, td, method, testURL, timeout)

				branchMu.Lock()
				branchDone = true
				didEntryPass := entryDialPassed
				outStartTime := outStart
				branchMu.Unlock()

				testedAt := time.Now().Unix()

				mu.Lock()
				if !didEntryPass {
					completedSteps += 2
				} else {
					completedSteps++
				}

				if bRes.Latency > 0 {
					b.failUntil.Store(0)
					if unrestrictedLB && b.unit.Kind() == model.CanvasNodeKindProxy && b.targetID != "" && b.targetID != "DIRECT" && b.targetID != "REJECT" {
						cg.registry.SetNodeLatency(b.targetID, bRes.Latency, "", testedAt)
					}
					statuses[sIdx].Status = "passed"
					statuses[sIdx].Latency = bRes.Latency
					statuses[sIdx].Error = ""

					if !didEntryPass {
						edgeStatuses[inIdx].Status = "passed"
						edgeStatuses[inIdx].Latency = bRes.Latency
						edgeStatuses[inIdx].Error = ""
						edgeStatuses[outIdx].Status = "passed"
						edgeStatuses[outIdx].Latency = 1
						edgeStatuses[outIdx].Error = ""
					} else {
						outMs := int(time.Since(outStartTime).Milliseconds())
						if outMs < 1 {
							outMs = 1
						}
						edgeStatuses[outIdx].Status = "passed"
						edgeStatuses[outIdx].Latency = outMs
						edgeStatuses[outIdx].Error = ""
					}

					keys := append(bTrace.NodeKeys(), cg.ID()+":"+b.canvasNodeID)
					for _, nk := range bTrace.NodeKeys() {
						gid, nid, ok := splitNodeKey(nk)
						if ok && gid != cg.ID() {
							nestedStatuses[nk] = model.GraphNodeTestStatus{
								GraphID: gid,
								NodeID:  nid,
								NodeKey: nk,
								Status:  "passed",
								Latency: bRes.Latency,
							}
						}
					}

					if bestLatency == 0 || bRes.Latency < bestLatency {
						bestLatency = bRes.Latency
						bestBranch = b
						bestTracePath = bTrace.FormatPath()
						bestTraceKeys = keys
					}

					emit(model.GraphTestProgress{
						RunID:        opts.RunID,
						GraphID:      cg.ID(),
						Phase:        "step",
						ActiveNodeID: b.canvasNodeID,
						ActiveEdge:   edgeStatuses[outIdx].EdgeKey,
						StepIndex:    completedSteps,
						TotalSteps:   totalSteps,
						Nodes:        cloneNodeStatuses(statuses, nestedStatuses),
						Edges:        cloneEdgeStatuses(edgeStatuses),
					})
					mu.Unlock()
					continue
				}

				// Branch failed.
				errMsg := bRes.Error
				if errMsg == "" {
					errMsg = "连接超时"
				}
				if unrestrictedLB {
					b.failUntil.Store(testedAt + lbFailCooldownSecs)
					if b.unit.Kind() == model.CanvasNodeKindProxy && b.targetID != "" && b.targetID != "DIRECT" && b.targetID != "REJECT" {
						cg.registry.SetNodeLatency(b.targetID, -1, errMsg, testedAt)
					}
				}
				statuses[sIdx].Status = "failed"
				statuses[sIdx].Latency = -1
				statuses[sIdx].Error = errMsg
				activeFailEdge := edgeStatuses[inIdx].EdgeKey
				if !didEntryPass {
					edgeStatuses[inIdx].Status = "failed"
					edgeStatuses[inIdx].Latency = -1
					edgeStatuses[inIdx].Error = errMsg
					edgeStatuses[outIdx].Status = "skipped"
				} else {
					edgeStatuses[outIdx].Status = "failed"
					edgeStatuses[outIdx].Latency = -1
					edgeStatuses[outIdx].Error = errMsg
					activeFailEdge = edgeStatuses[outIdx].EdgeKey
				}

				if f := bTrace.FirstFailure(); f != nil && f.GraphID != "" && f.NodeID != "" && f.GraphID != cg.ID() {
					fKey := f.GraphID + ":" + f.NodeID
					nestedStatuses[fKey] = model.GraphNodeTestStatus{
						GraphID: f.GraphID,
						NodeID:  f.NodeID,
						NodeKey: fKey,
						Label:   f.Label,
						Status:  "failed",
						Latency: -1,
						Error:   f.Error,
					}
				}
				if firstFailID == "" {
					firstFailID = b.canvasNodeID
					firstFailKey = cg.ID() + ":" + b.canvasNodeID
					firstFailErr = fmt.Sprintf("分支「%s」连接失败: %s", b.unit.Label(), errMsg)
				}

				emit(model.GraphTestProgress{
					RunID:        opts.RunID,
					GraphID:      cg.ID(),
					Phase:        "step",
					ActiveNodeID: b.canvasNodeID,
					ActiveEdge:   activeFailEdge,
					StepIndex:    completedSteps,
					TotalSteps:   totalSteps,
					Nodes:        cloneNodeStatuses(statuses, nestedStatuses),
					Edges:        cloneEdgeStatuses(edgeStatuses),
				})
				mu.Unlock()
			}
		}()
	}
	wg.Wait()

	if unrestrictedLB && bestBranch != nil {
		lb.SetActiveBranch(bestBranch.canvasNodeID, bestBranch.targetID)
	}

	allStatuses := cloneNodeStatuses(statuses, nestedStatuses)
	allEdges := cloneEdgeStatuses(edgeStatuses)
	res := model.GraphTestResult{
		ID:           cg.ID(),
		RunID:        opts.RunID,
		NodeResults:  allStatuses,
		EdgeResults:  allEdges,
		LastTestedAt: time.Now().Unix(),
	}
	if bestLatency > 0 {
		res.Latency = bestLatency
		res.Status = "online"
		res.TracePath = bestTracePath
		res.TraceNodes = bestTraceKeys
		if bestBranch != nil {
			res.ActiveNodeID = bestBranch.canvasNodeID
			res.ActiveTargetID = bestBranch.targetID
		}
	} else {
		res.Latency = -1
		res.Status = "timeout"
		res.Error = firstFailErr
		if res.Error == "" {
			res.Error = "所有分支均连接失败"
		}
		res.FailedNodeID = firstFailID
		res.FailedNodeKey = firstFailKey
	}
	emit(model.GraphTestProgress{
		RunID:      opts.RunID,
		GraphID:    cg.ID(),
		Phase:      "done",
		StepIndex:  totalSteps,
		TotalSteps: totalSteps,
		Nodes:      allStatuses,
		Edges:      allEdges,
		Result:     &res,
	})
	return res
}

// TestBatch measures latencies concurrently using a bounded worker pool.
func TestBatch(ctx context.Context, reg *Registry, ids []string, concurrency int, testURL string) []model.LatencyResult {
	return TestBatchWithTimeout(ctx, reg, ids, concurrency, testURL, model.DefaultHTTPTimeout)
}

// TestBatchWithTimeout measures latencies concurrently with an explicit per-node timeout.
func TestBatchWithTimeout(ctx context.Context, reg *Registry, ids []string, concurrency int, testURL string, timeout time.Duration) []model.LatencyResult {
	return TestBatchWithMethod(ctx, reg, ids, concurrency, "http", testURL, timeout)
}

// TestBatchWithMethod measures latencies concurrently using either "http" or "tcp" probing.
func TestBatchWithMethod(ctx context.Context, reg *Registry, ids []string, concurrency int, method string, testURL string, timeout time.Duration) []model.LatencyResult {
	if timeout <= 0 {
		timeout = model.DefaultHTTPTimeout
	}
	if concurrency <= 0 {
		concurrency = 8
	}
	results := make([]model.LatencyResult, len(ids))
	jobs := make(chan int, len(ids))
	for i := range ids {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := concurrency
	if len(ids) < workers {
		workers = len(ids)
	}
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				id := ids[idx]
				d, ok := reg.Get(id)
				if !ok {
					errMsg := "node not found"
					if msg, hasErr := reg.BuildError(id); hasErr {
						errMsg = msg
					}
					results[idx] = model.LatencyResult{ID: id, Latency: -1, Status: "timeout", Error: errMsg}
					continue
				}
				res := testLatencyWithMethod(ctx, d, method, testURL, timeout)
				if res.Latency > 0 {
					reg.SetLatency(id, res.Latency)
				}
				results[idx] = res
			}
		}()
	}
	wg.Wait()
	return results
}
