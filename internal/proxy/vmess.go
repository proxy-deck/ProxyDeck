package proxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"

	vmess "github.com/sagernet/sing-vmess"
	M "github.com/sagernet/sing/common/metadata"

	"proxydeck/internal/model"
)

// VMessDialer wraps github.com/sagernet/sing-vmess with TLS/WS support.
type VMessDialer struct {
	node   model.ProxyNode
	hooks  *OutboundHooks
	client *vmess.Client
}

func NewVMessDialer(node model.ProxyNode, hooks *OutboundHooks) (*VMessDialer, error) {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	uuidStr := node.Password
	security := "auto"
	alterID := 0
	if node.Extra != nil {
		if node.Extra.UUID != "" {
			uuidStr = node.Extra.UUID
		}
		if node.Extra.Security != "" {
			security = node.Extra.Security
		}
		alterID = node.Extra.AlterID
	}
	if uuidStr == "" {
		return nil, errors.New("vmess: uuid is required")
	}
	client, err := vmess.NewClient(uuidStr, security, alterID)
	if err != nil {
		return nil, fmt.Errorf("vmess client init: %w", err)
	}
	return &VMessDialer{
		node:   node,
		hooks:  hooks,
		client: client,
	}, nil
}

func (d *VMessDialer) ID() string       { return d.node.ID }
func (d *VMessDialer) Name() string     { return d.node.Name }
func (d *VMessDialer) Protocol() string { return "VMess" }
func (d *VMessDialer) SupportUDP() bool { return d.node.UDP }
func (d *VMessDialer) Close() error     { return nil }

func (d *VMessDialer) dialTransport(ctx context.Context, upstream ContextDialer) (net.Conn, error) {
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	rawConn, err := upstream(ctx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("vmess dial %s: %w", serverAddr, err)
	}
	var useTLS, skipVerify bool
	var sni, network, wsPath, wsHost string
	var alpn []string
	var wsHeaders map[string]string
	if d.node.Extra != nil {
		useTLS = d.node.Extra.TLS
		sni = d.node.Extra.SNI
		skipVerify = d.node.Extra.SkipCertVerify
		alpn = d.node.Extra.ALPN
		network = d.node.Extra.Network
		wsPath = d.node.Extra.WSPath
		wsHost = d.node.Extra.WSHost
		wsHeaders = d.node.Extra.WSHeaders
	}
	return dialTLSOrWS(ctx, rawConn, d.node.Host, useTLS, sni, skipVerify, alpn, network, wsPath, wsHost, wsHeaders)
}

func (d *VMessDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, d.hooks.DialContext, network, addr)
}

func (d *VMessDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("vmess: use ListenPacket for UDP")
	}
	transport, err := d.dialTransport(ctx, upstream)
	if err != nil {
		return nil, err
	}
	dest := M.ParseSocksaddr(addr)
	conn, err := d.client.DialConn(transport, dest)
	if err != nil {
		_ = transport.Close()
		return nil, fmt.Errorf("vmess handshake: %w", err)
	}
	return conn, nil
}

func (d *VMessDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	transport, err := d.dialTransport(ctx, d.hooks.DialContext)
	if err != nil {
		return nil, err
	}
	dest := M.ParseSocksaddr(addr)
	pc, err := d.client.DialPacketConn(transport, dest)
	if err != nil {
		_ = transport.Close()
		return nil, fmt.Errorf("vmess udp handshake: %w", err)
	}
	return pc, nil
}
