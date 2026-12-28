package daemon

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
)

func startTestConnectProxy(t *testing.T) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var hits atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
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
	t.Cleanup(srv.Close)
	return srv, &hits
}

func TestDaemonIPCServerAndClient(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "helper.sock")
	srv, err := NewServer(sock)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if err := srv.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = srv.Stop() }()

	cli := NewClient(sock)
	if !cli.IsRunning() {
		t.Fatalf("expected daemon IsRunning() == true")
	}

	ping, err := cli.Ping(context.Background())
	if err != nil || !ping.OK {
		t.Fatalf("Ping failed: %+v err=%v", ping, err)
	}

	cfg := config.DefaultConfig()
	if err := cli.SyncConfig(context.Background(), cfg); err != nil {
		t.Fatalf("SyncConfig failed: %v", err)
	}

	snap, err := cli.GetTelemetry(context.Background())
	if err != nil {
		t.Fatalf("GetTelemetry failed: %v", err)
	}
	if snap.TunRunning {
		t.Fatalf("expected tunRunning == false initially")
	}

	hist, err := cli.GetTrafficHistory(context.Background(), "1m")
	if err != nil || len(hist) == 0 {
		t.Fatalf("GetTrafficHistory failed: len=%d err=%v", len(hist), err)
	}

	latency, err := cli.TestProxyLatency(context.Background(), []string{"missing-node"}, 1, 5*time.Second)
	if err != nil || len(latency) != 1 || latency[0].Error != "node not found" {
		t.Fatalf("TestProxyLatency failed: %+v err=%v", latency, err)
	}

	subSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Subscription-Userinfo", "upload=0; download=1073741824; total=2147483648; expire=1735689600")
		_, _ = w.Write([]byte("proxies:\n  - name: TestNode\n    type: socks5\n    server: 127.0.0.1\n    port: 1080\n"))
	}))
	defer subSrv.Close()
	fetched, err := cli.FetchSubscription(context.Background(), subSrv.URL, "sub-test", "Test Sub", "", 5*time.Second)
	if err != nil {
		t.Fatalf("FetchSubscription failed: %v", err)
	}
	if len(fetched.Nodes) != 1 || fetched.Nodes[0].Name != "TestNode" || fetched.Nodes[0].SubscriptionID != "sub-test" {
		t.Fatalf("unexpected fetched nodes: %+v", fetched.Nodes)
	}
	if fetched.UsedGB != 1 || fetched.TotalGB != 2 || fetched.ExpireDate == "" || fetched.FetchedAt == 0 {
		t.Fatalf("unexpected fetched metadata: %+v", fetched)
	}

	proxySrv, proxyHits := startTestConnectProxy(t)
	proxyHost, proxyPortStr, err := net.SplitHostPort(proxySrv.Listener.Addr().String())
	if err != nil {
		t.Fatalf("split proxy addr: %v", err)
	}
	proxyPort, _ := net.LookupPort("tcp", proxyPortStr)
	cfgWithProxy := config.DefaultConfig()
	cfgWithProxy.Proxies = []model.ProxyNode{
		{
			ID:       "p-http-test",
			Name:     "Local HTTP Proxy",
			Protocol: "HTTP",
			Host:     proxyHost,
			Port:     proxyPort,
			Source:   "手动添加",
			Status:   "unknown",
		},
	}
	if err := cli.SyncConfig(context.Background(), cfgWithProxy); err != nil {
		t.Fatalf("SyncConfig with proxy failed: %v", err)
	}
	proxiedFetched, err := cli.FetchSubscription(context.Background(), subSrv.URL, "sub-proxied", "Proxied Sub", "p-http-test", 5*time.Second)
	if err != nil {
		t.Fatalf("FetchSubscription via proxy failed: %v", err)
	}
	if len(proxiedFetched.Nodes) != 1 || proxiedFetched.Nodes[0].SubscriptionID != "sub-proxied" {
		t.Fatalf("unexpected proxied fetched nodes: %+v", proxiedFetched.Nodes)
	}
	if proxyHits.Load() == 0 {
		t.Fatalf("expected daemon subscription fetch to route through configured proxy")
	}
	if _, err := cli.FetchSubscription(context.Background(), subSrv.URL, "sub-bad", "Bad", "missing-proxy", 5*time.Second); err == nil {
		t.Fatalf("expected unknown proxyID to return error")
	}
	if _, err := cli.FetchSubscription(context.Background(), subSrv.URL, "sub-rej", "Rej", "REJECT", 5*time.Second); err == nil {
		t.Fatalf("expected REJECT proxyID to return error")
	}

	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(2 * time.Second):
			_, _ = w.Write([]byte("proxies:\n  - name: Slow\n    type: socks5\n    server: 127.0.0.1\n    port: 1080\n"))
		case <-r.Context().Done():
		}
	}))
	defer slowSrv.Close()
	if _, err := cli.FetchSubscription(context.Background(), slowSrv.URL, "sub-slow", "Slow Sub", "", 100*time.Millisecond); err == nil {
		t.Fatalf("expected request timeout to be honored by helper")
	}

	if _, err := cli.CloseAllConnections(context.Background()); err != nil {
		t.Fatalf("CloseAllConnections failed: %v", err)
	}
	if err := cli.ClearConnLogs(context.Background()); err != nil {
		t.Fatalf("ClearConnLogs failed: %v", err)
	}
	if err := cli.ClearDNSLogs(context.Background()); err != nil {
		t.Fatalf("ClearDNSLogs failed: %v", err)
	}
	if err := cli.ClearDNSCache(context.Background()); err != nil {
		t.Fatalf("ClearDNSCache failed: %v", err)
	}
}

