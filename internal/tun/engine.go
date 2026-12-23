package tun

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	singtun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/buf"
	"github.com/sagernet/sing/common/control"
	"github.com/sagernet/sing/common/logger"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"

	"proxydeck/internal/dns"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
)

// ErrPrivilegeRequired indicates TUN startup requires administrator/root privileges.
var ErrPrivilegeRequired = errors.New("administrator/root privileges required to start TUN")

// Engine coordinates the cross-platform TUN interface (macOS utun / Windows Wintun),
// gVisor userspace TCP/IP stack, anti-loop interface binding, DNS hijacking, routing, and tracking.
type Engine struct {
	mu              sync.Mutex
	running         bool
	lastErr         string
	cancel          context.CancelFunc
	tunDev          singtun.Tun
	stack           singtun.Stack
	netMonitor      singtun.NetworkUpdateMonitor
	ifaceMonitor    singtun.DefaultInterfaceMonitor
	ifaceFinder     *control.DefaultInterfaceFinder
	dnsBackup       *systemDNSBackup
	registry        *proxy.Registry
	router          *router.Engine
	dns             *dns.Engine
	tracker         *tracker.Tracker
	resolveLabelFn  func(string) string
}

func NewEngine(
	reg *proxy.Registry,
	rtr *router.Engine,
	dnsEng *dns.Engine,
	trk *tracker.Tracker,
	resolveLabelFn func(string) string,
) *Engine {
	return &Engine{
		dnsBackup:      newSystemDNSBackup(),
		registry:       reg,
		router:         rtr,
		dns:            dnsEng,
		tracker:        trk,
		resolveLabelFn: resolveLabelFn,
	}
}

func (e *Engine) IsRunning() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.running
}

func (e *Engine) LastError() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.lastErr
}

