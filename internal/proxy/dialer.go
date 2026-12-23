package proxy

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	"golang.org/x/net/websocket"
)

// ErrRejected is returned by RejectDialer when a connection is blocked by policy.
var ErrRejected = errors.New("connection rejected by routing rule")

// ContextDialer dials a network address respecting context cancellation.
type ContextDialer func(ctx context.Context, network, addr string) (net.Conn, error)

// PacketDialer listens for an outbound UDP packet conn.
type PacketDialer func(ctx context.Context, network, addr string) (net.PacketConn, error)

// ResolveUDPAddrFunc resolves an address using the active outbound path resolver.
type ResolveUDPAddrFunc func(ctx context.Context, network, address string) (*net.UDPAddr, error)

// Dialer is the unified upstream transport interface supporting multi-hop chaining.
type Dialer interface {
	ID() string
	Name() string
	Protocol() string
	SupportUDP() bool
	DialContext(ctx context.Context, network, addr string) (net.Conn, error)
	DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error)
	ListenPacket(ctx context.Context, addr string) (net.PacketConn, error)
	Close() error
}

// OutboundHooks allows the TUN engine to bind raw outbound sockets to the default
// physical interface so proxied and direct traffic never loops back into TUN.
type OutboundHooks struct {
	mu             sync.RWMutex
	dialContext    ContextDialer
	listenPacket   PacketDialer
	resolveUDPAddr ResolveUDPAddrFunc
}

// NewOutboundHooks creates default system outbound hooks.
func NewOutboundHooks() *OutboundHooks {
	return &OutboundHooks{}
}

// SetOverrides replaces the underlying dialer, packet listener, and resolver. Passing nil restores defaults.
func (h *OutboundHooks) SetOverrides(d ContextDialer, p PacketDialer, r ResolveUDPAddrFunc) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.dialContext = d
	h.listenPacket = p
	h.resolveUDPAddr = r
}

// DialContext dials using the active bound outbound dialer or net.Dialer fallback.
func (h *OutboundHooks) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	h.mu.RLock()
	d := h.dialContext
	h.mu.RUnlock()
	if d != nil {
		return d(ctx, network, addr)
	}
	var nd net.Dialer
	nd.Timeout = 15 * time.Second
	nd.KeepAlive = 30 * time.Second
	return nd.DialContext(ctx, network, addr)
}

// ResolveUDPAddr resolves a UDP address without leaking into the TUN Fake-IP resolver.
func (h *OutboundHooks) ResolveUDPAddr(ctx context.Context, network, address string) (*net.UDPAddr, error) {
	h.mu.RLock()
	r := h.resolveUDPAddr
	h.mu.RUnlock()
	if r != nil {
		return r(ctx, network, address)
	}
	return net.ResolveUDPAddr(network, address)
}

// ListenPacket opens a UDP packet socket using the active bound hook or net.ListenConfig fallback.
func (h *OutboundHooks) ListenPacket(ctx context.Context, network, addr string) (net.PacketConn, error) {
	h.mu.RLock()
	p := h.listenPacket
	h.mu.RUnlock()
	if p != nil {
		return p(ctx, network, addr)
	}
	var lc net.ListenConfig
	return lc.ListenPacket(ctx, network, addr)
}

// parseHostPort parses host and port cleanly.
func parseHostPort(addr string) (string, uint16, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return "", 0, fmt.Errorf("invalid address %q: %w", addr, err)
	}
	p, err := strconv.Atoi(portStr)
	if err != nil || p < 0 || p > 65535 {
		return "", 0, fmt.Errorf("invalid port %q", portStr)
	}
	return host, uint16(p), nil
}

// encodeSocks5Addr encodes a host:port target in RFC 1928 ATYP+ADDR+PORT format.
func encodeSocks5Addr(addr string) ([]byte, error) {
	host, port, err := parseHostPort(addr)
	if err != nil {
		return nil, err
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			out := make([]byte, 1+4+2)
			out[0] = 0x01 // IPv4
			copy(out[1:5], ip4)
			out[5] = byte(port >> 8)
			out[6] = byte(port)
			return out, nil
		}
		ip6 := ip.To16()
		out := make([]byte, 1+16+2)
		out[0] = 0x04 // IPv6
		copy(out[1:17], ip6)
		out[17] = byte(port >> 8)
		out[18] = byte(port)
		return out, nil
	}
	if len(host) > 255 {
		return nil, fmt.Errorf("domain too long: %s", host)
	}
	out := make([]byte, 1+1+len(host)+2)
	out[0] = 0x03 // Domain
	out[1] = byte(len(host))
	copy(out[2:2+len(host)], host)
	out[2+len(host)] = byte(port >> 8)
	out[3+len(host)] = byte(port)
	return out, nil
}

func basicAuthHeader(username, password string) string {
	creds := username + ":" + password
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(creds))
}

// dialTLSOrWS establishes a TLS and/or WebSocket stream over a base connection.
func dialTLSOrWS(
	ctx context.Context,
	conn net.Conn,
	serverHost string,
	useTLS bool,
	sni string,
	skipVerify bool,
	alpn []string,
	network string,
	wsPath string,
	wsHost string,
	wsHeaders map[string]string,
) (net.Conn, error) {
	if sni == "" {
		sni = serverHost
	}
	if useTLS {
		tlsCfg := &tls.Config{
			ServerName:         sni,
			InsecureSkipVerify: skipVerify,
			NextProtos:         alpn,
		}
		tlsConn := tls.Client(conn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("tls handshake: %w", err)
		}
		conn = tlsConn
	}
	if network == "ws" {
		if wsPath == "" {
			wsPath = "/"
		}
		if wsHost == "" {
			wsHost = sni
		}
		scheme := "ws"
		originScheme := "http"
		if useTLS {
			scheme = "wss"
			originScheme = "https"
		}
		wsURL := fmt.Sprintf("%s://%s%s", scheme, wsHost, wsPath)
		cfg, err := websocket.NewConfig(wsURL, fmt.Sprintf("%s://%s/", originScheme, wsHost))
		if err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("ws config: %w", err)
		}
		cfg.Header = make(http.Header)
		cfg.Header.Set("Host", wsHost)
		for k, v := range wsHeaders {
			cfg.Header.Set(k, v)
		}
		wsConn, err := websocket.NewClient(cfg, conn)
		if err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("ws handshake: %w", err)
		}
		wsConn.PayloadType = websocket.BinaryFrame
		return wsConn, nil
	}
	return conn, nil
}
