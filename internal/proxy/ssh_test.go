package proxy

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"proxydeck/internal/model"
)

type mockSSHServer struct {
	host       string
	port       int
	ln         net.Listener
	handshakes atomic.Int64
	keepalives atomic.Int64
	mu         sync.Mutex
	conns      []net.Conn
}

func startMockSSHServer(t *testing.T, password string) *mockSSHServer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ssh host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("ssh signer: %v", err)
	}

	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == password {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("invalid password")
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock ssh: %v", err)
	}
	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(pStr)
	srv := &mockSSHServer{host: h, port: p, ln: ln}

	go func() {
		for {
			raw, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.handleConn(raw, cfg)
		}
	}()
	return srv
}

func (s *mockSSHServer) handleConn(raw net.Conn, cfg *ssh.ServerConfig) {
	sc, chans, reqs, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		_ = raw.Close()
		return
	}
	s.handshakes.Add(1)
	s.mu.Lock()
	s.conns = append(s.conns, raw)
	s.mu.Unlock()
	defer func() { _ = sc.Close() }()

	go func() {
		for req := range reqs {
			if req.Type == "keepalive@openssh.com" {
				s.keepalives.Add(1)
			}
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}()

	for newChan := range chans {
		if newChan.ChannelType() != "direct-tcpip" {
			_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
			continue
		}
		target, err := parseDirectTCPIPAddr(newChan.ExtraData())
		if err != nil {
			_ = newChan.Reject(ssh.ConnectionFailed, err.Error())
			continue
		}
		remote, err := net.DialTimeout("tcp", target, 2*time.Second)
		if err != nil {
			_ = newChan.Reject(ssh.ConnectionFailed, err.Error())
			continue
		}
		ch, chReqs, err := newChan.Accept()
		if err != nil {
			_ = remote.Close()
			continue
		}
		go ssh.DiscardRequests(chReqs)
		go func(c ssh.Channel, r net.Conn) {
			defer func() {
				_ = c.Close()
				_ = r.Close()
			}()
			go func() {
				_, _ = io.Copy(r, c)
				if tc, ok := r.(*net.TCPConn); ok {
					_ = tc.CloseWrite()
				}
			}()
			_, _ = io.Copy(c, r)
		}(ch, remote)
	}
}

func parseDirectTCPIPAddr(extra []byte) (string, error) {
	if len(extra) < 4 {
		return "", io.ErrUnexpectedEOF
	}
	hostLen := int(binary.BigEndian.Uint32(extra[:4]))
	if len(extra) < 4+hostLen+4 {
		return "", io.ErrUnexpectedEOF
	}
	host := string(extra[4 : 4+hostLen])
	port := binary.BigEndian.Uint32(extra[4+hostLen : 8+hostLen])
	return net.JoinHostPort(host, strconv.Itoa(int(port))), nil
}

func (s *mockSSHServer) dropAllConnections() {
	s.mu.Lock()
	conns := s.conns
	s.conns = nil
	s.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *mockSSHServer) Close() {
	_ = s.ln.Close()
	s.dropAllConnections()
}

func useTempKnownHosts(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "ssh_known_hosts")
	sshKnownHostsMu.Lock()
	prev := sshKnownHostsPathOverride
	sshKnownHostsPathOverride = p
	sshKnownHostsMu.Unlock()
	t.Cleanup(func() {
		sshKnownHostsMu.Lock()
		sshKnownHostsPathOverride = prev
		sshKnownHostsMu.Unlock()
	})
	return p
}

