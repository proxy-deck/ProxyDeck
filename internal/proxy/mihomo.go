package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strings"

	"github.com/metacubex/mihomo/adapter"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/log"
	"gopkg.in/yaml.v3"

	"proxydeck/internal/model"
)

func init() {
	// Keep mihomo's internal logger quiet so it does not spam ProxyDeck stdout.
	log.SetLevel(log.SILENT)
}

// hooksDialer adapts ProxyDeck's OutboundHooks (and optional upstream dialer for chaining)
// to mihomo's C.Dialer interface so TUN loop-prevention and ProxyGroup chains work transparently.
type hooksDialer struct {
	hooks    *OutboundHooks
	upstream ContextDialer
}

func (h *hooksDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	if h.upstream != nil {
		return h.upstream(ctx, network, address)
	}
	return h.hooks.DialContext(ctx, network, address)
}

func (h *hooksDialer) ListenPacket(ctx context.Context, network, address string, _ netip.AddrPort) (net.PacketConn, error) {
	return h.hooks.ListenPacket(ctx, network, address)
}

// MihomoDialer wraps any github.com/metacubex/mihomo/adapter/outbound proxy
// to satisfy ProxyDeck's Dialer interface.
type MihomoDialer struct {
	node    model.ProxyNode
	hooks   *OutboundHooks
	mapping map[string]any
	proxy   C.Proxy
}

// NewMihomoDialer parses a Clash proxy definition (preferring node.Raw when it is
// Clash JSON/YAML, otherwise synthesizing a mapping from node + node.Extra) via
// mihomo's adapter.ParseProxy.
func NewMihomoDialer(node model.ProxyNode, hooks *OutboundHooks) (*MihomoDialer, error) {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	mapping, err := buildMihomoMapping(node)
	if err != nil {
		return nil, err
	}
	p, err := adapter.ParseProxy(mapping, adapter.WithDialerForAPI(&hooksDialer{hooks: hooks}))
	if err != nil {
		return nil, fmt.Errorf("mihomo parse proxy %q (%s): %w", node.Name, node.Protocol, err)
	}
	return &MihomoDialer{
		node:    node,
		hooks:   hooks,
		mapping: mapping,
		proxy:   p,
	}, nil
}

func (d *MihomoDialer) ID() string       { return d.node.ID }
func (d *MihomoDialer) Name() string     { return d.node.Name }
func (d *MihomoDialer) Protocol() string { return d.node.Protocol }
func (d *MihomoDialer) SupportUDP() bool { return d.proxy.SupportUDP() }
func (d *MihomoDialer) Close() error     { return d.proxy.Close() }

func (d *MihomoDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("mihomo: use ListenPacket for UDP")
	}
	meta := &C.Metadata{NetWork: C.TCP}
	if err := meta.SetRemoteAddress(addr); err != nil {
		return nil, fmt.Errorf("mihomo parse dest %q: %w", addr, err)
	}
	return d.proxy.DialContext(ctx, meta)
}

func (d *MihomoDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("mihomo: use ListenPacket for UDP")
	}
	if upstream == nil {
		return d.DialContext(ctx, network, addr)
	}
	// Build a scoped mihomo proxy wired to the upstream chain dialer.
	chained, err := adapter.ParseProxy(d.mapping, adapter.WithDialerForAPI(&hooksDialer{
		hooks:    d.hooks,
		upstream: upstream,
	}))
	if err != nil {
		return nil, fmt.Errorf("mihomo chain proxy %q: %w", d.node.Name, err)
	}
	meta := &C.Metadata{NetWork: C.TCP}
	if err := meta.SetRemoteAddress(addr); err != nil {
		_ = chained.Close()
		return nil, fmt.Errorf("mihomo parse dest %q: %w", addr, err)
	}
	conn, err := chained.DialContext(ctx, meta)
	if err != nil {
		_ = chained.Close()
		return nil, err
	}
	return &closingConn{Conn: conn, closeFn: func() { _ = chained.Close() }}, nil
}

func (d *MihomoDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	meta := &C.Metadata{NetWork: C.UDP}
	if addr != "" {
		_ = meta.SetRemoteAddress(addr)
	}
	return d.proxy.ListenPacketContext(ctx, meta)
}

type closingConn struct {
	net.Conn
	closeFn func()
}

func (c *closingConn) Close() error {
	err := c.Conn.Close()
	if c.closeFn != nil {
		c.closeFn()
	}
	return err
}

func (c *closingConn) CloseWrite() error {
	if cw, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return nil
}

func normalizeMihomoType(proto string) string {
	switch strings.ToLower(strings.TrimSpace(proto)) {
	case "shadowsocks", "ss":
		return "ss"
	case "shadowsocksr", "ssr":
		return "ssr"
	case "socks", "socks5":
		return "socks5"
	case "https", "http":
		return "http"
	case "hy2", "hysteria2":
		return "hysteria2"
	case "hy", "hysteria":
		return "hysteria"
	case "wg", "wireguard":
		return "wireguard"
	default:
		return strings.ToLower(strings.TrimSpace(proto))
	}
}

