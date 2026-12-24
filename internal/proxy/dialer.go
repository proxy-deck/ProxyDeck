package proxy

import (
	"context"
	"errors"
	"net"
	"sync"
	"time"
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
