package dns

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	mdns "github.com/miekg/dns"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/storage"
)

// Engine implements the 4-stage DNS pipeline:
// 1. Static DNS rules
// 2. Excluded domains -> system direct DNS
// 3. Fake-IP allocation (mode = fake-ip)
// 4. Local DoH via selected proxy + TTL cache (mode = local-doh)
type Engine struct {
	mu           sync.RWMutex
	cfg          model.DNSConfig
	staticRules  []model.StaticDNSRule
	excluded     []string
	logRetention int
	pool         *FakeIPPool
	cache        *Cache
	doh          *DoHClient
	registry     *proxy.Registry
	systemDNSFn  func() string
	logs         []model.DNSLogEntry
	db           *storage.DB
	logSeq       atomic.Int64
}

func NewEngine(
	cfg model.DNSConfig,
	staticRules []model.StaticDNSRule,
	excluded []string,
	logRetention int,
	reg *proxy.Registry,
) (*Engine, error) {
	pool, err := NewFakeIPPool(cfg.FakeIPCidr, cfg.FakeIPPoolSize)
	if err != nil {
		pool, _ = NewFakeIPPool("198.18.0.1/16", 65535)
	}
	if logRetention <= 0 {
		logRetention = storage.DefaultLogMaxRows
	}
	return &Engine{
		cfg:          cfg,
		staticRules:  append([]model.StaticDNSRule(nil), staticRules...),
		excluded:     append([]string(nil), excluded...),
		logRetention: logRetention,
		pool:         pool,
		cache:        NewCache(),
		doh:          NewDoHClient(),
		registry:     reg,
	}, nil
}

// SetSystemDNSResolver sets a callback returning the host's physical DNS server (host:port).
func (e *Engine) SetSystemDNSResolver(fn func() string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.systemDNSFn = fn
}

// UpdateConfig hot-reloads DNS config, rebuilding the Fake-IP pool only if CIDR or size changed.
func (e *Engine) UpdateConfig(cfg model.DNSConfig) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if cfg.FakeIPCidr != e.cfg.FakeIPCidr || cfg.FakeIPPoolSize != e.cfg.FakeIPPoolSize {
		pool, err := NewFakeIPPool(cfg.FakeIPCidr, cfg.FakeIPPoolSize)
		if err != nil {
			return err
		}
		e.pool = pool
	}
	e.cfg = cfg
	return nil
}

func (e *Engine) SetStaticRules(rules []model.StaticDNSRule) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.staticRules = append([]model.StaticDNSRule(nil), rules...)
}

func (e *Engine) SetExcluded(patterns []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.excluded = append([]string(nil), patterns...)
}

// SetDB attaches a SQLite store for durable DNS log persistence and search.
func (e *Engine) SetDB(db *storage.DB) {
	e.mu.Lock()
	e.db = db
	limit := e.logRetention
	e.mu.Unlock()
	if db != nil && limit > 0 {
		db.SetMaxLogs(limit)
	}
}

func (e *Engine) SetLogRetention(limit int) {
	if limit <= 0 {
		limit = storage.DefaultLogMaxRows
	}
	if limit > storage.DefaultLogMaxRows {
		limit = storage.DefaultLogMaxRows
	}
	e.mu.Lock()
	e.logRetention = limit
	if len(e.logs) > limit {
		e.logs = e.logs[:limit]
	}
	db := e.db
	e.mu.Unlock()
	if db != nil {
		db.SetMaxLogs(limit)
	}
}

// LookupFakeIP reverses a Fake-IP back to its original domain if present in the pool.
func (e *Engine) LookupFakeIP(ip netip.Addr) (string, bool) {
	e.mu.RLock()
	pool := e.pool
	e.mu.RUnlock()
	return pool.LookupDomain(ip)
}

// IsFakeIP returns true if ip falls inside the configured Fake-IP CIDR.
func (e *Engine) IsFakeIP(ip netip.Addr) bool {
	e.mu.RLock()
	pool := e.pool
	e.mu.RUnlock()
	return pool.Contains(ip)
}

