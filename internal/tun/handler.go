package tun

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"time"

	singtun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/buf"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"

	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
)

// JudgeFlow implements sing-tun Handler: hijack DNS port 53 and accept all other flows.
func (e *Engine) JudgeFlow(_ uint8, _ netip.AddrPort, destination netip.AddrPort, _ []byte) singtun.FlowVerdict {
	if destination.Port() == 53 {
		return singtun.FlowVerdict{Action: singtun.ActionHijackDNS}
	}
	return singtun.FlowVerdict{Action: singtun.ActionAccept}
}

// NewDNSPacket handles hijacked DNS queries through the 4-stage DNS engine.
func (e *Engine) NewDNSPacket(payload []byte, source M.Socksaddr, destination M.Socksaddr, writer N.PacketWriter) {
	// payload aliases the gVisor receive buffer, which is released and zeroed as
	// soon as this callback returns; copy it before handing off to the goroutine.
	query := append([]byte(nil), payload...)
	e.mu.Lock()
	ctx := e.runCtx
	sem := e.dnsSem
	e.mu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	if sem != nil {
		select {
		case sem <- struct{}{}:
		default:
			slog.Warn("TUN DNS concurrency limit reached, dropping query")
			return
		}
	}
	go func() {
		if sem != nil {
			defer func() { <-sem }()
		}
		reply, err := e.dns.HandleDNS(ctx, query)
		if err != nil || len(reply) == 0 {
			return
		}
		// The writer derives the reply source (original DNS server address/port) from destination.
		_ = writer.WritePacket(buf.As(reply), destination)
	}()
}

// NewConnectionEx handles intercepted TCP streams.
func (e *Engine) NewConnectionEx(ctx context.Context, conn net.Conn, source M.Socksaddr, destination M.Socksaddr, onClose N.CloseHandlerFunc) {
	go func() {
		var closeErr error
		defer func() {
			_ = conn.Close()
			if onClose != nil {
				onClose(closeErr)
			}
		}()

		destIP := destination.Addr
		realIP := destination.AddrString()
		fakeIP := ""
		domain := destination.Fqdn
		if domain == "" && destIP.IsValid() {
			if mapped, ok := e.dns.LookupFakeIP(destIP); ok {
				domain = mapped
				fakeIP = destIP.String()
				realIP = ""
			} else {
				domain = destIP.String()
			}
		}

		procName, pid := FindProcessByPort("tcp", source.AddrString(), source.Port)
		dec := e.router.MatchFull(router.MatchMeta{
			Process: procName,
			Domain:  domain,
			SrcIP:   source.AddrString(),
			DstIP:   realIP,
			SrcPort: source.Port,
			DstPort: destination.Port,
			Network: "tcp",
		})

		target := "DIRECT"
		ruleID := ""
		ruleLabel := "兜底 → DIRECT"
		reasonType := "FALLBACK"
		reason := "未命中任何规则，触发默认兜底 → DIRECT"
		subRule := ""
		resolutionPath := ""
		if dec.Matched {
			target = dec.Target
			ruleID = dec.Rule.ID
			ruleLabel = router.FormatRuleLabel(dec.Index, dec.Rule)
			reasonType = "RULE"
			subRule = dec.SubRule
			resolutionPath = dec.ResolutionPath
			if dec.ResolutionPath != "" {
				reason = fmt.Sprintf("命中规则 %s · %s", ruleLabel, dec.ResolutionPath)
			} else {
				reason = fmt.Sprintf("命中规则 %s", ruleLabel)
			}
		}

		targetLabel := target
		if e.resolveLabelFn != nil {
			targetLabel = e.resolveLabelFn(target)
		}
		action := "PROXY"
		if target == "DIRECT" {
			action = "DIRECT"
		} else if target == "REJECT" {
			action = "REJECT"
		}

		e.tracker.AddLog(model.ConnectionLog{
			Process:        procName,
			PID:            pid,
			Domain:         domain,
			Port:           int(destination.Port),
			Protocol:       "TCP",
			IP:             firstNonEmpty(fakeIP, realIP, domain),
			Action:         action,
			TargetLabel:    targetLabel,
			ReasonType:     reasonType,
			Reason:         reason,
			SubRule:        subRule,
			ResolutionPath: resolutionPath,
		})

		if target == "REJECT" {
			closeErr = proxy.ErrRejected
			return
		}

		dialer, ok := e.registry.Get(target)
		if !ok {
			dialer, _ = e.registry.Get("DIRECT")
		}

		dialAddr := net.JoinHostPort(domain, strconv.Itoa(int(destination.Port)))
		dctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		dctx, dialTrace := proxy.WithDialTrace(dctx)
		remote, err := dialer.DialContext(dctx, "tcp", dialAddr)
		cancel()
		if err != nil {
			slog.Warn("TUN TCP dial failed", "process", procName, "pid", pid, "target", target, "dial_addr", dialAddr, "error", err)
			closeErr = err
			return
		}
		if tracePath := dialTrace.FormatPath(); tracePath != "" {
			if resolutionPath != "" {
				resolutionPath = resolutionPath + " · " + tracePath
			} else {
				resolutionPath = tracePath
			}
		}
		defer func() { _ = remote.Close() }()

		_, addBytes, unregister := e.tracker.Register(model.ActiveConnection{
			Process:        procName,
			PID:            pid,
			Domain:         domain,
			Port:           int(destination.Port),
			Protocol:       "TCP",
			FakeIP:         fakeIP,
			RealIP:         realIP,
			RuleID:         ruleID,
			RuleLabel:      ruleLabel,
			Target:         target,
			SubRule:        subRule,
			ResolutionPath: resolutionPath,
		}, func() {
			_ = conn.Close()
			_ = remote.Close()
		})
		defer unregister()

		trackedClient := e.tracker.TrackConn(conn, addBytes)
		relayTCP(trackedClient, remote)
	}()
}