func TestDaemonGraphTestStream(t *testing.T) {
	tmpDir := t.TempDir()
	sock := filepath.Join(tmpDir, "h.sock")
	srv, err := NewServer(sock)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if err := srv.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = srv.Stop() }()

	cli := NewClient(sock)
	cfg := config.DefaultConfig()
	cfg.Proxies = []model.ProxyNode{
		{ID: "p-dead", Name: "Dead", Protocol: "SOCKS5", Host: "127.0.0.1", Port: 1},
	}
	cfg.ProxyGraphs = []model.ProxyGraph{
		{
			ID:   "ch-stream",
			Name: "StreamChain",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: "DIRECT"},
				{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: "p-dead"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
				{ID: "e2", Source: "n1", Target: "n2"},
				{ID: "e3", Source: "n2", Target: model.GraphExitNodeID},
			},
		},
	}
	if err := cli.SyncConfig(context.Background(), cfg); err != nil {
		t.Fatalf("SyncConfig: %v", err)
	}

	var seenPhases []string
	res, err := cli.TestGraphLatencyStream(
		context.Background(),
		"ch-stream",
		"tcp",
		"127.0.0.1:1",
		2*time.Second,
		model.GraphTestOptions{RunID: "stream-1", StepByStep: true},
		func(ev model.GraphTestProgress) {
			seenPhases = append(seenPhases, ev.Phase)
		},
	)
	if err != nil {
		t.Fatalf("TestGraphLatencyStream: %v", err)
	}
	if len(seenPhases) < 2 || seenPhases[len(seenPhases)-1] != "done" {
		t.Fatalf("expected streamed start/step/done phases, got %v", seenPhases)
	}
	if res.RunID != "stream-1" || res.Latency > 0 {
		t.Fatalf("unexpected stream result: %+v", res)
	}
	if len(res.EdgeResults) != 3 {
		t.Fatalf("expected 3 edge results, got %+v", res.EdgeResults)
	}
	// Ensure logRequestMiddleware's statusRecorder preserves http.Flusher for real-time NDJSON streaming.
	var _ http.Flusher = (*statusRecorder)(nil)
}

func TestDaemonSecurityHardening(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "sec.sock")
	srv, err := NewServer(sock)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if err := srv.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = srv.Stop() }()

	cli := NewClient(sock)

	// 1. Refuse killing untracked PIDs.
	var killResp ErrorResponse
	if err := cli.doJSON(context.Background(), http.MethodPost, "/v1/conn/kill-pid", PIDRequest{PID: 999999}, &killResp); err == nil {
		t.Fatalf("expected kill-pid for untracked PID to fail")
	}

	// 2. Reject oversized body on default endpoint (> 1 MiB).
	bigPayload := make([]byte, maxDefaultBodyBytes+1024)
	for i := range bigPayload {
		bigPayload[i] = 'a'
	}
	var dummy map[string]any
	if err := cli.doJSON(context.Background(), http.MethodPost, "/v1/conn/close", IDRequest{ID: string(bigPayload)}, &dummy); err == nil {
		t.Fatalf("expected oversized request body to be rejected")
	}
}

