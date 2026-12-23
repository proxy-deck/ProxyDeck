package daemon

import (
	"context"
	"path/filepath"
	"testing"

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
