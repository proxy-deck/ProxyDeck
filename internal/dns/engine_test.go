package dns

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	mdns "github.com/miekg/dns"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
)

func packQuery(t *testing.T, name string, qtype uint16) []byte {
	t.Helper()
	m := new(mdns.Msg)
	m.SetQuestion(mdns.Fqdn(name), qtype)
	b, err := m.Pack()
	if err != nil {
		t.Fatalf("pack query: %v", err)
	}
	return b
}

func unpackFirstA(t *testing.T, raw []byte) string {
	t.Helper()
	var m mdns.Msg
	if err := m.Unpack(raw); err != nil {
		t.Fatalf("unpack reply: %v", err)
	}
	return firstIPFromMsg(&m)
}

func TestDNSEngineStages(t *testing.T) {
	// Local mock DoH server.
	dohSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var q mdns.Msg
		_ = q.Unpack(body)
		resp := buildSingleIPResponse(&q, q.Question[0], net.ParseIP("93.184.216.34"), 120)
		packed, _ := resp.Pack()
		w.Header().Set("Content-Type", "application/dns-message")
		_, _ = w.Write(packed)
	}))
	defer dohSrv.Close()

	reg := proxy.NewRegistry(proxy.NewOutboundHooks())
	cfg := model.DNSConfig{
		Mode:           "fake-ip",
		FakeIPCidr:     "198.18.0.1/16",
		FakeIPPoolSize: 100,
		DohProxyID:     "DIRECT",
		SelectedDohID:  "mock",
		DohServers: []model.DohServer{
			{ID: "mock", Name: "Mock", URL: dohSrv.URL},
		},
		CacheDefaultTTL: 300,
		CacheMinTTL:     60,
		CacheMaxTTL:     600,
	}
	static := []model.StaticDNSRule{
		{ID: "s1", Domain: "api.internal.dev", IP: "10.0.8.22", Enabled: true},
	}
	eng, err := NewEngine(cfg, static, []string{"*.lan"}, 100, reg)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}

	// Stage 1: Static DNS wins in both modes.
	reply, err := eng.HandleDNS(context.Background(), packQuery(t, "api.internal.dev", mdns.TypeA))
	if err != nil {
		t.Fatalf("static HandleDNS: %v", err)
	}
	if ip := unpackFirstA(t, reply); ip != "10.0.8.22" {
		t.Fatalf("expected static IP 10.0.8.22, got %s", ip)
	}

	// Stage 3: Fake-IP allocates reversible IP.
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.com", mdns.TypeA))
	if err != nil {
		t.Fatalf("fake-ip HandleDNS: %v", err)
	}
	fakeIP := unpackFirstA(t, reply)
	addr, err := netip.ParseAddr(fakeIP)
	if err != nil || !eng.IsFakeIP(addr) {
		t.Fatalf("expected fake-ip in 198.18.0.0/16, got %s", fakeIP)
	}
	dom, ok := eng.LookupFakeIP(addr)
	if !ok || dom != "example.com" {
		t.Fatalf("reverse lookup failed: got %q ok=%v", dom, ok)
	}

	// Fake-IP mode does not expose, edit or clear the local DoH cache table.
	eng.cache.Set("stale.test", "A", "1.1.1.1", "", 300, "pre-existing")
	if entries := eng.ListCache(); len(entries) != 0 {
		t.Fatalf("fake-ip mode must not expose a cache table, got %d entries", len(entries))
	}
	if eng.EditCacheEntry("stale.test", "2.2.2.2", 120) {
		t.Fatalf("fake-ip mode must not edit local DNS cache entries")
	}
	eng.DeleteCacheEntry("stale.test")
	eng.ClearCache()
	if _, ok := eng.LookupFakeIP(addr); !ok {
		t.Fatalf("fake-ip cache API must not clear Fake-IP mappings")
	}
	if _, ok := eng.cache.Get("stale.test"); !ok {
		t.Fatalf("fake-ip mode must not clear the local DNS cache table")
	}

	// Stage 4: Local DoH query + cache hit + edit + delete.
	cfg.Mode = "local-doh"
	if err := eng.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}
	if _, ok := eng.cache.Get("stale.test"); !ok {
		t.Fatalf("local DoH cache should survive a fake-ip mode clear")
	}
	eng.cache.Delete("stale.test")
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.org", mdns.TypeA))
	if err != nil {
		t.Fatalf("doh HandleDNS: %v", err)
	}
	if ip := unpackFirstA(t, reply); ip != "93.184.216.34" {
		t.Fatalf("expected DoH IP 93.184.216.34, got %s", ip)
	}
	if !eng.EditCacheEntry("example.org", "1.2.3.4", 240) {
		t.Fatalf("EditCacheEntry returned false")
	}
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.org", mdns.TypeA))
	if err != nil {
		t.Fatalf("cached HandleDNS: %v", err)
	}
	if ip := unpackFirstA(t, reply); ip != "1.2.3.4" {
		t.Fatalf("expected edited cached IP 1.2.3.4, got %s", ip)
	}

	logs := eng.ListLogs()
	if len(logs) < 4 {
		t.Fatalf("expected >=4 DNS logs, got %d", len(logs))
	}
	if logs[0].Mode != "DOH_CACHE" {
		t.Fatalf("expected newest log DOH_CACHE, got %s", logs[0].Mode)
	}
}

