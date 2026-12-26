package service

import (
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/subscription"
)

func TestRuntimeLatenciesNotPersisted(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	reg := proxy.NewRegistry(nil)
	svc := NewProxyService(store, reg, subscription.NewManager())

	node := model.ProxyNode{
		ID:       "p1",
		Name:     "HK 1",
		Protocol: "SOCKS5",
		Host:     "1.2.3.4",
		Port:     1080,
		Source:   "手动添加",
		Status:   "unknown",
	}
	if _, err := svc.SaveProxy(node); err != nil {
		t.Fatalf("save proxy: %v", err)
	}

	reg.SetNodeLatency("p1", 123, "", 1700000000)

	// Runtime listing reflects in-memory latency.
	live := svc.ListProxies()
	if len(live) != 1 || live[0].Latency != 123 || live[0].Status != "online" {
		t.Fatalf("expected runtime latency=123 status=online, got %+v", live)
	}

	// Reloaded config store must not contain latency data.
	reloaded, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	proxies := reloaded.Get().Proxies
	if len(proxies) != 1 {
		t.Fatalf("expected 1 proxy, got %d", len(proxies))
	}
	if proxies[0].Latency != 0 || proxies[0].LastTestedAt != 0 || proxies[0].Status != "unknown" {
		t.Fatalf("expected latency not persisted, got %+v", proxies[0])
	}
}

func TestSaveProxyPreservesLatencyAndStatus(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	node := model.ProxyNode{
		ID:       "p1",
		Name:     "HK 1",
		Protocol: "Trojan",
		Host:     "example.com",
		Port:     443,
		Source:   "手动添加",
		Latency:  245,
		Status:   "online",
	}
	if _, err := svc.SaveProxy(node); err != nil {
		t.Fatalf("save initial: %v", err)
	}
	// Runtime latency lives in registry, not persisted config.
	svc.registry.SetNodeLatency(node.ID, 245, "", 1700000000)

	edited := node
	edited.Name = "HK 1 Renamed"
	edited.Latency = 0
	edited.Status = "unknown"
	if _, err := svc.SaveProxy(edited); err != nil {
		t.Fatalf("save edited: %v", err)
	}

	persisted := store.Get().Proxies[0]
	if persisted.Latency != 0 || persisted.LastTestedAt != 0 || persisted.Status != "unknown" {
		t.Fatalf("expected config not to persist latency, got %+v", persisted)
	}
	got := svc.ListProxies()[0]
	if got.Latency != 245 || got.Status != "online" {
		t.Fatalf("expected preserved runtime latency=245 status=online, got latency=%d status=%s", got.Latency, got.Status)
	}
}

func TestAddSubscriptionAutoName(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Profile-Title", "base64:"+base64.StdEncoding.EncodeToString([]byte("测试机场")))
		_, _ = w.Write([]byte("proxies:\n  - { name: HK-A, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n"))
	}))
	defer srv.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{URL: srv.URL})
	if err != nil {
		t.Fatalf("add sub without name: %v", err)
	}
	if sub.Name != "测试机场" {
		t.Fatalf("expected auto name 测试机场, got %q", sub.Name)
	}
	for _, p := range svc.ListProxies() {
		if p.Source != "测试机场" {
			t.Fatalf("expected node source to match subscription name, got %q", p.Source)
		}
	}

	second, err := svc.AddSubscription(model.AddSubscriptionRequest{URL: srv.URL})
	if err != nil {
		t.Fatalf("add second sub without name: %v", err)
	}
	if second.Name != "测试机场 1" {
		t.Fatalf("expected unique auto name 测试机场 1, got %q", second.Name)
	}
}

