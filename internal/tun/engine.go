package tun

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	singtun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/control"
	"github.com/sagernet/sing/common/logger"
	"github.com/sagernet/sing/common/x/list"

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
	mu             sync.Mutex
	running        bool
	lastErr        string
	runCtx         context.Context
	cancel         context.CancelFunc
	netWatchDone   chan struct{}
	dnsSem         chan struct{}
	tunDev         singtun.Tun
	stack          singtun.Stack
	netMonitor     singtun.NetworkUpdateMonitor
	ifaceMonitor   singtun.DefaultInterfaceMonitor
	ifaceSub       *list.Element[singtun.DefaultInterfaceUpdateCallback]
	ifaceFinder    *control.DefaultInterfaceFinder
	tunGateway4    netip.Addr
	subnetRoutes   []netip.Prefix
	dnsBackup      *systemDNSBackup
	registry       *proxy.Registry
	router         *router.Engine
	dns            *dns.Engine
	tracker        *tracker.Tracker
	resolveLabelFn func(string) string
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
		dnsSem:         make(chan struct{}, 256),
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

	e.dns.SetSystemDNSResolver(e.dnsBackup.systemServer)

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
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start default interface monitor: %w", err)
	}

	var ownTunName atomic.Value
	ownTunName.Store("")
	e.installOutboundOverrides(ifaceFinder, ifaceMon, func() string {
		if v, ok := ownTunName.Load().(string); ok {
			return v
		}
		return ""
	})
	e.registry.ResetPooledConnections()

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
	var defaultIfaceName string
	var defaultIfaceSig string
	if di := ifaceMon.DefaultInterface(); di != nil {
		defaultIfaceName = di.Name
		defaultIfaceSig = interfaceSignature(di)
	}
	initialSubRoutes := buildSplitSubnetRoutes(defaultIfaceName)
	tunName := strings.TrimSpace(settings.TunName)
	tunOpts := singtun.Options{
		Name:                    tunName,
		Inet4Address:            []netip.Prefix{inet4Prefix},
		Inet4RouteAddress:       buildFullIPv4RouteAddresses(defaultIfaceName),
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
		e.registry.Hooks().SetOverrides(nil, nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create TUN device: %w", err)
	}
	if name, nameErr := tunDev.Name(); nameErr == nil && name != "" {
		ownTunName.Store(name)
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
		e.registry.Hooks().SetOverrides(nil, nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("create gVisor stack: %w", err)
	}

	if err := tunDev.Start(); err != nil {
		_ = stack.Close()
		_ = tunDev.Close()
		e.registry.Hooks().SetOverrides(nil, nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start TUN device: %w", err)
	}
	flushInterfaceARP(defaultIfaceName)
	if err := stack.Start(); err != nil {
		_ = stack.Close()
		_ = tunDev.Close()
		e.registry.Hooks().SetOverrides(nil, nil, nil)
		_ = ifaceMon.Close()
		_ = netMon.Close()
		cancel()
		e.lastErr = err.Error()
		return fmt.Errorf("start gVisor stack: %w", err)
	}

	// Backup and switch system DNS on macOS first so manual/static DNS settings are
	// recorded in dnsBackup before resolving the active interface's physical DNS.
	if err := e.dnsBackup.applyTUN(dnsServerIP.String()); err != nil {
		slog.Warn("apply TUN system DNS warning", "dns_server", dnsServerIP.String(), "error", err)
	}
	e.dnsBackup.refreshPrimary(ctx, defaultIfaceName)

	tunNameLog, _ := ownTunName.Load().(string)
	tunGateway4 := tunOpts.Inet4GatewayAddr()
	netChangeCh := make(chan struct{}, 1)
	netWatchDone := make(chan struct{})

	e.runCtx = ctx
	e.cancel = cancel
	e.netWatchDone = netWatchDone
	e.tunDev = tunDev
	e.stack = stack
	e.netMonitor = netMon
	e.ifaceMonitor = ifaceMon
	e.ifaceFinder = ifaceFinder
	e.tunGateway4 = tunGateway4
	e.subnetRoutes = initialSubRoutes
	e.ifaceSub = ifaceMon.RegisterCallback(func(_ *control.Interface, _ int) {
		select {
		case netChangeCh <- struct{}{}:
		default:
		}
	})
	e.running = true
	e.lastErr = ""
	slog.Info("TUN engine started", "tun_name", tunNameLog, "default_iface", defaultIfaceName, "cidr", inet4Prefix.String(), "dns_ip", dnsServerIP.String(), "gateway", tunGateway4.String(), "mtu", mtu)
	go e.watchNetworkChanges(ctx, ifaceMon, netChangeCh, netWatchDone, tunNameLog, dnsServerIP.String(), tunGateway4, defaultIfaceName, defaultIfaceSig, initialSubRoutes)
	go e.pruneDeadProcessConnections(ctx)
	return nil
}

// interfaceSignature builds a stable summary of the physical interface identity
// and its IPv4 subnets so redundant route events can be skipped.
func interfaceSignature(di *control.Interface) string {
	if di == nil {
		return ""
	}
	var nets []string
	for _, a := range di.Addresses {
		if a.IsValid() && a.Addr().Is4() {
			nets = append(nets, a.String())
		}
	}
	sort.Strings(nets)
	return fmt.Sprintf("%s#%d|%s", di.Name, di.Index, strings.Join(nets, ","))
}

// watchNetworkChanges serializes OS network switches (Wi-Fi change, Ethernet
// plug/unplug, DHCP renewal, sleep/wake) on a single worker goroutine so events
// are never processed out of order and Stop() can cleanly wait for completion
// before restoring system DNS and removing routes.
func (e *Engine) watchNetworkChanges(
	ctx context.Context,
	ifaceMon singtun.DefaultInterfaceMonitor,
	ch <-chan struct{},
	done chan struct{},
	ownTunName string,
	dnsServer string,
	tunGateway4 netip.Addr,
	lastIfaceName string,
	lastIfaceSig string,
	subnetRoutes []netip.Prefix,
) {
	defer func() {
		// Publish final tracked subnet routes before signaling done to Stop().
		e.subnetRoutes = subnetRoutes
		close(done)
	}()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ch:
		}
		if ctx.Err() != nil {
			return
		}

		di := ifaceMon.DefaultInterface()
		if di == nil {
			if lastIfaceSig != "" || lastIfaceName != "" {
				slog.Info("TUN default interface lost, resetting pooled connections", "prev_iface", lastIfaceName)
				lastIfaceName = ""
				lastIfaceSig = ""
				if e.registry != nil {
					e.registry.ResetPooledConnections()
				}
			}
			continue
		}
		if ownTunName != "" && di.Name == ownTunName {
			continue
		}

		sig := interfaceSignature(di)
		if sig == lastIfaceSig {
			continue
		}

		prevName := lastIfaceName
		// Ensure any newly attached service's original static DNS is backed up before refreshing primary.
		e.dnsBackup.ensureTUN(ctx, dnsServer)
		if ctx.Err() != nil {
			return
		}
		newDNS := e.dnsBackup.refreshPrimary(ctx, di.Name)
		if ctx.Err() != nil {
			return
		}
		subnetRoutes = syncSubnetRoutes(subnetRoutes, buildSplitSubnetRoutes(di.Name), tunGateway4)
		flushInterfaceARP(di.Name)
		flushDNSCache()

		lastIfaceName = di.Name
		lastIfaceSig = sig

		if e.dns != nil {
			e.dns.ClearCache()
		}
		if e.registry != nil {
			e.registry.ResetPooledConnections()
		}
		if e.tracker != nil {
			e.tracker.CloseAll()
		}

		slog.Info("TUN network changed, refreshed state",
			"prev_iface", prevName,
			"new_iface", di.Name,
			"dns_server", newDNS,
			"subnet_routes", len(subnetRoutes),
		)
	}
}

