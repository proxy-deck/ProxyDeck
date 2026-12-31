//go:build darwin

package tun

import (
	"net/netip"
	"testing"

	"github.com/sagernet/sing/common/control"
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

func TestParseDNSServerList(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{name: "single ipv4", raw: "192.168.2.1\n", want: "192.168.2.1:53"},
		{name: "skip fakeip", raw: "198.18.0.2 10.0.0.1", want: "10.0.0.1:53"},
		{name: "prefer ipv4 over ipv6", raw: "fe80::1 172.20.10.1", want: "172.20.10.1:53"},
		{name: "ipv6 fallback", raw: "2400:3200::1", want: "[2400:3200::1]:53"},
		{name: "only fakeip", raw: "198.18.0.2\n", want: ""},
		{name: "empty", raw: "", want: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseDNSServerList(tc.raw); got != tc.want {
				t.Fatalf("parseDNSServerList(%q) = %q, want %q", tc.raw, got, tc.want)
			}
		})
	}
}

func TestInterfaceSignature(t *testing.T) {
	if got := interfaceSignature(nil); got != "" {
		t.Fatalf("nil signature = %q, want empty", got)
	}
	a := &control.Interface{
		Name:  "en0",
		Index: 11,
		Addresses: []netip.Prefix{
			netip.MustParsePrefix("192.168.2.10/24"),
			netip.MustParsePrefix("10.0.0.2/8"),
			netip.MustParsePrefix("fe80::1/64"),
		},
	}
	b := &control.Interface{
		Name:  "en0",
		Index: 11,
		Addresses: []netip.Prefix{
			netip.MustParsePrefix("10.0.0.2/8"),
			netip.MustParsePrefix("192.168.2.10/24"),
		},
	}
	if interfaceSignature(a) != interfaceSignature(b) {
		t.Fatalf("expected identical signatures regardless of address order or IPv6: %q vs %q", interfaceSignature(a), interfaceSignature(b))
	}
	c := &control.Interface{
		Name:  "en0",
		Index: 11,
		Addresses: []netip.Prefix{
			netip.MustParsePrefix("172.20.10.3/28"),
		},
	}
	if interfaceSignature(a) == interfaceSignature(c) {
		t.Fatalf("expected different signatures for different IPv4 subnets")
	}
}

func TestIsLoopbackHostPort(t *testing.T) {
	cases := []struct {
		addr string
		want bool
	}{
		{"127.0.0.1:7890", true},
		{"127.0.1.1:80", true},
		{"[::1]:1080", true},
		{"localhost:8080", true},
		{"LOCALHOST.:443", true},
		{"192.168.1.1:80", false},
		{"example.com:443", false},
		{":0", false},
		{"", false},
	}
	for _, tc := range cases {
		if got := isLoopbackHostPort(tc.addr); got != tc.want {
			t.Fatalf("isLoopbackHostPort(%q) = %v, want %v", tc.addr, got, tc.want)
		}
	}
}

func TestParseServicesForDevice(t *testing.T) {
	sample := `An asterisk (*) denotes that a network service is disabled.
(1) PPPoE
(Hardware Port: AX88179A, Device: en5)

(2) AX88179A
(Hardware Port: AX88179A, Device: en5)

(3) USB 10/100/1000 LAN
(Hardware Port: USB 10/100/1000 LAN, Device: en8)

(*) F50
(Hardware Port: F50, Device: en12)

(4) Wi-Fi
(Hardware Port: Wi-Fi, Device: en0)
`
	if got := parseServicesForDevice(sample, "en0"); len(got) != 1 || got[0] != "Wi-Fi" {
		t.Fatalf("en0 = %v, want [Wi-Fi]", got)
	}
	if got := parseServicesForDevice(sample, "en5"); len(got) != 2 || got[0] != "PPPoE" || got[1] != "AX88179A" {
		t.Fatalf("en5 = %v, want [PPPoE AX88179A]", got)
	}
	if got := parseServicesForDevice(sample, "en8"); len(got) != 1 || got[0] != "USB 10/100/1000 LAN" {
		t.Fatalf("en8 = %v, want [USB 10/100/1000 LAN]", got)
	}
	if got := parseServicesForDevice(sample, "en12"); len(got) != 0 {
		t.Fatalf("disabled en12 = %v, want empty", got)
	}
}