func TestUpdateSubscriptionRenamesSourcesAndFetchesNewURL(t *testing.T) {
	firstHits := 0
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		firstHits++
		_, _ = w.Write([]byte("proxies:\n  - { name: OldNode, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n"))
	}))
	defer first.Close()
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("proxies:\n  - { name: NewNode, type: trojan, server: 2.2.2.2, port: 443, password: pw }\n"))
	}))
	defer second.Close()
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "bad gateway", http.StatusBadGateway)
	}))
	defer broken.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{Name: "Old", URL: first.URL})
	if err != nil {
		t.Fatalf("add sub: %v", err)
	}

	renamed, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed", URL: first.URL, AutoUpdate: true, IntervalHours: 6,
	})
	if err != nil {
		t.Fatalf("rename sub: %v", err)
	}
	if renamed.Name != "Renamed" || renamed.IntervalHours != 6 || !renamed.AutoUpdate {
		t.Fatalf("unexpected renamed sub: %+v", renamed)
	}
	if firstHits != 1 {
		t.Fatalf("rename should not refetch unchanged URL, hits=%d", firstHits)
	}
	for _, p := range svc.ListProxies() {
		if p.Source != "Renamed" {
			t.Fatalf("expected node source Renamed, got %q", p.Source)
		}
	}

	moved, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed 2", URL: second.URL, AutoUpdate: true, IntervalHours: 6,
	})
	if err != nil {
		t.Fatalf("update sub URL: %v", err)
	}
	if moved.Name != "Renamed 2" || moved.NodeCount != 1 {
		t.Fatalf("unexpected moved sub: %+v", moved)
	}
	proxies := svc.ListProxies()
	if len(proxies) != 1 || proxies[0].Name != "NewNode" || proxies[0].Source != "Renamed 2" {
		t.Fatalf("unexpected proxies after URL change: %+v", proxies)
	}

	if _, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Renamed 2", URL: broken.URL, AutoUpdate: true, IntervalHours: 6,
	}); err == nil {
		t.Fatalf("expected bad URL update to fail")
	}
	subs := svc.ListSubscriptions()
	if len(subs) != 1 || subs[0].URL != second.URL {
		t.Fatalf("bad URL update should roll back: %+v", subs)
	}
	proxies = svc.ListProxies()
	if len(proxies) != 1 || proxies[0].Name != "NewNode" || proxies[0].Source != "Renamed 2" {
		t.Fatalf("bad URL update should keep existing nodes: %+v", proxies)
	}
}

func TestSyncSubscriptionPreservesLatency(t *testing.T) {
	yamlBody := func(includeExtra bool) string {
		extra := ""
		if includeExtra {
			extra = "  - { name: NewTop, type: trojan, server: 9.9.9.9, port: 443, password: pw }\n"
		}
		return fmt.Sprintf("proxies:\n%s  - { name: HK-A, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n  - { name: JP-A, type: trojan, server: 2.2.2.2, port: 443, password: pw }\n", extra)
	}

	includeExtra := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(yamlBody(includeExtra)))
	}))
	defer srv.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{
		Name: "TestSub",
		URL:  srv.URL,
	})
	if err != nil {
		t.Fatalf("add sub: %v", err)
	}

	for _, p := range svc.ListProxies() {
		if p.Name == "HK-A" {
			svc.registry.SetNodeLatency(p.ID, 88, "", 1700000000)
		} else if p.Name == "JP-A" {
			svc.registry.SetNodeLatency(p.ID, -1, "timeout", 1700000000)
		}
	}

	// Shift node indices by inserting a new node at the top.
	includeExtra = true
	if _, err := svc.SyncSubscription(sub.ID); err != nil {
		t.Fatalf("sync sub: %v", err)
	}

	// In-memory runtime latency survives subscription sync.
	runtimeByName := make(map[string]model.ProxyNode)
	for _, p := range svc.ListProxies() {
		runtimeByName[p.Name] = p
	}
	if runtimeByName["HK-A"].Latency != 88 || runtimeByName["HK-A"].Status != "online" {
		t.Fatalf("HK-A lost runtime latency: %+v", runtimeByName["HK-A"])
	}
	if runtimeByName["JP-A"].Latency != -1 || runtimeByName["JP-A"].Status != "timeout" {
		t.Fatalf("JP-A lost runtime timeout status: %+v", runtimeByName["JP-A"])
	}
	if runtimeByName["NewTop"].Latency != 0 {
		t.Fatalf("NewTop should remain untested, got latency=%d", runtimeByName["NewTop"].Latency)
	}

	// Persisted config must not store latency information.
	reloaded, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("reload store: %v", err)
	}
	byName := make(map[string]model.ProxyNode)
	for _, p := range reloaded.Get().Proxies {
		byName[p.Name] = p
	}
	if byName["HK-A"].Latency != 0 || byName["HK-A"].Status != "unknown" {
		t.Fatalf("HK-A latency should not be persisted: %+v", byName["HK-A"])
	}
	if byName["JP-A"].Latency != 0 || byName["JP-A"].Status != "unknown" {
		t.Fatalf("JP-A timeout should not be persisted: %+v", byName["JP-A"])
	}
	if byName["NewTop"].Latency != 0 {
		t.Fatalf("NewTop should remain untested, got latency=%d", byName["NewTop"].Latency)
	}
}

