//go:build darwin

package tun

import (
	"net/netip"
	"testing"
)

func TestSplitIPv4Prefix(t *testing.T) {
	got := splitIPv4Prefix(netip.MustParsePrefix("192.168.2.195/24"))
	want := []netip.Prefix{
		netip.MustParsePrefix("192.168.2.0/25"),
		netip.MustParsePrefix("192.168.2.128/25"),
	}
	if len(got) != len(want) {
		t.Fatalf("len = %d, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got[%d] = %s, want %s", i, got[i], want[i])
		}
	}
}