// HandleDNS processes a raw wire-format DNS query and returns a wire-format response.
func (e *Engine) HandleDNS(ctx context.Context, rawQuery []byte, procName string, pid int) ([]byte, error) {
	start := time.Now()
	var req mdns.Msg
	if err := req.Unpack(rawQuery); err != nil {
		return nil, fmt.Errorf("unpack dns query: %w", err)
	}
	if len(req.Question) == 0 {
		return rawQuery, nil
	}
	q := req.Question[0]
	domain := strings.TrimSuffix(strings.ToLower(q.Name), ".")
	qtypeStr := mdns.TypeToString[q.Qtype]
	if qtypeStr == "" {
		qtypeStr = fmt.Sprintf("TYPE%d", q.Qtype)
	}

	e.mu.RLock()
	cfg := e.cfg
	staticRules := append([]model.StaticDNSRule(nil), e.staticRules...)
	excluded := append([]string(nil), e.excluded...)
	pool := e.pool
	sysDNSFn := e.systemDNSFn
	e.mu.RUnlock()

	// Stage 1: Static DNS rules.
	for _, r := range staticRules {
		if !r.Enabled {
			continue
		}
		if router.MatchWildcard(r.Domain, domain) {
			ip := net.ParseIP(strings.TrimSpace(r.IP))
			if ip != nil {
				resp := buildSingleIPResponse(&req, q, ip, 60)
				e.appendLog(procName, pid, domain, qtypeStr, "STATIC", ip.String(), "命中固定 DNS 解析规则", int(time.Since(start).Milliseconds()))
				return resp.Pack()
			}
		}
	}

	// Stage 2: Excluded domains -> direct system DNS.
	for _, pat := range excluded {
		if router.MatchWildcard(pat, domain) {
			sysServer := "223.5.5.5:53"
			if sysDNSFn != nil {
				if s := sysDNSFn(); s != "" {
					sysServer = s
				}
			}
			resp, err := e.querySystemDirect(ctx, sysServer, rawQuery)
			if err == nil && resp != nil {
				replyIP := firstIPFromMsg(resp)
				e.appendLog(procName, pid, domain, qtypeStr, "EXCLUDED", replyIP, fmt.Sprintf("匹配排除规则 %s → 系统本地 DNS", pat), int(time.Since(start).Milliseconds()))
				return resp.Pack()
			}
			break
		}
	}

	// Stage 3: Fake-IP mode.
	if cfg.Mode == "fake-ip" {
		if q.Qtype == mdns.TypeA {
			fakeAddr, err := pool.Allocate(domain)
			if err != nil {
				return nil, err
			}
			resp := buildSingleIPResponse(&req, q, net.IP(fakeAddr.AsSlice()), 1)
			e.appendLog(procName, pid, domain, qtypeStr, "FAKE-IP", fakeAddr.String(), "Fake-IP 分配（由代理端远端解析）", int(time.Since(start).Milliseconds()))
			return resp.Pack()
		}
		// Return empty NOERROR for AAAA/HTTPS/SVCB in Fake-IP mode to keep traffic on IPv4 Fake-IP.
		resp := new(mdns.Msg)
		resp.SetReply(&req)
		return resp.Pack()
	}

	// Stage 4: Local DoH + smart TTL cache.
	if q.Qtype == mdns.TypeA {
		if cached, ok := e.cache.Get(domain); ok {
			if ip := net.ParseIP(cached.IP); ip != nil {
				resp := buildSingleIPResponse(&req, q, ip, uint32(cached.TTL))
				e.appendLog(procName, pid, domain, qtypeStr, "DOH_CACHE", cached.IP, fmt.Sprintf("命中本地 DoH 缓存 (TTL %ds)", cached.TTL), int(time.Since(start).Milliseconds()))
				return resp.Pack()
			}
		}
	}

	dohServer := pickDohServer(cfg)
	dialer, _ := e.registry.Get(cfg.DohProxyID)
	if dialer == nil {
		dialer, _ = e.registry.Get("DIRECT")
	}
	resp, err := e.doh.Query(ctx, dohServer.URL, rawQuery, dialer)
	if err != nil {
		slog.Warn("DNS DoH query failed", "domain", domain, "qtype", qtypeStr, "process", procName, "doh_url", dohServer.URL, "error", err)
		return nil, err
	}
	replyIP := firstIPFromMsg(resp)
	ttl := clampTTL(firstTTLFromMsg(resp), cfg.CacheDefaultTTL, cfg.CacheMinTTL, cfg.CacheMaxTTL)
	if replyIP != "" && q.Qtype == mdns.TypeA {
		src := fmt.Sprintf("DoH (%s)", shortHost(dohServer.URL))
		e.cache.Set(domain, qtypeStr, replyIP, "", ttl, src)
	}
	proxyLabel := "DIRECT"
	if dialer != nil {
		proxyLabel = dialer.Name()
	}
	e.appendLog(procName, pid, domain, qtypeStr, "DOH_UPSTREAM", replyIP, fmt.Sprintf("经 %s → %s DoH 查询", proxyLabel, shortHost(dohServer.URL)), int(time.Since(start).Milliseconds()))
	return resp.Pack()
}

