package tun

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"time"

	singtun "github.com/sagernet/sing-tun"
	"github.com/sagernet/sing/common/control"
)

// installOutboundOverrides wires anti-loop dialers bound to the current default
// physical interface and resolving hostnames through the physical DNS server.
func (e *Engine) installOutboundOverrides(
	ifaceFinder *control.DefaultInterfaceFinder,
	ifaceMon singtun.DefaultInterfaceMonitor,
	getOwnTunName func() string,
) {
	bindToPhysical := func() (control.Func, string, int, error) {
		di := ifaceMon.DefaultInterface()
		ownName := getOwnTunName()
		if di == nil || (ownName != "" && di.Name == ownName) {
			return nil, "", 0, singtun.ErrNoRoute
		}
		return control.BindToInterface(ifaceFinder, di.Name, di.Index), di.Name, di.Index, nil
	}

	// Resolve names through the physical DNS server instead of system DNS.
	// While TUN is up system DNS points at the Fake-IP hijacker, so normal Go
	// resolution would return 198.18.x.x and outbound dials would loop or fail.
	physicalResolver := &net.Resolver{
		PreferGo: true,
		Dial: func(rctx context.Context, network, _ string) (net.Conn, error) {
			server := e.dnsBackup.systemServer()
			if server == "" {
				slog.Warn("tun physical dns dial failed", "network", network, "error", "no physical DNS server available")
				return nil, errors.New("no physical DNS server available")
			}
			ctl, ifaceName, ifaceIdx, err := bindToPhysical()
			if err != nil {
				slog.Warn("tun physical dns dial skipped: no physical interface", "network", network, "dns_server", server, "error", err)
				return nil, err
			}
			var rd net.Dialer
			rd.Timeout = 5 * time.Second
			rd.Control = ctl
			start := time.Now()
			conn, err := rd.DialContext(rctx, network, server)
			dur := time.Since(start).Milliseconds()
			if err != nil {
				slog.Warn("tun physical dns dial failed", "network", network, "dns_server", server, "iface", ifaceName, "iface_index", ifaceIdx, "duration_ms", dur, "error", err)
				return nil, err
			}
			slog.Debug("tun physical dns dial ok", "network", network, "dns_server", server, "iface", ifaceName, "iface_index", ifaceIdx, "duration_ms", dur)
			return conn, nil
		},
	}

	// Bind raw outbound connections to physical interface to prevent TUN routing loops.
	boundDial := func(dctx context.Context, network, addr string) (net.Conn, error) {
		var nd net.Dialer
		nd.Timeout = 15 * time.Second
		nd.KeepAlive = 30 * time.Second
		nd.Resolver = physicalResolver
		if !isLoopbackHostPort(addr) {
			ctl, ifaceName, ifaceIdx, err := bindToPhysical()
			if err != nil {
				slog.Debug("tun outbound bind skipped: no physical interface", "op", "dial", "network", network, "addr", addr, "error", err)
				return nil, err
			}
			nd.Control = ctl
			slog.Debug("tun outbound bind", "op", "dial", "network", network, "addr", addr, "iface", ifaceName, "iface_index", ifaceIdx)
		}
		return nd.DialContext(dctx, network, addr)
	}
	boundPacket := func(pctx context.Context, network, addr string) (net.PacketConn, error) {
		var lc net.ListenConfig
		if !isLoopbackHostPort(addr) {
			ctl, ifaceName, ifaceIdx, err := bindToPhysical()
			if err != nil {
				slog.Debug("tun outbound bind skipped: no physical interface", "op", "packet", "network", network, "addr", addr, "error", err)
				return nil, err
			}
			lc.Control = ctl
			slog.Debug("tun outbound bind", "op", "packet", "network", network, "addr", addr, "iface", ifaceName, "iface_index", ifaceIdx)
		}
		return lc.ListenPacket(pctx, network, addr)
	}
	boundResolveUDPAddr := func(rctx context.Context, network, address string) (*net.UDPAddr, error) {
		host, portStr, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		port, err := strconv.Atoi(portStr)
		if err != nil {
			return nil, err
		}
		if ip := net.ParseIP(host); ip != nil {
			return &net.UDPAddr{IP: ip, Port: port}, nil
		}
		if strings.EqualFold(strings.TrimSuffix(host, "."), "localhost") {
			return &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port}, nil
		}
		qctx := rctx
		var cancel context.CancelFunc
		if _, hasDeadline := rctx.Deadline(); !hasDeadline {
			qctx, cancel = context.WithTimeout(rctx, 8*time.Second)
			defer cancel()
		}
		ips, err := physicalResolver.LookupIPAddr(qctx, host)
		if err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, fmt.Errorf("no address for %s", host)
		}
		var chosen net.IP
		for _, ip := range ips {
			if v4 := ip.IP.To4(); v4 != nil {
				chosen = v4
				break
			}
		}
		if chosen == nil {
			chosen = ips[0].IP
		}
		return &net.UDPAddr{IP: chosen, Port: port}, nil
	}
	e.registry.Hooks().SetOverrides(boundDial, boundPacket, boundResolveUDPAddr)
}

func isLoopbackHostPort(addr string) bool {
	if addr == "" {
		return false
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	host = strings.TrimSuffix(strings.TrimSpace(host), ".")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