func TestLatencyTestTimeoutForProxy(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	if err := store.Update(func(cfg *model.Config) error {
		cfg.Settings.LatencyTestTimeoutSec = 8
		cfg.Proxies = []model.ProxyNode{
			{
				ID:       "with-node-timeout",
				Name:     "SSH 30s",
				Protocol: "SSH",
				Host:     "example.com",
				Port:     22,
				Extra:    &model.ProxyExtra{TimeoutSec: 30},
			},
			{
				ID:       "with-zero-timeout",
				Name:     "SSH default",
				Protocol: "SSH",
				Host:     "example.com",
				Port:     22,
				Extra:    &model.ProxyExtra{TimeoutSec: 0},
			},
			{
				ID:       "without-extra",
				Name:     "SOCKS5",
				Protocol: "SOCKS5",
				Host:     "example.com",
				Port:     1080,
			},
		}
		return nil
	}); err != nil {
		t.Fatalf("update store: %v", err)
	}

	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	cases := []struct {
		id   string
		want time.Duration
	}{
		{"with-node-timeout", 30 * time.Second},
		{"with-zero-timeout", 8 * time.Second},
		{"without-extra", 8 * time.Second},
		{"missing", 8 * time.Second},
	}
	for _, tc := range cases {
		if got := svc.latencyTestTimeoutForProxy(tc.id); got != tc.want {
			t.Fatalf("latencyTestTimeoutForProxy(%q) = %v, want %v", tc.id, got, tc.want)
		}
	}

	if err := store.Update(func(cfg *model.Config) error {
		cfg.Settings.LatencyTestTimeoutSec = 0
		return nil
	}); err != nil {
		t.Fatalf("update global timeout: %v", err)
	}
	wantDefault := time.Duration(model.DefaultLatencyTestTimeoutSec) * time.Second
	if got := svc.latencyTestTimeoutForProxy("without-extra"); got != wantDefault {
		t.Fatalf("latencyTestTimeoutForProxy fallback = %v, want %v", got, wantDefault)
	}
	if got := svc.latencyTestTimeoutForProxy("with-node-timeout"); got != 30*time.Second {
		t.Fatalf("latencyTestTimeoutForProxy node override = %v, want 30s", got)
	}
}