func (e *Engine) querySystemDirect(ctx context.Context, serverAddr string, rawQuery []byte) (*mdns.Msg, error) {
	if _, _, err := net.SplitHostPort(serverAddr); err != nil {
		serverAddr = net.JoinHostPort(serverAddr, "53")
	}
	qctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	conn, err := e.registry.Hooks().DialContext(qctx, "udp", serverAddr)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if deadline, ok := qctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	if _, err := conn.Write(rawQuery); err != nil {
		return nil, err
	}
	buf := make([]byte, 4096)
	n, err := conn.Read(buf)
	if err != nil {
		return nil, err
	}
	var msg mdns.Msg
	if err := msg.Unpack(buf[:n]); err != nil {
		return nil, err
	}
	return &msg, nil
}

// ListCache returns local DoH cache entries. Fake-IP mode does not use or expose the cache table.
func (e *Engine) ListCache() []model.DNSCacheEntry {
	e.mu.RLock()
	mode := e.cfg.Mode
	e.mu.RUnlock()
	if mode == "fake-ip" {
		return []model.DNSCacheEntry{}
	}
	return e.cache.List()
}

// EditCacheEntry updates a local DoH cache entry. Fake-IP mode has no local cache to edit.
func (e *Engine) EditCacheEntry(domain, ip string, ttl int) bool {
	e.mu.RLock()
	mode := e.cfg.Mode
	e.mu.RUnlock()
	if mode == "fake-ip" {
		return false
	}
	return e.cache.Edit(domain, ip, ttl)
}

// DeleteCacheEntry deletes a local DoH cache entry. Fake-IP mode has no cache table to modify.
func (e *Engine) DeleteCacheEntry(domain string) {
	e.mu.RLock()
	mode := e.cfg.Mode
	e.mu.RUnlock()
	if mode == "fake-ip" {
		return
	}
	e.cache.Delete(domain)
}

// ClearCache clears local DoH cache entries. Fake-IP mode has no cache table to clear.
func (e *Engine) ClearCache() {
	e.mu.RLock()
	mode := e.cfg.Mode
	e.mu.RUnlock()
	if mode == "fake-ip" {
		return
	}
	e.cache.Clear()
}

// ListLogs returns a copy of recent DNS request logs (newest first).
func (e *Engine) ListLogs() []model.DNSLogEntry {
	e.mu.RLock()
	db := e.db
	e.mu.RUnlock()
	if db != nil {
		if page, err := db.QueryDNSLogs(model.DNSLogQuery{Limit: storage.DefaultLogPageLimit}); err == nil {
			return page.Items
		}
	}
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make([]model.DNSLogEntry, len(e.logs))
	copy(out, e.logs)
	return out
}

