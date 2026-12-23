package subscription

import (
	"encoding/base64"
	"testing"
)

func TestParseUserInfo(t *testing.T) {
	hdr := "upload=1073741824; download=2147483648; total=10737418240; expire=1800000000"
	ui := ParseUserInfo(hdr)
	if ui.UsedGB != 3 || ui.TotalGB != 10 {
		t.Fatalf("unexpected usage: %+v", ui)
	}
	if ui.ExpireDate == "" {
		t.Fatalf("expected expire date")
	}
}

func TestParseClashYAML(t *testing.T) {
	yml := `
proxies:
  - name: "HK Trojan"
    type: trojan
    server: hk.example.com
    port: 443
    password: secret
    sni: sni.example.com
    udp: true
  - name: "JP SS"
    type: ss
    server: jp.example.com
    port: 8388
    cipher: aes-256-gcm
    password: sspw
  - name: "TW VMess"
    type: vmess
    server: tw.example.com
    port: 8443
    uuid: 11111111-1111-1111-1111-111111111111
    alterId: 0
    cipher: auto
    tls: true
    network: ws
    ws-opts:
      path: /ws
      headers:
        Host: ws.example.com
`
	nodes, err := ParseSubscription([]byte(yml), "sub-1", "Test Sub")
	if err != nil {
		t.Fatalf("ParseSubscription failed: %v", err)
	}
	if len(nodes) != 3 {
		t.Fatalf("expected 3 nodes, got %d", len(nodes))
	}
	if nodes[0].Protocol != "Trojan" || nodes[0].Extra.SNI != "sni.example.com" {
		t.Fatalf("unexpected trojan node: %+v", nodes[0])
	}
	if nodes[1].Protocol != "SS" || nodes[1].Extra.Cipher != "aes-256-gcm" {
		t.Fatalf("unexpected ss node: %+v", nodes[1])
	}
	if nodes[2].Protocol != "VMess" || nodes[2].Extra.WSPath != "/ws" || nodes[2].Extra.WSHost != "ws.example.com" {
		t.Fatalf("unexpected vmess node: %+v", nodes[2])
	}
}

func TestParseBase64URIList(t *testing.T) {
	raw := "trojan://pass123@t.example.com:443?sni=t.example.com#Node1\n" +
		"socks5://user:pw@s.example.com:1080#Node2\n"
	enc := base64.StdEncoding.EncodeToString([]byte(raw))
	nodes, err := ParseSubscription([]byte(enc), "sub-2", "URI Sub")
	if err != nil {
		t.Fatalf("ParseSubscription URI failed: %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(nodes))
	}
	if nodes[0].Name != "Node1" || nodes[1].Protocol != "SOCKS5" || nodes[1].Username != "user" {
		t.Fatalf("unexpected URI nodes: %+v", nodes)
	}
}