func TestDoHResolve(t *testing.T) {
	dohSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var q mdns.Msg
		_ = q.Unpack(body)
		resp := new(mdns.Msg)
		resp.SetReply(&q)
		switch q.Question[0].Name {
		case "nx.example.":
			resp.Rcode = mdns.RcodeNameError
		default:
			resp.Answer = []mdns.RR{
				&mdns.CNAME{
					Hdr:    mdns.RR_Header{Name: q.Question[0].Name, Rrtype: mdns.TypeCNAME, Class: mdns.ClassINET, Ttl: 180},
					Target: "alias.example.",
				},
				&mdns.A{
					Hdr: mdns.RR_Header{Name: "alias.example.", Rrtype: mdns.TypeA, Class: mdns.ClassINET, Ttl: 120},
					A:   net.ParseIP("93.184.216.34"),
				},
			}
		}
		packed, _ := resp.Pack()
		w.Header().Set("Content-Type", "application/dns-message")
		_, _ = w.Write(packed)
	}))
	defer dohSrv.Close()

	reg := proxy.NewRegistry(proxy.NewOutboundHooks())
	cfg := model.DNSConfig{
		Mode:           "fake-ip",
		FakeIPCidr:     "198.18.0.1/16",
		FakeIPPoolSize: 100,
		DohProxyID:     "DIRECT",
		SelectedDohID:  "mock",
		DohServers: []model.DohServer{
			{ID: "mock", Name: "Mock", URL: dohSrv.URL},
		},
	}
	eng, err := NewEngine(cfg, nil, nil, 100, reg)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}

	res := eng.TestDoH(context.Background(), "www.example.com", "A", cfg)
	if res.Status != "ok" {
		t.Fatalf("expected status ok, got %s (%s)", res.Status, res.Error)
	}
	if len(res.Answers) != 2 {
		t.Fatalf("expected 2 answers, got %d", len(res.Answers))
	}
	if res.Answers[0].Type != "CNAME" || res.Answers[0].Value != "alias.example" {
		t.Fatalf("unexpected first answer: %+v", res.Answers[0])
	}
	if res.Answers[1].Type != "A" || res.Answers[1].Value != "93.184.216.34" || res.Answers[1].TTL != 120 {
		t.Fatalf("unexpected second answer: %+v", res.Answers[1])
	}
	if res.LatencyMs < 0 {
		t.Fatalf("expected non-negative latency, got %d", res.LatencyMs)
	}

	nx := eng.TestDoH(context.Background(), "nx.example", "A", cfg)
	if nx.Status != "error" || nx.RCode != "NXDOMAIN" {
		t.Fatalf("expected error/NXDOMAIN, got %+v", nx)
	}

	empty := eng.TestDoH(context.Background(), "  ", "A", cfg)
	if empty.Status != "error" || empty.Error == "" {
		t.Fatalf("expected validation error for empty domain, got %+v", empty)
	}
}

func TestFakeIPSkipsDNSServerAndEvictsSmallCIDR(t *testing.T) {
	pool, err := NewFakeIPPool("198.18.0.1/16", 100)
	if err != nil {
		t.Fatalf("NewFakeIPPool: %v", err)
	}
	first, err := pool.Allocate("first.example")
	if err != nil {
		t.Fatalf("Allocate first: %v", err)
	}
	if first.String() == "198.18.0.2" || first.String() == "198.18.0.1" {
		t.Fatalf("first Fake-IP must not collide with gateway/DNS server, got %s", first)
	}

	small, err := NewFakeIPPool("198.18.1.0/24", 65535)
	if err != nil {
		t.Fatalf("NewFakeIPPool /24: %v", err)
	}
	for i := 0; i < 300; i++ {
		dom := "d" + string(rune('a'+(i%26))) + "." + netip.AddrFrom4([4]byte{1, 2, byte(i >> 8), byte(i)}).String()
		if _, err := small.Allocate(dom); err != nil {
			t.Fatalf("expected /24 pool to evict instead of exhaust at i=%d: %v", i, err)
		}
		if i%5 == 0 {
			small.Delete(dom)
		}
	}
}
