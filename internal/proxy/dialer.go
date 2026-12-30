package proxy

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"sync"
	"sync/atomic"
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
	logEnabled     atomic.Bool
}

// SetLogEnabled toggles detailed outbound dial/resolve/packet logging on this hooks instance.
func (h *OutboundHooks) SetLogEnabled(enabled bool) {
	if h == nil {
		return
	}
	h.logEnabled.Store(enabled)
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

	logOn := h.logEnabled.Load()
	mode := "direct"
	if d != nil {
		mode = "tun-bound"
	}
	var start time.Time
	if logOn {
		start = time.Now()
		slog.Debug("outbound dial start", "mode", mode, "network", network, "addr", addr)
	}

	var conn net.Conn
	var err error
	if d != nil {
		conn, err = d(ctx, network, addr)
	} else {
		var nd net.Dialer
		nd.Timeout = 15 * time.Second
		nd.KeepAlive = 30 * time.Second
		conn, err = nd.DialContext(ctx, network, addr)
	}

	if logOn {
		dur := time.Since(start).Milliseconds()
		if err != nil {
			slog.Warn("outbound dial failed", "mode", mode, "network", network, "addr", addr, "duration_ms", dur, "error", err)
		} else {
			localAddr, remoteAddr := "", ""
			if conn != nil {
				if conn.LocalAddr() != nil {
					localAddr = conn.LocalAddr().String()
				}
				if conn.RemoteAddr() != nil {
					remoteAddr = conn.RemoteAddr().String()
				}
			}
			slog.Debug("outbound dial ok", "mode", mode, "network", network, "addr", addr, "local_addr", localAddr, "remote_addr", remoteAddr, "duration_ms", dur)
		}
	}
	return conn, err
}

// ResolveUDPAddr resolves a UDP address without leaking into the TUN Fake-IP resolver.
func (h *OutboundHooks) ResolveUDPAddr(ctx context.Context, network, address string) (*net.UDPAddr, error) {
	h.mu.RLock()
	r := h.resolveUDPAddr
	h.mu.RUnlock()

	logOn := h.logEnabled.Load()
	mode := "direct"
	if r != nil {
		mode = "tun-bound"
	}
	var start time.Time
	if logOn {
		start = time.Now()
	}

	var udpAddr *net.UDPAddr
	var err error
	if r != nil {
		udpAddr, err = r(ctx, network, address)
	} else {
		udpAddr, err = net.ResolveUDPAddr(network, address)
	}

	if logOn {
		dur := time.Since(start).Milliseconds()
		if err != nil {
			slog.Warn("outbound udp resolve failed", "mode", mode, "network", network, "address", address, "duration_ms", dur, "error", err)
		} else {
			resolved := ""
			if udpAddr != nil {
				resolved = udpAddr.String()
			}
			slog.Debug("outbound udp resolve ok", "mode", mode, "network", network, "address", address, "resolved_addr", resolved, "duration_ms", dur)
		}
	}
	return udpAddr, err
}

// ListenPacket opens a UDP packet socket using the active bound hook or net.ListenConfig fallback.
func (h *OutboundHooks) ListenPacket(ctx context.Context, network, addr string) (net.PacketConn, error) {
	h.mu.RLock()
	p := h.listenPacket
	h.mu.RUnlock()

	logOn := h.logEnabled.Load()
	mode := "direct"
	if p != nil {
		mode = "tun-bound"
	}
	var start time.Time
	if logOn {
		start = time.Now()
		slog.Debug("outbound udp listen start", "mode", mode, "network", network, "addr", addr)
	}

	var pc net.PacketConn
	var err error
	if p != nil {
		pc, err = p(ctx, network, addr)
	} else {
		var lc net.ListenConfig
		pc, err = lc.ListenPacket(ctx, network, addr)
	}

	if logOn {
		dur := time.Since(start).Milliseconds()
		if err != nil {
			slog.Warn("outbound udp listen failed", "mode", mode, "network", network, "addr", addr, "duration_ms", dur, "error", err)
		} else {
			localAddr := ""
			if pc != nil && pc.LocalAddr() != nil {
				localAddr = pc.LocalAddr().String()
			}
			slog.Debug("outbound udp listen ok", "mode", mode, "network", network, "addr", addr, "local_addr", localAddr, "duration_ms", dur)
		}
	}
	return pc, err
}
