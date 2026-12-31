//go:build darwin

package tun

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/netip"
	"os/exec"
	"strings"
	"syscall"
	"time"

	"golang.org/x/net/route"
	"golang.org/x/sys/unix"
)

// baseIPv4RouteAddresses returns the default sing-tun macOS IPv4 ranges.
func baseIPv4RouteAddresses() []netip.Prefix {
	return []netip.Prefix{
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 1}), 8),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 2}), 7),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 4}), 6),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 8}), 5),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 16}), 4),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 32}), 3),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 64}), 2),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 128}), 1),
	}
}

// buildSplitSubnetRoutes returns each IPv4 subnet of ifaceName split into two
// (bits+1) prefixes so the TUN routes take precedence over the physical
// interface's directly connected subnet route via longest-prefix match.
func buildSplitSubnetRoutes(ifaceName string) []netip.Prefix {
	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return nil
	}
	iface, err := net.InterfaceByName(ifaceName)
	if err != nil {
		return nil
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return nil
	}
	var out []netip.Prefix
	seen := make(map[netip.Prefix]struct{})
	for _, a := range addrs {
		ipNet, ok := a.(*net.IPNet)
		if !ok || ipNet.IP == nil {
			continue
		}
		v4 := ipNet.IP.To4()
		if v4 == nil {
			continue
		}
		ones, bits := ipNet.Mask.Size()
		if bits != 32 || ones <= 0 || ones >= 32 {
			continue
		}
		var b [4]byte
		copy(b[:], v4)
		prefix := netip.PrefixFrom(netip.AddrFrom4(b), ones).Masked()
		if _, exists := seen[prefix]; exists {
			continue
		}
		seen[prefix] = struct{}{}
		out = append(out, splitIPv4Prefix(prefix)...)
	}
	return out
}

// buildFullIPv4RouteAddresses returns the default sing-tun macOS IPv4 ranges
// plus each IPv4 subnet of ifaceName split into two (bits+1) prefixes so the
// TUN routes take precedence over the physical interface's directly connected
// subnet route via longest-prefix match.
func buildFullIPv4RouteAddresses(ifaceName string) []netip.Prefix {
	ranges := baseIPv4RouteAddresses()
	return append(ranges, buildSplitSubnetRoutes(ifaceName)...)
}

// syncSubnetRoutes updates macOS split-subnet routes in place without touching
// sing-tun's base 1.0.0.0/8..128.0.0.0/1 routes (avoiding sing-tun's
// UpdateRouteOptions bug where unsetRoutes deletes new routes before adding).
func syncSubnetRoutes(oldRoutes, newRoutes []netip.Prefix, gateway netip.Addr) []netip.Prefix {
	if !gateway.IsValid() || !gateway.Is4() {
		return oldRoutes
	}
	oldSet := make(map[netip.Prefix]struct{}, len(oldRoutes))
	for _, p := range oldRoutes {
		oldSet[p] = struct{}{}
	}
	newSet := make(map[netip.Prefix]struct{}, len(newRoutes))
	for _, p := range newRoutes {
		newSet[p] = struct{}{}
	}

	for _, p := range oldRoutes {
		if _, keep := newSet[p]; keep {
			continue
		}
		if err := execDarwinRoute(unix.RTM_DELETE, p, gateway); err != nil &&
			!errors.Is(err, unix.ESRCH) && !errors.Is(err, unix.ENOENT) {
			slog.Warn("TUN remove old subnet route failed", "prefix", p.String(), "gateway", gateway.String(), "error", err)
		}
	}

	installed := make([]netip.Prefix, 0, len(newRoutes))
	for _, p := range newRoutes {
		if _, exists := oldSet[p]; exists {
			installed = append(installed, p)
			continue
		}
		err := execDarwinRoute(unix.RTM_ADD, p, gateway)
		if errors.Is(err, unix.EEXIST) {
			_ = execDarwinRoute(unix.RTM_DELETE, p, gateway)
			err = execDarwinRoute(unix.RTM_ADD, p, gateway)
		}
		if err != nil {
			slog.Warn("TUN add subnet route failed", "prefix", p.String(), "gateway", gateway.String(), "error", err)
			continue
		}
		installed = append(installed, p)
	}
	return installed
}

// removeSubnetRoutes deletes dynamically tracked split-subnet routes, ignoring missing entries.
func removeSubnetRoutes(routes []netip.Prefix, gateway netip.Addr) {
	if !gateway.IsValid() || !gateway.Is4() {
		return
	}
	for _, p := range routes {
		if err := execDarwinRoute(unix.RTM_DELETE, p, gateway); err != nil &&
			!errors.Is(err, unix.ESRCH) && !errors.Is(err, unix.ENOENT) {
			slog.Warn("TUN cleanup subnet route failed", "prefix", p.String(), "gateway", gateway.String(), "error", err)
		}
	}
}

func execDarwinRoute(rtmType int, destination netip.Prefix, gateway netip.Addr) error {
	routeMessage := route.RouteMessage{
		Type:    rtmType,
		Version: unix.RTM_VERSION,
		Flags:   unix.RTF_STATIC | unix.RTF_GATEWAY,
		Seq:     1,
	}
	if rtmType == unix.RTM_ADD {
		routeMessage.Flags |= unix.RTF_UP
	}
	routeMessage.Addrs = []route.Addr{
		syscall.RTAX_DST:     &route.Inet4Addr{IP: destination.Addr().As4()},
		syscall.RTAX_NETMASK: &route.Inet4Addr{IP: netip.MustParseAddr(net.IP(net.CIDRMask(destination.Bits(), 32)).String()).As4()},
		syscall.RTAX_GATEWAY: &route.Inet4Addr{IP: gateway.As4()},
	}
	request, err := routeMessage.Marshal()
	if err != nil {
		return err
	}
	fd, err := unix.Socket(unix.AF_ROUTE, unix.SOCK_RAW, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	_, err = unix.Write(fd, request)
	return err
}

// flushDNSCache flushes macOS's system DNS resolver cache.
func flushDNSCache() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = exec.CommandContext(ctx, "dscacheutil", "-flushcache").Run()
}

// splitIPv4Prefix splits an IPv4 prefix /N (N < 32) into two /(N+1) halves.
func splitIPv4Prefix(p netip.Prefix) []netip.Prefix {
	if !p.IsValid() || !p.Addr().Is4() || p.Bits() < 0 || p.Bits() >= 32 {
		return nil
	}
	masked := p.Masked()
	newBits := masked.Bits() + 1
	b := masked.Addr().As4()
	first := netip.PrefixFrom(netip.AddrFrom4(b), newBits)
	bitIdx := masked.Bits()
	b[bitIdx/8] |= 1 << (7 - (bitIdx % 8))
	second := netip.PrefixFrom(netip.AddrFrom4(b), newBits)
	return []netip.Prefix{first, second}
}

// flushInterfaceARP clears cached /32 ARP host routes on ifaceName so existing
// LAN neighbors do not bypass the more-specific split subnet routes on utun.
func flushInterfaceARP(ifaceName string) {
	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = exec.CommandContext(ctx, "arp", "-d", "-i", ifaceName, "-a").Run()
}
