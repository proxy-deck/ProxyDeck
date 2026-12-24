package subscription

import (
	"encoding/json"
	"fmt"
	"strings"

	"gopkg.in/yaml.v3"

	"proxydeck/internal/model"
)

func marshalRawProxy(m map[string]any) string {
	if b, err := json.Marshal(m); err == nil {
		return string(b)
	}
	if b, err := yaml.Marshal(m); err == nil {
		return strings.TrimSpace(string(b))
	}
	return ""
}

func parseClashProxy(m map[string]any, subID, subName string, idx int) (model.ProxyNode, bool) {
	typ := strings.ToLower(asString(m["type"]))
	name := asString(m["name"])
	server := asString(m["server"])
	port := asInt(m["port"])
	if server == "" || port <= 0 {
		return model.ProxyNode{}, false
	}
	if name == "" {
		name = fmt.Sprintf("%s-%d", strings.ToUpper(typ), idx+1)
	}
	extra := &model.ProxyExtra{
		TLS:               asBool(m["tls"]),
		SNI:               asString(m["servername"]),
		SkipCertVerify:    asBool(m["skip-cert-verify"]),
		Network:           strings.ToLower(asString(m["network"])),
		ClientFingerprint: strings.ToLower(asString(m["client-fingerprint"])),
	}
	if extra.SNI == "" {
		extra.SNI = asString(m["sni"])
	}
	if alpnList, ok := m["alpn"].([]any); ok {
		for _, a := range alpnList {
			if s := asString(a); s != "" {
				extra.ALPN = append(extra.ALPN, s)
			}
		}
	}
	if wsOpts, ok := m["ws-opts"].(map[string]any); ok {
		extra.WSPath = asString(wsOpts["path"])
		if hdrs, ok := wsOpts["headers"].(map[string]any); ok {
			extra.WSHeaders = make(map[string]string)
			for k, v := range hdrs {
				sv := asString(v)
				extra.WSHeaders[k] = sv
				if strings.EqualFold(k, "Host") {
					extra.WSHost = sv
				}
			}
		}
	}
	if grpcOpts, ok := m["grpc-opts"].(map[string]any); ok {
		extra.GRPCServiceName = asString(grpcOpts["grpc-service-name"])
		if extra.Network == "" {
			extra.Network = "grpc"
		}
	}
	if realityOpts, ok := m["reality-opts"].(map[string]any); ok {
		extra.RealityPublicKey = asString(realityOpts["public-key"])
		extra.RealityShortID = asString(realityOpts["short-id"])
		extra.RealitySupportMLKEM = asBool(realityOpts["support-x25519mlkem768"])
		if extra.RealityPublicKey != "" {
			extra.TLS = true
		}
	}

	node := model.ProxyNode{
		ID:             makeNodeID(subID, name, server, port, idx),
		Name:           name,
		Host:           server,
		Port:           port,
		UDP:            asBoolDefault(m["udp"], false),
		Source:         subName,
		SubscriptionID: subID,
		Latency:        0,
		Status:         "unknown",
		Remark:         "Clash 订阅自动同步",
		Raw:            marshalRawProxy(m),
		Extra:          extra,
	}

	switch typ {
	case "ss", "shadowsocks":
		node.Protocol = "SS"
		node.Password = asString(m["password"])
		extra.Cipher = asString(m["cipher"])
		if extra.Cipher == "" {
			extra.Cipher = "aes-256-gcm"
		}
	case "vmess":
		node.Protocol = "VMess"
		extra.UUID = asString(m["uuid"])
		node.Password = extra.UUID
		extra.AlterID = asInt(m["alterId"])
		extra.Security = asString(m["cipher"])
		if extra.Security == "" {
			extra.Security = "auto"
		}
	case "vless":
		node.Protocol = "VLESS"
		extra.UUID = asString(m["uuid"])
		node.Password = extra.UUID
		extra.Flow = asString(m["flow"])
	case "trojan":
		node.Protocol = "Trojan"
		node.Password = asString(m["password"])
		extra.TLS = true
	case "hysteria2", "hy2":
		node.Protocol = "Hysteria2"
		node.Password = asString(m["password"])
		extra.TLS = true
		extra.Obfs = asString(m["obfs"])
		extra.ObfsPassword = asString(m["obfs-password"])
	case "anytls":
		node.Protocol = "AnyTLS"
		node.Password = asString(m["password"])
		extra.TLS = true
	case "socks5":
		node.Protocol = "SOCKS5"
		node.Username = asString(m["username"])
		node.Password = asString(m["password"])
	case "http":
		if extra.TLS {
			node.Protocol = "HTTPS"
		} else {
			node.Protocol = "HTTP"
		}
		node.Username = asString(m["username"])
		node.Password = asString(m["password"])
		node.UDP = false
	default:
		if typ == "" {
			return model.ProxyNode{}, false
		}
		node.Protocol = formatProtocolName(typ)
		node.Password = asString(m["password"])
		switch typ {
		case "ssr", "snell", "hysteria", "wireguard", "tuic", "shadowquic", "gost-relay", "ssh", "mieru", "sudoku", "masque", "trusttunnel", "openvpn", "tailscale", "zerotier", "easytier":
			// Fully supported via github.com/metacubex/mihomo/adapter.ParseProxy.
		default:
			node.Remark = fmt.Sprintf("暂不支持 %s 协议", node.Protocol)
		}
	}
	return node, true
}

func formatProtocolName(typ string) string {
	switch strings.ToLower(strings.TrimSpace(typ)) {
	case "hysteria2", "hy2":
		return "Hysteria2"
	case "hysteria":
		return "Hysteria"
	case "anytls":
		return "AnyTLS"
	case "vless":
		return "VLESS"
	case "tuic":
		return "TUIC"
	case "wireguard", "wg":
		return "WireGuard"
	case "ssr":
		return "SSR"
	case "snell":
		return "Snell"
	default:
		return strings.ToUpper(strings.TrimSpace(typ))
	}
}
