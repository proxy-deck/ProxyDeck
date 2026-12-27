package proxy

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"proxydeck/internal/model"
)

func startEchoServer(t *testing.T) (string, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen echo: %v", err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()
	return ln.Addr().String(), func() { _ = ln.Close() }
}

func startMockSOCKS5Server(t *testing.T) (string, int, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen socks5: %v", err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				buf := make([]byte, 256)
				if _, err := io.ReadFull(conn, buf[:2]); err != nil {
					return
				}
				nMethods := int(buf[1])
				if _, err := io.ReadFull(conn, buf[:nMethods]); err != nil {
					return
				}
				_, _ = conn.Write([]byte{0x05, 0x00})
				if _, err := io.ReadFull(conn, buf[:4]); err != nil {
					return
				}
				var host string
				switch buf[3] {
				case 0x01:
					b := make([]byte, 4)
					_, _ = io.ReadFull(conn, b)
					host = net.IP(b).String()
				case 0x03:
					lb := make([]byte, 1)
					_, _ = io.ReadFull(conn, lb)
					b := make([]byte, int(lb[0]))
					_, _ = io.ReadFull(conn, b)
					host = string(b)
				}
				pb := make([]byte, 2)
				_, _ = io.ReadFull(conn, pb)
				port := int(pb[0])<<8 | int(pb[1])
				target := net.JoinHostPort(host, strconv.Itoa(port))
				remote, err := net.DialTimeout("tcp", target, 2*time.Second)
				if err != nil {
					_, _ = conn.Write([]byte{0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
					return
				}
				defer func() { _ = remote.Close() }()
				_, _ = conn.Write([]byte{0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0})
				go func() { _, _ = io.Copy(remote, conn) }()
				_, _ = io.Copy(conn, remote)
			}(c)
		}
	}()
	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(pStr)
	return h, p, func() { _ = ln.Close() }
}

func startMockHTTPProxy(t *testing.T) (string, int, func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen http proxy: %v", err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer func() { _ = conn.Close() }()
				br := bufio.NewReader(conn)
				req, err := http.ReadRequest(br)
				if err != nil || !strings.EqualFold(req.Method, "CONNECT") {
					return
				}
				remote, err := net.DialTimeout("tcp", req.Host, 2*time.Second)
				if err != nil {
					_, _ = conn.Write([]byte("HTTP/1.1 502 Bad Gateway\r\n\r\n"))
					return
				}
				defer func() { _ = remote.Close() }()
				_, _ = conn.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
				go func() { _, _ = io.Copy(remote, br) }()
				_, _ = io.Copy(conn, remote)
			}(c)
		}
	}()
	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(pStr)
	return h, p, func() { _ = ln.Close() }
}

func assertEcho(t *testing.T, d Dialer, echoAddr string) {
	t.Helper()
	conn, err := d.DialContext(context.Background(), "tcp", echoAddr)
	if err != nil {
		t.Fatalf("dial via %s failed: %v", d.Name(), err)
	}
	defer func() { _ = conn.Close() }()
	msg := "hello-proxydeck"
	if _, err := conn.Write([]byte(msg)); err != nil {
		t.Fatalf("write: %v", err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(buf) != msg {
		t.Fatalf("expected %q, got %q", msg, string(buf))
	}
}

func TestSOCKS5HTTPChainLoadBalanceAndLatency(t *testing.T) {
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()

	sHost, sPort, stopS := startMockSOCKS5Server(t)
	defer stopS()

	hHost, hPort, stopH := startMockHTTPProxy(t)
	defer stopH()

	// Reject check
	rej := NewRejectDialer()
	if _, err := rej.DialContext(context.Background(), "tcp", echoAddr); !errors.Is(err, ErrRejected) {
		t.Fatalf("expected ErrRejected, got %v", err)
	}

	reg := NewRegistry(NewOutboundHooks())
	nodes := []model.ProxyNode{
		{ID: "dead", Name: "Dead", Protocol: "SOCKS5", Host: "127.0.0.1", Port: 1, Latency: 10},
		{ID: "s1", Name: "SOCKS5-1", Protocol: "SOCKS5", Host: sHost, Port: sPort, Latency: 50},
		{ID: "h1", Name: "HTTP-1", Protocol: "HTTP", Host: hHost, Port: hPort, Latency: 30},
	}
	graphs := []model.ProxyGraph{
		model.MigrateLegacyProxyGroup(model.ProxyGroup{ID: "lb1", Name: "LB", Mode: "load-balance", Strategy: "lowest-latency", Members: []string{"dead", "h1", "s1"}}),
		model.MigrateLegacyProxyGroup(model.ProxyGroup{ID: "ch1", Name: "Chain", Mode: "chain", Members: []string{"s1", "h1"}}),
	}
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	// Single SOCKS5 & HTTP
	sDialer, _ := reg.Get("s1")
	hDialer, _ := reg.Get("h1")
	assertEcho(t, sDialer, echoAddr)
	assertEcho(t, hDialer, echoAddr)

	// Load balance with failover past dead node
	lbDialer, _ := reg.Get("lb1")
	assertEcho(t, lbDialer, echoAddr)

	// 2-hop chain: local -> SOCKS5 -> HTTP -> echo
	chDialer, _ := reg.Get("ch1")
	assertEcho(t, chDialer, echoAddr)

	// Real HTTP 204 latency test
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	res := TestLatency(context.Background(), sDialer, srv.URL)
	if res.Status != "online" || res.Latency < 1 {
		t.Fatalf("expected online latency result, got %+v", res)
	}
}

func TestCyclicProxyGroupsDoNotStackOverflow(t *testing.T) {
	reg := NewRegistry(NewOutboundHooks())
	groupA := NewSelectorDialer("grp-a", "GroupA", []string{"grp-b"}, "grp-b", reg)
	groupB := NewFallbackDialer("grp-b", "GroupB", []string{"grp-a"}, reg)
	groupC := NewLoadBalanceDialer("grp-c", "GroupC", "round-robin", []string{"grp-a"}, reg)

	reg.mu.Lock()
	reg.dialers["grp-a"] = groupA
	reg.dialers["grp-b"] = groupB
	reg.dialers["grp-c"] = groupC
	reg.mu.Unlock()

	if groupA.SupportUDP() {
		t.Fatalf("expected cyclic SupportUDP to return false")
	}
	if groupB.SupportUDP() {
		t.Fatalf("expected cyclic SupportUDP to return false")
	}
	if groupC.SupportUDP() {
		t.Fatalf("expected cyclic SupportUDP to return false")
	}
	if _, err := groupA.DialContext(context.Background(), "tcp", "127.0.0.1:1"); err == nil {
		t.Fatalf("expected cyclic DialContext to fail cleanly")
	}
	if _, err := groupC.ListenPacket(context.Background(), "127.0.0.1:1"); err == nil {
		t.Fatalf("expected cyclic ListenPacket to fail cleanly")
	}
}