func TestProxyGraphSaveCycleDeleteProtectionAndPreserveSlots(t *testing.T) {
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	p1, err := svc.SaveProxy(model.ProxyNode{Name: "N1", Protocol: "SOCKS5", Host: "1.1.1.1", Port: 1080})
	if err != nil {
		t.Fatalf("save proxy: %v", err)
	}

	lb1, err := svc.SaveGraph(model.ProxyGraph{
		Name: "lb1",
		Kind: model.GraphKindLoadBalance,
		Nodes: []model.GraphCanvasNode{
			{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: p1.ID, Weight: 2},
		},
		Edges: []model.GraphEdge{
			{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
			{ID: "e2", Source: "n1", Target: model.GraphExitNodeID},
		},
	})
	if err != nil {
		t.Fatalf("save lb1: %v", err)
	}

	chain0, err := svc.SaveGraph(model.ProxyGraph{
		Name: "chain0",
		Kind: model.GraphKindChain,
		Nodes: []model.GraphCanvasNode{
			{ID: "c1", Kind: model.CanvasNodeKindGraph, TargetID: lb1.ID},
		},
		Edges: []model.GraphEdge{
			{ID: "e1", Source: model.GraphEntryNodeID, Target: "c1"},
			{ID: "e2", Source: "c1", Target: model.GraphExitNodeID},
		},
	})
	if err != nil {
		t.Fatalf("save chain0: %v", err)
	}

	// Attempting to make lb1 reference chain0 must fail cycle check.
	cyclic := lb1
	cyclic.Nodes = append(cyclic.Nodes, model.GraphCanvasNode{
		ID: "bad", Kind: model.CanvasNodeKindGraph, TargetID: chain0.ID,
	})
	if _, err := svc.SaveGraph(cyclic); err == nil {
		t.Fatalf("expected cycle error when saving lb1 -> chain0")
	}

	// Deleting lb1 while referenced by chain0 must be blocked.
	if err := svc.DeleteGraph(lb1.ID); err == nil {
		t.Fatalf("expected deleting referenced lb1 to fail")
	}

	// Deleting a proxy referenced inside lb1 must preserve its canvas slot.
	if err := svc.DeleteProxy(p1.ID); err != nil {
		t.Fatalf("delete proxy: %v", err)
	}
	graphs := svc.ListGraphs()
	var reloadedLB *model.ProxyGraph
	for i := range graphs {
		if graphs[i].ID == lb1.ID {
			reloadedLB = &graphs[i]
		}
	}
	if reloadedLB == nil || len(reloadedLB.Nodes) != 1 || reloadedLB.Nodes[0].TargetID != p1.ID {
		t.Fatalf("expected deleted proxy slot preserved in lb1, got %+v", reloadedLB)
	}

	// Reference chain0 from a rule; deleting chain0 must be blocked.
	_ = store.Update(func(cfg *model.Config) error {
		cfg.Rules = append([]model.RoutingRule{
			{ID: "r-test", Name: "TestRule", Processes: []string{"curl"}, Dests: []string{"*"}, Target: chain0.ID, Enabled: true},
		}, cfg.Rules...)
		return nil
	})
	if err := svc.DeleteGraph(chain0.ID); err == nil {
		t.Fatalf("expected deleting rule-referenced chain0 to fail")
	}

	// Remove rule ref and reference chain0 from DNS DoH proxy; deleting must still be blocked.
	_ = store.Update(func(cfg *model.Config) error {
		cfg.Rules = cfg.Rules[1:]
		cfg.DNS.DohProxyID = chain0.ID
		return nil
	})
	if err := svc.DeleteGraph(chain0.ID); err == nil {
		t.Fatalf("expected deleting DNS-referenced chain0 to fail")
	}

	// Clear DNS ref -> chain0 can now be deleted, then lb1 can be deleted.
	_ = store.Update(func(cfg *model.Config) error {
		cfg.DNS.DohProxyID = "DIRECT"
		return nil
	})
	if err := svc.DeleteGraph(chain0.ID); err != nil {
		t.Fatalf("expected deleting unreferenced chain0 to succeed, got %v", err)
	}
	if err := svc.DeleteGraph(lb1.ID); err != nil {
		t.Fatalf("expected deleting unreferenced lb1 to succeed, got %v", err)
	}
}

func TestSubscriptionGraphsReadOnlyAndLifecycle(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`proxies:
  - { name: HK-A, type: trojan, server: 1.1.1.1, port: 443, password: pw }
  - { name: JP-A, type: trojan, server: 2.2.2.2, port: 443, password: pw }
proxy-groups:
  - { name: 节点选择, type: select, proxies: [自动选择, HK-A] }
  - { name: 故障转移, type: fallback, proxies: [HK-A, JP-A] }
  - { name: 自动选择, type: url-test, proxies: [HK-A, JP-A], url: "http://cp.cloudflare.com/generate_204", interval: 300, tolerance: 30 }
`))
	}))
	defer srv.Close()

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{Name: "Airport", URL: srv.URL})
	if err != nil {
		t.Fatalf("add sub: %v", err)
	}

	graphs := svc.ListGraphs()
	if len(graphs) != 1 {
		t.Fatalf("expected only 1 converted graph (select & fallback filtered out), got %d: %+v", len(graphs), graphs)
	}
	subGraph := graphs[0]
	if subGraph.SubscriptionID != sub.ID || subGraph.Name != "Airport · 自动选择" || len(subGraph.Nodes) != 2 {
		t.Fatalf("unexpected subscription graph: %+v", subGraph)
	}

	// Editing or deleting a subscription-managed graph directly must be rejected.
	if _, err := svc.SaveGraph(subGraph); err == nil {
		t.Fatalf("expected SaveGraph to reject read-only subscription graph")
	}
	if err := svc.DeleteGraph(subGraph.ID); err == nil {
		t.Fatalf("expected DeleteGraph to reject subscription-managed graph")
	}

	// Renaming the subscription updates the graph name & source cleanly.
	if _, err := svc.UpdateSubscription(model.Subscription{
		ID: sub.ID, Name: "Airport2", URL: srv.URL, AutoUpdate: false, IntervalHours: 12,
	}); err != nil {
		t.Fatalf("rename sub: %v", err)
	}
	graphs = svc.ListGraphs()
	if len(graphs) != 1 || graphs[0].Name != "Airport2 · 自动选择" || graphs[0].Source != "Airport2" {
		t.Fatalf("expected renamed subscription graph, got %+v", graphs)
	}

	// Deleting the subscription removes its generated graphs.
	if err := svc.DeleteSubscription(sub.ID); err != nil {
		t.Fatalf("delete sub: %v", err)
	}
	if got := svc.ListGraphs(); len(got) != 0 {
		t.Fatalf("expected subscription graphs removed on sub delete, got %+v", got)
	}
}

