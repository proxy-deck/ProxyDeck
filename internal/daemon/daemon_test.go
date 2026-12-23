package daemon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"proxydeck/internal/config"
)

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
	fetched, err := cli.FetchSubscription(context.Background(), subSrv.URL, "sub-test", "Test Sub", 5*time.Second)
	if err != nil {
		t.Fatalf("FetchSubscription failed: %v", err)
	}
	if len(fetched.Nodes) != 1 || fetched.Nodes[0].Name != "TestNode" || fetched.Nodes[0].SubscriptionID != "sub-test" {
		t.Fatalf("unexpected fetched nodes: %+v", fetched.Nodes)
	}
	if fetched.UsedGB != 1 || fetched.TotalGB != 2 || fetched.ExpireDate == "" || fetched.FetchedAt == 0 {
		t.Fatalf("unexpected fetched metadata: %+v", fetched)
	}

	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(2 * time.Second):
			_, _ = w.Write([]byte("proxies:\n  - name: Slow\n    type: socks5\n    server: 127.0.0.1\n    port: 1080\n"))
		case <-r.Context().Done():
		}
	}))
	defer slowSrv.Close()
	if _, err := cli.FetchSubscription(context.Background(), slowSrv.URL, "sub-slow", "Slow Sub", 100*time.Millisecond); err == nil {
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
