package tracker

import (
	"net"
	"path/filepath"
	"testing"
	"time"

	"proxydeck/internal/model"
	"proxydeck/internal/storage"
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

func TestTrackerQueryLogsAggregatesRepeats(t *testing.T) {
	trk := NewTracker(10)
	trk.AddLog(model.ConnectionLog{Time: "10:00:01", Process: "claude.exe", PID: 1, Domain: "api.anthropic.com", Port: 443, Action: "REJECT", Reason: "rule"})
	trk.AddLog(model.ConnectionLog{Time: "10:00:02", Process: "claude.exe", PID: 2, Domain: "api.anthropic.com", Port: 443, Action: "REJECT", Reason: "rule"})
	trk.AddLog(model.ConnectionLog{Time: "10:00:03", Process: "chrome.exe", PID: 3, Domain: "api.anthropic.com", Port: 443, Action: "PROXY", Reason: "rule"})
	trk.AddLog(model.ConnectionLog{Time: "10:00:04", Process: "claude.exe", PID: 4, Domain: "downloads.claude.ai", Port: 443, Action: "REJECT", Reason: "rule"})

	page := trk.QueryLogs(model.ConnectionLogQuery{Limit: 100})
	if page.Total != 4 || page.AllTotal != 4 || page.GroupTotal != 2 || len(page.Items) != 2 {
		t.Fatalf("unexpected aggregated page: %+v", page)
	}
	if page.Items[0].Process != "claude.exe" || page.Items[1].Process != "chrome.exe" {
		t.Fatalf("expected newest group first, got %+v / %+v", page.Items[0], page.Items[1])
	}
	group := page.Items[0]
	if group.Count != 3 || group.Time != "10:00:04" || group.FirstTime != "10:00:01" || group.PID != 4 {
		t.Fatalf("unexpected aggregated group: %+v", group)
	}
	if len(group.Destinations) != 2 {
		t.Fatalf("expected 2 destinations, got %+v", group.Destinations)
	}
	top := group.Destinations[0]
	if top.Domain != "api.anthropic.com" || top.Count != 2 || top.Time != "10:00:02" || top.FirstTime != "10:00:01" {
		t.Fatalf("unexpected top destination: %+v", top)
	}
	if group.Destinations[1].Domain != "downloads.claude.ai" || group.Destinations[1].Count != 1 {
		t.Fatalf("unexpected second destination: %+v", group.Destinations[1])
	}

	filtered := trk.QueryLogs(model.ConnectionLogQuery{Action: "REJECT", Limit: 100})
	if filtered.Total != 3 || filtered.GroupTotal != 1 || len(filtered.Items) != 1 || filtered.Items[0].Count != 3 {
		t.Fatalf("unexpected filtered aggregated page: %+v", filtered)
	}

	limited := trk.QueryLogs(model.ConnectionLogQuery{Limit: 1})
	if limited.GroupTotal != 2 || len(limited.Items) != 1 {
		t.Fatalf("unexpected limited aggregated page: %+v", limited)
	}

	trk.AddLog(model.ConnectionLog{Time: "10:00:05", Process: "safari", PID: 5, Domain: "apple.com", Port: 443, Action: "DIRECT", Reason: "default"})

	proxied := trk.QueryLogs(model.ConnectionLogQuery{Action: "PROXY", Limit: 100})
	if proxied.Total != 1 || proxied.ProxyCount != 1 || proxied.DirectCount != 1 || proxied.BlockedCount != 3 || proxied.Items[0].Process != "chrome.exe" {
		t.Fatalf("unexpected proxied page: %+v", proxied)
	}

	direct := trk.QueryLogs(model.ConnectionLogQuery{Action: "DIRECT", Limit: 100})
	if direct.Total != 1 || direct.ProxyCount != 1 || direct.DirectCount != 1 || direct.BlockedCount != 3 || direct.Items[0].Process != "safari" {
		t.Fatalf("unexpected direct page: %+v", direct)
	}
}

type closeWriteMockConn struct {
	net.Conn
	called bool
}

func (m *closeWriteMockConn) CloseWrite() error {
	m.called = true
	return nil
}

func TestTrackedConnForwardsCloseWrite(t *testing.T) {
	c1, c2 := net.Pipe()
	defer func() { _ = c1.Close(); _ = c2.Close() }()
	mock := &closeWriteMockConn{Conn: c1}
	trk := NewTracker(5)
	wrapped := trk.TrackConn(mock, func(_, _ int64) {})
	cw, ok := wrapped.(interface{ CloseWrite() error })
	if !ok {
		t.Fatalf("expected trackedConn to implement CloseWrite() error")
	}
	if err := cw.CloseWrite(); err != nil {
		t.Fatalf("CloseWrite returned error: %v", err)
	}
	if !mock.called {
		t.Fatalf("expected CloseWrite to delegate to underlying conn")
	}
}

func TestTrafficStatsPersistAndReset(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "test.db")
	db, err := storage.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer func() { _ = db.Close() }()

	trk := NewTracker(5)
	trk.SetDB(db)

	_, addBytes1, done1 := trk.Register(model.ActiveConnection{Process: "app", Domain: "a.com", Port: 443}, nil)
	addBytes1(100, 200)
	done1()

	_, addBytes2, done2 := trk.Register(model.ActiveConnection{Process: "app", Domain: "b.com", Port: 443}, nil)
	addBytes2(50, 75)

	// Flush saves closed + active bytes.
	trk.FlushTrafficStats()
	up, down, err := db.LoadTrafficStats()
	if err != nil {
		t.Fatalf("load traffic stats: %v", err)
	}
	if up != 150 || down != 275 {
		t.Fatalf("expected persisted 150/275, got %d/%d", up, down)
	}

	// Simulate restart: a new tracker loads the persisted totals.
	trk2 := NewTracker(5)
	trk2.SetDB(db)
	snap := trk2.sample(time.Now(), nil, nil)
	if snap.TotalUpBytes != 150 || snap.TotalDownBytes != 275 {
		t.Fatalf("expected restored 150/275, got %d/%d", snap.TotalUpBytes, snap.TotalDownBytes)
	}

	// Reset on trk while conn2 is still active zeroes totals immediately and in DB.
	trk.ResetTrafficStats()
	snap = trk.sample(time.Now(), nil, nil)
	if snap.TotalUpBytes != 0 || snap.TotalDownBytes != 0 {
		t.Fatalf("expected 0/0 right after reset, got %d/%d", snap.TotalUpBytes, snap.TotalDownBytes)
	}
	up, down, err = db.LoadTrafficStats()
	if err != nil {
		t.Fatalf("load traffic stats after reset: %v", err)
	}
	if up != 0 || down != 0 {
		t.Fatalf("expected persisted 0/0 after reset, got %d/%d", up, down)
	}

	// Subsequent traffic on the still-active connection counts cleanly after reset.
	addBytes2(20, 30)
	snap = trk.sample(time.Now(), nil, nil)
	if snap.TotalUpBytes != 20 || snap.TotalDownBytes != 30 {
		t.Fatalf("expected 20/30 after post-reset bytes, got %d/%d", snap.TotalUpBytes, snap.TotalDownBytes)
	}
	done2()
	snap = trk.sample(time.Now(), nil, nil)
	if snap.TotalUpBytes != 20 || snap.TotalDownBytes != 30 {
		t.Fatalf("expected 20/30 after closing conn2, got %d/%d", snap.TotalUpBytes, snap.TotalDownBytes)
	}
	trk.FlushTrafficStats()
	up, down, err = db.LoadTrafficStats()
	if err != nil {
		t.Fatalf("load traffic stats after flush: %v", err)
	}
	if up != 20 || down != 30 {
		t.Fatalf("expected persisted 20/30 after flush, got %d/%d", up, down)
	}
}
