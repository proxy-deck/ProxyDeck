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
	if nodes[0].Protocol != "Trojan" || nodes[0].Extra.SNI != "sni.example.com" || !nodes[0].UDP {
		t.Fatalf("unexpected trojan node: %+v", nodes[0])
	}
	if nodes[1].Protocol != "SS" || nodes[1].Extra.Cipher != "aes-256-gcm" || nodes[1].UDP {
		t.Fatalf("unexpected ss node: %+v", nodes[1])
	}
	if nodes[2].Protocol != "VMess" || nodes[2].Extra.WSPath != "/ws" || nodes[2].Extra.WSHost != "ws.example.com" || nodes[2].UDP {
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

func TestParseHysteria2AnyTLSAndUnsupported(t *testing.T) {
	yml := `
proxies:
  - name: "HK HY2"
    type: hysteria2
    server: hy.example.com
    port: 29105
    password: secret
    sni: sni.example.com
    obfs: salamander
    obfs-password: obfspw
    udp: true
  - name: "PH AnyTLS"
    type: anytls
    server: at.example.com
    port: 443
    password: secret
    sni: at-sni.example.com
    alpn: [h2, http/1.1]
  - name: "SG TUIC"
    type: tuic
    server: tuic.example.com
    port: 443
  - name: "US VLESS"
    type: vless
    server: vl.example.com
    port: 443
    uuid: 11111111-1111-1111-1111-111111111111
    tls: true
    servername: vl-sni.example.com
    flow: xtls-rprx-vision
`
	nodes, err := ParseSubscription([]byte(yml), "sub-3", "DemoSub")
	if err != nil {
		t.Fatalf("ParseSubscription failed: %v", err)
	}
	if len(nodes) != 4 {
		t.Fatalf("expected 4 nodes, got %d", len(nodes))
	}
	if nodes[0].Protocol != "Hysteria2" || nodes[0].Extra.Obfs != "salamander" || nodes[0].Extra.ObfsPassword != "obfspw" || nodes[0].Extra.SNI != "sni.example.com" {
		t.Fatalf("unexpected hysteria2 node: %+v", nodes[0])
	}
	if nodes[1].Protocol != "AnyTLS" || nodes[1].Extra.SNI != "at-sni.example.com" || len(nodes[1].Extra.ALPN) != 2 {
		t.Fatalf("unexpected anytls node: %+v", nodes[1])
	}
	if nodes[2].Protocol != "TUIC" || nodes[2].Remark != "" {
		t.Fatalf("unexpected tuic node: %+v", nodes[2])
	}
	if nodes[3].Protocol != "VLESS" || nodes[3].Extra.Flow != "xtls-rprx-vision" || nodes[3].Extra.SNI != "vl-sni.example.com" {
		t.Fatalf("unexpected vless node: %+v", nodes[3])
	}
	if nodes[0].Raw == "" || nodes[2].Raw == "" || nodes[3].Raw == "" {
		t.Fatalf("expected raw definition saved on parsed nodes")
	}
	reparsed, ok := ReparseNodeRaw(nodes[3])
	if !ok || reparsed.Extra == nil || reparsed.Extra.UUID != "11111111-1111-1111-1111-111111111111" {
		t.Fatalf("ReparseNodeRaw failed: ok=%v node=%+v", ok, reparsed)
	}
}

func TestMakeNodeIDIgnoresIndex(t *testing.T) {
	idAtZero := makeNodeID("sub-1", "HK 01", "hk.example.com", 443, 0)
	idAtFive := makeNodeID("sub-1", "HK 01", "hk.example.com", 443, 5)
	if idAtZero != idAtFive {
		t.Fatalf("expected stable node ID regardless of index, got %q vs %q", idAtZero, idAtFive)
	}
	idOtherSub := makeNodeID("sub-2", "HK 01", "hk.example.com", 443, 0)
	if idAtZero == idOtherSub {
		t.Fatalf("expected different node IDs across subscriptions, got %q", idAtZero)
	}
}

func TestParseDuplicateNodesGetUniqueIDs(t *testing.T) {
	yml := `
proxies:
  - name: "DupNode"
    type: ss
    server: 1.2.3.4
    port: 8388
    cipher: aes-256-gcm
    password: pw1
  - name: "DupNode"
    type: ss
    server: 1.2.3.4
    port: 8388
    cipher: aes-256-gcm
    password: pw2
`
	nodes, err := ParseSubscription([]byte(yml), "sub-dup", "DupSub")
	if err != nil {
		t.Fatalf("ParseSubscription failed: %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("expected 2 nodes, got %d", len(nodes))
	}
	if nodes[0].ID == nodes[1].ID {
		t.Fatalf("expected distinct IDs for duplicate nodes, both got %q", nodes[0].ID)
	}
}

func TestParseLegacySSAndIPv6(t *testing.T) {
	legacy := "ss://" + base64.RawURLEncoding.EncodeToString([]byte("aes-256-gcm:secretpw@1.2.3.4:8388")) + "#LegacySS\n" +
		"ss://" + base64.RawURLEncoding.EncodeToString([]byte("chacha20-ietf-poly1305:pw6@[::1]:9443")) + "#IPv6SS\n"
	nodes, err := ParseSubscription([]byte(legacy), "sub-ss", "SS")
	if err != nil {
		t.Fatalf("ParseSubscription legacy ss failed: %v", err)
	}
	if len(nodes) != 2 {
		t.Fatalf("expected 2 ss nodes, got %d", len(nodes))
	}
	if nodes[0].Host != "1.2.3.4" || nodes[0].Port != 8388 || nodes[0].Password != "secretpw" {
		t.Fatalf("unexpected legacy ss node: %+v", nodes[0])
	}
	if nodes[1].Host != "::1" || nodes[1].Port != 9443 || nodes[1].Extra.Cipher != "chacha20-ietf-poly1305" {
		t.Fatalf("unexpected ipv6 ss node: %+v", nodes[1])
	}
}