func TestSubscriptionFetchAndUpdateThroughProxy(t *testing.T) {
	var proxyHits atomic.Int64
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyHits.Add(1)
		if r.Method != http.MethodConnect {
			http.Error(w, "only CONNECT supported", http.StatusMethodNotAllowed)
			return
		}
		targetConn, err := net.DialTimeout("tcp", r.Host, 5*time.Second)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		hj, ok := w.(http.Hijacker)
		if !ok {
			_ = targetConn.Close()
			http.Error(w, "hijack unsupported", http.StatusInternalServerError)
			return
		}
		clientConn, _, err := hj.Hijack()
		if err != nil {
			_ = targetConn.Close()
			return
		}
		_, _ = clientConn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(targetConn, clientConn)
		}()
		go func() {
			defer func() { _ = targetConn.Close(); _ = clientConn.Close() }()
			_, _ = io.Copy(clientConn, targetConn)
		}()
	}))
	defer proxySrv.Close()

	subSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("proxies:\n  - { name: ProxiedNode, type: trojan, server: 1.1.1.1, port: 443, password: pw }\n"))
	}))
	defer subSrv.Close()

	host, portStr, err := net.SplitHostPort(proxySrv.Listener.Addr().String())
	if err != nil {
		t.Fatalf("split proxy addr: %v", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("parse proxy port: %v", err)
	}

	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())

	pNode, err := svc.SaveProxy(model.ProxyNode{
		Name:     "Local HTTP Proxy",
		Protocol: "HTTP",
		Host:     host,
		Port:     port,
	})
	if err != nil {
		t.Fatalf("save proxy: %v", err)
	}

	// 1. AddSubscription routes through configured ProxyID and persists it.
	sub, err := svc.AddSubscription(model.AddSubscriptionRequest{
		Name:    "ViaProxy",
		URL:     subSrv.URL,
		ProxyID: pNode.ID,
	})
	if err != nil {
		t.Fatalf("add subscription via proxy: %v", err)
	}
	if sub.ProxyID != pNode.ID {
		t.Fatalf("expected saved ProxyID=%q, got %q", pNode.ID, sub.ProxyID)
	}
	hitsAfterAdd := proxyHits.Load()
	if hitsAfterAdd == 0 {
		t.Fatalf("expected AddSubscription to route through proxy")
	}

	// 2. SyncSubscription routes through saved ProxyID.
	if _, err := svc.SyncSubscription(sub.ID); err != nil {
		t.Fatalf("sync subscription via proxy: %v", err)
	}
	hitsAfterSync := proxyHits.Load()
	if hitsAfterSync <= hitsAfterAdd {
		t.Fatalf("expected SyncSubscription to route through proxy (before=%d after=%d)", hitsAfterAdd, hitsAfterSync)
	}

	// 3. Reject setting ProxyID to REJECT.
	bad := sub
	bad.ProxyID = "REJECT"
	if _, err := svc.UpdateSubscription(bad); err == nil {
		t.Fatalf("expected REJECT ProxyID to be rejected")
	}

	// 4. Switching ProxyID to DIRECT normalizes to "" and syncs directly.
	direct := sub
	direct.ProxyID = "DIRECT"
	updated, err := svc.UpdateSubscription(direct)
	if err != nil {
		t.Fatalf("update subscription to DIRECT: %v", err)
	}
	if updated.ProxyID != "" {
		t.Fatalf("expected DIRECT normalized to empty ProxyID, got %q", updated.ProxyID)
	}
	if _, err := svc.SyncSubscription(sub.ID); err != nil {
		t.Fatalf("sync subscription direct: %v", err)
	}
	if proxyHits.Load() != hitsAfterSync {
		t.Fatalf("expected direct sync not to hit proxy (expected %d, got %d)", hitsAfterSync, proxyHits.Load())
	}

	// 5. Deleting a ProxyGraph referenced by a subscription's ProxyID must be blocked.
	g, err := svc.SaveGraph(model.ProxyGraph{
		Name: "SubUpdateGraph",
		Kind: model.GraphKindLoadBalance,
		Nodes: []model.GraphCanvasNode{
			{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: pNode.ID},
		},
		Edges: []model.GraphEdge{
			{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
			{ID: "e2", Source: "n1", Target: model.GraphExitNodeID},
		},
	})
	if err != nil {
		t.Fatalf("save graph: %v", err)
	}
	withGraph := updated
	withGraph.ProxyID = g.ID
	if _, err := svc.UpdateSubscription(withGraph); err != nil {
		t.Fatalf("update subscription to graph proxy: %v", err)
	}
	if err := svc.DeleteGraph(g.ID); err == nil {
		t.Fatalf("expected deleting graph referenced by subscription ProxyID to fail")
	}
}

