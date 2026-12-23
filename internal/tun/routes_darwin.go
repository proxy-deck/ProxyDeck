//go:build darwin

package tun

import (
	"context"
	"net"
	"net/netip"
	"os/exec"
	"strings"
	"time"
)

// buildFullIPv4RouteAddresses returns the default sing-tun macOS IPv4 ranges
// plus each IPv4 subnet of ifaceName split into two (bits+1) prefixes so the
// TUN routes take precedence over the physical interface's directly connected
// subnet route via longest-prefix match.
func buildFullIPv4RouteAddresses(ifaceName string) []netip.Prefix {
	ranges := []netip.Prefix{
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 1}), 8),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 2}), 7),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 4}), 6),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 8}), 5),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 16}), 4),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 32}), 3),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 64}), 2),
		netip.PrefixFrom(netip.AddrFrom4([4]byte{0: 128}), 1),
	}

	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return ranges
	}
	iface, err := net.InterfaceByName(ifaceName)
	if err != nil {
		return ranges
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return ranges
	}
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
		ranges = append(ranges, splitIPv4Prefix(prefix)...)
	}
	return ranges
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
