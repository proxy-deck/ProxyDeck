package tracker

import (
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"proxydeck/internal/model"
	"proxydeck/internal/storage"
)

type trackedEntry struct {
	info      model.ActiveConnection
	upBytes   atomic.Int64
	downBytes atomic.Int64
	lastUp    int64
	lastDown  int64
	upRate    atomic.Int64
	downRate  atomic.Int64
	cancel    func()
}

// Tracker records active connections, byte counters, multi-window throughput, and connection logs.
type Tracker struct {
	mu           sync.RWMutex
	conns        map[string]*trackedEntry
	logs         []model.ConnectionLog
	logRetention int
	db           *storage.DB
	seq          atomic.Int64
	logSeq       atomic.Int64

	totalUpBase   atomic.Int64
	totalDownBase atomic.Int64
	aggUpRate     atomic.Int64
	aggDownRate   atomic.Int64
	lastSavedUp   int64
	lastSavedDown int64
	lastPersistAt time.Time

	hist1m  []model.TrafficPoint
	hist5m  []model.TrafficPoint
	hist15m []model.TrafficPoint
	hist1h  []model.TrafficPoint
	tickCnt int

	stopCh chan struct{}
	once   sync.Once
}

func NewTracker(logRetention int) *Tracker {
	if logRetention <= 0 {
		logRetention = storage.DefaultLogMaxRows
	}
	t := &Tracker{
		conns:        make(map[string]*trackedEntry),
		logRetention: logRetention,
		stopCh:       make(chan struct{}),
	}
	now := time.Now()
	t.hist1m = seedEmptySeries(now, 20, 3*time.Second, "15:04:05")
	t.hist5m = seedEmptySeries(now, 20, 15*time.Second, "15:04:05")
	t.hist15m = seedEmptySeries(now, 20, 45*time.Second, "15:04")
	t.hist1h = seedEmptySeries(now, 24, 150*time.Second, "15:04")
	return t
}

const trafficPersistInterval = 5 * time.Second

// SetDB attaches a SQLite store for durable connection log and traffic counter persistence.
func (t *Tracker) SetDB(db *storage.DB) {
	t.mu.Lock()
	t.db = db
	limit := t.logRetention
	t.mu.Unlock()
	if db != nil {
		if limit > 0 {
			db.SetMaxLogs(limit)
		}
		if up, down, err := db.LoadTrafficStats(); err == nil {
			t.mu.Lock()
			t.totalUpBase.Store(up)
			t.totalDownBase.Store(down)
			t.lastSavedUp = up
			t.lastSavedDown = down
			t.lastPersistAt = time.Now()
			t.mu.Unlock()
		}
	}
}

// ResetTrafficStats resets cumulative upload and download counters to zero (in memory and SQLite).
func (t *Tracker) ResetTrafficStats() {
	var activeUp, activeDown int64
	t.mu.Lock()
	for _, e := range t.conns {
		activeUp += e.upBytes.Load()
		activeDown += e.downBytes.Load()
	}
	// Offset active connections so displayed totals drop to 0 immediately without
	// altering per-connection byte counters, and transfer cleanly when they close.
	t.totalUpBase.Store(-activeUp)
	t.totalDownBase.Store(-activeDown)
	t.lastSavedUp = 0
	t.lastSavedDown = 0
	t.lastPersistAt = time.Now()
	db := t.db
	t.mu.Unlock()
	if db != nil {
		_ = db.SaveTrafficStats(0, 0)
	}
}

// FlushTrafficStats immediately persists cumulative counters to SQLite if they have changed.
func (t *Tracker) FlushTrafficStats() {
	var activeUp, activeDown int64
	t.mu.Lock()
	db := t.db
	if db == nil {
		t.mu.Unlock()
		return
	}
	for _, e := range t.conns {
		activeUp += e.upBytes.Load()
		activeDown += e.downBytes.Load()
	}
	totalUp := t.totalUpBase.Load() + activeUp
	totalDown := t.totalDownBase.Load() + activeDown
	if totalUp < 0 {
		totalUp = 0
	}
	if totalDown < 0 {
		totalDown = 0
	}
	if totalUp == t.lastSavedUp && totalDown == t.lastSavedDown {
		t.mu.Unlock()
		return
	}
	t.lastSavedUp = totalUp
	t.lastSavedDown = totalDown
	t.lastPersistAt = time.Now()
	t.mu.Unlock()
	_ = db.SaveTrafficStats(totalUp, totalDown)
}