func TestUniqueSubscriptionNameAndStrictIDMatching(t *testing.T) {
	existing := []model.Subscription{
		{ID: "sub-1", Name: "Airport"},
		{ID: "sub-2", Name: "Airport 1"},
	}
	if got := uniqueSubscriptionName("Airport", existing, ""); got != "Airport 2" {
		t.Fatalf("expected Airport 2, got %q", got)
	}
	if got := uniqueSubscriptionName("Airport", existing, "sub-1"); got != "Airport" {
		t.Fatalf("expected keeping own name Airport, got %q", got)
	}
	if got := autoSubscriptionName("Airport", "https://example.com/sub", existing); got != "Airport 2" {
		t.Fatalf("expected autoSubscriptionName Airport 2, got %q", got)
	}

	store, err := config.NewStore(filepath.Join(t.TempDir(), "config.json"))
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	svc := NewProxyService(store, proxy.NewRegistry(nil), subscription.NewManager())
	if err := svc.store.Update(func(cfg *model.Config) error {
		cfg.Subscriptions = []model.Subscription{
			{ID: "sub-a", Name: "SharedName", URL: "https://example.com/a"},
			{ID: "sub-b", Name: "SharedName", URL: "https://example.com/b"},
		}
		cfg.Proxies = []model.ProxyNode{
			{ID: "p-a", Name: "HK", Protocol: "SOCKS5", Host: "1.1.1.1", Port: 1080, Source: "SharedName", SubscriptionID: "sub-a"},
			{ID: "p-b", Name: "HK", Protocol: "SOCKS5", Host: "2.2.2.2", Port: 1080, Source: "SharedName", SubscriptionID: "sub-b"},
		}
		return nil
	}); err != nil {
		t.Fatalf("seed store: %v", err)
	}

	if err := svc.DeleteSubscription("sub-a"); err != nil {
		t.Fatalf("DeleteSubscription failed: %v", err)
	}
	proxies := svc.store.Get().Proxies
	if len(proxies) != 1 || proxies[0].ID != "p-b" {
		t.Fatalf("expected only p-b to remain, got %+v", proxies)
	}
}