// pruneDeadProcessConnections periodically closes tracked connections whose owning
// process has already exited. This releases stale UDP NAT sessions and half-open TCP
// relays immediately instead of waiting for protocol idle timeouts.
func (e *Engine) pruneDeadProcessConnections(ctx context.Context) {
	if e.tracker == nil {
		return
	}
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			checked := make(map[int]bool)
			for _, conn := range e.tracker.ActiveList() {
				if conn.PID <= 0 || checked[conn.PID] {
					continue
				}
				checked[conn.PID] = true
				if !sys.IsProcessAlive(conn.PID) {
					e.tracker.CloseByPID(conn.PID)
				}
			}
		}
	}
}

// Stop closes the TUN device, tears down gVisor, disconnects tracked sessions,
// and unconditionally restores original system DNS settings.
func (e *Engine) Stop() error {
	e.mu.Lock()
	defer e.mu.Unlock()

	// Unregister network change callback and wait for the watcher goroutine to
	// exit BEFORE restoring DNS or removing routes, so an in-flight network
	// change cannot re-apply TUN DNS or routes after Stop().
	if e.ifaceMonitor != nil && e.ifaceSub != nil {
		e.ifaceMonitor.UnregisterCallback(e.ifaceSub)
		e.ifaceSub = nil
	}
	if e.cancel != nil {
		e.cancel()
		e.cancel = nil
	}
	if e.netWatchDone != nil {
		<-e.netWatchDone
		e.netWatchDone = nil
	}
	e.runCtx = nil

	// Always attempt DNS rollback even if partially started.
	e.dnsBackup.restore()
	e.registry.Hooks().SetOverrides(nil, nil, nil)
	e.registry.ResetPooledConnections()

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
	if len(e.subnetRoutes) > 0 {
		removeSubnetRoutes(e.subnetRoutes, e.tunGateway4)
		e.subnetRoutes = nil
	}
	e.tunGateway4 = netip.Addr{}
	e.running = false
	if firstErr != nil {
		e.lastErr = firstErr.Error()
		slog.Error("TUN engine stopped with error", "error", firstErr)
	} else {
		slog.Info("TUN engine stopped")
	}
	return firstErr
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