// NewPacketConnectionEx handles intercepted UDP flows (including non-hijacked DNS).
func (e *Engine) NewPacketConnectionEx(ctx context.Context, pc N.PacketConn, source M.Socksaddr, destination M.Socksaddr, onClose N.CloseHandlerFunc) {
	go func() {
		var closeErr error
		defer func() {
			_ = pc.Close()
			if onClose != nil {
				onClose(closeErr)
			}
		}()

		destIP := destination.Addr
		domain := destination.Fqdn
		if domain == "" && destIP.IsValid() {
			if mapped, ok := e.dns.LookupFakeIP(destIP); ok {
				domain = mapped
			} else {
				domain = destIP.String()
			}
		}

		// Handle DNS if it enters as a regular UDP session.
		if destination.Port == 53 {
			b := buf.NewPacket()
			defer b.Release()
			for {
				b.Reset()
				src, err := pc.ReadPacket(b)
				if err != nil {
					closeErr = err
					return
				}
				reply, dnsErr := e.dns.HandleDNS(ctx, b.Bytes())
				if dnsErr == nil && len(reply) > 0 {
					_ = pc.WritePacket(buf.As(reply), src)
				}
			}
		}

		procName, pid := FindProcessByPort("udp", source.AddrString(), source.Port)

		realIP := destination.AddrString()
		fakeIP := ""
		if destIP.IsValid() && e.dns.IsFakeIP(destIP) {
			fakeIP = destIP.String()
			realIP = ""
		}
		dec := e.router.MatchFull(router.MatchMeta{
			Process: procName,
			Domain:  domain,
			SrcIP:   source.AddrString(),
			DstIP:   realIP,
			SrcPort: source.Port,
			DstPort: destination.Port,
			Network: "udp",
		})
		target := "DIRECT"
		ruleID := ""
		ruleLabel := "兜底 → DIRECT"
		subRule := ""
		resolutionPath := ""
		if dec.Matched {
			target = dec.Target
			ruleID = dec.Rule.ID
			ruleLabel = router.FormatRuleLabel(dec.Index, dec.Rule)
			subRule = dec.SubRule
			resolutionPath = dec.ResolutionPath
		}
		if target == "REJECT" {
			closeErr = proxy.ErrRejected
			return
		}

		dialer, ok := e.registry.Get(target)
		if !ok || !dialer.SupportUDP() {
			if target != "DIRECT" {
				slog.Warn("TUN UDP blocked: selected proxy does not support UDP", "process", procName, "pid", pid, "target", target, "domain", domain, "port", destination.Port)
				closeErr = proxy.ErrRejected
				return
			}
			dialer, ok = e.registry.Get("DIRECT")
			if !ok {
				closeErr = proxy.ErrRejected
				return
			}
		}
		isDirect := dialer == nil || dialer.ID() == "DIRECT"

		remotePC, err := dialer.ListenPacket(ctx, net.JoinHostPort(domain, strconv.Itoa(int(destination.Port))))
		if err != nil {
			slog.Warn("TUN UDP dial failed", "process", procName, "pid", pid, "target", target, "domain", domain, "port", destination.Port, "error", err)
			closeErr = err
			return
		}
		defer func() { _ = remotePC.Close() }()

		_, addBytes, unregister := e.tracker.Register(model.ActiveConnection{
			Process:        procName,
			PID:            pid,
			Domain:         domain,
			Port:           int(destination.Port),
			Protocol:       "UDP",
			FakeIP:         fakeIP,
			RealIP:         realIP,
			RuleID:         ruleID,
			RuleLabel:      ruleLabel,
			Target:         target,
			SubRule:        subRule,
			ResolutionPath: resolutionPath,
		}, func() {
			_ = pc.Close()
			_ = remotePC.Close()
		})
		defer unregister()

		var targetAddr net.Addr
		port := int(destination.Port)
		switch {
		case destination.Addr.IsValid() && fakeIP == "":
			targetAddr = &net.UDPAddr{IP: destination.Addr.AsSlice(), Port: port}
		case isDirect:
			rAddr, rErr := e.registry.Hooks().ResolveUDPAddr(ctx, "udp", net.JoinHostPort(domain, strconv.Itoa(port)))
			if rErr != nil {
				closeErr = rErr
				return
			}
			targetAddr = rAddr
		default:
			// Let the upstream proxy resolve the real domain instead of sending a Fake-IP.
			targetAddr = &domainUDPAddr{host: domain, port: port}
		}

		done := make(chan struct{})
		go func() {
			defer close(done)
			rbuf := make([]byte, 65535)
			for {
				n, _, rErr := remotePC.ReadFrom(rbuf)
				if rErr != nil {
					return
				}
				if n > 0 {
					addBytes(0, int64(n))
					_ = pc.WritePacket(buf.As(rbuf[:n]), destination)
				}
			}
		}()

		b := buf.NewPacket()
		defer b.Release()
		for {
			b.Reset()
			_, err := pc.ReadPacket(b)
			if err != nil {
				break
			}
			data := b.Bytes()
			if len(data) > 0 {
				addBytes(int64(len(data)), 0)
				_, _ = remotePC.WriteTo(data, targetAddr)
			}
		}
		_ = remotePC.Close()
		<-done
	}()
}

// domainUDPAddr carries a hostname destination through proxy UDP encoders.
type domainUDPAddr struct {
	host string
	port int
}

func (a *domainUDPAddr) Network() string { return "udp" }
func (a *domainUDPAddr) String() string  { return net.JoinHostPort(a.host, strconv.Itoa(a.port)) }

func relayTCP(client, remote net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(remote, client)
		if tc, ok := remote.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(client, remote)
		if tc, ok := client.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}
