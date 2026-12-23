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
	reply, err := eng.HandleDNS(context.Background(), packQuery(t, "api.internal.dev", mdns.TypeA), "curl", 123)
	if err != nil {
		t.Fatalf("static HandleDNS: %v", err)
	}
	if ip := unpackFirstA(t, reply); ip != "10.0.8.22" {
		t.Fatalf("expected static IP 10.0.8.22, got %s", ip)
	}

	// Stage 3: Fake-IP allocates reversible IP.
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.com", mdns.TypeA), "chrome", 456)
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

	// Stage 4: Local DoH query + cache hit + edit + delete.
	cfg.Mode = "local-doh"
	if err := eng.UpdateConfig(cfg); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.org", mdns.TypeA), "curl", 789)
	if err != nil {
		t.Fatalf("doh HandleDNS: %v", err)
	}
	if ip := unpackFirstA(t, reply); ip != "93.184.216.34" {
		t.Fatalf("expected DoH IP 93.184.216.34, got %s", ip)
	}
	if !eng.EditCacheEntry("example.org", "1.2.3.4", 240) {
		t.Fatalf("EditCacheEntry returned false")
	}
	reply, err = eng.HandleDNS(context.Background(), packQuery(t, "example.org", mdns.TypeA), "curl", 789)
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
