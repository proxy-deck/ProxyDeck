package proxy

import (
	"context"
	"net"
)

// DirectDialer connects directly to destinations using the configured outbound hooks.
type DirectDialer struct {
	hooks *OutboundHooks
}

func NewDirectDialer(hooks *OutboundHooks) *DirectDialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &DirectDialer{hooks: hooks}
}

func (d *DirectDialer) ID() string       { return "DIRECT" }
func (d *DirectDialer) Name() string     { return "DIRECT · 直连" }
func (d *DirectDialer) Protocol() string { return "DIRECT" }
func (d *DirectDialer) SupportUDP() bool { return true }

func (d *DirectDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.hooks.DialContext(ctx, network, addr)
}

func (d *DirectDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if upstream != nil {
		return upstream(ctx, network, addr)
	}
	return d.hooks.DialContext(ctx, network, addr)
}

func (d *DirectDialer) ListenPacket(ctx context.Context, _ string) (net.PacketConn, error) {
	return d.hooks.ListenPacket(ctx, "udp", ":0")
}

func (d *DirectDialer) Close() error { return nil }