func TestSSHPersistentPoolDirectChainedAndRebuild(t *testing.T) {
	useTempKnownHosts(t)
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()

	sshSrv := startMockSSHServer(t, "secret")
	defer sshSrv.Close()

	s1Host, s1Port, stopS1 := startMockSOCKS5Server(t)
	defer stopS1()
	s2Host, s2Port, stopS2 := startMockSOCKS5Server(t)
	defer stopS2()
	hHost, hPort, stopH := startMockHTTPProxy(t)
	defer stopH()

	nodes := []model.ProxyNode{
		{ID: "s1", Name: "HK-1", Protocol: "SOCKS5", Host: s1Host, Port: s1Port, Latency: 20},
		{ID: "s2", Name: "JP-1", Protocol: "SOCKS5", Host: s2Host, Port: s2Port, Latency: 30},
		{ID: "ssh1", Name: "VPS-SSH", Protocol: "SSH", Host: sshSrv.host, Port: sshSrv.port, Username: "root", Password: "secret", AuthType: "Password"},
		{ID: "h1", Name: "SG-1", Protocol: "HTTP", Host: hHost, Port: hPort, Latency: 40},
	}

	graphs := []model.ProxyGraph{
		{
			ID:          "lb-hk",
			Name:        "香港",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "lowest-latency"},
			Nodes: []model.GraphCanvasNode{
				{ID: "b1", Kind: model.CanvasNodeKindProxy, TargetID: "s1", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "b1"},
				{ID: "e2", Source: "b1", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:          "lb-sg",
			Name:        "新加坡",
			Kind:        model.GraphKindLoadBalance,
			LoadBalance: &model.LoadBalanceConfig{Strategy: "lowest-latency"},
			Nodes: []model.GraphCanvasNode{
				{ID: "b1", Kind: model.CanvasNodeKindProxy, TargetID: "h1", Weight: 1},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "b1"},
				{ID: "e2", Source: "b1", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "chain-hk-ssh-sg",
			Name: "CHAIN-TEST-2",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "n1", Kind: model.CanvasNodeKindGraph, TargetID: "lb-hk"},
				{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: "ssh1"},
				{ID: "n3", Kind: model.CanvasNodeKindGraph, TargetID: "lb-sg"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
				{ID: "e2", Source: "n1", Target: "n2"},
				{ID: "e3", Source: "n2", Target: "n3"},
				{ID: "e4", Source: "n3", Target: model.GraphExitNodeID},
			},
		},
		{
			ID:   "chain-jp-ssh",
			Name: "CHAIN-JP",
			Kind: model.GraphKindChain,
			Nodes: []model.GraphCanvasNode{
				{ID: "n1", Kind: model.CanvasNodeKindProxy, TargetID: "s2"},
				{ID: "n2", Kind: model.CanvasNodeKindProxy, TargetID: "ssh1"},
			},
			Edges: []model.GraphEdge{
				{ID: "e1", Source: model.GraphEntryNodeID, Target: "n1"},
				{ID: "e2", Source: "n1", Target: "n2"},
				{ID: "e3", Source: "n2", Target: model.GraphExitNodeID},
			},
		},
	}

	reg := NewRegistry(NewOutboundHooks())
	if err := reg.Rebuild(nodes, graphs, nil); err != nil {
		t.Fatalf("Rebuild: %v", err)
	}
	defer func() { _ = reg.Close() }()

	// 1. Direct SSH reuses a single handshake across multiple sequential & concurrent dials.
	sshD, ok := reg.Get("ssh1")
	if !ok {
		t.Fatalf("ssh1 dialer missing")
	}
	for i := 0; i < 3; i++ {
		assertEcho(t, sshD, echoAddr)
	}
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			assertEcho(t, sshD, echoAddr)
		}()
	}
	wg.Wait()
	if got := sshSrv.handshakes.Load(); got != 1 {
		t.Fatalf("expected 1 direct SSH handshake, got %d", got)
	}

	// 2. Remote target refusal (*ssh.OpenChannelError) must NOT tear down the healthy SSH session.
	if _, err := sshD.DialContext(context.Background(), "tcp", "127.0.0.1:1"); err == nil {
		t.Fatalf("expected dial to refused port to fail")
	}
	assertEcho(t, sshD, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 1 {
		t.Fatalf("expected SSH session preserved after OpenChannelError, handshakes=%d", got)
	}

	// 3. Chained SSH (HK LB -> SSH -> SG LB) performs only ONE SSH handshake across repeated dials
	// and preserves full forward-order trace including upstream HK LB!
	chainHK, ok := reg.GetGraph("chain-hk-ssh-sg")
	if !ok {
		t.Fatalf("chain-hk-ssh-sg missing")
	}
	path1, _ := assertEchoWithTrace(t, chainHK, echoAddr)
	path2, _ := assertEchoWithTrace(t, chainHK, echoAddr)
	path3, _ := assertEchoWithTrace(t, chainHK, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 2 {
		t.Fatalf("expected 2 total SSH handshakes (1 direct + 1 chain-hk), got %d", got)
	}
	for idx, p := range []string{path1, path2, path3} {
		if !strings.Contains(p, "香港[HK-1]") || !strings.Contains(p, "VPS-SSH") || !strings.Contains(p, "新加坡[SG-1]") {
			t.Fatalf("call %d expected full trace path with HK-1, VPS-SSH, SG-1; got %q", idx+1, p)
		}
	}

	// 4. StepByStep progressive chain test reuses the already-established SSH pool (0 new handshakes)
	// and marks all 4 edges & 3 hops passed!
	resProg := TestGraphWithOptions(context.Background(), chainHK, model.GraphTestOptions{
		RunID:      "prog-ssh-reuse",
		StepByStep: true,
	}, "tcp", echoAddr, 3*time.Second, nil)
	if resProg.Latency <= 0 {
		t.Fatalf("expected progressive chain test to pass, got %+v", resProg)
	}
	if got := sshSrv.handshakes.Load(); got != 2 {
		t.Fatalf("expected progressive chain test to reuse pooled SSH session, handshakes=%d", got)
	}
	if len(resProg.EdgeResults) != 4 {
		t.Fatalf("expected 4 edge results, got %d", len(resProg.EdgeResults))
	}
	for _, es := range resProg.EdgeResults {
		if es.Status != "passed" {
			t.Fatalf("expected edge %s passed, got %+v", es.EdgeKey, es)
		}
	}

	// 5. Different upstream path (JP -> SSH) gets its own separate pooled SSH session.
	chainJP, _ := reg.GetGraph("chain-jp-ssh")
	assertEchoWithTrace(t, chainJP, echoAddr)
	assertEchoWithTrace(t, chainJP, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 3 {
		t.Fatalf("expected 3 total SSH handshakes (+1 for chain-jp), got %d", got)
	}

	// 6. Registry.Rebuild with only latency/name changes preserves ALL SSH sessions!
	nodesUpdated := append([]model.ProxyNode(nil), nodes...)
	nodesUpdated[0].Latency = 99
	nodesUpdated[2].Name = "VPS-SSH-Renamed"
	if err := reg.Rebuild(nodesUpdated, graphs, nil); err != nil {
		t.Fatalf("Rebuild unchanged: %v", err)
	}
	sshDAfter, _ := reg.Get("ssh1")
	if sshDAfter.Name() != "VPS-SSH-Renamed" {
		t.Fatalf("expected updated display name, got %q", sshDAfter.Name())
	}
	chainHKAfter, _ := reg.GetGraph("chain-hk-ssh-sg")
	assertEcho(t, sshDAfter, echoAddr)
	assertEcho(t, chainHKAfter, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 3 {
		t.Fatalf("expected Rebuild without functional changes to preserve SSH pools, handshakes=%d", got)
	}

	// 7. Modifying upstream node s1 prunes chain-hk's pool while keeping direct & chain-jp alive!
	nodesUpstreamChanged := append([]model.ProxyNode(nil), nodesUpdated...)
	nodesUpstreamChanged[0].UDP = !nodesUpstreamChanged[0].UDP
	if err := reg.Rebuild(nodesUpstreamChanged, graphs, nil); err != nil {
		t.Fatalf("Rebuild upstream changed: %v", err)
	}
	// Direct & JP should STILL reuse existing SSH sessions (handshakes stays 3).
	assertEcho(t, sshDAfter, echoAddr)
	chainJPAfter, _ := reg.GetGraph("chain-jp-ssh")
	assertEcho(t, chainJPAfter, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 3 {
		t.Fatalf("expected direct & jp SSH pools preserved when only s1 changed, handshakes=%d", got)
	}
	// HK chain should re-establish a fresh SSH handshake (handshakes becomes 4).
	chainHKAfter, _ = reg.GetGraph("chain-hk-ssh-sg")
	assertEcho(t, chainHKAfter, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 4 {
		t.Fatalf("expected chain-hk SSH pool pruned after s1 changed, handshakes=%d", got)
	}
}

func TestSSHKeepaliveAndServerDropRecovery(t *testing.T) {
	useTempKnownHosts(t)
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()

	sshSrv := startMockSSHServer(t, "secret")
	defer sshSrv.Close()

	node := model.ProxyNode{
		ID:       "ssh-ka",
		Name:     "SSH-KA",
		Protocol: "SSH",
		Host:     sshSrv.host,
		Port:     sshSrv.port,
		Username: "root",
		Password: "secret",
		AuthType: "Password",
	}
	d := NewSSHDialer(node, NewOutboundHooks())
	d.keepaliveInterval = 40 * time.Millisecond
	d.keepaliveTimeout = 500 * time.Millisecond
	defer func() { _ = d.Close() }()

	assertEcho(t, d, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 1 {
		t.Fatalf("expected 1 handshake, got %d", got)
	}

	// Wait for at least one keepalive probe to be sent over the idle SSH connection.
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && sshSrv.keepalives.Load() < 1 {
		time.Sleep(15 * time.Millisecond)
	}
	if sshSrv.keepalives.Load() < 1 {
		t.Fatalf("expected SSH keepalive requests to be sent while idle")
	}

	// Drop connection from server side; watcher should clear the dead session and next dial recovers cleanly.
	sshSrv.dropAllConnections()
	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) && d.ActivePoolCount() > 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if d.ActivePoolCount() != 0 {
		t.Fatalf("expected dead SSH pool entry to be cleared after server disconnect, active=%d", d.ActivePoolCount())
	}

	assertEcho(t, d, echoAddr)
	if got := sshSrv.handshakes.Load(); got != 2 {
		t.Fatalf("expected transparent reconnect with 2nd handshake after drop, got %d", got)
	}
}

func TestSSHKeyAuthDoesNotFallbackToPassword(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ed25519 key: %v", err)
	}
	const passphrase = "my-key-passphrase"
	block, err := ssh.MarshalPrivateKeyWithPassphrase(priv, "", []byte(passphrase))
	if err != nil {
		t.Fatalf("marshal encrypted key: %v", err)
	}
	keyPath := filepath.Join(t.TempDir(), "id_ed25519")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(block), 0o600); err != nil {
		t.Fatalf("write key file: %v", err)
	}
	d := NewSSHDialer(model.ProxyNode{
		ID:             "ssh-key",
		Name:           "KeyOnly",
		Protocol:       "SSH",
		Host:           "127.0.0.1",
		Port:           22,
		Username:       "root",
		AuthType:       "PrivateKey",
		PrivateKeyPath: keyPath,
		Password:       passphrase,
	}, nil)
	cfg, err := d.buildSSHConfig()
	if err != nil {
		t.Fatalf("buildSSHConfig: %v", err)
	}
	if len(cfg.Auth) != 1 {
		t.Fatalf("expected only 1 auth method (publickey, no password fallback), got %d", len(cfg.Auth))
	}
}

func startMockSSHServerAtAddr(t *testing.T, addr, password string) *mockSSHServer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate ssh host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("ssh signer: %v", err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == password {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("invalid password")
		},
	}
	cfg.AddHostKey(signer)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("listen mock ssh on %s: %v", addr, err)
	}
	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(pStr)
	srv := &mockSSHServer{host: h, port: p, ln: ln}
	go func() {
		for {
			raw, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.handleConn(raw, cfg)
		}
	}()
	return srv
}

func TestSSHTOFUAndMITMRejection(t *testing.T) {
	useTempKnownHosts(t)
	echoAddr, stopEcho := startEchoServer(t)
	defer stopEcho()

	srv1 := startMockSSHServerAtAddr(t, "127.0.0.1:0", "secret")
	addr := srv1.ln.Addr().String()
	node := model.ProxyNode{
		ID:       "ssh-tofu",
		Name:     "SSH-TOFU",
		Protocol: "SSH",
		Host:     srv1.host,
		Port:     srv1.port,
		Username: "root",
		Password: "secret",
		AuthType: "Password",
	}

	// First connect records host key (TOFU).
	d1 := NewSSHDialer(node, NewOutboundHooks())
	assertEcho(t, d1, echoAddr)
	_ = d1.Close()

	// Second connect with the same server succeeds.
	d2 := NewSSHDialer(node, NewOutboundHooks())
	assertEcho(t, d2, echoAddr)
	_ = d2.Close()

	// Restart a different server (new host key) on the exact same host:port -> MITM must be rejected.
	srv1.Close()
	srv2 := startMockSSHServerAtAddr(t, addr, "secret")
	defer srv2.Close()

	d3 := NewSSHDialer(node, NewOutboundHooks())
	defer func() { _ = d3.Close() }()
	_, err := d3.DialContext(context.Background(), "tcp", echoAddr)
	if err == nil || !strings.Contains(err.Error(), "host key mismatch") {
		t.Fatalf("expected SSH host key mismatch error on changed key, got %v", err)
	}
}