// Start brings up the TUN device and gVisor netstack.
func (e *Engine) Start(parentCtx context.Context, settings model.AppSettings, dnsCfg model.DNSConfig) error {
	e.mu.Lock()
	defer e.mu.Unlock()

	if e.running {
		return nil
	}
	if !sys.IsElevated() {
		e.lastErr = ErrPrivilegeRequired.Error()
		return ErrPrivilegeRequired
	}
	if !singtun.WithGVisor {
		err := errors.New("binary was built without gVisor stack (-tags with_gvisor)")
		e.lastErr = err.Error()
		return err
	}

	e.dns.SetSystemDNSResolver(e.dnsBackup.discoverFirstDNS)

	ctx, cancel := context.WithCancel(parentCtx)
	nopLog := logger.NOP()

	ifaceFinder := control.NewDefaultInterfaceFinder()
	if err := ifaceFinder.Update(); err != nil {
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("update interface finder: %w", err)
	}
	netMon, err := singtun.NewNetworkUpdateMonitor(nopLog)
	if err != nil {
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create network monitor: %w", err)
	}
	if err := netMon.Start(); err != nil {
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start network monitor: %w", err)
	}
	ifaceMon, err := singtun.NewDefaultInterfaceMonitor(netMon, nopLog, singtun.DefaultInterfaceMonitorOptions{
		InterfaceFinder: ifaceFinder,
	})
	if err != nil {
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create default interface monitor: %w", err)
	}
	if err := ifaceMon.Start(); err != nil {
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start default interface monitor: %w", err)
	}

	// Bind raw outbound connections to physical interface to prevent TUN routing loops.
	boundDial := func(dctx context.Context, network, addr string) (net.Conn, error) {
		var nd net.Dialer
		nd.Timeout = 15 * time.Second
		nd.KeepAlive = 30 * time.Second
		if di := ifaceMon.DefaultInterface(); di != nil {
			nd.Control = control.BindToInterface(ifaceFinder, di.Name, di.Index)
		}
		return nd.DialContext(dctx, network, addr)
	}
	boundPacket := func(pctx context.Context, network, addr string) (net.PacketConn, error) {
		var lc net.ListenConfig
		if di := ifaceMon.DefaultInterface(); di != nil {
			lc.Control = control.BindToInterface(ifaceFinder, di.Name, di.Index)
		}
		return lc.ListenPacket(pctx, network, addr)
	}
	e.registry.Hooks().SetOverrides(boundDial, boundPacket)

	prefixStr := dnsCfg.FakeIPCidr
	if prefixStr == "" {
		prefixStr = "198.18.0.1/16"
	}
	inet4Prefix, err := netip.ParsePrefix(prefixStr)
	if err != nil {
		inet4Prefix = netip.MustParsePrefix("198.18.0.1/16")
	}
	// Ensure a valid host prefix (e.g. 198.18.0.1/16 -> host .1)
	if inet4Prefix.Addr() == inet4Prefix.Masked().Addr() {
		inet4Prefix = netip.PrefixFrom(inet4Prefix.Addr().Next(), inet4Prefix.Bits())
	}
	dnsServerIP := inet4Prefix.Addr().Next()

	mtu := uint32(settings.TunMTU)
	if mtu < 1280 {
		mtu = 9000
	}
	tunName := strings.TrimSpace(settings.TunName)
	tunOpts := singtun.Options{
		Name:                    tunName,
		Inet4Address:            []netip.Prefix{inet4Prefix},
		MTU:                     mtu,
		AutoRoute:               true,
		StrictRoute:             false,
		DNSMode:                 singtun.DNSModeHijack,
		DNSAddress:              []netip.Addr{dnsServerIP},
		InterfaceFinder:         ifaceFinder,
		InterfaceMonitor:        ifaceMon,
		Logger:                  nopLog,
		EXP_MultiPendingPackets: true,
	}

	var tunDev singtun.Tun
	if runtime.GOOS == "darwin" {
		candidates := darwinUtunCandidates(tunName)
		var lastErr error
		for _, cand := range candidates {
			tunOpts.Name = cand
			dev, createErr := singtun.New(tunOpts)
			if createErr == nil {
				tunDev = dev
				err = nil
				break
			}
			lastErr = createErr
			if !strings.Contains(strings.ToLower(createErr.Error()), "resource busy") {
				err = createErr
				break
			}
		}
		if tunDev == nil && err == nil {
			err = lastErr
		}
	} else {
		tunOpts.Name = tunName
		tunDev, err = singtun.New(tunOpts)
	}
	if err != nil {
		e.registry.Hooks().SetOverrides(nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create TUN device: %w", err)
	}
	if name, nameErr := tunDev.Name(); nameErr == nil && name != "" {
		ifaceMon.RegisterMyInterface(name)
	}

	stack, err := singtun.NewStack("gvisor", singtun.StackOptions{
		Context:                ctx,
		Tun:                    tunDev,
		TunOptions:             tunOpts,
		UDPTimeout:             5 * time.Minute,
		Handler:                e,
		Logger:                 nopLog,
		ForwarderBindInterface: true,
		InterfaceFinder:        ifaceFinder,
	})
	if err != nil {
		_ = tunDev.Close()
		e.registry.Hooks().SetOverrides(nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create gVisor stack: %w", err)
	}

	if err := tunDev.Start(); err != nil {
		_ = stack.Close()
		_ = tunDev.Close()
		e.registry.Hooks().SetOverrides(nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start TUN device: %w", err)
	}
	if err := stack.Start(); err != nil {
		_ = stack.Close()
		_ = tunDev.Close()
		e.registry.Hooks().SetOverrides(nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start gVisor stack: %w", err)
	}

	// Backup and switch system DNS on macOS.
	_ = e.dnsBackup.applyTUN(dnsServerIP.String())

	e.cancel = cancel
	e.tunDev = tunDev
	e.stack = stack
	e.netMonitor = netMon
	e.ifaceMonitor = ifaceMon
	e.ifaceFinder = ifaceFinder
	e.running = true
	e.lastErr = ""
	return nil
}

// Stop closes the TUN device, tears down gVisor, disconnects tracked sessions,
// and unconditionally restores original system DNS settings.
func (e *Engine) Stop() error {
	e.mu.Lock()
	defer e.mu.Unlock()

	// Always attempt DNS rollback even if partially started.
	e.dnsBackup.restore()
	e.registry.Hooks().SetOverrides(nil, nil)

	if e.cancel != nil {
		e.cancel()
		e.cancel = nil
	}
	if e.tracker != nil {
		e.tracker.CloseAll()
	}
	var firstErr error
	if e.stack != nil {
		if err := e.stack.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
		e.stack = nil
	}
	if e.tunDev != nil {
		if err := e.tunDev.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
		e.tunDev = nil
	}
	if e.ifaceMonitor != nil {
		_ = e.ifaceMonitor.Close()
		e.ifaceMonitor = nil
	}
	if e.netMonitor != nil {
		_ = e.netMonitor.Close()
		e.netMonitor = nil
	}
	e.running = false
	if firstErr != nil {
		e.lastErr = firstErr.Error()
	}
	return firstErr
}

// JudgeFlow implements sing-tun Handler: hijack DNS port 53 and accept all other flows.
func (e *Engine) JudgeFlow(_ uint8, _ netip.AddrPort, destination netip.AddrPort, _ []byte) singtun.FlowVerdict {
	if destination.Port() == 53 {
		return singtun.FlowVerdict{Action: singtun.ActionHijackDNS}
	}
	return singtun.FlowVerdict{Action: singtun.ActionAccept}
}

// NewDNSPacket handles hijacked DNS queries through the 4-stage DNS engine.
func (e *Engine) NewDNSPacket(payload []byte, source M.Socksaddr, _ M.Socksaddr, writer N.PacketWriter) {
	go func() {
		procName, pid := FindProcessByPort("udp", source.AddrString(), source.Port)
		reply, err := e.dns.HandleDNS(context.Background(), payload, procName, pid)
		if err != nil || len(reply) == 0 {
			return
		}
		_ = writer.WritePacket(buf.As(reply), source)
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
		matchedRule, ruleIdx, matched := e.router.Match(procName, domain, realIP)

		target := "DIRECT"
		ruleID := ""
		ruleLabel := "兜底 → DIRECT"
		reasonType := "FALLBACK"
		reason := "未命中任何规则，触发默认兜底 → DIRECT"
		if matched {
			target = matchedRule.Target
			ruleID = matchedRule.ID
			ruleLabel = router.FormatRuleLabel(ruleIdx, matchedRule)
			reasonType = "RULE"
			reason = fmt.Sprintf("命中规则 %s", ruleLabel)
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
			Process:     procName,
			PID:         pid,
			Domain:      domain,
			Port:        int(destination.Port),
			Protocol:    "TCP",
			IP:          firstNonEmpty(fakeIP, realIP, domain),
			Action:      action,
			TargetLabel: targetLabel,
			ReasonType:  reasonType,
			Reason:      reason,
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
		remote, err := dialer.DialContext(dctx, "tcp", dialAddr)
		cancel()
		if err != nil {
			closeErr = err
			return
		}
		defer func() { _ = remote.Close() }()

		_, addBytes, unregister := e.tracker.Register(model.ActiveConnection{
			Process:   procName,
			PID:       pid,
			Domain:    domain,
			Port:      int(destination.Port),
			Protocol:  "TCP",
			FakeIP:    fakeIP,
			RealIP:    realIP,
			RuleID:    ruleID,
			RuleLabel: ruleLabel,
			Target:    target,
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

		procName, pid := FindProcessByPort("udp", source.AddrString(), source.Port)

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
				reply, dnsErr := e.dns.HandleDNS(ctx, b.Bytes(), procName, pid)
				if dnsErr == nil && len(reply) > 0 {
					_ = pc.WritePacket(buf.As(reply), src)
				}
			}
		}

		realIP := destination.AddrString()
		fakeIP := ""
		if destIP.IsValid() && e.dns.IsFakeIP(destIP) {
			fakeIP = destIP.String()
			realIP = ""
		}
		matchedRule, ruleIdx, matched := e.router.Match(procName, domain, realIP)
		target := "DIRECT"
		ruleID := ""
		ruleLabel := "兜底 → DIRECT"
		if matched {
			target = matchedRule.Target
			ruleID = matchedRule.ID
			ruleLabel = router.FormatRuleLabel(ruleIdx, matchedRule)
		}
		if target == "REJECT" {
			closeErr = proxy.ErrRejected
			return
		}

		dialer, ok := e.registry.Get(target)
		if !ok || !dialer.SupportUDP() {
			dialer, _ = e.registry.Get("DIRECT")
		}

		remotePC, err := dialer.ListenPacket(ctx, net.JoinHostPort(domain, strconv.Itoa(int(destination.Port))))
		if err != nil {
			closeErr = err
			return
		}
		defer func() { _ = remotePC.Close() }()

		_, addBytes, unregister := e.tracker.Register(model.ActiveConnection{
			Process:   procName,
			PID:       pid,
			Domain:    domain,
			Port:      int(destination.Port),
			Protocol:  "UDP",
			FakeIP:    fakeIP,
			RealIP:    realIP,
			RuleID:    ruleID,
			RuleLabel: ruleLabel,
			Target:    target,
		}, func() {
			_ = pc.Close()
			_ = remotePC.Close()
		})
		defer unregister()

		var targetAddr net.Addr
		if destination.Addr.IsValid() && fakeIP == "" {
			targetAddr = &net.UDPAddr{IP: destination.Addr.AsSlice(), Port: int(destination.Port)}
		} else {
			rAddr, rErr := net.ResolveUDPAddr("udp", net.JoinHostPort(domain, strconv.Itoa(int(destination.Port))))
			if rErr != nil {
				closeErr = rErr
				return
			}
			targetAddr = rAddr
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

// darwinUtunCandidates returns an ordered list of utun<N> interface names to try on macOS.
// sing-tun requires the name to match "utun%d".
func darwinUtunCandidates(preferred string) []string {
	used := make(map[string]bool)
	if ifaces, err := net.Interfaces(); err == nil {
		for _, iface := range ifaces {
			used[iface.Name] = true
		}
	}
	var out []string
	var idx int
	if preferred != "" && preferred != "utun" && preferred != "wintun0" {
		if _, err := fmt.Sscanf(preferred, "utun%d", &idx); err == nil && idx >= 0 {
			out = append(out, preferred)
		}
	}
	for i := 5; i < 64; i++ {
		name := fmt.Sprintf("utun%d", i)
		if !used[name] && name != preferred {
			out = append(out, name)
		}
	}
	return out
}