func TestDaemonTokenAndPeerExeAuth(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "auth.sock")
	srv, err := NewServer(sock)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	myExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	myExe = canonicalExePath(myExe)
	myHash, err := computeFileSHA256(myExe)
	if err != nil {
		t.Fatalf("computeFileSHA256: %v", err)
	}
	myUID := uint32(os.Getuid())
	const validToken = "test-secret-token"
	srv.SetTrust(&ClientTrust{
		Token:            validToken,
		AllowedExePath:   myExe,
		AllowedExeSHA256: myHash,
		AllowedUID:       &myUID,
	})
	if err := srv.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() { _ = srv.Stop() }()

	cli := NewClient(sock)
	cli.SetToken("")
	cfg := config.DefaultConfig()

	// 1. /v1/ping stays reachable without token, and reports authError.
	if ping, err := cli.Ping(context.Background()); err != nil {
		t.Fatalf("expected /v1/ping without token to succeed, got %v", err)
	} else if !ping.OK || ping.AuthError == "" {
		t.Fatalf("expected /v1/ping without token to report authError, got %+v", ping)
	}

	// 2. Missing token -> rejected (401).
	cli.SetToken("invalid")
	if err := cli.SyncConfig(context.Background(), cfg); err == nil {
		t.Fatalf("expected SyncConfig with wrong token to fail")
	}

	// 3. Valid token + matching exe path + matching SHA-256 -> succeeds, and /v1/ping reports empty authError.
	cli.SetToken(validToken)
	if ping, err := cli.Ping(context.Background()); err != nil || ping.AuthError != "" {
		t.Fatalf("expected /v1/ping with valid auth to have empty authError, got ping=%+v err=%v", ping, err)
	}
	if err := cli.SyncConfig(context.Background(), cfg); err != nil {
		t.Fatalf("expected SyncConfig with valid token & matching exe to succeed, got %v", err)
	}

	// 4. Wrong AllowedExeSHA256 -> rejected (403).
	srv.SetTrust(&ClientTrust{
		Token:            validToken,
		AllowedExePath:   myExe,
		AllowedExeSHA256: "0000000000000000000000000000000000000000000000000000000000000000",
		AllowedUID:       &myUID,
	})
	if err := cli.SyncConfig(context.Background(), cfg); err == nil {
		t.Fatalf("expected SyncConfig with mismatched exe SHA-256 to fail")
	}
	if ping, err := cli.Ping(context.Background()); err != nil || ping.AuthError == "" {
		t.Fatalf("expected /v1/ping with mismatched exe SHA-256 to report authError, got ping=%+v err=%v", ping, err)
	}

	// 5. Wrong AllowedExePath -> rejected (403).
	srv.SetTrust(&ClientTrust{
		Token:            validToken,
		AllowedExePath:   "/nonexistent/ProxyDeck",
		AllowedExeSHA256: myHash,
		AllowedUID:       &myUID,
	})
	if err := cli.SyncConfig(context.Background(), cfg); err == nil {
		t.Fatalf("expected SyncConfig with mismatched exe path to fail")
	}

	// 6. On darwin as non-root, reject root-owned SSH PrivateKeyPath (/etc/hosts).
	if runtime.GOOS == "darwin" && os.Getuid() != 0 {
		srv.SetTrust(&ClientTrust{
			Token:            validToken,
			AllowedExePath:   myExe,
			AllowedExeSHA256: myHash,
			AllowedUID:       &myUID,
		})
		badCfg := config.DefaultConfig()
		badCfg.Proxies = append(badCfg.Proxies, model.ProxyNode{
			ID:             "evil-ssh",
			Name:           "EvilSSH",
			Protocol:       "SSH",
			Host:           "127.0.0.1",
			Port:           22,
			AuthType:       "PrivateKey",
			PrivateKeyPath: "/etc/hosts",
		})
		if err := cli.SyncConfig(context.Background(), badCfg); err == nil {
			t.Fatalf("expected SyncConfig with root-owned SSH PrivateKeyPath to fail")
		}
	}
}