// QueryLogs searches DNS logs from SQLite when attached, or filters the in-memory buffer.
func (e *Engine) QueryLogs(q model.DNSLogQuery) model.DNSLogPage {
	if q.Limit <= 0 {
		q.Limit = storage.DefaultLogPageLimit
	}
	e.mu.RLock()
	db := e.db
	e.mu.RUnlock()
	if db != nil {
		if page, err := db.QueryDNSLogs(q); err == nil {
			return page
		}
	}
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make([]model.DNSLogEntry, 0, min(len(e.logs), q.Limit))
	for _, l := range e.logs {
		if len(out) < q.Limit {
			out = append(out, l)
		}
	}
	return model.DNSLogPage{
		Items:    out,
		Total:    len(e.logs),
		AllTotal: len(e.logs),
	}
}

// ClearLogs clears the DNS request log buffer and SQLite table.
func (e *Engine) ClearLogs() {
	e.mu.Lock()
	e.logs = nil
	db := e.db
	e.mu.Unlock()
	if db != nil {
		_ = db.ClearDNSLogs()
	}
}

func (e *Engine) appendLog(proc string, pid int, domain, qtype, mode, replyIP, detail string, latencyMs int) {
	if proc == "" {
		proc = "system"
	}
	entry := model.DNSLogEntry{
		ID:        fmt.Sprintf("dl-%d", e.logSeq.Add(1)),
		Time:      time.Now().Format("15:04:05"),
		Process:   proc,
		PID:       pid,
		Domain:    domain,
		QType:     qtype,
		Mode:      mode,
		ReplyIP:   replyIP,
		Detail:    detail,
		LatencyMs: latencyMs,
	}
	e.mu.Lock()
	memCap := e.logRetention
	if memCap > storage.DefaultLogPageLimit {
		memCap = storage.DefaultLogPageLimit
	}
	e.logs = append([]model.DNSLogEntry{entry}, e.logs...)
	if len(e.logs) > memCap {
		e.logs = e.logs[:memCap]
	}
	db := e.db
	e.mu.Unlock()
	if db != nil {
		_ = db.InsertDNSLog(entry)
	}
}

func buildSingleIPResponse(req *mdns.Msg, q mdns.Question, ip net.IP, ttl uint32) *mdns.Msg {
	resp := new(mdns.Msg)
	resp.SetReply(req)
	resp.Authoritative = true
	if ip4 := ip.To4(); ip4 != nil {
		resp.Answer = append(resp.Answer, &mdns.A{
			Hdr: mdns.RR_Header{Name: q.Name, Rrtype: mdns.TypeA, Class: mdns.ClassINET, Ttl: ttl},
			A:   ip4,
		})
	} else {
		resp.Answer = append(resp.Answer, &mdns.AAAA{
			Hdr:  mdns.RR_Header{Name: q.Name, Rrtype: mdns.TypeAAAA, Class: mdns.ClassINET, Ttl: ttl},
			AAAA: ip.To16(),
		})
	}
	return resp
}

func firstIPFromMsg(msg *mdns.Msg) string {
	for _, ans := range msg.Answer {
		switch rr := ans.(type) {
		case *mdns.A:
			return rr.A.String()
		case *mdns.AAAA:
			return rr.AAAA.String()
		}
	}
	return ""
}

func firstTTLFromMsg(msg *mdns.Msg) int {
	for _, ans := range msg.Answer {
		if h := ans.Header(); h != nil && h.Ttl > 0 {
			return int(h.Ttl)
		}
	}
	return 0
}

func clampTTL(ttl, def, min, max int) int {
	if ttl <= 0 {
		ttl = def
	}
	if ttl <= 0 {
		ttl = 300
	}
	if min > 0 && ttl < min {
		ttl = min
	}
	if max > 0 && ttl > max {
		ttl = max
	}
	return ttl
}

func pickDohServer(cfg model.DNSConfig) model.DohServer {
	for _, s := range cfg.DohServers {
		if s.ID == cfg.SelectedDohID {
			return s
		}
	}
	if len(cfg.DohServers) > 0 {
		return cfg.DohServers[0]
	}
	return model.DohServer{ID: "doh1", Name: "Google DNS", URL: "https://dns.google/dns-query"}
}

func shortHost(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return rawURL
	}
	return u.Host
}
