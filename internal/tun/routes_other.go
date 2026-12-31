//go:build !darwin

package tun

import "net/netip"

func buildSplitSubnetRoutes(_ string) []netip.Prefix {
	return nil
}

func buildFullIPv4RouteAddresses(_ string) []netip.Prefix {
	return nil
}

func syncSubnetRoutes(oldRoutes, _ []netip.Prefix, _ netip.Addr) []netip.Prefix {
	return oldRoutes
}

func removeSubnetRoutes(_ []netip.Prefix, _ netip.Addr) {}

func flushInterfaceARP(_ string) {}

func flushDNSCache() {}