func seedEmptySeries(now time.Time, count int, step time.Duration, layout string) []model.TrafficPoint {
	out := make([]model.TrafficPoint, count)
	for i := 0; i < count; i++ {
		ts := now.Add(-time.Duration(count-1-i) * step)
		out[i] = model.TrafficPoint{Time: ts.Format(layout), Up: 0, Down: 0}
	}
	return out
}

func (t *Tracker) SetLogRetention(limit int) {
	if limit <= 0 {
		limit = storage.DefaultLogMaxRows
	}
	if limit > storage.DefaultLogMaxRows {
		limit = storage.DefaultLogMaxRows
	}
	t.mu.Lock()
	t.logRetention = limit
	if len(t.logs) > limit {
		t.logs = t.logs[:limit]
	}
	db := t.db
	t.mu.Unlock()
	if db != nil {
		db.SetMaxLogs(limit)
	}
}

// Start begins the 1-second telemetry sampling loop.
func (t *Tracker) Start(isTunRunning func() bool, ruleHitsFn func() map[string]int64, onSnapshot func(model.TelemetrySnapshot)) {
	go func() {
		ticker := time.NewTicker(1 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-t.stopCh:
				return
			case now := <-ticker.C:
				snap := t.sample(now, isTunRunning, ruleHitsFn)
				if onSnapshot != nil {
					onSnapshot(snap)
				}
			}
		}
	}()
}

// Stop terminates the sampling loop and flushes cumulative traffic stats.
func (t *Tracker) Stop() {
	t.once.Do(func() {
		close(t.stopCh)
		t.FlushTrafficStats()
	})
}

func (t *Tracker) sample(now time.Time, isTunRunning func() bool, ruleHitsFn func() map[string]int64) model.TelemetrySnapshot {
	var totalUpRate, totalDownRate int64
	var activeUp, activeDown int64

	t.mu.Lock()
	conns := make([]model.ActiveConnection, 0, len(t.conns))
	for _, e := range t.conns {
		u := e.upBytes.Load()
		d := e.downBytes.Load()
		ur := u - e.lastUp
		dr := d - e.lastDown
		if ur < 0 {
			ur = 0
		}
		if dr < 0 {
			dr = 0
		}
		e.lastUp = u
		e.lastDown = d
		e.upRate.Store(ur)
		e.downRate.Store(dr)
		totalUpRate += ur
		totalDownRate += dr
		activeUp += u
		activeDown += d

		cp := e.info
		cp.UpBytes = u
		cp.DownBytes = d
		cp.UpRate = ur
		cp.DownRate = dr
		cp.DurationSec = int64(now.Unix() - cp.StartTimeUnix)
		if cp.DurationSec < 0 {
			cp.DurationSec = 0
		}
		conns = append(conns, cp)
	}

	t.aggUpRate.Store(totalUpRate)
	t.aggDownRate.Store(totalDownRate)

	pt := model.TrafficPoint{
		Time: now.Format("15:04:05"),
		Up:   totalUpRate / 1024,
		Down: totalDownRate / 1024,
	}
	t.hist1m = appendRing(t.hist1m, pt, 20)
	t.tickCnt++
	if t.tickCnt%15 == 0 {
		t.hist5m = appendRing(t.hist5m, pt, 20)
	}
	if t.tickCnt%45 == 0 {
		t.hist15m = appendRing(t.hist15m, model.TrafficPoint{Time: now.Format("15:04"), Up: pt.Up, Down: pt.Down}, 20)
	}
	if t.tickCnt%150 == 0 {
		t.hist1h = appendRing(t.hist1h, model.TrafficPoint{Time: now.Format("15:04"), Up: pt.Up, Down: pt.Down}, 24)
	}
	totalUp := t.totalUpBase.Load() + activeUp
	totalDown := t.totalDownBase.Load() + activeDown
	if totalUp < 0 {
		totalUp = 0
	}
	if totalDown < 0 {
		totalDown = 0
	}
	var persistDB *storage.DB
	if t.db != nil && (totalUp != t.lastSavedUp || totalDown != t.lastSavedDown) && now.Sub(t.lastPersistAt) >= trafficPersistInterval {
		persistDB = t.db
		t.lastSavedUp = totalUp
		t.lastSavedDown = totalDown
		t.lastPersistAt = now
	}
	t.mu.Unlock()

	if persistDB != nil {
		_ = persistDB.SaveTrafficStats(totalUp, totalDown)
	}

	running := false
	if isTunRunning != nil {
		running = isTunRunning()
	}
	var hits map[string]int64
	if ruleHitsFn != nil {
		hits = ruleHitsFn()
	}
	return model.TelemetrySnapshot{
		TunRunning:     running,
		UpRate:         totalUpRate,
		DownRate:       totalDownRate,
		TotalUpBytes:   totalUp,
		TotalDownBytes: totalDown,
		Connections:    conns,
		RuleHits:       hits,
		LatestPoint:    pt,
	}
}

