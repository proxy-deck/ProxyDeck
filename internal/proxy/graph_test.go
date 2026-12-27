package proxy

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"proxydeck/internal/model"
)

func assertEchoWithTrace(t *testing.T, d Dialer, echoAddr string) (string, []string) {
	t.Helper()
	ctx, trace := WithDialTrace(context.Background())
	conn, err := d.DialContext(ctx, "tcp", echoAddr)
	if err != nil {
		t.Fatalf("dial via %s failed: %v", d.Name(), err)
	}
	defer func() { _ = conn.Close() }()
	msg := "hello-graph"
	if _, err := conn.Write([]byte(msg)); err != nil {
		t.Fatalf("write: %v", err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(buf) != msg {
		t.Fatalf("expected %q, got %q", msg, string(buf))
	}
	return trace.FormatPath(), trace.NodeKeys()
}

func TestNestedProxyGraphChainLBAndTrace(t *testing.T) {
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()

	s1Host, s1Port, stopS1 := startMockSOCKS5Server(t)
	defer stopS1()
	h1Host, h1Port, stopH1 := startMockHTTPProxy(t)
	defer stopH1()
	s2Host, s2Port, stopS2 := startMockSOCKS5Server(t)
	defer stopS2()
	h2Host, h2Port, stopH2 := startMockHTTPProxy(t)
	defer stopH2()

	nodes := []model.ProxyNode{
		{ID: "dead", Name: "Dead", Protocol: "SOCKS5", Host: "127.0.0.1", Port: 1, Latency: 5},
		{ID: "s1", Name: "SOCKS1", Protocol: "SOCKS5", Host: s1Host, Port: s1Port, Latency: 40, UDP: true},
		{ID: "h1", Name: "HTTP1", Protocol: "HTTP", Host: h1Host, Port: h1Port, Latency: 80},
		{ID: "s2", Name: "SOCKS2", Protocol: "SOCKS5", Host: s2Host, Port: s2Port, Latency: 50},
		{ID: "h2", Name: "HTTP2", Protocol: "HTTP", Host: h2Host, Port: h2Port, Latency: 60},
	}

	// Build exact user scenario:
	// lb1 = LB(dead, s1, h1)  [lowest-latency; fails over past dead -> s1]
	// chain1 = Chain(s2, h2)
	// chain0 = Chain(ref(lb1), DIRECT(passthrough), ref(chain1))
	// outerLB = LB(ref(chain0))
	graphs := []model.ProxyGraph{
		{
			ID:          "lb1",
			Name:        "lb1",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "lowest-latency"},
			Nodes: []model.GraphCanvasNode{
				{ID: "b1", Kind: model.CanvasNodeKindProxy, TargetID: "dead", Weight: 1},
				{ID: "b2", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 1},
				{ID: "b3", Kind: model.CanvasNodeKindProxy, TargetID: "h1", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "b1"},
				{ID: "e2", Source: "b1", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "b2"},
				{ID: "e4", Source: "b2", Target: model.GraphExitNodeID},
				{ID: "e5", Source: model.GraphEntryNodeID, Target: "b3"},
				{ID: "e6", Source: "b3", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "chain1",
			Name: "chain1",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "c1", Kind: model.CanvasNodeKindProxy, TargetID: "s2"},
				{ID: "c2", Kind: model.CanvasNodeKindProxy, TargetID: "h2"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "c1"},
				{ID: "e2", Source: "c1", Target: "c2"},
				{ID: "e3", Source: "c2", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "chain0",
			Name: "chain0",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "g1", Kind: model.CanvasNodeKindGraph, TargetID: "lb1"},
				{ID: "d1", Kind: model.CanvasNodeKindProxy, TargetID: "DIRECT"},
				{ID: "g2", Kind: model.CanvasNodeKindGraph, TargetID: "chain1"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "g1"},
				{ID: "e2", Source: "g1", Target: "d1"},
				{ID: "e3", Source: "d1", Target: "g2"},
				{ID: "e4", Source: "g2", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:          "outer",
			Name:        "outerLB",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "round-robin"},
			Nodes: []model.GraphCanvasNode{
				{ID: "o1", Kind: model.CanvasNodeKindGraph, TargetID: "chain0", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "o1"},
				{ID: "e2", Source: "o1", Target: model.GraphExitNodeID},
			},
		},
	}

	reg := NewRegistry(NewOutboundHooks())
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	// Nested LB containing UDP-capable proxy should report SupportUDP() == true.
	lb1Dialer, ok := reg.Get("lb1")
	if !ok {
		t.Fatalf("lb1 not found")
	}
	if !lb1Dialer.SupportUDP() {
		t.Fatalf("expected lb1 to support UDP")
	}

	// Multi-hop chain0 through outerLB should succeed and produce forward-order trace.
	outerDialer, ok := reg.Get("outer")
	if !ok {
		t.Fatalf("outer not found")
	}
	if outerDialer.SupportUDP() {
		t.Fatalf("expected outerLB wrapping chain0 to report SupportUDP() == false")
	}
	path, keys := assertEchoWithTrace(t, outerDialer, echoAddr)
	wantOrder := []string{"lb1[SOCKS1]", "chain0[DIRECT]", "chain1[SOCKS2 → HTTP2]"}
	lastIdx := -1
	for _, part := range wantOrder {
		idx := strings.Index(path, part)
		if idx <= lastIdx {
			t.Fatalf("expected trace %q in forward order containing %q after idx %d", path, part, lastIdx)
		}
		lastIdx = idx
	}
	// Dead branch must NOT appear in trace!
	if strings.Contains(path, "Dead") {
		t.Fatalf("failed branch should not appear in committed trace: %s", path)
	}
	// Check node keys include parent and child graph canvas IDs.
	keySet := make(map[string]bool, len(keys))
	for _, k := range keys {
		keySet[k] = true
	}
	for _, wk := range []string{"outer:o1", "chain0:g1", "chain0:g2", "lb1:b2", "chain1:c1", "chain1:c2"} {
		if !keySet[wk] {
			t.Fatalf("expected trace key %q in %v", wk, keys)
		}
	}
}

func TestGraphRejectAndDisabledSkipping(t *testing.T) {
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()
	sHost, sPort, stopS := startMockSOCKS5Server(t)
	defer stopS()

	nodes := []model.ProxyNode{
		{ID: "s1", Name: "S1", Protocol: "SOCKS5", Host: sHost, Port: sPort, Latency: 20},
	}
	graphs := []model.ProxyGraph{
		{
			ID:          "rej-lb",
			Name:        "RejLB",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "lowest-latency"},
			Nodes: []model.GraphCanvasNode{
				{ID: "r1", Kind: model.CanvasNodeKindProxy, TargetID: "REJECT", Weight: 1},
				{ID: "p1", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "r1"},
				{ID: "e2", Source: "r1", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "p1"},
				{ID: "e4", Source: "p1", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "ch-disabled",
			Name: "ChainDisabled",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "d1", Kind: model.CanvasNodeKindProxy, TargetID: "missing-node", Disabled: true},
				{ID: "p1", Kind: model.CanvasNodeKindProxy, TargetID: "s1"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "d1"},
				{ID: "e2", Source: "d1", Target: "p1"},
				{ID: "e3", Source: "p1", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:          "lb-disabled",
			Name:        "LBDisabled",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "round-robin"},
			Nodes: []model.GraphCanvasNode{
				{ID: "d1", Kind: model.CanvasNodeKindProxy, TargetID: "REJECT", Disabled: true, Weight: 10},
				{ID: "p1", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "d1"},
				{ID: "e2", Source: "d1", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "p1"},
				{ID: "e4", Source: "p1", Target: model.GraphExitNodeID},
			},
		},
	}

	reg := NewRegistry(NewOutboundHooks())
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	// REJECT inside lowest-latency LB has latency -1, so s1 (20ms) is chosen first.
	rejLB, _ := reg.Get("rej-lb")
	assertEchoWithTrace(t, rejLB, echoAddr)

	// Disabled missing hop in chain is safely bypassed.
	chDis, _ := reg.Get("ch-disabled")
	assertEchoWithTrace(t, chDis, echoAddr)

	// Disabled REJECT branch in LB is skipped.
	lbDis, _ := reg.Get("lb-disabled")
	assertEchoWithTrace(t, lbDis, echoAddr)

	// Direct REJECT graph returns ErrRejected immediately.
	rejOnly := model.ProxyGraph{
		ID:          "rej-only",
		Name:        "RejOnly",
		Kind:        model.GraphKindLoadBalance,
		LoadBalance: &model.LoadBalanceConfig{Strategy: "round-robin"},
		Nodes:       []model.GraphCanvasNode{{ID: "r1", Kind: model.CanvasNodeKindProxy, TargetID: "REJECT", Weight: 1}},
		Edges: []model.GraphEdge{
			{ID: "e1", Source: model.GraphEntryNodeID, Target: "r1"},
			{ID: "e2", Source: "r1", Target: model.GraphExitNodeID},
		},
	}
	_ = reg.Rebuild(nodes, append(graphs, rejOnly), nil)
	d, _ := reg.Get("rej-only")
	if _, err := d.DialContext(context.Background(), "tcp", echoAddr); !errors.Is(err, ErrRejected) {
		t.Fatalf("expected ErrRejected, got %v", err)
	}
}

func TestGraphLowestLatencyToleranceAndWeightedRR(t *testing.T) {
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()
	s1Host, s1Port, stopS1 := startMockSOCKS5Server(t)
	defer stopS1()
	s2Host, s2Port, stopS2 := startMockSOCKS5Server(t)
	defer stopS2()

	nodes := []model.ProxyNode{
		{ID: "s1", Name: "S1", Protocol: "SOCKS5", Host: s1Host, Port: s1Port, Latency: 50},
		{ID: "s2", Name: "S2", Protocol: "SOCKS5", Host: s2Host, Port: s2Port, Latency: 60},
	}
	graphs := []model.ProxyGraph{
		{
			ID:   "tol-lb",
			Name: "TolLB",
			Kind: model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{
				Strategy:    "lowest-latency",
				ToleranceMs: 25,
			},
			Nodes: []model.GraphCanvasNode{
				{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 1},
				{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: "s2", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
				{ID: "e2", Source: "n1", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "n2"},
				{ID: "e4", Source: "n2", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "wrr-lb",
			Name: "WRR",
			Kind: model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{
				Strategy: "round-robin",
			},
			Nodes: []model.GraphCanvasNode{
				{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 3},
				{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: "s2", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
				{ID: "e2", Source: "n1", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "n2"},
				{ID: "e4", Source: "n2", Target: model.GraphExitNodeID},
			},
		},
	}

	reg := NewRegistry(NewOutboundHooks())
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	tolCG, _ := reg.GetGraph("tol-lb")
	// Initial pick is s1 (50ms).
	if p, _ := assertEchoWithTrace(t, tolCG, echoAddr); !strings.Contains(p, "S1") {
		t.Fatalf("expected S1 initially, got %s", p)
	}
	// s2 becomes 35ms (15ms faster, within tolerance 25ms) -> should stay sticky on s1.
	reg.SetLatency("s2", 35)
	if p, _ := assertEchoWithTrace(t, tolCG, echoAddr); !strings.Contains(p, "S1") {
		t.Fatalf("expected sticky S1 within tolerance, got %s", p)
	}
	// s2 becomes 20ms (30ms faster, exceeds tolerance 25ms) -> should switch to s2.
	reg.SetLatency("s2", 20)
	if p, _ := assertEchoWithTrace(t, tolCG, echoAddr); !strings.Contains(p, "S2") {
		t.Fatalf("expected switch to S2 beyond tolerance, got %s", p)
	}

	// Weighted RR (3:1) over 4 dials should pick S1 3 times and S2 1 time.
	wrrCG, _ := reg.GetGraph("wrr-lb")
	hits := map[string]int{}
	for i := 0; i < 4; i++ {
		p, _ := assertEchoWithTrace(t, wrrCG, echoAddr)
		if strings.Contains(p, "S1") {
			hits["S1"]++
		} else if strings.Contains(p, "S2") {
			hits["S2"]++
		}
	}
	if hits["S1"] != 3 || hits["S2"] != 1 {
		t.Fatalf("expected weighted RR 3:1 hits, got %+v", hits)
	}

	// Marking s2 as timed out (-1) excludes it from strategy selection until re-tested healthy.
	reg.SetNodeLatency("s2", -1, "timeout", time.Now().Unix())
	for i := 0; i < 4; i++ {
		p, _ := assertEchoWithTrace(t, wrrCG, echoAddr)
		if !strings.Contains(p, "S1") {
			t.Fatalf("expected timed-out S2 to be excluded from RR selection, got %s", p)
		}
	}
	// A full LB test re-probes previously timed-out enabled branches and restores them if healthy.
	resRecover := TestGraphWithOptions(context.Background(), wrrCG, model.GraphTestOptions{
		RunID: "recover",
	}, "tcp", echoAddr, 2*time.Second, nil)
	if resRecover.Latency <= 0 {
		t.Fatalf("expected full LB test to pass, got %+v", resRecover)
	}
	if reg.LatencyOf("s2") <= 0 {
		t.Fatalf("expected S2 latency restored after full LB test, got %d", reg.LatencyOf("s2"))
	}

	// Shared sub-graph state: parent referencing wrr-lb advances the same counter.
	var conns []net.Conn
	defer func() {
		for _, c := range conns {
			_ = c.Close()
		}
	}()
	c, err := wrrCG.DialContext(context.Background(), "tcp", echoAddr)
	if err != nil {
		t.Fatalf("dial wrr: %v", err)
	}
	conns = append(conns, c)
	_ = c.SetDeadline(time.Now().Add(time.Second))
}

func TestProgressiveChainAndBranchOverrides(t *testing.T) {
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()
	s1Host, s1Port, stopS1 := startMockSOCKS5Server(t)
	defer stopS1()

	nodes := []model.ProxyNode{
		{ID: "good", Name: "Good", Protocol: "SOCKS5", Host: s1Host, Port: s1Port, Latency: 25},
		{ID: "good2", Name: "Good2", Protocol: "SOCKS5", Host: s1Host, Port: s1Port, Latency: 30},
		{ID: "dead", Name: "Dead", Protocol: "SOCKS5", Host: "127.0.0.1", Port: 1, Latency: 5},
	}
	graphs := []model.ProxyGraph{
		{
			ID:          "lb-sub",
			Name:        "SubLB",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "lowest-latency"},
			Nodes: []model.GraphCanvasNode{
				{ID: "b-good", Kind: model.CanvasNodeKindProxy, TargetID: "good"},
				{ID: "b-dead", Kind: model.CanvasNodeKindProxy, TargetID: "dead"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "b-good"},
				{ID: "e2", Source: "b-good", Target: model.GraphExitNodeID},
				{ID: "e3", Source: model.GraphEntryNodeID, Target: "b-dead"},
				{ID: "e4", Source: "b-dead", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "ch-prog",
			Name: "ChainProg",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "h1", Kind: model.CanvasNodeKindProxy, TargetID: "good"},
				{ID: "h2", Kind: model.CanvasNodeKindProxy, TargetID: "dead"},
				{ID: "h3", Kind: model.CanvasNodeKindProxy, TargetID: "good2"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "h1"},
				{ID: "e2", Source: "h1", Target: "h2"},
				{ID: "e3", Source: "h2", Target: "h3"},
				{ID: "e4", Source: "h3", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "ch-good",
			Name: "ChainGood",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "h1", Kind: model.CanvasNodeKindProxy, TargetID: "good"},
				{ID: "h2", Kind: model.CanvasNodeKindProxy, TargetID: "good2"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "h1"},
				{ID: "e2", Source: "h1", Target: "h2"},
				{ID: "e3", Source: "h2", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "ch-nested",
			Name: "ChainNested",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "g1", Kind: model.CanvasNodeKindGraph, TargetID: "lb-sub"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "g1"},
				{ID: "e2", Source: "g1", Target: model.GraphExitNodeID},
			},
		},
	}

	reg := NewRegistry(NewOutboundHooks())
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	// 1. Progressive chain test fails cleanly at hop 2 (h2) and marks h1 passed, h3 skipped.
	chProg, _ := reg.GetGraph("ch-prog")
	var events []model.GraphTestProgress
	res := TestGraphWithOptions(context.Background(), chProg, model.GraphTestOptions{
		RunID:      "r1",
		StepByStep: true,
	}, "tcp", echoAddr, 2*time.Second, func(ev model.GraphTestProgress) {
		events = append(events, ev)
	})
	if res.Latency > 0 || res.FailedNodeID != "h2" {
		t.Fatalf("expected failure attributed to h2, got %+v", res)
	}
	if len(events) < 4 {
		t.Fatalf("expected progressive start/step/done events, got %d", len(events))
	}
	statusByID := map[string]string{}
	for _, st := range res.NodeResults {
		statusByID[st.NodeID] = st.Status
	}
	if statusByID["h1"] != "passed" || statusByID["h2"] != "failed" || statusByID["h3"] != "skipped" {
		t.Fatalf("unexpected hop statuses: %+v", statusByID)
	}
	edgeStatusByKey := map[string]model.GraphEdgeTestStatus{}
	for _, es := range res.EdgeResults {
		edgeStatusByKey[es.EdgeKey] = es
	}
	if edgeStatusByKey["ch-prog:__entry__->h1"].Status != "passed" ||
		edgeStatusByKey["ch-prog:__entry__->h1"].Latency <= 0 ||
		edgeStatusByKey["ch-prog:h1->h2"].Status != "passed" ||
		edgeStatusByKey["ch-prog:h2->h3"].Status != "failed" ||
		edgeStatusByKey["ch-prog:h3->__exit__"].Status != "skipped" {
		t.Fatalf("unexpected chain edge statuses: %+v", res.EdgeResults)
	}

	// 1b. Healthy 2-hop chain reports individual per-edge latencies in one chained dial.
	chGood, _ := reg.GetGraph("ch-good")
	resGood := TestGraphWithOptions(context.Background(), chGood, model.GraphTestOptions{
		RunID:      "r1b",
		StepByStep: true,
	}, "tcp", echoAddr, 2*time.Second, nil)
	if resGood.Latency <= 0 || len(resGood.EdgeResults) != 3 {
		t.Fatalf("expected healthy 2-hop chain with 3 edge results, got %+v", resGood)
	}
	for _, es := range resGood.EdgeResults {
		if es.Status != "passed" || es.Latency <= 0 {
			t.Fatalf("expected passed edge with latency > 0, got %+v", es)
		}
	}

	// 2. StopAtNodeID stops at h1 and succeeds!
	resStop := TestGraphWithOptions(context.Background(), chProg, model.GraphTestOptions{
		RunID:        "r2",
		StopAtNodeID: "h1",
		StepByStep:   true,
	}, "tcp", echoAddr, 2*time.Second, nil)
	if resStop.Latency <= 0 {
		t.Fatalf("expected StopAtNodeID=h1 to pass, got %+v", resStop)
	}

	// 3. BranchOverrides pins dead branch inside nested LB without silent failover.
	chNested, _ := reg.GetGraph("ch-nested")
	resPinned := TestGraphWithOptions(context.Background(), chNested, model.GraphTestOptions{
		RunID:           "r3",
		BranchOverrides: map[string]string{"lb-sub": "b-dead"},
		StepByStep:      true,
	}, "tcp", echoAddr, 2*time.Second, nil)
	if resPinned.Latency > 0 {
		t.Fatalf("expected pinned dead branch to fail without failover, got %+v", resPinned)
	}
	var foundNestedFail bool
	for _, st := range resPinned.NodeResults {
		if st.NodeKey == "lb-sub:b-dead" && st.Status == "failed" {
			foundNestedFail = true
		}
	}
	if !foundNestedFail {
		t.Fatalf("expected nested lb-sub:b-dead failure status in %+v", resPinned.NodeResults)
	}

	// 4. LB default test tests all enabled branches instead of stopping at first pass.
	lbSub, _ := reg.GetGraph("lb-sub")
	resLBAll := TestGraphWithOptions(context.Background(), lbSub, model.GraphTestOptions{
		RunID:      "r4",
		StepByStep: true,
	}, "tcp", echoAddr, 2*time.Second, nil)
	if resLBAll.Latency <= 0 {
		t.Fatalf("expected LB default all-branch test to report best healthy latency, got %+v", resLBAll)
	}
	lbStatus := map[string]string{}
	for _, st := range resLBAll.NodeResults {
		lbStatus[st.NodeID] = st.Status
	}
	if lbStatus["b-good"] != "passed" || lbStatus["b-dead"] != "failed" {
		t.Fatalf("expected both branches tested, got %+v", lbStatus)
	}
}
