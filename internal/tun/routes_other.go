//go:build !darwin

package tun

import "net/netip"

func buildFullIPv4RouteAddresses(_ string) []netip.Prefix {
	return nil
}

func flushInterfaceARP(_ string) {}