func appendRing(slice []model.TrafficPoint, pt model.TrafficPoint, maxLen int) []model.TrafficPoint {
	slice = append(slice, pt)
	if len(slice) > maxLen {
		slice = slice[len(slice)-maxLen:]
	}
	return slice
}

// Register adds an active connection and returns its ID and an unregister func.
func (t *Tracker) Register(info model.ActiveConnection, cancel func()) (string, func(int64, int64), func()) {
	id := fmt.Sprintf("conn-%d", t.seq.Add(1))
	info.ID = id
	if info.StartTimeUnix == 0 {
		info.StartTimeUnix = time.Now().Unix()
	}
	e := &trackedEntry{
		info:   info,
		cancel: cancel,
	}
	t.mu.Lock()
	t.conns[id] = e
	t.mu.Unlock()

	addBytes := func(upDelta, downDelta int64) {
		if upDelta > 0 {
			e.upBytes.Add(upDelta)
		}
		if downDelta > 0 {
			e.downBytes.Add(downDelta)
		}
	}
	done := func() {
		t.mu.Lock()
		if _, ok := t.conns[id]; ok {
			t.totalUpBase.Add(e.upBytes.Load())
			t.totalDownBase.Add(e.downBytes.Load())
			delete(t.conns, id)
		}
		t.mu.Unlock()
	}
	return id, addBytes, done
}

// TrackConn wraps net.Conn to count transmitted bytes (client -> remote = up, remote -> client = down).
func (t *Tracker) TrackConn(conn net.Conn, addBytes func(up, down int64)) net.Conn {
	return &trackedConn{Conn: conn, addBytes: addBytes}
}

type trackedConn struct {
	net.Conn
	addBytes func(up, down int64)
}

func (c *trackedConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if n > 0 {
		c.addBytes(int64(n), 0)
	}
	return n, err
}

func (c *trackedConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	if n > 0 {
		c.addBytes(0, int64(n))
	}
	return n, err
}

func (c *trackedConn) CloseWrite() error {
	if cw, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return nil
}

// ActiveList returns a snapshot of all currently tracked connections.
func (t *Tracker) ActiveList() []model.ActiveConnection {
	now := time.Now().Unix()
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]model.ActiveConnection, 0, len(t.conns))
	for _, e := range t.conns {
		cp := e.info
		cp.UpBytes = e.upBytes.Load()
		cp.DownBytes = e.downBytes.Load()
		cp.UpRate = e.upRate.Load()
		cp.DownRate = e.downRate.Load()
		cp.DurationSec = now - cp.StartTimeUnix
		if cp.DurationSec < 0 {
			cp.DurationSec = 0
		}
		out = append(out, cp)
	}
	return out
}

// Close disconnects a single tracked connection by ID.
func (t *Tracker) Close(id string) bool {
	t.mu.Lock()
	e, ok := t.conns[id]
	if ok {
		t.totalUpBase.Add(e.upBytes.Load())
		t.totalDownBase.Add(e.downBytes.Load())
		delete(t.conns, id)
	}
	t.mu.Unlock()
	if ok && e.cancel != nil {
		e.cancel()
	}
	return ok
}

// CloseByPID disconnects all tracked connections owned by pid.
func (t *Tracker) CloseByPID(pid int) int {
	var cancels []func()
	t.mu.Lock()
	for id, e := range t.conns {
		if e.info.PID == pid {
			t.totalUpBase.Add(e.upBytes.Load())
			t.totalDownBase.Add(e.downBytes.Load())
			if e.cancel != nil {
				cancels = append(cancels, e.cancel)
			}
			delete(t.conns, id)
		}
	}
	t.mu.Unlock()
	for _, fn := range cancels {
		fn()
	}
	return len(cancels)
}

// CloseAll disconnects all active connections.
func (t *Tracker) CloseAll() int {
	var cancels []func()
	t.mu.Lock()
	for id, e := range t.conns {
		t.totalUpBase.Add(e.upBytes.Load())
		t.totalDownBase.Add(e.downBytes.Load())
		if e.cancel != nil {
			cancels = append(cancels, e.cancel)
		}
		delete(t.conns, id)
	}
	t.mu.Unlock()
	for _, fn := range cancels {
		fn()
	}
	return len(cancels)
}

