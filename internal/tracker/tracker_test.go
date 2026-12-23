package tracker

import (
	"net"
	"testing"

	"proxydeck/internal/model"
)

func TestTrackerLifecycleAndClose(t *testing.T) {
	trk := NewTracker(5)
	c1, c2 := net.Pipe()
	defer func() { _ = c2.Close() }()

	id, addBytes, done := trk.Register(model.ActiveConnection{
		Process:  "curl",
		PID:      4242,
		Domain:   "example.com",
		Port:     443,
		Protocol: "TCP",
		Target:   "DIRECT",
	}, func() { _ = c1.Close() })

	addBytes(1200, 4800)
	list := trk.ActiveList()
	if len(list) != 1 || list[0].ID != id || list[0].UpBytes != 1200 || list[0].DownBytes != 4800 {
		t.Fatalf("unexpected active list: %+v", list)
	}

	if closed := trk.CloseByPID(4242); closed != 1 {
		t.Fatalf("expected 1 closed by PID, got %d", closed)
	}
	done()

	if len(trk.ActiveList()) != 0 {
		t.Fatalf("expected empty active list after close")
	}

	for i := 0; i < 8; i++ {
		trk.AddLog(model.ConnectionLog{Process: "curl", Action: "PROXY"})
	}
	if len(trk.ListLogs()) != 5 {
		t.Fatalf("expected retention cap 5, got %d", len(trk.ListLogs()))
	}
}