func buildMihomoMapping(node model.ProxyNode) (map[string]any, error) {
	raw := strings.TrimSpace(node.Raw)
	var m map[string]any
	if strings.HasPrefix(raw, "{") {
		if err := json.Unmarshal([]byte(raw), &m); err != nil {
			m = nil
		}
	} else if raw != "" && !strings.Contains(raw, "://") {
		if err := yaml.Unmarshal([]byte(raw), &m); err != nil {
			m = nil
		}
	}

	if len(m) > 0 {
		// Ensure core identity fields reflect ProxyNode (in case user edited them in UI).
		if node.Name != "" {
			m["name"] = node.Name
		}
		if node.Host != "" {
			m["server"] = node.Host
		}
		if node.Port > 0 {
			m["port"] = node.Port
		}
		if t, ok := m["type"].(string); !ok || t == "" {
			m["type"] = normalizeMihomoType(node.Protocol)
		} else {
			m["type"] = normalizeMihomoType(t)
		}
		return m, nil
	}

	// Synthesize a Clash mapping from structured ProxyNode + ProxyExtra.
	typ := normalizeMihomoType(node.Protocol)
	m = map[string]any{
		"name":   node.Name,
		"type":   typ,
		"server": node.Host,
		"port":   node.Port,
		"udp":    node.UDP,
	}
	if strings.EqualFold(node.Protocol, "HTTPS") {
		m["tls"] = true
	}
	switch typ {
	case "socks5", "http":
		if node.Username != "" {
			m["username"] = node.Username
		}
		if node.Password != "" {
			m["password"] = node.Password
		}
	case "trojan", "hysteria2", "anytls":
		m["password"] = node.Password
	case "ss":
		m["password"] = node.Password
		cipher := "aes-256-gcm"
		if node.Extra != nil && node.Extra.Cipher != "" {
			cipher = node.Extra.Cipher
		}
		m["cipher"] = cipher
	case "vmess":
		uuid := node.Password
		alterID := 0
		cipher := "auto"
		if node.Extra != nil {
			if node.Extra.UUID != "" {
				uuid = node.Extra.UUID
			}
			alterID = node.Extra.AlterID
			if node.Extra.Security != "" {
				cipher = node.Extra.Security
			}
		}
		m["uuid"] = uuid
		m["alterId"] = alterID
		m["cipher"] = cipher
	case "vless":
		uuid := node.Password
		if node.Extra != nil && node.Extra.UUID != "" {
			uuid = node.Extra.UUID
		}
		m["uuid"] = uuid
	default:
		if node.Password != "" {
			m["password"] = node.Password
		}
		if node.Username != "" {
			m["username"] = node.Username
		}
	}

	if ex := node.Extra; ex != nil {
		if ex.TLS {
			m["tls"] = true
		}
		if ex.SNI != "" {
			if typ == "vmess" || typ == "vless" {
				m["servername"] = ex.SNI
			} else {
				m["sni"] = ex.SNI
			}
		}
		if ex.SkipCertVerify {
			m["skip-cert-verify"] = true
		}
		if len(ex.ALPN) > 0 {
			m["alpn"] = ex.ALPN
		}
		if ex.Network != "" {
			m["network"] = ex.Network
		}
		if ex.ClientFingerprint != "" {
			m["client-fingerprint"] = ex.ClientFingerprint
		}
		if ex.Flow != "" {
			m["flow"] = ex.Flow
		}
		if ex.Obfs != "" {
			m["obfs"] = ex.Obfs
		}
		if ex.ObfsPassword != "" {
			m["obfs-password"] = ex.ObfsPassword
		}
		if ex.WSPath != "" || ex.WSHost != "" || len(ex.WSHeaders) > 0 {
			wsOpts := map[string]any{}
			if ex.WSPath != "" {
				wsOpts["path"] = ex.WSPath
			}
			hdrs := map[string]any{}
			for k, v := range ex.WSHeaders {
				hdrs[k] = v
			}
			if ex.WSHost != "" && hdrs["Host"] == nil {
				hdrs["Host"] = ex.WSHost
			}
			if len(hdrs) > 0 {
				wsOpts["headers"] = hdrs
			}
			m["ws-opts"] = wsOpts
		}
		if ex.GRPCServiceName != "" {
			m["grpc-opts"] = map[string]any{
				"grpc-service-name": ex.GRPCServiceName,
			}
		}
		if ex.RealityPublicKey != "" {
			ro := map[string]any{
				"public-key": ex.RealityPublicKey,
			}
			if ex.RealityShortID != "" {
				ro["short-id"] = ex.RealityShortID
			}
			if ex.RealitySupportMLKEM {
				ro["support-x25519mlkem768"] = true
			}
			m["reality-opts"] = ro
			m["tls"] = true
		}
	}
	return m, nil
}
