//go:build windows

package tun

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

var winSiteLocalDNS = netip.MustParsePrefix("fec0:0:0:ffff::/64")

type systemDNSBackup struct {
	mu      sync.Mutex
	primary string
}

func newSystemDNSBackup() *systemDNSBackup {
	return &systemDNSBackup{}
}

func (b *systemDNSBackup) discoverFirstDNS() string {
	return b.discoverDNSForInterface("")
}

func (b *systemDNSBackup) discoverDNSForInterface(preferredAlias string) string {
	size := uint32(16 * 1024)
	var buf []byte
	var err error
	for attempt := 0; attempt < 5; attempt++ {
		buf = make([]byte, size)
		aa := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0]))
		err = windows.GetAdaptersAddresses(windows.AF_UNSPEC, windows.GAA_FLAG_INCLUDE_PREFIX, 0, aa, &size)
		if err == nil {
			break
		}
		if err != windows.ERROR_BUFFER_OVERFLOW || size == 0 {
			return "223.5.5.5:53"
		}
	}
	if err != nil || len(buf) == 0 {
		return "223.5.5.5:53"
	}

	preferredAlias = strings.ToLower(strings.TrimSpace(preferredAlias))
	var prefV4, prefV6, anyV4, anyV6 string
	for aa := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0])); aa != nil; aa = aa.Next {
		if aa.OperStatus != windows.IfOperStatusUp || aa.IfType == windows.IF_TYPE_SOFTWARE_LOOPBACK {
			continue
		}
		friendly := strings.ToLower(windows.UTF16PtrToString(aa.FriendlyName))
		desc := strings.ToLower(windows.UTF16PtrToString(aa.Description))
		if strings.Contains(friendly, "wintun") || strings.Contains(friendly, "proxydeck") ||
			strings.Contains(desc, "wintun") || strings.Contains(desc, "proxydeck") {
			continue
		}
		isPreferred := preferredAlias != "" && friendly == preferredAlias
		for dnsAddr := aa.FirstDnsServerAddress; dnsAddr != nil; dnsAddr = dnsAddr.Next {
			ip := dnsAddr.Address.IP()
			if ip == nil {
				continue
			}
			addr, ok := netip.AddrFromSlice(ip)
			if !ok {
				continue
			}
			addr = addr.Unmap()
			if addr.Is4() {
				s := addr.String()
				if strings.HasPrefix(s, "198.18.") {
					continue
				}
				hp := net.JoinHostPort(s, "53")
				if isPreferred && prefV4 == "" {
					prefV4 = hp
				}
				if anyV4 == "" {
					anyV4 = hp
				}
				continue
			}
			if winSiteLocalDNS.Contains(addr) {
				continue
			}
			hp := net.JoinHostPort(addr.String(), "53")
			if isPreferred && prefV6 == "" {
				prefV6 = hp
			}
			if anyV6 == "" {
				anyV6 = hp
			}
		}
	}
	for _, cand := range []string{prefV4, anyV4, prefV6, anyV6} {
		if cand != "" {
			return cand
		}
	}
	return "223.5.5.5:53"
}

func (b *systemDNSBackup) systemServer() string {
	b.mu.Lock()
	primary := b.primary
	b.mu.Unlock()
	if primary != "" && !strings.HasPrefix(primary, "198.18.") {
		return primary
	}
	return b.discoverFirstDNS()
}

// On Windows, sing-tun manages Wintun interface DNS automatically when AutoRoute is enabled.
// Capture the host's physical DNS server before TUN routes take effect.
func (b *systemDNSBackup) applyTUN(_ string) error {
	b.mu.Lock()
	b.primary = b.discoverFirstDNS()
	b.mu.Unlock()
	return nil
}

func (b *systemDNSBackup) refreshPrimary(_ context.Context, ifaceName string) string {
	server := b.discoverDNSForInterface(ifaceName)
	b.mu.Lock()
	b.primary = server
	b.mu.Unlock()
	return server
}

func (b *systemDNSBackup) ensureTUN(_ context.Context, _ string) {}

func (b *systemDNSBackup) restore() {}