// AddLog records a connection routing decision in SQLite (when attached) and the ring buffer.
func (t *Tracker) AddLog(entry model.ConnectionLog) {
	if entry.ID == "" {
		entry.ID = fmt.Sprintf("lg-%d", t.logSeq.Add(1))
	}
	if entry.Time == "" {
		entry.Time = time.Now().Format("15:04:05")
	}
	t.mu.Lock()
	memCap := t.logRetention
	if memCap > storage.DefaultLogPageLimit {
		memCap = storage.DefaultLogPageLimit
	}
	if memCap > 0 {
		if len(t.logs) < memCap {
			t.logs = append(t.logs, model.ConnectionLog{})
		} else if len(t.logs) > memCap {
			t.logs = t.logs[:memCap]
		}
		copy(t.logs[1:], t.logs[:len(t.logs)-1])
		t.logs[0] = entry
	}
	db := t.db
	t.mu.Unlock()
	if db != nil {
		_ = db.InsertConnectionLog(entry)
	}
}

// ListLogs returns a snapshot of recent connection logs.
func (t *Tracker) ListLogs() []model.ConnectionLog {
	t.mu.RLock()
	db := t.db
	t.mu.RUnlock()
	if db != nil {
		if page, err := db.QueryConnectionLogs(model.ConnectionLogQuery{Limit: storage.DefaultLogPageLimit}); err == nil {
			return page.Items
		}
	}
	t.mu.RLock()
	defer t.mu.RUnlock()
	out := make([]model.ConnectionLog, len(t.logs))
	copy(out, t.logs)
	return out
}

// QueryLogs searches connection logs from SQLite when attached, or filters the in-memory buffer.
// Both paths fold repeated events from the same process + destination into one row.
func (t *Tracker) QueryLogs(q model.ConnectionLogQuery) model.ConnectionLogPage {
	if q.Limit <= 0 {
		q.Limit = storage.DefaultLogPageLimit
	}
	t.mu.RLock()
	db := t.db
	t.mu.RUnlock()
	if db != nil {
		if page, err := db.QueryConnectionLogs(q); err == nil {
			return page
		}
	}
	t.mu.RLock()
	logs := append([]model.ConnectionLog(nil), t.logs...)
	t.mu.RUnlock()

	blocked, direct, proxy := 0, 0, 0
	for _, l := range logs {
		switch l.Action {
		case "REJECT":
			blocked++
		case "DIRECT":
			direct++
		default:
			proxy++
		}
	}
	hidden := make(map[string]struct{}, len(q.HiddenProcesses))
	for _, proc := range q.HiddenProcesses {
		hidden[proc] = struct{}{}
	}
	action := strings.ToUpper(strings.TrimSpace(q.Action))
	search := strings.ToLower(strings.TrimSpace(q.Search))
	filtered := make([]model.ConnectionLog, 0, len(logs))
	for _, l := range logs {
		if _, skip := hidden[l.Process]; skip {
			continue
		}
		if action == "REJECT" && l.Action != "REJECT" {
			continue
		}
		if action == "DIRECT" && l.Action != "DIRECT" {
			continue
		}
		if action == "PROXY" && (l.Action == "REJECT" || l.Action == "DIRECT") {
			continue
		}
		if action == "ALLOW" && l.Action == "REJECT" {
			continue
		}
		if search != "" {
			haystacks := []string{l.Process, l.Domain, l.Reason, l.IP}
			matched := false
			for _, s := range haystacks {
				if strings.Contains(strings.ToLower(s), search) {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		filtered = append(filtered, l)
	}
	groups := model.AggregateConnectionLogs(filtered)
	groupTotal := len(groups)
	if len(groups) > q.Limit {
		groups = groups[:q.Limit]
	}
	return model.ConnectionLogPage{
		Items:        groups,
		Total:        len(filtered),
		GroupTotal:   groupTotal,
		AllTotal:     len(logs),
		BlockedCount: blocked,
		ProxyCount:   proxy,
		DirectCount:  direct,
	}
}

// ClearLogs empties the connection log buffer and SQLite table.
func (t *Tracker) ClearLogs() {
	t.mu.Lock()
	t.logs = nil
	db := t.db
	t.mu.Unlock()
	if db != nil {
		_ = db.ClearConnectionLogs()
	}
}

// GetTrafficHistory returns the sampled series for "1m", "5m", "15m", or "1h".
func (t *Tracker) GetTrafficHistory(rangeKey string) []model.TrafficPoint {
	t.mu.RLock()
	defer t.mu.RUnlock()
	var src []model.TrafficPoint
	switch rangeKey {
	case "5m":
		src = t.hist5m
	case "15m":
		src = t.hist15m
	case "1h":
		src = t.hist1h
	default:
		src = t.hist1m
	}
	out := make([]model.TrafficPoint, len(src))
	copy(out, src)
	return out
}
